const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { _electron } = require('playwright');
const { Projects } = require('../desktop/projects.cjs');
const { autoRecognition } = require('../desktop/drawing-features.cjs');
const { readSvg } = require('../desktop/svg.cjs');

const root = path.join(__dirname, '..');
const resources = path.join(root, 'resources');
const reference = path.join(resources, 'demo', 'orange-reference.png');
const artwork = '<svg xmlns="http://www.w3.org/2000/svg" width="100" height="100" viewBox="0 0 100 100">'
  + '<defs><mask id="cut"><rect x="50" width="50" height="100" fill="white"/></mask><circle id="dot" r="3" cx="4" cy="4" fill="blue"/></defs>'
  + '<g id="base"><path d="M5 5H95V85H5Z" fill="orange"/><rect x="10" y="-25" width="25" height="30" fill="red"/></g>'
  + '<g id="top" transform="translate(5 0)"><g><path d="M10 10H85V80H10Z" fill="green" mask="url(#cut)"/></g></g>'
  + '<g id="dots"><use href="#dot"/><use href="#dot" x="80" transform="scale(1 .9)"/></g>'
  + '</svg>';

async function checkImageAgent(electron) {
  const upload = await fs.readFile(reference);
  const firstImage = await fs.readFile(path.join(resources, 'skills', 'layered-svg-character', 'assets', 'right-shoulder-review.png'));
  const secondImage = await fs.readFile(path.join(resources, 'branding', 'icon.png'));
  const requests = [];
  const plans = [
    { source: 'new', prompt: '提升清晰度' },
    { source: 'new', prompt: '头发换成蓝色' },
    { source: 'default', prompt: '换成红色' },
    { source: 'new', prompt: '一张全新的猫咪插画' },
    { source: 'new', prompt: '陶瓷茶壶，釉面有细碎的开片。' },
  ];
  let editCount = 0;
  const relay = http.createServer(async (req, res) => {
    try {
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      const body = Buffer.concat(chunks);
      const contentType = req.headers['content-type'];
      res.setHeader('Content-Type', 'application/json');
      if (req.url === '/v1/images/edits') {
        const form = await new Response(body, { headers: { 'Content-Type': contentType } }).formData();
        requests.push({ url: req.url, auth: req.headers.authorization, model: form.get('model'),
          original: Buffer.from(await form.get('image').arrayBuffer()), prompt: form.get('prompt') });
        if (++editCount >= 3) {
          res.statusCode = 404;
          res.end(JSON.stringify({ error: { message: 'Endpoint unavailable' } }));
        } else {
          res.end(JSON.stringify({ data: [{ b64_json: (editCount === 1 ? firstImage : secondImage).toString('base64') }] }));
        }
        return;
      }
      const payload = JSON.parse(body);
      const tool = payload.tools[0];
      requests.push({ url: req.url, tool, payload });
      const plan = tool.type === 'function' && plans.shift();
      const output = plan ? { type: 'function_call', name: 'render_image', arguments: JSON.stringify(plan) }
        : tool.type === 'image_generation' ? { type: 'image_generation_call', action: tool.action, result: firstImage.toString('base64') }
        : { type: 'message', content: [{ text: '可以。' }] };
      res.end(JSON.stringify({ output: [output] }));
    } catch (error) {
      res.statusCode = 500;
      res.end(JSON.stringify({ error: { message: error.message } }));
    }
  });
  await new Promise(resolve => relay.listen(0, '127.0.0.1', resolve));
  try {
    const [first, second, cited, fresh, chat, templated] = await electron.evaluate(async ({ app, safeStorage }, params) => {
      const requireLocal = process.getBuiltinModule('node:module').createRequire(params.module);
      const { registerImageStudio } = requireLocal(params.module);
      const { join } = process.getBuiltinModule('node:path');
      const handlers = new Map();
      const profile = { baseUrl: params.baseUrl, model: 'conversation-model',
        secret: (await safeStorage.encryptStringAsync('test-key')).toString('base64') };
      const studio = registerImageStudio((name, run) => handlers.set(name, run), join(app.getPath('userData'), 'image-agent-test'), () => null, () => profile);
      const generate = handlers.get('image-generate');
      const send = prompt => generate({ agent: true, chatId: 'same-chat', prompt });
      const pending = generate({ agent: true, chatId: 'same-chat', prompt: '帮我高清这张图片', reference: params.reference });
      if (!studio.isBusy()) throw new Error('Missing image generation lock');
      const first = await pending;
      if (studio.isBusy()) throw new Error('Stale image generation lock');
      const second = await send('头发换成蓝色');
      const cited = await generate({ agent: true, chatId: 'same-chat', prompt: '换成红色', source: { id: first.id } });
      const { fiveViewSetting } = requireLocal('./studio-templates.cjs');
      const fresh = await send('画一张全新的猫咪插画');
      const templated = await generate({ agent: true, chatId: 'same-chat', template: {
        extra: '画一把青瓷茶壶', style: '国风动画', setting: fiveViewSetting,
      } });
      return [first, second, cited, fresh, await send('有什么构图建议？先别画'), templated];
    }, { baseUrl: 'http://127.0.0.1:' + relay.address().port, module: path.join(root, 'desktop', 'image-studio.cjs'), reference: upload.toString('base64') });
    assert.deepEqual([first, second, cited, fresh, chat].map(turn => [turn.status, turn.error]), Array(5).fill(['done', undefined]));
    assert.deepEqual(first.editSource, { id: first.id, input: true });
    assert.deepEqual(second.editSource, { id: first.id });
    assert.deepEqual(cited.editSource, { id: first.id, input: false });
    assert.equal(fresh.editSource, undefined);
    assert.equal(chat.text, '可以。');
    assert.equal(templated.status, 'done');
    assert.match(templated.renderPrompt, /国风动画[\s\S]*五视角设定图[\s\S]*釉面/);
    assert.equal(templated.template.extra, '画一把青瓷茶壶');
    assert.equal(chat.ext, undefined);
    const edits = requests.filter(request => request.url === '/v1/images/edits');
    assert.deepEqual(edits.map(edit => edit.original), [upload, firstImage, firstImage]);
    assert(edits.every(edit => edit.auth === 'Bearer test-key' && edit.model === 'gpt-image-2.6-flare'));
    assert.match(edits[1].prompt, /保留未要求修改的主体.+\r?\n头发换成蓝色/u);
    assert(!requests.some(request => request.url === '/v1/images/generations'));
    const renders = requests.filter(request => request.tool?.type === 'image_generation');
    assert.deepEqual(renders.map(request => request.tool.action), ['edit', 'generate', 'generate']);
    assert.equal(renders[2].payload.input[0].content[0].text, templated.renderPrompt);
    assert.equal(renders[2].tool.size, '2048x1152');
    assert.equal(renders[0].payload.input[0].content[1].image_url, 'data:image/png;base64,' + firstImage.toString('base64'));
    assert.equal(renders[1].payload.input[0].content.length, 1);
  } finally {
    relay.closeAllConnections();
    await new Promise(resolve => relay.close(resolve));
  }
}

