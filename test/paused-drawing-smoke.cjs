// Optional argument: a paused project directory. Only a private copy is opened.
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { readPsd } = require('ag-psd');
const { unzipSync } = require('fflate');
const { digest } = require('../desktop/drawing-review.cjs');
const { readSvg } = require('../desktop/svg.cjs');
const { withWorkbench } = require('./drawing-ui-fixture.cjs');

withWorkbench(async (store, resources) => {
  if (process.argv[2]) {
    const source = path.resolve(process.argv[2]);
    const { id } = JSON.parse(await fs.readFile(path.join(source, 'project.json'), 'utf8'));
    await fs.cp(source, store.directory(id), { recursive: true });
    const project = await store.get(id);
    assert.equal(project.drawingRetry.autoResume, false);
    return project;
  }
  const project = await store.create('prop', '暂停稿验收');
  await store.importReference(project, path.join(resources, 'demo', 'orange-reference.png'));
  const svg = await fs.readFile(path.join(resources, 'demo', 'orange.svg'), 'utf8');
  const candidate = 'turn-' + digest(svg) + '.svg';
  const dir = path.join(store.directory(project.id), 'recovery');
  await fs.mkdir(dir);
  await fs.writeFile(path.join(dir, candidate), svg);
  await store.saveDrawingRetry(project, { candidate, visible: candidate, autoResume: false,
    reason: 'interrupted', requiresContinuation: true, phase: 'reviewing', elapsedMs: 32000 });
  return project;
}, async ({ fixture, app, page, store, button, capture, resize }) => {
  const { id } = fixture;
  const before = await store.get(id);
  const view = await store.recoveryArtwork(before);
  const hash = view.svgHash;
  assert.equal(digest(view.svg), hash);
  await button('采用当前稿').waitFor();
  await resize(980, 680);
  await page.getByAltText('分层 SVG', { exact: true }).evaluate(image => image.decode());
  const layers = page.locator('.layer-list .layer-row');
  assert.equal(await layers.count(), view.layers.length);
  assert.equal(await page.locator('.layer-grip').count(), 0);
  await layers.first().locator('.layer-name').click();
  await button('独显图层').click();
  await capture('paused', '.app');
  await button('导出图层').click();
  await page.locator('.export-dialog').waitFor();
  await page.keyboard.press('Escape');
  await button('退出独显').click();
  await button('清除选中').click();
  await button('导出作品').click();
  await page.locator('.export-dialog').getByRole('radio', { name: 'PNG 图片' }).check();
  const destination = file => app.evaluate(({ dialog }, filePath) => {
    dialog.showSaveDialog = async () => ({ canceled: false, filePath });
  }, file);
  const output = name => path.join(store.folder, name);
  await destination(output('paused.png'));
  await button('导出 PNG 图片').click();
  await page.locator('.export-dialog').waitFor({ state: 'hidden', timeout: 45000 });
  const png = await fs.readFile(output('paused.png'));
  assert.equal(png.subarray(1, 4).toString(), 'PNG');
  const save = opts => page.evaluate(args => window.workbench.export(args), { id, pausedHash: hash, ...opts });
  await assert.rejects(save({ format: 'svg', pausedHash: '0'.repeat(64) }), /已变化/);
  for (const format of ['svg', 'animate-svg', 'psd', 'fla', 'shape-fla']) {
    const file = output('paused-' + format + '.' + format.split('-').at(-1));
    await destination(file);
    assert.equal(await save({ format, fixedSize: true }), true);
    const data = await fs.readFile(file);
    if (format.endsWith('fla')) assert.ok(unzipSync(data)['DOMDocument.xml']);
    else if (format === 'psd') {
      const doc = readPsd(data, { skipLayerImageData: true, skipCompositeImageData: true, skipThumbnail: true });
      assert.equal(doc.children.length, view.layers.length);
    } else assert.match(data.toString(), /<svg/);
  }
  await destination(output('one.svg'));
  assert.equal(await save({ layer: view.layers[0].id, format: 'svg' }), true);
  assert.equal(readSvg(await fs.readFile(output('one.svg'), 'utf8')).layers.length, 1);
  assert.deepEqual((await store.get(id)).drawingRetry, before.drawingRetry);
  await assert.rejects(page.evaluate(id => window.workbench['adopt-drawing']({ id, hash: '0'.repeat(64) }), id), /已变化/);
  await button('采用当前稿').click();
  await page.locator('.layer-grip').first().waitFor();
  const after = await store.get(id);
  assert.equal(after.drawingRetry, undefined);
  assert.equal(after.versions.length, before.versions.length + 1);
  assert.equal(after.versions[0].review.status, 'unreviewed');
  assert.equal(after.versions[0].svgHash, hash);
  assert.equal((await store.originalArtwork(after, after.versions[0].id)).toString(), view.svg);
  await assert.rejects(page.evaluate(args => window.workbench['adopt-drawing'](args), { id, hash }), /暂停/);
  await page.reload();
  await page.locator('.layer-grip').first().waitFor();
  await page.locator('.drawing-progress').getByText('已采用 · 未复核').waitFor();
  await page.locator('.drawing-connection').getByText('已采用 · 未复核').waitFor();
  assert.equal(await button('采用当前稿').count(), 0);
  console.log('Verified pause, 6 formats, isolated SVG, stale hash, adoption and reload.', {
    layers: view.layers.length, width: png.readUInt32BE(16), height: png.readUInt32BE(20),
  });
}).catch(error => { console.error(error); process.exitCode = 1; });
