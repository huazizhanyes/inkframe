const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { strFromU8, unzipSync } = require('fflate');
const { readPsd } = require('ag-psd');
const { _electron } = require('playwright');
const { Projects } = require('../desktop/projects.cjs');
const { readSvg } = require('../desktop/svg.cjs');

const root = path.resolve(__dirname, '..');
const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="120" height="80" viewBox="0 0 120 80">'
  + '<g id="skin-base" aria-label="肤色底"><rect width="120" height="80" fill="#ffdead"/></g>'
  + '<g id="left" aria-label="左眼"><ellipse cx="30" cy="25" rx="8" ry="12" fill="#222"/></g>'
  + '<g id="right" aria-label="右眼"><ellipse cx="90" cy="25" rx="8" ry="12" fill="#222"/></g>'
  + '<g id="mouth" aria-label="嘴"><path d="M34 48Q60 76 86 48" fill="none" stroke="#a00" stroke-width="4"/></g></svg>';
const inProfile = (profile, file) => path.join(profile, 'exported-' + file);

async function check() {
  const profile = await fs.mkdtemp(path.join(os.tmpdir(), 'inkframe-export-'));
  const packagePath = process.env.INKFRAME_TEST_EXE;
  const screenshots = process.env.INKFRAME_EXPORT_CAPTURES;
  const scene = process.env.INKFRAME_EXPORT_SCENE;
  const store = new Projects(path.join(profile, 'projects'), path.join(root, 'resources'));
  let app;
  try {
    const big = scene ? await fs.readFile(scene, 'utf8')
      : '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1400 900">' + Array.from({ length: 32 }, (_, i) =>
        '<g id="part' + i + '"><rect x="' + (i * 39) + '" width="30" height="900" fill="teal"/></g>').join('') + '</svg>';
    const sceneProject = await store.saveArtwork(await store.create('scene', '分层场景'), big, { label: '场景' });
    const face = await store.saveArtwork(await store.create('expression', '表情 · 微笑'), svg, { label: '表情' });
    app = await _electron.launch({ args: [...(packagePath ? [] : [root]), '--user-data-dir=' + profile], executablePath: packagePath });
    const page = await app.firstWindow();
    page.setDefaultTimeout(12000);
    const errors = [];
    page.on('pageerror', e => errors.push(e.message));
    const btn = name => page.getByRole('button', { name, exact: true });
    const modal = page.locator('.export-dialog');
    const preview = modal.locator('.export-preview img');
    const radio = name => modal.getByRole('radio', { name, exact: true });
    const setDestination = (file, filter) => app.evaluate(({ dialog }, [filePath, expected]) => {
      dialog.showSaveDialog = async (_, options) => {
        if (options.filters[0].name !== expected || !options.defaultPath.endsWith('.' + options.filters[0].extensions[0])) {
          throw new Error('Unexpected save dialog ' + JSON.stringify(options.filters));
        }
        return { canceled: false, filePath };
      };
    }, [inProfile(profile, file), filter]);
    const capture = async name => {
      await preview.evaluate(img => img.decode());
      assert.equal(await page.locator('.toast').count(), 0);
      assert.ok(await modal.evaluate(el => {
        const body = el.querySelector('.export-body');
        return el.scrollWidth <= el.clientWidth && body.scrollWidth <= body.clientWidth
          && el.getBoundingClientRect().bottom <= innerHeight && el.querySelector('footer').getBoundingClientRect().bottom <= innerHeight;
      }));
      if (screenshots) await modal.screenshot({ path: path.join(screenshots, name + '.png'), animations: 'disabled' });
    };
    const layerIds = () => preview.evaluate(img => {
      const svg = new DOMParser().parseFromString(decodeURIComponent(img.src.slice(img.src.indexOf(',') + 1)), 'image/svg+xml');
      return Array.from(svg.documentElement.children).filter(node => node.localName === 'g').map(node => node.id);
    });
    const readMetadata = async file => readPsd(await fs.readFile(inProfile(profile, file)), {
      skipLayerImageData: true, skipCompositeImageData: true, skipThumbnail: true,
    });
    await page.getByRole('heading', { name: face.name }).waitFor();
    await btn('导出作品').click();
    assert.ok(await radio('分组 FLA').isChecked());
    assert.equal(await modal.getByRole('radio').count(), 6);
    await capture('dialog-default');
    await setDestination('default.fla', 'Animate 分组 FLA');
    await btn('导出 分组 FLA').click();
    await modal.waitFor({ state: 'hidden' });
    const fla = unzipSync(await fs.readFile(inProfile(profile, 'default.fla')));
    assert.match(strFromU8(fla['DOMDocument.xml']), /<DOMGroup>/);
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(980, 680));
    await btn('导出作品').click();
    await radio('分层 PSD').check();
    await modal.getByRole('combobox').selectOption('2');
    await modal.getByText('240 × 160 px', { exact: true }).waitFor();
    assert.deepEqual(await layerIds(), ['skin-base', 'left', 'right', 'mouth']);
    await modal.getByRole('switch', { name: '隐藏肤色底图层' }).check();
    assert.deepEqual(await layerIds(), ['left', 'right', 'mouth']);
    await capture('dialog-psd');
    await radio('分组 FLA').check();
    assert.deepEqual(await layerIds(), ['skin-base', 'left', 'right', 'mouth']);
    await radio('分层 PSD').check();
    await setDestination('face.psd', 'Photoshop 分层 PSD');
    await btn('导出 分层 PSD').click();
    await modal.waitFor({ state: 'hidden' });
    const doc = await readMetadata('face.psd');
    assert.deepEqual([doc.width, doc.height], [240, 160]);
    assert.deepEqual(doc.children.map(layer => layer.name), ['左眼', '右眼', '嘴']);
    assert.equal(doc.children[0].left, 44);
    await btn('外观与主题').click();
    await btn('深色').click();
    await page.keyboard.press('Escape');
    await btn('导出作品').click();
    assert.ok(await radio('分组 FLA').isChecked());
    await radio('PNG 图片').check();
    await modal.getByRole('switch').check();
    assert.equal(await modal.getByText(/Animate 中核对/).count(), 0);
    await capture('dialog-png-dark');
    await setDestination('face', 'PNG 图片');
    await btn('导出 PNG 图片').click();
    await modal.waitFor({ state: 'hidden' });
    const png = await fs.readFile(inProfile(profile, 'face.png'));
    assert.deepEqual([png.readUInt32BE(16), png.readUInt32BE(20)], [120, 80]);
    const alpha = await app.evaluate(({ nativeImage }, file) => nativeImage.createFromPath(file).toBitmap()[3], inProfile(profile, 'face.png'));
    assert.equal(alpha, 0);
    await page.locator('[data-layer-key="right"] .layer-name').click();
    await btn('导出图层').click();
    assert.deepEqual(await layerIds(), ['right']);
    await radio('分层 PSD').check();
    assert.equal(await modal.getByRole('switch').count(), 0);
    await setDestination('one.psd', 'Photoshop 分层 PSD');
    await btn('导出 分层 PSD').click();
    await modal.waitFor({ state: 'hidden' });
    const single = await readMetadata('one.psd');
    assert.deepEqual(single.children.map(layer => layer.name), ['右眼']);
    assert.equal(single.children[0].left, 82);
    assert.equal(single.width, 120);
    assert.equal(await fs.readFile(store.versionPath(face, face.versions[0]), 'utf8'), svg);
    console.log('Verified default grouped FLA, 2x PSD, transparent PNG, single-layer preview and offset, narrow light/dark dialogs.');

    await page.locator('.project').filter({ hasText: sceneProject.name }).click();
    await page.locator('.paper img').evaluate(img => img.decode());
    await btn('导出作品').click();
    await capture('dialog-scene-dark');
    await radio('分层 PSD').check();
    const target = inProfile(profile, 'scene.psd');
    await fs.writeFile(target, 'original');
    await setDestination('scene.psd', 'Photoshop 分层 PSD');
    await btn('导出 分层 PSD').click();
    await modal.locator('.export-progress progress[max]').waitFor();
    await btn('取消导出').click();
    await modal.locator('.export-progress').waitFor({ state: 'hidden' });
    assert.equal(await fs.readFile(target, 'utf8'), 'original');
    await btn('导出 分层 PSD').click();
    await modal.waitFor({ state: 'hidden', timeout: 150000 });
    const result = await readMetadata('scene.psd');
    assert.deepEqual(result.children.map(item => item.name), readSvg(big).layers.map(x => x.label));
    assert.equal((await fs.readdir(profile)).filter(file => file.endsWith('.tmp')).length, 0);
    assert.deepEqual(errors, []);
    console.log('Verified PSD progress, cancel preserving original, retry, atomic replacement,', result.children.length, 'scene layers.');
  } finally {
    await app?.close();
    await fs.rm(profile, { recursive: true, force: true, maxRetries: 3 });
  }
}
check().catch(error => { console.error(error); process.exitCode = 1; });
