const { _electron } = require('playwright');
const { strict: assert } = require('node:assert');
const { mkdtemp, mkdir, realpath, rm, readFile, readdir } = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { readSvg, checkSkinBase } = require('../desktop/svg.cjs');

async function check() {
  const profile = await mkdtemp(path.join(os.tmpdir(), 'inkframe-ui-'));
  const packaged = process.env.INKFRAME_TEST_EXE;
  const { INKFRAME_TEST_RELAY_KEY: relayKey, ...env } = process.env;
  env.INKFRAME_TEST_DIRECT_RELAY = '0';
  const launch = () => _electron.launch({
    executablePath: packaged || undefined,
    args: [...(packaged ? [] : ['.']), '--user-data-dir=' + profile],
    env,
    timeout: 25000,
  });
  let electron = await launch();
  try {
    let page = await electron.firstWindow();
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    const app = page.getByRole('heading', { name: '橘子微笑' });
    await app.waitFor();
    await page.getByText('8 个对象图层').waitFor();
    await page.locator('.paper img').evaluate(image => image.decode());
    assert.equal(await page.title(), '闪帧Ai画师');
    await page.locator('.brand-mark').evaluate(async image => {
      await image.decode();
      const canvas = document.createElement('canvas');
      const context = canvas.getContext('2d');
      context.drawImage(image, 0, 0);
      if (context.getImageData(0, 0, 1, 1).data[3] !== 0) throw new Error('Logo background is opaque');
    });
    const iconPath = path.join(packaged ? path.join(path.dirname(packaged), 'resources', 'workbench') : path.resolve(__dirname, '..', 'resources'), 'branding', 'icon.ico');
    const icon = await electron.evaluate(async ({ app }, filename) => {
      const image = await app.getFileIcon(filename);
      return !image.isEmpty();
    }, iconPath);
    assert.equal(icon, true);

    const expandFruit = page.getByRole('button', { name: '展开 橘子轮廓' });
    await expandFruit.waitFor();
    assert.equal(await page.getByText('分组 1', { exact: true }).count(), 0);
    await expandFruit.click();
    assert.equal(await page.getByText('圆形 6', { exact: true }).count(), 0);
    await page.getByRole('button', { name: '展开 分组 1' }).click();
    await page.getByRole('button', { name: '隐藏 圆形 6' }).click();
    const preview = page.locator('.paper img');
    assert.match(decodeURIComponent(await preview.getAttribute('src')), /<circle cx="381"[^>]+display="none"/);
    assert.doesNotMatch(decodeURIComponent(await preview.getAttribute('src')), /<g id="fruit"[^>]+display="none"/);
    await page.getByRole('button', { name: '橘子轮廓', exact: true }).click();
    await page.getByRole('button', { name: '独显图层' }).click();
    assert.match(decodeURIComponent(await preview.getAttribute('src')), /<circle cx="381"[^>]+display="none"/);
    await page.getByRole('button', { name: '退出独显' }).click();
    await page.getByRole('button', { name: '清除选中' }).click();
    await page.getByRole('button', { name: '显示 圆形 6' }).click();
    assert.doesNotMatch(decodeURIComponent(await preview.getAttribute('src')), /<circle cx="381"[^>]+display="none"/);
    await page.getByRole('button', { name: '折叠 橘子轮廓' }).click();
    assert.equal(await page.getByText('分组 1', { exact: true }).count(), 0);

    const appearance = () => page.getByRole('button', { name: '外观与主题', exact: true });
    await appearance().click();
    const darkMode = page.getByRole('button', { name: '深色', exact: true });
    const lightMode = page.getByRole('button', { name: '浅色', exact: true });
    const art = await preview.getAttribute('src');
    await darkMode.click();
    await page.locator('html[data-theme="dark"]').waitFor();
    assert.equal(await preview.getAttribute('src'), art);
    await lightMode.click();
    await page.locator('html[data-theme="light"]').waitFor();
    await darkMode.click();
    await page.locator('html[data-theme="dark"]').waitFor();
    if (process.env.INKFRAME_DARK_SCREENSHOT) {
      await expandFruit.click();
      await page.getByRole('button', { name: '折叠 分组 1' }).waitFor();
      await page.screenshot({ path: process.env.INKFRAME_DARK_SCREENSHOT });
    }
    await page.keyboard.press('Escape');
    const selectStorage = page.locator('.first-storage');
    const projectStorage = path.join(await realpath(profile), '新项目目录');
    await mkdir(projectStorage);
    await page.getByRole('button', { name: '新建项目', exact: true }).click();
    await selectStorage.waitFor();
    await electron.evaluate(({ dialog }, directory) => {
      globalThis.previousOpen = dialog.showOpenDialog;
      globalThis.previousMessage = dialog.showMessageBox;
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [directory] });
      dialog.showMessageBox = async (_, options) => {
        if (options.title !== '更改项目存储位置' || options.buttons[0] !== '复制项目并切换') throw new Error('Missing copy option');
        return { response: 0 };
      };
    }, projectStorage);
    await selectStorage.click();
    await selectStorage.getByText(projectStorage, { exact: true }).waitFor();
    await page.getByRole('dialog').getByRole('button', { name: '关闭', exact: true }).click();
    assert.equal(await page.evaluate(() => window.workbench['project-folder']()), projectStorage);
    assert.ok((await readdir(projectStorage)).length);
    await electron.evaluate(({ dialog }) => {
      dialog.showOpenDialog = globalThis.previousOpen;
      dialog.showMessageBox = globalThis.previousMessage;
    });
    console.log('Desktop verified first-project storage selection and copy.');
    await electron.close();
    electron = await launch();
    page = await electron.firstWindow();
    await page.waitForFunction(() => !!window.workbench);
    assert.equal(await page.evaluate(() => window.workbench['project-folder']()), projectStorage);
    page.on('pageerror', error => errors.push(error.message));
    await page.locator('html[data-theme="dark"]').waitFor();
    await appearance().click();
    await page.getByRole('button', { name: '浅色', exact: true }).click();
    await appearance().click();
    await page.locator('html[data-theme="light"]').waitFor();
    await page.getByText('8 个对象图层').waitFor();
    console.log('Desktop verified branding, collapsed nested layers, child visibility and dark theme persistence');

    await page.getByRole('button', { name: '放大', exact: true }).click();
    await page.getByText('125%').waitFor();
    const zoomIn = page.getByRole('button', { name: '放大', exact: true });
    for (let i = 0; i < 16; i++) await zoomIn.click();
    await page.getByText('500%', { exact: true }).waitFor();
    await page.locator('.artboard').hover();
    await page.mouse.wheel(0, -120);
    await page.getByText('500%', { exact: true }).waitFor();
    await page.getByRole('button', { name: '重置画布' }).click();
    await page.locator('.artboard').hover({ position: { x: 100, y: 120 } });
    await page.mouse.wheel(0, -120);
    await page.waitForFunction(() => Number(document.querySelector('.zoom span').textContent.replace('%', '')) > 100);
    await page.mouse.wheel(0, 120);
    await page.locator('.zoom').getByText('100%', { exact: true }).waitFor();
    await page.getByRole('region', { name: '绘制进度' }).getByText('100%', { exact: true }).waitFor();
    for (const mode of ['对照', '参考图', '成品']) {
      await page.getByLabel('画布视图').getByRole('button', { name: mode, exact: true }).click();
      assert.equal(await page.locator('.paper img').count(), mode === '对照' ? 2 : 1);
      const artboard = page.locator('.artboard');
      const paper = page.locator('.paper').first();
      const boardBounds = await artboard.boundingBox();
      const initialTransform = await paper.evaluate(element => element.style.transform);
      for (let repeat = 0; repeat < 2; repeat++) {
        const bounds = await paper.boundingBox();
        const x = bounds.x + bounds.width / 2;
        const y = bounds.y + bounds.height / 2;
        await page.mouse.move(x, y);
        await page.mouse.down();
        await page.mouse.move(x + 22, y + 19, { steps: 4 });
        await page.locator('.artboard.panning').waitFor();
        await page.mouse.up();
        await page.locator('.artboard.panning').waitFor({ state: 'detached' });
      }
      const moved = await paper.evaluate(element => element.style.transform);
      assert.notEqual(moved, initialTransform);
      const bounds = await paper.boundingBox();
      await page.mouse.move(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2);
      await page.mouse.down();
      await page.mouse.move(boardBounds.x - 14, boardBounds.y + 5, { steps: 5 });
      await page.mouse.up();
      await page.locator('.artboard.panning').waitFor({ state: 'detached' });
      assert.equal(await page.evaluate(() => window.getSelection().toString()), '');
      await page.getByRole('button', { name: '重置画布' }).click();
    }
    const exportPath = path.join(profile, 'mouth.svg');
    await electron.evaluate(({ dialog }, output) => { dialog.showSaveDialog = async () => ({ canceled: false, filePath: output }); }, exportPath);
    await page.getByRole('button', { name: '嘴型', exact: true }).click();
    await page.getByRole('button', { name: '独显图层' }).click();
    const svg = await page.locator('.paper img').getAttribute('src');
    assert.match(decodeURIComponent(svg), /id="paper"[^>]+display="none"/);
    await page.getByRole('button', { name: '导出图层' }).click();
    await page.getByRole('dialog', { name: '导出图层' }).getByRole('radio', { name: 'SVG 1.1' }).check();
    await page.getByRole('dialog', { name: '导出图层' }).getByRole('button', { name: '导出 SVG 1.1', exact: true }).click();
    await page.getByText('SVG 已导出').waitFor();
    assert.deepEqual(readSvg(await readFile(exportPath, 'utf8')).layers.map(layer => layer.id), ['mouth']);
    await page.getByRole('button', { name: '退出独显' }).click();
    await page.getByRole('button', { name: '清除选中' }).click();
    assert.equal(await page.getByRole('combobox', { name: '静态导出格式' }).count(), 0);
    assert.equal(await page.locator('option[value="fla"]').count(), 0);
    await assert.rejects(page.evaluate(() => window.workbench.export({ format: 'invalid-format' })), /导出格式无效/);
    const fullSvg = path.join(profile, 'full');
    await electron.evaluate(({ dialog }, target) => {
      dialog.showSaveDialog = async (_window, { defaultPath, filters }) => {
        if (!defaultPath.endsWith('.svg') || filters.length !== 1 || filters[0].extensions.join() !== 'svg') {
          throw new Error('Incorrect SVG file filter or extension');
        }
        return { canceled: false, filePath: target };
      };
    }, fullSvg);
    await page.getByRole('button', { name: '导出作品', exact: true }).click();
    await page.getByRole('dialog', { name: '导出作品' }).getByRole('radio', { name: 'SVG 1.1' }).check();
    await page.getByRole('dialog', { name: '导出作品' }).getByRole('button', { name: '导出 SVG 1.1', exact: true }).click();
    await page.getByText('SVG 已导出').waitFor();
    assert.equal(readSvg(await readFile(fullSvg + '.svg', 'utf8')).layers.length, 8);
    await electron.evaluate(({ dialog }, target) => {
      dialog.showSaveDialog = async () => ({ canceled: false, filePath: target });
    }, exportPath);
    await page.getByRole('button', { name: '隐藏 腮红' }).click();
    await page.getByRole('button', { name: '显示 腮红' }).click();
    const modelTrigger = () => page.getByRole('button', { name: /^(?:Codex |中转站)模型与推理$/ });
    const modelMenu = () => page.getByRole('menu', { name: /^选择(?: Codex |中转站)模型$/ });
    const modelOption = id => modelMenu().locator('[data-model=' + JSON.stringify(id) + ']');
    async function chooseHigh(id) {
      await modelTrigger().click();
      await modelOption(id).click({ timeout: 35000 });
      await page.getByRole('menuitemradio', { name: '高', exact: true }).click();
    }
    const status = await page.evaluate(() => window.workbench.status());
    const catalog = status.authenticated ? await page.evaluate(() => window.workbench.models()) : { models: [] };
    if (status.authenticated) assert(catalog.models.length > 0);
    await page.getByRole('button', { name: '连接设置' }).click();
    if (status.state === 'detected') await page.getByRole('heading', { name: '已检测到 Codex 配置' }).waitFor();
    assert.equal(status.provider.relayEnabled, true);
    assert.equal(status.provider.kind, 'local');
    if (packaged) {
      assert.equal(status.cli?.bundled, true, status.error);
      assert.equal(status.cli.version, require('../desktop/codex.cjs').cliVersion);
      assert.match(status.cli.file, /workbench[\\/]codex-cli[\\/]bin[\\/]codex(?:\.exe)?$/);
    }
    await page.getByRole('button', { name: /配置中转站|更换配置/ }).click();
    await page.getByRole('button', { name: /HZZY 中转站/ }).waitFor();
    await page.getByRole('button', { name: '自定义中转站' }).waitFor();
    await page.getByRole('button', { name: '取消', exact: true }).click();
    await page.getByRole('button', { name: '图片生成', exact: true }).click();
    await page.getByText('独立生图渠道', { exact: true }).waitFor();
    await page.getByRole('heading', { name: '使用绘制中转站' }).waitFor();
    await page.getByRole('button', { name: '模型', exact: true }).click();
    if (catalog.models.length) assert.equal(await page.locator('.model-row').count(), catalog.models.length);
    await page.getByRole('button', { name: '关闭', exact: true }).click();
    const verifyModel = process.env.INKFRAME_TEST_VERIFY_MODEL ?? process.env.INKFRAME_TEST_MODEL ?? process.env.INKFRAME_TEST_INITIAL;
    if (verifyModel && !relayKey) {
      const result = await page.evaluate(model => window.workbench.verify(model), verifyModel);
      assert.equal(result.state, 'ready', result.error);
      await page.reload();
      await page.getByRole('heading', { name: '橘子微笑' }).waitFor();
      assert.equal(await modelTrigger().locator('.model-glyph img').evaluate(async image => {
        await image.decode();
        return image.naturalWidth;
      }), 256);
      await page.locator('.model-trigger[title="6.3 Astra · 高"]').waitFor({ timeout: 35000 });
      await modelTrigger().click();
      const values = await modelMenu().locator('[data-model]').evaluateAll(options => options.map(option => option.dataset.model));
      assert.deepEqual(values, ['gpt-6.3-astra', 'gpt-6.2-astra']);
      assert.equal(new Set(values).size, values.length);
      await modelOption(values[1]).hover();
      const hoverMenu = page.getByRole('menu', { name: '6.2 Astra 推理程度' });
      await hoverMenu.waitFor();
      assert.equal(await hoverMenu.locator('.model-glyph img').evaluate(async image => {
        await image.decode();
        return image.naturalWidth;
      }), 256);
      assert.deepEqual(await hoverMenu.getByRole('menuitemradio').allTextContents(), ['低', '中', '高', '极高']);
      const hoverBounds = await hoverMenu.evaluate(element => {
        const bounds = element.getBoundingClientRect();
        return { left: bounds.left, right: bounds.right, top: bounds.top, bottom: bounds.bottom };
      });
      assert.ok(hoverBounds.left >= 0 && hoverBounds.right <= await page.evaluate(() => innerWidth));
      assert.ok(hoverBounds.top >= 54 && hoverBounds.bottom <= await page.evaluate(() => innerHeight));
      assert.equal(await modelTrigger().getAttribute('title'), '6.3 Astra · 高');
      await page.mouse.move(5, 140);
      await hoverMenu.waitFor({ state: 'detached' });
      await modelTrigger().click();
      await modelOption(values[1]).press('ArrowRight');
      assert.deepEqual(await page.getByRole('menuitemradio').allTextContents(), ['低', '中', '高', '极高']);
      assert.equal(await modelTrigger().getAttribute('title'), '6.3 Astra · 高');
      await page.keyboard.press('ArrowLeft');
      assert.equal(await modelOption(values[1]).evaluate(button => document.activeElement === button), true);
      await page.keyboard.press('ArrowRight');
      await page.keyboard.press('Escape');
      assert.equal(await modelTrigger().getAttribute('aria-expanded'), 'false');
      assert.equal(await modelTrigger().evaluate(button => document.activeElement === button), true);
      await chooseHigh(values[1]);
      assert.equal(await modelTrigger().getAttribute('title'), '6.2 Astra · 高');
      await modelTrigger().click();
      await modelMenu().getByRole('menuitem', { name: '管理显示模型…' }).click();
      await page.getByRole('textbox', { name: '搜索模型' }).fill(values[0]);
      await page.getByRole('checkbox', { name: '在工具栏显示 6.3 Astra' }).uncheck();
      await page.getByRole('button', { name: '关闭', exact: true }).click();
      await modelTrigger().click();
      assert.equal(await modelOption(values[0]).count(), 0);
      await modelMenu().getByRole('menuitem', { name: '管理显示模型…' }).click();
      await page.getByRole('button', { name: '恢复默认' }).click();
      await page.getByRole('button', { name: '关闭', exact: true }).click();
    }
    console.log('Desktop verified consecutive panning in all views, wheel zoom, layer isolation, export, connection form, and ' + catalog.models.length + ' detected CLI models');
    await electron.evaluate(({ shell }) => {
      globalThis.inkframeExternalLinks = [];
      shell.openExternal = async url => { globalThis.inkframeExternalLinks.push(url); };
    });
    await page.getByRole('button', { name: '打开 GitHub 仓库' }).click();
    assert.deepEqual(await electron.evaluate(() => globalThis.inkframeExternalLinks), ['https://github.com/huazizhanyes/inkframe']);
    await page.getByRole('button', { name: '检查更新' }).click();
    const updates = page.getByRole('dialog', { name: '软件更新' });
    await updates.getByText(/当前版本 /).waitFor();
    await updates.getByRole('button', { name: '飞书下载页' }).click();
    assert.equal((await electron.evaluate(() => globalThis.inkframeExternalLinks)).at(-1),
      require('../desktop/updates.cjs').feishuDownloadUrl);
    await updates.getByRole('button', { name: '关闭' }).click();
    await electron.evaluate(() => { globalThis.inkframeFetch = globalThis.fetch; });
    const qrFixtures = [
      path.join(path.dirname(iconPath), 'icon.png'),
      path.join(path.dirname(path.dirname(iconPath)), 'demo', 'orange-reference.png'),
    ];
    await electron.evaluate(async (_electron, files) => {
      const { readFile } = process.getBuiltinModule('node:fs/promises');
      const images = await Promise.all(files.map(file => readFile(file)));
      const qrEndpoint = 'https://wechat-qun.hzzy.xyz/community-qr.png';
      globalThis.inkframeQrRequests = [];
      globalThis.fetch = async (url, options) => {
        const requestUrl = new URL(url);
        if (requestUrl.origin + requestUrl.pathname !== qrEndpoint) return globalThis.inkframeFetch(url, options);
        globalThis.inkframeQrRequests.push(String(url));
        if (options.cache !== 'no-store') throw new Error('QR request must bypass cache');
        const request = globalThis.inkframeQrRequests.length;
        if (request === 1) return new Response(null, { status: 404 });
        if (request === 3) throw new Error('Offline');
        return new Response(images[request === 2 ? 0 : 1], { headers: { 'Content-Type': 'image/png' } });
      };
    }, qrFixtures);
    const communityButton = page.getByRole('button', { name: '许愿池' });
    const community = page.getByRole('dialog', { name: '许愿池' });
    const qrImage = community.getByRole('img', { name: '闪帧 Ai 交流群二维码' });
    await communityButton.click();
    await community.getByRole('alert').getByText('群二维码更新中').waitFor();
    await community.getByRole('button', { name: '重试' }).click();
    await qrImage.evaluate(image => image.decode());
    assert.equal(await community.getByRole('img').count(), 1);
    const originalQr = await qrImage.getAttribute('src');
    await community.getByRole('button', { name: '刷新二维码' }).click();
    await community.getByRole('alert').getByText('暂时无法加载群二维码').waitFor();
    await community.getByRole('button', { name: '重试' }).click();
    await qrImage.evaluate(image => image.decode());
    assert.notEqual(await qrImage.getAttribute('src'), originalQr);
    await page.keyboard.press('Escape');
    await community.waitFor({ state: 'detached' });
    await communityButton.click();
    await qrImage.evaluate(image => image.decode());
    await community.getByRole('button', { name: '关闭' }).click();
    const qrRequests = await electron.evaluate(() => {
      globalThis.fetch = globalThis.inkframeFetch;
      return globalThis.inkframeQrRequests;
    });
    assert.equal(new Set(qrRequests).size, 5);
    console.log('Desktop verified community QR load, retry, refresh and reopen');
    if (relayKey && status.provider.relayEnabled) {
      await page.getByRole('button', { name: '连接设置' }).click();
      await page.getByRole('button', { name: /配置中转站|更换配置/ }).click();
      await page.getByLabel('API 密钥').fill(relayKey);
      await page.getByRole('button', { name: '保存并启用' }).click();
      await page.locator('.relay-account').waitFor();
      const settings = await readFile(path.join(profile, 'settings.json'), 'utf8');
      assert.equal(JSON.parse(settings).provider, 'recommended');
      assert.equal(settings.includes(relayKey), false);
      await page.reload();
      assert.equal((await page.evaluate(() => window.workbench.status())).state, 'ready');
      await page.getByRole('button', { name: '连接设置' }).click();
      assert.match(await page.locator('.connection-card').innerText(), /HZ.*中转站/);
      await page.getByRole('button', { name: '更换配置' }).click();
      await page.getByText('sub2api.hzzy.top', { exact: true }).waitFor();
      assert.equal(await page.getByLabel('API 密钥').getAttribute('required'), null);
      await page.getByLabel('API 密钥').fill('inkframe-invalid-test-key');
      await page.getByRole('button', { name: '保存并启用' }).click();
      await page.getByRole('alert').filter({ hasText: '中转站未接受此 API 密钥' }).waitFor();
      assert.equal(await readFile(path.join(profile, 'settings.json'), 'utf8'), settings);
      await page.getByRole('button', { name: '取消', exact: true }).click();
      await page.getByRole('button', { name: '关闭', exact: true }).click();
      console.log('Desktop verified successful relay activation, failed replacement, encrypted settings and reload');
    }
    const screenshot = process.env.INKFRAME_SCREENSHOT;
    if (screenshot && !process.env.INKFRAME_TEST_MODEL) await page.screenshot({ path: screenshot });
    if (process.env.INKFRAME_TEST_MODEL) {
      await chooseHigh(process.env.INKFRAME_TEST_MODEL);
      await page.getByRole('button', { name: '嘴型', exact: true }).click();
      await page.getByRole('textbox', { name: '绘制指令' }).fill('只修改嘴型，把嘴微微画宽一点。只编辑 mouth 图层里第一条 path 的 d，保留其余所有 SVG 内容。');
      await page.getByRole('button', { name: '发送修改' }).click();
      const activity = page.getByRole('region', { name: '绘制进度' });
      await activity.waitFor();
      const timer = page.locator('.drawing-log').getByRole('timer', { name: '绘制总耗时' });
      await timer.waitFor();
      const initialTime = await timer.innerText();
      await page.waitForFunction(time => document.querySelector('[role="timer"]')?.textContent !== time, initialTime);
      await page.getByRole('button', { name: /v2 · 修改版/ }).waitFor({ timeout: 120000 }).catch(async error => {
        console.error('Live task:', await page.locator('.toast').allTextContents(), await page.locator('.run-log').allTextContents());
        throw error;
      });
      await page.getByText('8 个对象图层').waitFor();
      await activity.getByText('100%', { exact: true }).waitFor();
      const current = decodeURIComponent((await page.locator('.paper img').getAttribute('src')).split(',')[1]);
      const original = await readFile(path.join(__dirname, '..', 'resources', 'demo', 'orange.svg'), 'utf8');
      const parts = svg => Array.from(readSvg(svg).root.childNodes)
        .filter(node => node.nodeType === 1 && node.localName === 'g');
      const before = parts(original);
      const after = parts(current);
      assert.deepEqual(after.map(node => node.getAttribute('id')), before.map(node => node.getAttribute('id')));
      const geometry = nodes => nodes.map(node => node.toString().replace(/>\s+</g, '><'));
      assert.deepEqual(geometry(after.slice(0, -1)), geometry(before.slice(0, -1)));
      assert.notEqual(after.at(-1).getElementsByTagName('path')[0].getAttribute('d'), before.at(-1).getElementsByTagName('path')[0].getAttribute('d'));
      await page.getByRole('button', { name: '绘制记录', exact: true }).click();
      assert.equal(await activity.getAttribute('data-active'), 'false');
      await activity.getByText('V2', { exact: true }).waitFor();
      if (screenshot) {
        await page.getByRole('button', { name: /图层\s*8/ }).click();
        await page.getByRole('button', { name: '关闭通知' }).click({ timeout: 1000 }).catch(() => {});
        await page.screenshot({ path: screenshot });
      }
      console.log('Live Codex SVG revision saved');
    }
    if (process.env.INKFRAME_TEST_INITIAL) {
      await chooseHigh(process.env.INKFRAME_TEST_INITIAL);
      await page.getByRole('button', { name: '新建项目' }).click();
      if (process.env.INKFRAME_TEST_PROP) await page.getByRole('button', { name: '道具', exact: true }).click();
      await page.getByRole('textbox', { name: '项目名称' }).fill('初稿测试');
      await page.getByRole('button', { name: '创建项目' }).click();
      await page.getByRole('heading', { name: '初稿测试' }).waitFor();
      const reference = process.env.INKFRAME_TEST_REFERENCE || path.join(__dirname, '..', 'resources', 'demo', 'orange-reference.png');
      const cdp = await page.context().newCDPSession(page);
      const canvas = await page.locator('.artboard').boundingBox();
      const point = { x: Math.round(canvas.x + canvas.width / 2), y: Math.round(canvas.y + canvas.height / 2) };
      const data = { items: [], files: [reference], dragOperationsMask: 1 };
      await cdp.send('Input.dispatchDragEvent', { type: 'dragEnter', ...point, data });
      await cdp.send('Input.dispatchDragEvent', { type: 'dragOver', ...point, data });
      await cdp.send('Input.dispatchDragEvent', { type: 'drop', ...point, data });
      await cdp.detach();
      await page.getByRole('img', { name: '参考图' }).waitFor();
      assert.equal(await page.getByRole('textbox', { name: '绘制指令' }).count(), 0);
      await page.getByRole('button', { name: '开始绘制' }).click();
      const activity = page.getByRole('region', { name: '绘制进度' });
      await page.locator('.drawing-log').getByRole('timer', { name: '绘制总耗时' }).waitFor();
      const version = page.getByRole('button', { name: /v1 · 初稿/ });
      const draftError = page.locator('.draft-error');
      await version.or(draftError).first().waitFor({ timeout: 240000 });
      assert.equal(await draftError.count(), 0, await draftError.textContent({ timeout: 250 }).catch(() => ''));
      await activity.getByText('100%', { exact: true }).waitFor();
      await page.getByRole('img', { name: '分层 SVG' }).evaluate(image => image.decode());
      await page.getByRole('textbox', { name: '绘制指令' }).waitFor();
      if (process.env.INKFRAME_TEST_PROP) {
        const image = page.getByRole('img', { name: '分层 SVG' });
        const markup = decodeURIComponent((await image.getAttribute('src')).split(',')[1]);
        const { layers } = readSvg(markup);
        const body = layers.find(layer => /杯身|瓶身/.test(layer.label));
        assert.ok(body && layers.some(layer => /杯盖|瓶盖/.test(layer.label)), JSON.stringify(layers));
        await page.getByRole('button', { name: body.label, exact: true }).click();
        await page.getByRole('button', { name: '导出图层' }).click();
        await page.getByRole('dialog', { name: '导出图层' }).getByRole('radio', { name: 'SVG 1.1' }).check();
        await page.getByRole('dialog', { name: '导出图层' }).getByRole('button', { name: '导出 SVG 1.1', exact: true }).click();
        await page.getByText('SVG 已导出').waitFor();
        assert.deepEqual(readSvg(await readFile(exportPath, 'utf8')).layers.map(layer => layer.id), [body.id]);
        if (screenshot) await page.screenshot({ path: screenshot });
      } else if (process.env.INKFRAME_TEST_REFERENCE) {
        const image = page.getByRole('img', { name: '分层 SVG' });
        const markup = decodeURIComponent((await image.getAttribute('src')).split(',')[1]);
        const info = readSvg(markup);
        checkSkinBase(info);
        const { layers } = info;
        assert.equal(layers[0].id, 'skin-base');
        assert.equal(layers[0].label, '肤色底');
        assert.equal(layers.some(layer => /hair|earrings?|^ear[-_]|neck|头发|耳朵|耳饰|脖子|衣领|背景/.test(layer.id + ' ' + layer.label)), false);
        await page.getByRole('button', { name: '隐藏 肤色底' }).click();
        assert.match(decodeURIComponent(await image.getAttribute('src')), /id="skin-base"[^>]+display="none"/);
        await page.getByRole('button', { name: '显示 肤色底' }).click();
        if (screenshot) {
          await page.getByRole('button', { name: '对照', exact: true }).click();
          await page.screenshot({ path: screenshot });
        }
      }
      assert.equal((await page.evaluate(() => window.workbench.status())).state, 'ready');
      console.log('Live initial Codex SVG drawn from imported PNG');
      if (process.env.INKFRAME_TEST_BRANCH) {
        const projectsPath = projectStorage;
        const locateProject = async () => {
          for (const id of await readdir(projectsPath)) {
            const file = path.join(projectsPath, id, 'project.json');
            const project = JSON.parse(await readFile(file, 'utf8'));
            if (project.name === '初稿测试') return project;
          }
          throw new Error('Test project missing');
        };
        const { id, versions: [first] } = await locateProject();
        assert.ok(first.turn && first.thread && first.elapsedMs > 0);
        const versionSvg = version => readFile(path.join(projectsPath, id, 'versions', version.id, 'result.svg'), 'utf8');
        const original = await versionSvg(first);
        assert.equal(await page.getByRole('button', { name: /设为定稿|制作动态表情/ }).count(), 0);
        assert.equal(await page.locator('.history-model').first().getAttribute('title'), first.model);
        await electron.close();
        electron = await launch();
        page = await electron.firstWindow();
        page.on('pageerror', error => errors.push(error.message));
        await page.getByRole('heading', { name: '初稿测试' }).waitFor();
        assert.equal(await page.locator('.history-model').first().getAttribute('title'), first.model);
        await page.getByRole('button', { name: /图层\s*\d+/ }).click();
        const edit = async (prompt, number) => {
          await page.getByRole('button', { name: '肤色底', exact: true }).click();
          await page.getByRole('textbox', { name: '绘制指令' }).fill(prompt);
          await page.getByRole('button', { name: '发送修改' }).click();
          await page.getByRole('timer', { name: '绘制总耗时' }).waitFor();
          await page.getByRole('button', { name: new RegExp('v' + number + ' · 修改版') }).waitFor({ timeout: 120000 })
            .catch(async error => {
              console.error(await page.locator('.run-log, .resume-error, .toast').allTextContents());
              throw error;
            });
        };
        await edit('只改肤色底，把矩形的 fill 改为 #e6b29a，其他内容保持原样。', 2);
        const { versions: [second] } = await locateProject();
        assert.equal(second.thread, first.thread);
        assert.notEqual(second.turn, first.turn);
        assert.equal(second.parent, first.id);
        const firstGroup = page.locator('.history-group').filter({ hasText: 'V1' }).last();
        if (await firstGroup.locator('.history-heading').getAttribute('aria-expanded') === 'false') await firstGroup.locator('.history-heading').click();
        await firstGroup.getByRole('button', { name: '成品', exact: true }).click();
        assert.equal(await page.getByRole('textbox', { name: '绘制指令' }).count(), 0);
        await page.getByRole('button', { name: '从 v1 继续' }).click();
        await edit('只改肤色底，把矩形的 fill 改为 #dfa587，其他内容保持原样。', 3);
        const { versions: [third] } = await locateProject();
        assert.equal(third.thread, first.thread);
        assert.equal(third.parent, first.id);
        assert.ok(third.model);
        assert.equal(await versionSvg(first), original);
        assert.match(await versionSvg(third), /fill="#dfa587"/);
        await page.getByRole('button', { name: /v3 · 修改版.*基于 v1/ }).waitFor();
        console.log('Live Codex resumed after desktop restart and branched from v1, preserving the original and final marker');
      }
    }
    if (relayKey) {
      await page.getByRole('button', { name: '连接设置' }).click();
      await page.getByRole('button', { name: '切回本机 Codex' }).click();
      await page.getByText('已切回本机 Codex').waitFor();
      assert.equal(JSON.parse(await readFile(path.join(profile, 'settings.json'), 'utf8')).provider, 'local');
    }
    assert.deepEqual(errors, []);
  } finally {
    await electron.close();
    await rm(profile, { recursive: true, force: true, maxRetries: 4 });
  }
}

check().catch(error => { console.error(error); process.exitCode = 1; });
