const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { _electron } = require('playwright');
const { Projects } = require('../desktop/projects.cjs');
const { readSvg } = require('../desktop/svg.cjs');

const root = path.join(__dirname, '..');
const resources = path.join(root, 'resources');
const reference = path.join(resources, 'demo', 'orange-reference.png');
const artwork = '<svg xmlns="http://www.w3.org/2000/svg" width="100" height="100" viewBox="0 0 100 100">'
  + '<defs><mask id="cut"><rect x="50" width="50" height="100" fill="white"/></mask><circle id="dot" r="3" cx="4" cy="4" fill="blue"/></defs>'
  + '<g id="base"><path d="M5 5H95V85H5Z" fill="orange"/></g>'
  + '<g id="top" transform="translate(5 0)"><g><path d="M10 10H85V80H10Z" fill="green" mask="url(#cut)"/></g></g>'
  + '<g id="dots"><use href="#dot"/><use href="#dot" x="80" transform="scale(1 .9)"/></g>'
  + '</svg>';

async function main() {
  const profile = await fs.mkdtemp(path.join(os.tmpdir(), 'inkframe-workbench-ui-'));
  const store = new Projects(path.join(profile, 'projects'), resources);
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
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    const button = name => page.getByRole('button', { name, exact: true });
    const card = name => button('查看作品 ' + name);
    const trash = page.getByRole('dialog', { name: '回收站' });
    await electron.evaluate(({ app, shell }) => {
      app.__testExternalUrls = [];
      shell.openExternal = async url => { app.__testExternalUrls.push(url); };
    });
    await page.getByRole('heading', { name: empty.name }).waitFor();
    await page.locator('.update-trigger').click();
    await page.getByText('应用内更新目前仅支持 Windows 正式安装版。').waitFor();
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
      if (theme === 'light') await button('切换到夜间模式').click();
    }
    await button('切换到日间模式').click();
    const rename = button('重命名 ' + empty.name);
    await button('项目操作 ' + empty.name).click();
    await rename.click();
    await page.getByRole('textbox', { name: '项目名称' }).press('Escape');
    await activeProject.waitFor();
    await electron.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1440, 900));
    assert.equal(await button('全部作品 ' + total).getAttribute('aria-expanded'), 'false');
    assert.equal(await page.locator('.finished-card').count(), 0);
    await button('全部作品 ' + total).click();
    await card('场景 22').locator('img').evaluate(img => img.decode());
    assert.equal(await card(featured.name).count(), 0);
    assert.ok(await page.locator('.finished-card').count() < total);
    await page.locator('.finished-strip').evaluate(strip => { strip.scrollLeft = strip.scrollWidth; });
    await card('场景 0').locator('img').evaluate(img => img.decode());
    await card(featured.name).locator('img').evaluate(img => img.decode());
    assert.match(await card(featured.name).innerText(), /2 个版本/);
    await card(featured.name).click();
    await page.getByText('v1 · 定稿', { exact: true }).waitFor();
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

    await button('拾取图层').click();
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
    await page.mouse.move(masked.x, masked.y);
    await page.locator('.layer-pick-outline').waitFor();
    await pick(.75, .4);
    await page.locator('.layer-row.selected[data-layer-key="top/0/0"]').waitFor();
    await button('对照').click();
    await button('放大').click();
    await button('拾取图层').click();
    await pick(.3, .4);
    await page.locator('.layer-row.selected[data-layer-key="base/0"]').waitFor();
    await button('拾取图层').click();
    await page.keyboard.press('Escape');
    assert.equal(await button('拾取图层').getAttribute('aria-pressed'), 'false');

    if (sourcePath) {
      await page.locator('.finished-strip').evaluate(strip => { strip.scrollLeft = 0; });
      await card(animateProject.name).click();
    }
    const exportDialog = page.getByRole('dialog', { name: '导出 SVG' });
    const fixedSize = exportDialog.getByRole('switch', { name: '固定画布尺寸' });
    const save = exportDialog.getByRole('button', { name: '导出', exact: true });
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
    await button('导出 SVG').click();
    assert.equal(await exportDialog.getByRole('radio', { name: 'SVG 1.1' }).isChecked(), true);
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
    await button('导出 SVG').click();
    await exportDialog.getByRole('radio', { name: 'Adobe Animate' }).check();
    assert.equal(await fixedSize.isChecked(), true);
    await exportDialog.getByText(sourcePath ? '1040 × 2080 px' : '100 × 100 px').waitFor();
    await exportDialog.getByText(/请在 Animate 中核对导入效果/).waitFor();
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

    await electron.evaluate(({ dialog }) => { dialog.showMessageBox = async () => ({ response: 0 }); });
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
    await button('全部作品 ' + (total - 1)).waitFor();
    await button('回收站').click();
    await trash.getByText(featured.name).waitFor();
    await trash.getByText(/2 个版本 · 删除于/).waitFor();
    const trashEntries = await store.listTrash();
    assert.equal(trashEntries[0].id, featured.id);
    await fs.mkdir(store.directory(featured.id));
    await button('还原 ' + featured.name).click();
    await trash.locator('.trash-entry').filter({ hasText: featured.name }).getByRole('alert').getByText(/同 ID/).waitFor();
    await fs.rmdir(store.directory(featured.id));
    await button('还原 ' + featured.name).click();
    await trash.getByText('回收站为空').waitFor();
    await trash.getByRole('button', { name: '关闭' }).click();
    await page.locator('.finished-strip').evaluate(strip => { strip.scrollLeft = strip.scrollWidth; });
    await card(featured.name).waitFor();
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
    await button('粘贴图片').click();
    await page.getByText('粘贴图片.png', { exact: true }).waitFor();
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
    await button('粘贴图片').click();
    await page.getByText('orange-reference.png', { exact: true }).waitFor();
    await activeProject.locator('.project-icon.artwork').evaluate(img => img.decode());

    await button('项目操作 ' + empty.name).click();
    await button('移除项目 ' + empty.name).click();
    await button('回收站').click();
    await button('永久删除 ' + empty.name).click();
    await trash.getByText('回收站为空').waitFor();
    assert.equal((await store.listTrash()).length, 0);
    assert.deepEqual(errors, []);
    await electron.close();
    electron = await _electron.launch({ args: [root, '--user-data-dir=' + profile] });
    const reopened = await electron.firstWindow();
    const gallery = reopened.getByRole('button', { name: '全部作品 ' + total, exact: true });
    await gallery.waitFor();
    assert.equal(await gallery.getAttribute('aria-expanded'), 'false');
    assert.equal(await reopened.locator('.finished-card').count(), 0);
    console.log('Verified default collapsed gallery after restart, project covers, lazy loading, SVG picking, trash and file-lock recovery, and image paste.');
  } finally {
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