async function main() {
  const profile = await fs.mkdtemp(path.join(os.tmpdir(), 'inkframe-workbench-ui-'));
  const store = new Projects(path.join(profile, 'projects'), resources);
  let queries = 0;
  const pendingBalance = Promise.withResolvers();
  const pendingImage = Promise.withResolvers();
  const relay = http.createServer((req, res) => {
    if (req.url === '/v1/responses' && req.method === 'POST') { pendingImage.resolve(); return; }
    if (req.url !== '/v1/usage' || req.headers.authorization !== 'Bearer wallet-test') return res.writeHead(404).end();
    queries++;
    if (queries === 2) { pendingBalance.resolve(res); return; }
    if (queries === 3) return res.writeHead(503).end();
    res.end(JSON.stringify({ remaining: queries === 1 ? 10016610.03 : 42 }));
  });
  let electron;
  try {
    let featured = await store.create('prop', '双版本道具');
    featured = await store.saveArtwork(featured, artwork, { label: '初版' });
    const cover = featured.versions[0].id;
    featured = await store.saveArtwork(featured, artwork.replace('</svg>', '<!-- second version --></svg>'), { label: '第二版' });
    featured = await store.setFinal(featured, cover);
    for (let index = 0; index < 23; index++) {
      const item = await store.create('scene', '场景 ' + index);
      // Avoid rasterizing offscreen fixtures before the gallery requests them.
      const version = { id: cover, number: 1, date: new Date().toISOString(), label: '成品' };
      const file = store.versionPath(item, version);
      await fs.mkdir(path.dirname(file), { recursive: true });
      await fs.writeFile(file, artwork);
      await store.save({ ...item, versions: [version] });
    }
    featured = await store.save(featured);
    const sourcePath = process.env.INKFRAME_TEST_ANIMATE_SVG;
    const original = sourcePath ? await fs.readFile(sourcePath, 'utf8') : artwork;
    const animateProject = sourcePath
      ? await store.saveArtwork(await store.create('prop', 'Animate 导入样例'), original, { label: '原稿' })
      : featured;
    const total = sourcePath ? 25 : 24;
    const empty = await store.create('character', '只有参考图');
    electron = await _electron.launch({ args: [root, '--user-data-dir=' + profile] });
    const page = await electron.firstWindow();
    page.setDefaultTimeout(10000);
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    const button = name => page.getByRole('button', { name, exact: true });
    const card = name => page.locator('.asset-open').filter({ has: page.getByText(name, { exact: true }) });
    const trash = page.getByRole('region', { name: '回收站' });
    const openTrash = async () => {
      await button('素材库').click();
      await button('回收站').click();
      await trash.waitFor();
      assert.equal(await page.getByRole('dialog', { name: '回收站' }).count(), 0);
    };
    await electron.evaluate(({ app, shell }) => {
      app.__testExternalUrls = [];
      shell.openExternal = async url => { app.__testExternalUrls.push(url); };
    });
    await page.getByRole('heading', { name: empty.name }).waitFor();
    assert.equal(await page.locator('html').getAttribute('data-palette'), 'mono');
    assert.equal(await page.locator('.titlebar').evaluate(el => getComputedStyle(el).backgroundColor), 'rgb(255, 255, 255)');
    await checkImageAgent(electron);
    assert.equal(await page.locator('.provider-balance').count(), 0);
    await page.locator('.update-trigger').click();
    await page.getByText('请在安装版中检查软件更新。').waitFor();
    await button('飞书下载页').click();
    assert.deepEqual(await electron.evaluate(({ app }) => app.__testExternalUrls), [
      'https://my.feishu.cn/wiki/M9g1wuqkTi3VcXkmBgmcQGs8n42?from=from_copylink',
    ]);
    await button('关闭').click();
    const update = details => electron.evaluate(({ BrowserWindow }, data) => {
      BrowserWindow.getAllWindows()[0].webContents.send('workbench:event', { kind: 'update-status', current: '0.1.4', version: '0.1.5', ...data });
    }, details);
    await update({ state: 'available' });
    await button('下载更新').waitFor();
    await button('关闭').click();
    await update({ state: 'available' });
    await page.locator('.update-trigger.has-update').click();
    await update({ state: 'downloading', progress: { percent: 37 } });
    await page.getByText('37%', { exact: true }).waitFor();
    await update({ state: 'downloaded' });
    await button('立即重启并更新').waitFor();
    await button('稍后').click();
    assert.equal(await page.locator('.update-trigger.has-update').count(), 1);
    await update({ state: 'mac-dmg', arch: 'arm64', version: '0.1.6' });
    await button('下载 DMG（Apple 芯片）').waitFor();
    assert.equal(await button('立即重启并更新').count(), 0);
    await button('关闭').click();
    for (let index = 0; index < 5; index++) {
      await button('生图').click();
      await page.locator('.image-studio').waitFor({ state: 'visible' });
      assert.equal(await page.locator('.titlebar .brand b').innerText(), '闪帧Ai画师');
      assert.equal(await page.locator('.drawing-model-slot').count(), 1);
      assert.equal(await page.locator('.drawing-model-slot').evaluate(slot => slot.hidden), true);
      assert.ok(await page.locator('.model-menu').count() <= 1);
      await button('绘制').click();
      await page.locator('.titlebar .brand b').filter({ hasText: '闪帧Ai画师' }).waitFor();
      assert.equal(await page.locator('.drawing-model-slot').evaluate(slot => slot.hidden), false);
      assert.ok(await page.locator('.model-menu').count() <= 1);
      const modelTrigger = page.locator('.drawing-model-slot .model-trigger');
      if (await modelTrigger.isVisible()) {
        await modelTrigger.click();
        const ids = await page.locator('.model-list [data-model]').evaluateAll(rows => rows.map(row => row.dataset.model));
        assert.equal(new Set(ids).size, ids.length);
        await page.keyboard.press('Escape');
      }
    }
    await button('连接设置').click();
    await page.getByRole('dialog').waitFor();
    assert.equal(await button('开始绘制').count(), 0);
    assert.equal(await button('返回生图').count(), 0);
    await button('关闭').click();
    await electron.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(980, 680));
    const activeProject = page.locator('.project[aria-current="true"]');
    assert.match(await activeProject.innerText(), /只有参考图\s+人物/);
    for (const theme of ['light', 'dark']) {
      await page.locator('html[data-theme="' + theme + '"]').waitFor();
      const compact = await activeProject.evaluate(row => {
        const icon = row.querySelector('.project-icon');
        const name = row.querySelector('.project-name');
        const action = row.nextElementSibling;
        return icon.tagName === 'IMG'
          && icon.complete
          && icon.naturalWidth >= 128
          && icon.getBoundingClientRect().width >= 30
          && icon.getBoundingClientRect().right < name.getBoundingClientRect().left
          && name.getBoundingClientRect().right <= action.getBoundingClientRect().left;
      });
      assert.equal(compact, true);
      if (theme === 'light') {
        await button('外观与主题').click();
        assert.equal(await page.getByRole('radiogroup', { name: '主题配色' }).getByRole('radio').count(), 6);
        assert.equal(await page.getByRole('radiogroup', { name: '画笔款式' }).getByRole('radio').count(), 4);
        await page.getByRole('radio', { name: '莓红' }).click();
        assert.equal(await page.locator('html').getAttribute('data-palette'), 'berry');
        await page.getByRole('radio', { name: '海盐' }).click();
        await page.getByRole('button', { name: '深色', exact: true }).click();
      }
    }
    assert.equal(await page.locator('html').getAttribute('data-palette'), 'ocean');
    const appearanceTrigger = button('外观与主题');
    if (await appearanceTrigger.getAttribute('aria-expanded') !== 'true') await appearanceTrigger.click();
    const oceanBackground = await page.locator('html').evaluate(element => getComputedStyle(element).getPropertyValue('--app-bg').trim());
    await page.getByRole('radio', { name: '暖陶' }).click();
    const clayBackground = await page.locator('html').evaluate(element => getComputedStyle(element).getPropertyValue('--app-bg').trim());
    assert.notEqual(clayBackground, oceanBackground);
    await page.getByRole('radio', { name: '海盐' }).click();
    await page.getByRole('button', { name: '浅色', exact: true }).click();
    await page.locator('html[data-theme="light"]').waitFor();
    const lastAction = page.locator('.project-more').last();
    await lastAction.scrollIntoViewIfNeeded();
    const listHeight = () => page.locator('.project-list').evaluate(list => list.scrollHeight);
    const previousListHeight = await listHeight();
    await lastAction.click();
    const popup = page.locator('.project-actions-popup');
    await popup.waitFor();
    const bounds = await popup.boundingBox();
    const anchor = await lastAction.boundingBox();
    assert.ok(bounds.x > anchor.x + anchor.width && bounds.y + bounds.height < await page.evaluate(() => innerHeight));
    assert.equal(await listHeight(), previousListHeight);
    await page.keyboard.press('Escape');
    await popup.waitFor({ state: 'hidden' });
    const rename = button('重命名 ' + empty.name);
    await button('项目操作 ' + empty.name).click();
    assert.ok(await page.locator('.project-actions-popup').evaluate(menu => {
      const rect = menu.getBoundingClientRect();
      return rect.left >= document.querySelector('.project-more[aria-expanded=true]').getBoundingClientRect().right && rect.bottom < innerHeight;
    }));
    await button('新建项目').click();
    assert.equal(await button(autoRecognition ? '自动识别' : '人物').getAttribute('aria-pressed'), 'true');
    if (process.env.INKFRAME_CAROUSEL_PREVIEW) await page.locator('.new-project-modal').screenshot({ path: process.env.INKFRAME_CAROUSEL_PREVIEW, animations: 'disabled' });
    await button('上一个类型').click();
    assert.equal(await button(autoRecognition ? '人物' : '道具').getAttribute('aria-pressed'), 'true');
    await button('下一个类型').click();
    await page.keyboard.press('ArrowRight');
    assert.equal(await button('头像/部件').getAttribute('aria-pressed'), 'true');
    await button('关闭切换音效').click();
    await button('道具').click();
    await button('关闭').click();
    await page.reload();
    await button('新建项目').click();
    assert.equal(await button('道具').getAttribute('aria-pressed'), 'true');
    await button('开启切换音效').waitFor();
    await button('关闭').click();
    await button('项目操作 ' + empty.name).click();
    await rename.click();
    await page.getByRole('textbox', { name: '项目名称' }).fill('长项目名称'.repeat(12));
    assert.ok(await page.locator('.project-list').evaluate(list => {
      const row = list.querySelector('.project-rename');
      return list.scrollWidth <= list.clientWidth && row.scrollWidth <= row.clientWidth &&
        row.lastElementChild.getBoundingClientRect().right <= list.getBoundingClientRect().right;
    }));
    await page.getByRole('textbox', { name: '项目名称' }).press('Escape');
    await activeProject.waitFor();
    await electron.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1440, 900));
    await page.getByRole('region', { name: '绘制进度' }).getByText('准备就绪').waitFor();
    assert.equal(await button('回收站').count(), 0);
    assert.equal(await page.locator('.finished-versions').count(), 0);
    await button('素材库').click();
    await card('场景 22').scrollIntoViewIfNeeded();
    await card('场景 22').locator('img').evaluate(img => img.decode());
    assert.equal(await page.locator('.asset-open').count(), total + 1);
    await card('场景 0').scrollIntoViewIfNeeded();
    await card('场景 0').locator('img').evaluate(img => img.decode());
    await card(featured.name).scrollIntoViewIfNeeded();
    await card(featured.name).locator('img').evaluate(img => img.decode());
    assert.match(await card(featured.name).innerText(), /V2/);
    await card(featured.name).click();
    await page.locator('.version-tag').filter({ hasText: /^v2$/ }).waitFor();
    for (const version of featured.versions) {
      const group = page.locator('.history-group').filter({ has: page.locator('.history-heading b', { hasText: 'V' + version.number }) });
      const toggle = group.locator('.history-heading');
      if (await toggle.getAttribute('aria-expanded') === 'false') await toggle.click();
      const target = path.join(profile, 'original-' + version.number + '.svg');
      await electron.evaluate(({ dialog }, filePath) => {
        dialog.showSaveDialog = async () => ({ canceled: false, filePath });
      }, target);
      await button('另存 v' + version.number + ' 原始 SVG').click();
      await button('另存 v' + version.number + ' 原始 SVG').isEnabled();
      await page.getByText('已保存原始 SVG', { exact: true }).waitFor();
      assert.deepEqual(await fs.readFile(target), await fs.readFile(store.versionPath(featured, version)));
    }

    const tool = button('拖拽查看分层');
    const savedVersion = store.versionPath(featured, featured.versions[0]);
    const beforeDrag = await fs.readFile(savedVersion);
    // Keep the Windows desktop cursor from interrupting Playwright's held pointer.
    if (process.platform === 'win32') await electron.evaluate(({ BrowserWindow }) =>
      BrowserWindow.getAllWindows()[0].setIgnoreMouseEvents(true));
    await tool.click();
    const picker = page.locator('.layer-picker');
    await picker.evaluate(el => { if (!el.shadowRoot.querySelector('svg')) throw new Error('Missing SVG'); });
    async function point(x, y) {
      const bounds = await picker.boundingBox();
      return { x: bounds.x + bounds.width * x, y: bounds.y + bounds.height * y };
    }
    async function pick(x, y) {
      const target = await point(x, y);
      await page.mouse.click(target.x, target.y);
    }
    const masked = await point(.75, .4);
    const outside = await point(.75, -.12);
    const margin = await point(.2, -.12);
    const originalSvg = await picker.evaluate(el => el.shadowRoot.querySelector('svg').outerHTML);
    async function pixel(x, y) {
      const data = await page.screenshot({ clip: { x: Math.round(x), y: Math.round(y), width: 1, height: 1 }, scale: 'css' });
      return electron.evaluate(({ nativeImage }, png) => {
        const [b, g, r] = nativeImage.createFromBuffer(Buffer.from(png, 'base64')).toBitmap();
        return [r, g, b];
      }, data.toString('base64'));
    }
    // A pointer event can finish before the compositor presents the new SVG.
    async function expectPixel({ x, y }, expected, message) {
      let actual;
      for (let i = 0; i < 10; i++) {
        actual = await pixel(x, y);
        if (actual.every((value, channel) => value === expected[channel])) return;
      }
      assert.deepEqual(actual, expected, message);
    }
    await expectPixel(masked, [0, 128, 0]);
    const background = await pixel(outside.x, outside.y);
    const emptyMargin = await pixel(margin.x, margin.y);
    await page.mouse.move(masked.x, masked.y);
    await page.locator('.layer-pick-outline').waitFor();
    const moved = await point(.35, .4);
    await page.mouse.down();
    await page.mouse.move(moved.x, moved.y, { steps: 4 });
    const moving = page.locator('.layer-picker[data-dragging]');
    await moving.waitFor();
    assert.equal(await picker.evaluate(el => el.shadowRoot.querySelector('#top').parentNode.hasAttribute('transform')), true);
    await expectPixel(masked, [255, 165, 0]);
    await expectPixel(moved, [0, 128, 0]);
    await page.mouse.move(outside.x, outside.y, { steps: 4 });
    await expectPixel(outside, [0, 128, 0], 'Dragged layer should extend above the artwork');
    assert.deepEqual(await pixel(margin.x, margin.y), emptyMargin, 'Stationary artwork must stay clipped');
    await page.mouse.up();
    await moving.waitFor({ state: 'detached' });
    await expectPixel(outside, background);
    await expectPixel(masked, [0, 128, 0]);
    assert.equal(await picker.evaluate(el => el.shadowRoot.querySelector('svg').outerHTML), originalSvg);
    assert.equal(await tool.textContent(), '');
    assert.equal(await tool.locator('svg').count(), 1);
    await page.keyboard.down('Alt');
    await page.mouse.move(masked.x, masked.y);
    await page.mouse.down();
    const right = await point(1.12, .4);
    await page.mouse.move(right.x, right.y, { steps: 3 });
    await moving.waitFor();
    await expectPixel(right, [0, 128, 0]);
    await page.mouse.up();
    await page.keyboard.up('Alt');
    assert.equal(await picker.evaluate(el => el.shadowRoot.querySelector('svg').outerHTML), originalSvg);
    await pick(.75, .4);
    await page.locator('.layer-row.selected[data-layer-key="top"]').waitFor();
    await page.keyboard.down('Alt');
    await pick(.75, .4);
    await page.keyboard.up('Alt');
    await page.locator('.layer-row.selected[data-layer-key="top/0/0"]').waitFor();
    await pick(.04, .04);
    await page.locator('.layer-row.selected[data-layer-key="dots"]').waitFor();
    await button('对照').click();
    await button('放大').click();
    await pick(.3, .4);
    await page.locator('.layer-row.selected[data-layer-key="base"]').waitFor();
    const referencePane = await page.locator('.canvas-pane').first().boundingBox();
    const across = { x: referencePane.x + referencePane.width - 20, y: referencePane.y + referencePane.height / 2 };
    const referencePixel = await pixel(across.x, across.y);
    const zoomed = await point(.75, .4);
    await page.mouse.move(zoomed.x, zoomed.y);
    await page.mouse.down();
    await page.mouse.move(zoomed.x - 35, zoomed.y + 20, { steps: 3 });
    await moving.waitFor();
    const delta = await moving.evaluate(el => {
      const wrapper = el.shadowRoot.querySelector('#top').parentElement;
      const point = wrapper.getScreenCTM(), original = wrapper.parentElement.getScreenCTM();
      return [Math.round(point.e - original.e), Math.round(point.f - original.f)];
    });
    assert.deepEqual(delta, [-35, 20]);
    const below = await point(.75, 1.1);
    await page.mouse.move(below.x, below.y, { steps: 3 });
    await expectPixel(below, [0, 128, 0]);
    await page.mouse.move(across.x, across.y, { steps: 3 });
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    assert.deepEqual(await pixel(across.x, across.y), referencePixel, 'Dragging must not cover the reference pane');
    await page.keyboard.press('Escape');
    await page.mouse.up();
    assert.equal(await tool.getAttribute('aria-pressed'), 'false');
    await tool.click();
    for (const panButton of ['left', 'middle']) {
      const start = await point(.5, .5);
      await page.mouse.move(start.x, start.y);
      if (panButton === 'left') await page.keyboard.down('Space');
      await page.mouse.down({ button: panButton });
      await page.mouse.move(start.x + 22, start.y, { steps: 3 });
      await page.mouse.up({ button: panButton });
      if (panButton === 'left') await page.keyboard.up('Space');
      const end = await point(.5, .5);
      assert.equal(Math.round(end.x - start.x), 22);
    }
    await page.keyboard.press('Escape');
    assert.deepEqual(await fs.readFile(savedVersion), beforeDrag);
    assert.equal((await store.get(featured.id)).versions.length, 2);
    if (process.platform === 'win32') await electron.evaluate(({ BrowserWindow }) =>
      BrowserWindow.getAllWindows()[0].setIgnoreMouseEvents(false));
    console.log('Verified SVG drag beyond artwork, pane clipping, transparency, layer order, pick-through, Alt, zoom, panning and exact restoration.');

    if (sourcePath) {
      await button('素材库').click();
      await card(animateProject.name).click();
    }
    const exportDialog = page.getByRole('dialog', { name: '导出作品' });
    const fixedSize = exportDialog.getByRole('switch', { name: '固定画布尺寸' });
    const save = exportDialog.locator('button[type=submit]');
    const standardPath = path.join(profile, 'standard.svg');
    await electron.evaluate(({ dialog }, output) => {
      let attempts = 0;
      dialog.showSaveDialog = async (_window, options) => {
        if (options.filters[0].name !== 'SVG') throw new Error('Incorrect standard SVG save dialog');
        attempts++;
        if (attempts === 1) return { canceled: true };
        if (attempts === 2) throw new Error('测试保存失败');
        return { canceled: false, filePath: output };
      };
    }, standardPath);
    await button('导出作品').click();
    assert.equal(await exportDialog.getByRole('radio', { name: '分组 FLA' }).isChecked(), true);
    await exportDialog.getByRole('radio', { name: 'SVG 1.1' }).check();
    assert.equal(await fixedSize.isChecked(), false);
    await save.click();
    await save.waitFor();
    assert.equal(await exportDialog.isVisible(), true);
    await save.click();
    await exportDialog.getByRole('alert').getByText('测试保存失败').waitFor();
    assert.equal(await exportDialog.getByRole('radio', { name: 'SVG 1.1' }).isChecked(), true);
    await save.click();
    await page.getByText('SVG 已导出', { exact: true }).waitFor();
    const standard = readSvg(await fs.readFile(standardPath, 'utf8'));
    assert.equal(standard.root.getAttribute('version'), '1.1');
    assert.equal(standard.root.hasAttribute('width'), false);
    assert.equal(standard.root.hasAttribute('height'), false);
    assert.equal(standard.root.getElementsByTagName('use')[0].hasAttribute('href'), false);
    assert.match(standard.root.getElementsByTagName('use')[0].getAttribute('xlink:href'), /^#/);

    const target = process.env.INKFRAME_TEST_ANIMATE_OUTPUT || path.join(profile, 'compatible.svg');
    await electron.evaluate(({ dialog }, output) => {
      dialog.showSaveDialog = async (_window, options) => {
        assert(options.defaultPath.endsWith('-animate.svg'));
        assert(options.filters[0].name === 'Animate 兼容 SVG');
        return { canceled: false, filePath: output };
      };
      function assert(value) { if (!value) throw new Error('Incorrect Animate save dialog'); }
    }, target);
    await button('导出作品').click();
    await exportDialog.getByRole('radio', { name: 'Animate SVG' }).check();
    assert.equal(await fixedSize.count(), 0);
    await exportDialog.getByText(sourcePath ? '1040 × 2080 px' : '100 × 100 px').waitFor();
    await exportDialog.getByText(/建议在 Animate 中核对叠色与边界/).waitFor();
    await save.click();
    await page.getByText('Animate 兼容 SVG 已导出', { exact: true }).waitFor();
    const compatible = await fs.readFile(target, 'utf8');
    const before = readSvg(original);
    const after = readSvg(compatible);
    assert.ok(before.root.getElementsByTagName('use').length > 0);
    assert.equal(after.root.getElementsByTagName('use').length, 0);
    assert.equal(after.root.getAttribute('version'), '1.1');
    assert.equal(after.root.getAttribute('width'), before.root.getAttribute('width'));
    assert.equal(after.root.getAttribute('height'), before.root.getAttribute('height'));
    assert.ok(Array.from(after.root.getElementsByTagName('path')).every(node =>
      (node.getAttribute('d').replace(/e[+-]?\d+/ig, '').match(/[a-z]/ig) ?? []).every(command => 'MLCZ'.includes(command))));
    assert.deepEqual(after.layers, before.layers);
    const rendering = await page.evaluate(async ({ original, compatible }) => {
      async function pixels(svg) {
        const img = new Image();
        img.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg);
        await img.decode();
        const canvas = new OffscreenCanvas(img.naturalWidth, img.naturalHeight);
        const ctx = canvas.getContext('2d');
        ctx.drawImage(img, 0, 0);
        return { width: canvas.width, height: canvas.height, rgba: ctx.getImageData(0, 0, canvas.width, canvas.height).data };
      }
      const [a, b] = await Promise.all([pixels(original), pixels(compatible)]);
      let differences = 0, visible = 0, alphaDifference = 0, colorDifference = 0;
      for (let i = 0; i < a.rgba.length; i += 4) {
        const [alphaA, alphaB] = [a.rgba[i + 3], b.rgba[i + 3]];
        if (!alphaA && !alphaB) continue;
        visible++;
        alphaDifference += Math.abs(alphaA - alphaB);
        for (let channel = i; channel < i + 3; channel++) {
          colorDifference += Math.abs(a.rgba[channel] * alphaA - b.rgba[channel] * alphaB) / 255;
        }
        if ([0, 1, 2, 3].some(channel => a.rgba[i + channel] !== b.rgba[i + channel])) differences++;
      }
      return { before: [a.width, a.height], after: [b.width, b.height], differences, visible, alphaDifference, colorDifference };
    }, { original, compatible });
    assert.deepEqual(rendering.before, rendering.after);
    assert.ok(rendering.visible > 0);
    assert.ok(rendering.alphaDifference / rendering.visible < 1, JSON.stringify(rendering));
    assert.ok(rendering.colorDifference / rendering.visible / 3 < 1, JSON.stringify(rendering));
    console.log('Verified Animate SVG export against the original in Chromium:', rendering);

    await electron.evaluate(({ dialog }) => {
      globalThis.trashDialogs = [];
      dialog.showMessageBox = async (_, options) => {
        globalThis.trashDialogs.push(options.title ?? options.message);
        return { response: 0 };
      };
    });
    await electron.evaluate(({ app }, id) => {
      const fs = process.getBuiltinModule('node:fs/promises');
      const path = process.getBuiltinModule('node:path');
      const source = path.join(app.getPath('userData'), 'projects', id);
      const rename = fs.rename;
      let attempts = 0;
      fs.rename = async (from, to) => {
        if (from === source && path.basename(path.dirname(to)) === '.inkframe-trash') {
          attempts++;
          if (attempts === 6) fs.rename = rename;
          else throw Object.assign(new Error('Simulated file lock'), { code: 'EPERM' });
        }
        return rename(from, to);
      };
    }, featured.id);
    await button('项目操作 ' + featured.name).click();
    await button('移除项目 ' + featured.name).click();
    await page.getByRole('status').getByText(/项目移入回收站失败.*确认项目文件夹可写后重试/).waitFor();
    assert.equal((await store.get(featured.id)).versions.length, 2);
    await button('项目操作 ' + featured.name).click();
    await button('移除项目 ' + featured.name).click();
    await button('项目操作 ' + featured.name).waitFor({ state: 'detached' });
    assert.deepEqual(await electron.evaluate(() => globalThis.trashDialogs), []);
    await openTrash();
    await trash.getByText(featured.name).waitFor();
    await trash.locator('.asset-cover img').evaluate(img => img.decode());
    await trash.getByText(/2 个版本 · 删除于/).waitFor();
    const trashEntries = await store.listTrash();
    assert.equal(trashEntries[0].id, featured.id);
    await fs.mkdir(store.directory(featured.id));
    await button('还原 ' + featured.name).click();
    await trash.locator('.trash-entry').filter({ hasText: featured.name }).getByRole('alert').getByText(/同 ID/).waitFor();
    await fs.rmdir(store.directory(featured.id));
    await button('还原 ' + featured.name).click();
    await trash.getByText('回收站为空').waitFor();
    await page.locator('.asset-library aside button').filter({ hasText: '全部素材' }).click();
    await card(featured.name).waitFor();
    await button('绘制').click();
    assert.equal((await store.get(featured.id)).versions.length, 2);
    assert.equal((await store.get(featured.id)).created, featured.created);

    await page.locator('.project').filter({ hasText: empty.name }).click();
    const png = await fs.readFile(reference, 'base64');
    await electron.evaluate(async ({ clipboard, ClipboardItem }, image) => {
      const readable = await Promise.all((await clipboard.read()).map(async item => {
        const values = await Promise.all(item.types.map(async type => {
          try { return [type, await item.getType(type)]; } catch { return null; }
        }));
        return values.filter(Boolean);
      }));
      globalThis.inkframeTestClipboard = readable.filter(values => values.length)
        .map(values => new ClipboardItem(Object.fromEntries(values)));
      await clipboard.write([new ClipboardItem({ 'image/png': new Blob([Buffer.from(image, 'base64')], { type: 'image/png' }) })]);
    }, png);
    await button('导入').click();
    await button('粘贴图片').click();
    async function checkPastedReference(name) {
      await page.waitForFunction(async ({ id, name }) => {
        const projects = await window.workbench.projects();
        return projects.find(project => project.id === id)?.reference?.name === name;
      }, { id: empty.id, name });
      await page.locator('.artboard img[alt="参考图"]').evaluate(img => img.decode());
    }
    await checkPastedReference('粘贴图片.png');
    const first = (await store.get(empty.id)).reference.file;
    await page.locator('.artboard').click();
    await page.keyboard.press(process.platform === 'darwin' ? 'Meta+v' : 'Control+v');
    await page.waitForFunction(async ({ id, first }) => {
      const projects = await window.workbench.projects();
      return projects.find(project => project.id === id)?.reference?.file !== first;
    }, { id: empty.id, first });

    await electron.evaluate(async ({ clipboard, ClipboardItem }, fileUrl) => {
      await clipboard.write([new ClipboardItem({ 'text/uri-list': fileUrl })]);
    }, pathToFileURL(reference).href);
    await button('导入').click();
    await button('粘贴图片').click();
    await checkPastedReference('orange-reference.png');
    await activeProject.locator('.project-icon.artwork').evaluate(img => img.decode());

    await button('项目操作 ' + empty.name).click();
    await button('移除项目 ' + empty.name).click();
    await button('项目操作 ' + empty.name).waitFor({ state: 'detached' });
    await openTrash();
    await trash.locator('.asset-cover img').evaluate(img => img.decode());
    await button('永久删除 ' + empty.name).click();
    await trash.getByText('回收站为空').waitFor();
    assert.deepEqual(await electron.evaluate(() => globalThis.trashDialogs), ['替换项目参考图？', '替换项目参考图？', '永久删除项目']);
    assert.equal((await store.listTrash()).length, 0);
    assert.equal(await button('清空回收站').count(), 0);
    await button('绘制').click();
    for (const name of ['待清空甲', '待清空乙']) {
      const item = await store.create('prop', name);
      await store.moveToTrash(item.id);
    }
    await electron.evaluate(({ dialog }) => {
      const fs = process.getBuiltinModule('node:fs/promises');
      const remove = fs.rm;
      let attempts = 0;
      dialog.showMessageBox = async (_, options) => {
        if (options.title !== '清空回收站' || options.defaultId !== 1 || options.cancelId !== 1 ||
          !options.message.includes((attempts < 2 ? 2 : 1) + ' 个项目')) throw new Error('Incorrect confirmation');
        if (++attempts === 2) fs.rm = async (file, ...args) => {
          if (file.includes('.inkframe-trash')) {
            fs.rm = remove;
            throw Object.assign(new Error('File lock'), { code: 'EPERM' });
          }
          return remove(file, ...args);
        };
        return { response: attempts === 1 ? 1 : 0 };
      };
    });
    await openTrash();
    const clear = button('清空回收站');
    await clear.click();
    await trash.locator('.trash-clear:enabled').waitFor();
    assert.equal((await store.listTrash()).length, 2);
    await clear.click();
    await trash.getByRole('alert').getByText(/永久删除未完成/).waitFor();
    assert.equal((await store.listTrash()).length, 1);
    await clear.click();
    await trash.getByText('回收站为空').waitFor();
    assert.equal((await store.listTrash()).length, 0);
    assert.equal((await store.get(featured.id)).versions.length, 2);
    console.log('Verified bulk trash cancellation, one locked entry, retry and empty state.');
    assert.deepEqual(errors, []);
    const secret = await electron.evaluate(async ({ safeStorage }) => (await safeStorage.encryptStringAsync('wallet-test')).toString('base64'));
    await electron.close();
    await new Promise(resolve => relay.listen(0, '127.0.0.1', resolve));
    const baseUrl = 'http://127.0.0.1:' + relay.address().port + '/';
    await fs.writeFile(path.join(profile, 'settings.json'), JSON.stringify({ provider: 'custom',
      providers: { custom: { kind: 'custom', baseUrl, model: 'test', secret } } }));
    electron = await _electron.launch({ args: [root, '--user-data-dir=' + profile] });
    const reopened = await electron.firstWindow();
    await reopened.getByRole('region', { name: '绘制进度' }).waitFor();
    assert.equal(await reopened.locator('html').getAttribute('data-palette'), 'ocean');
    assert.equal(await reopened.locator('.finished-versions').count(), 0);
    await electron.evaluate(({ app, shell }) => {
      app.__testExternalUrls = [];
      shell.openExternal = async url => { app.__testExternalUrls.push(url); };
    });
    const wallet = reopened.locator('.provider-balance');
    const refresh = wallet.getByRole('button', { name: '刷新余额' });
    await wallet.getByText('10,016,610.03').waitFor();
    if (process.env.INKFRAME_BALANCE_SCREENSHOT) await wallet.screenshot({ path: process.env.INKFRAME_BALANCE_SCREENSHOT });
    await refresh.click();
    await wallet.locator('.connection-spinner').waitFor();
    assert.ok(await refresh.isDisabled());
    await refresh.evaluate(button => button.click());
    assert.equal(await wallet.innerText(), '10,016,610.03');
    const response = await pendingBalance.promise;
    assert.equal(queries, 2);
    response.end(JSON.stringify({ remaining: 980 }));
    await wallet.getByText('980.00').waitFor();
    await refresh.click();
    await wallet.getByTitle('余额查询失败，点击重试').waitFor();
    await refresh.click();
    await wallet.getByText('42.00').waitFor();
    await wallet.locator('.provider-balance-value').click();
    assert.deepEqual(await electron.evaluate(({ app }) => app.__testExternalUrls), [baseUrl]);
    assert.equal(queries, 4);
    console.log('Verified wallet refresh, duplicate click guard, error recovery and relay link.');
    const generating = reopened.evaluate(() => window.workbench['image-generate']({ chatId: 'update', prompt: 'test' }));
    await Promise.race([pendingImage.promise, generating.then(result => assert.fail(JSON.stringify(result)))]);
    const install = () => reopened.evaluate(() => window.workbench['update-install']({}));
    await assert.rejects(install, /正在生图/);
    await reopened.evaluate(() => window.workbench['image-stop']());
    assert.equal((await generating).status, 'stopped');
    await assert.rejects(install, /更新包尚未下载完成/);
    console.log('Verified update install is blocked during generation and unlocked after stopping.');
    console.log('Verified progress after restart, library covers, SVG picking, inline trash, file-lock recovery and image paste.');
  } catch (error) {
    const page = electron?.windows()[0];
    if (page && process.env.INKFRAME_TEST_SCREENSHOT) {
      await page.screenshot({ path: process.env.INKFRAME_TEST_SCREENSHOT }).catch(() => {});
      console.log(await page.locator('.trash-shelf').allTextContents());
    }
    throw error;
  } finally {
    if (relay.listening) { relay.close(); relay.closeAllConnections(); }
    await electron?.evaluate(async ({ clipboard }) => {
      const saved = globalThis.inkframeTestClipboard;
      if (saved?.length) await clipboard.write(saved);
      else if (saved) clipboard.clear();
    }).catch(() => {});
    await electron?.close();
    await fs.rm(profile, { recursive: true, force: true });
  }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
