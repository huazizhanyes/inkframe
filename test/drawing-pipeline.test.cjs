const assert = require('node:assert/strict');
const test = require('node:test');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { renderAsync } = require('@resvg/resvg-js');
const { drawingFrame, observeDrawingPreview } = require('../desktop/drawing-preview.cjs');
const { renderArguments, renderBatches, renderViews } = require('../desktop/drawing-render.cjs');
const { renderInProcess } = require('../desktop/drawing-render-process.cjs');
const { currentInlineReview, digest, reviewRequired } = require('../desktop/drawing-review.cjs');

const svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100">'
  + '<g id="ground"><rect x="70" y="70" width="30" height="30" fill="#00f"/></g>'
  + '<g id="arm"><rect x="10" y="20" width="20" height="10" fill="#f00"/></g></svg>';
const blank = svg.replace('id="ground"', 'id="ground" opacity="0"').replace('id="arm"', 'id="arm" display="none"');
// The user's "侧" SVG crashed when this off-screen highlight was rasterized
// directly into the zoomed-in handle crop.
const axeSvg = '<svg xmlns="http://www.w3.org/2000/svg" width="424" height="461" viewBox="0 0 424 461">'
  + '<g id="left-blade" stroke-linecap="round" stroke-linejoin="round">'
  + '<path d="M231 90 C238 91 245 96 249 99" fill="none" stroke="#fff195" stroke-width="2" opacity=".78"/></g>'
  + '<g id="pommel"><rect x="70" y="365" width="70" height="60" fill="#ddd"/></g></svg>';

test('renders the original axe crop and survives a native rendering panic', async () => {
  if (process.platform === 'win32') {
    const oldCrop = axeSvg.replace('width="424" height="461" viewBox="0 0 424 461"',
      'width="720" height="720" viewBox="64 351 103 103"');
    await assert.rejects(renderInProcess({ svg: oldCrop }), /进程异常退出/);
  }
  const { frames, errors } = await renderViews(axeSvg, { views: [
    { kind: 'full' }, { kind: 'crop', box: [156, 20, 266, 244] }, { kind: 'crop', box: [64, 351, 103, 103] },
  ] });
  assert.deepEqual(errors, []);
  assert.deepEqual(frames.map(frame => frame.kind), ['full', 'crop', 'crop']);
  const handle = await pixels(frames[2].png);
  assert.deepEqual(handle(30, 40), [221, 221, 221, 255]);
});

test('returns successful screenshots even when another crop is blank', async () => {
  const { frames, errors } = await renderViews(svg, { views: [
    { kind: 'full' }, { kind: 'crop', box: [40, 40, 15, 15] }, { kind: 'crop', box: [75, 75, 20, 20] },
  ] });
  assert.deepEqual(frames.map(frame => frame.kind), ['full', 'crop']);
  assert.equal(errors.length, 1);
  assert.equal(errors[0].index, 1);
  assert.match(errors[0].message, /空白/);
});

async function pixels(png) {
  const embedded = png.toString('base64');
  const canvas = await renderAsync('<svg xmlns="http://www.w3.org/2000/svg" width="100" height="100">'
    + '<image x="0" y="0" width="100" height="100" href="data:image/png;base64,' + embedded + '"/></svg>');
  const buffer = canvas.pixels;
  return (x, y) => [...buffer.subarray((y * 100 + x) * 4, (y * 100 + x) * 4 + 4)];
}

test('batches crop, layer isolation and pivot screenshots without changing the full SVG', async () => {
  const { frames, svgHash } = await renderViews(svg, { views: [
    { kind: 'crop', box: [10, 20, 10, 10] },
    { kind: 'layers', layers: ['arm'] },
    { kind: 'pose', rotations: [{ layer: 'arm', pivot: [10, 20], degrees: 90 }] },
  ] });
  assert.equal(svgHash, digest(svg));
  assert.deepEqual(frames.map(frame => frame.kind), ['crop', 'layers', 'pose']);
  const [crop, isolated, pose] = await Promise.all(frames.map(frame => pixels(frame.png)));
  assert.deepEqual(crop(50, 50), [255, 0, 0, 255]);
  assert.deepEqual(isolated(20, 25), [255, 0, 0, 255]);
  assert.equal(isolated(80, 80)[3], 0);
  assert.equal(pose(20, 25)[3], 0);
  assert.deepEqual(pose(5, 30), [255, 0, 0, 255]);
  const full = await pixels((await renderViews(svg, {})).frames[0].png);
  assert.deepEqual(full(20, 25), [255, 0, 0, 255]);
  assert.deepEqual(full(80, 80), [0, 0, 255, 255]);
});

test('keeps local references when hiding their defining layer', async () => {
  const shared = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100">'
    + '<g id="source"><rect id="part" x="10" y="20" width="20" height="10" fill="#f00"/></g>'
    + '<g id="copy"><use href="#part" x="40"/></g></svg>';
  const { frames } = await renderViews(shared, { views: [{ kind: 'layers', layers: ['copy'] }] });
  const pixel = await pixels(frames[0].png);
  assert.deepEqual(pixel(60, 25), [255, 0, 0, 255]);
  assert.equal(pixel(20, 25)[3], 0);
});

test('rejects paths, invalid crop bounds, unknown layers, invisible SVG and too many screenshots', async () => {
  assert.throws(() => renderArguments({ path: '../other-project/result.svg' }), /参数无效/);
  assert.throws(() => renderArguments({ svg: { invalid: true } }), /参数无效/);
  assert.throws(() => renderArguments({ previewOnly: true }), /参数无效/);
  assert.throws(() => renderArguments({ svg, previewOnly: true, views: [{ kind: 'full' }] }), /参数无效/);
  await assert.rejects(renderViews(svg, { views: Array(4).fill({ kind: 'full' }) }), /1 到 3/);
  await assert.rejects(renderViews(svg, { views: [{ kind: 'crop', box: [0, 0, 0, 20] }] }), /裁切范围/);
  await assert.rejects(renderViews(svg, { views: [{ kind: 'layers', layers: ['missing'] }] }), /顶层图层/);
  await assert.rejects(renderViews(blank, {}), /空白/);
});

test('draft patches need an opted-in first draft, a hash and valid groups, without screenshots', () => {
  const patch = { baseHash: digest(svg), replacements: ['<g id="arm"><circle r="5"/></g>'], previewOnly: true };
  const local = { draftPatches: true };
  assert.equal(renderArguments(patch, local).previewOnly, true);
  assert.equal(renderArguments({ ...patch, nextLayer: ' arm ' }, local).nextLayer, 'arm');
  assert.equal(renderArguments({ svg, nextLayer: 'arm' }, local).nextLayer, undefined);
  for (const nextLayer of [null, false, ' '.repeat(3), 'x'.repeat(129), { id: 'arm' }]) {
    assert.equal(renderArguments({ svg, nextLayer, previewOnly: true }, local).nextLayer, undefined);
  }
  assert.throws(() => renderArguments(patch));
  for (const invalid of [{ svg }, { baseHash: '' }, { replacements: [] }, { views: [{ kind: 'full' }] }]) {
    assert.throws(() => renderArguments({ ...patch, ...invalid }, local));
  }
});

test('the local tool can batch overflow screenshots without resending the artwork', async () => {
  const views = [...Array(3).fill({ kind: 'full' }), { kind: 'layers', layers: ['missing'] }];
  const local = { allowSecondBatch: true };
  assert.throws(() => renderArguments({ svg, views }));
  assert.throws(() => renderArguments({ svg, views: Array(7).fill({ kind: 'full' }) }, local));
  const request = renderArguments({ svg, views }, local);
  const result = await renderBatches(svg, request.views);
  assert.equal(result.frames.length, 3);
  assert.equal(result.errors[0].index, 3);
  assert.equal(result.svgHash, digest(svg));
});

test('publishes the first visible and complete draft from the current drawing folder', async () => {
  assert.equal(await drawingFrame(blank), null);
  assert.equal(await drawingFrame('<svg>'), null);
  const folder = await fs.mkdtemp(path.join(os.tmpdir(), 'inkframe-preview-test-'));
  const file = path.join(folder, 'progress.svg');
  const previews = [];
  const stop = observeDrawingPreview(folder, frame => previews.push({ frame, time: Date.now() }), 800);
  async function waitForPreview(count) {
    const deadline = Date.now() + 5000;
    while (previews.length < count && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 50));
    assert.equal(previews.length, count);
  }
  try {
    await fs.writeFile(file, blank);
    await new Promise(resolve => setTimeout(resolve, 600));
    assert.equal(previews.length, 0);
    const staged = path.join(folder, 'ready.svg');
    await fs.writeFile(staged, svg);
    await fs.rename(staged, file);
    await waitForPreview(1);
    assert.match(previews[0].frame, /id="arm"/);
    assert.match(previews[0].frame, /width="100"/);
    const result = path.join(folder, 'result.svg');
    await fs.writeFile(result, svg.replace('#f00', '#f60'));
    await fs.writeFile(result, svg.replace('#f00', '#f90'));
    await waitForPreview(2);
    assert.match(previews[1].frame, /#f90/);
    assert(previews[1].time - previews[0].time >= 800);
  } finally {
    stop();
    await fs.rm(folder, { recursive: true, force: true });
  }
});

test('accepts a visual review only when it is bound to the current SVG and reference', () => {
  const comparison = { svg, svgHash: digest(svg), referenceHash: digest('reference') };
  const review = JSON.stringify({ status: 'needs_work', notes: '手柄的接缝略偏。', svgHash: comparison.svgHash });
  assert.equal(currentInlineReview(svg, comparison, review).mode, 'inline');
  assert.equal(currentInlineReview(svg.replace('#f00', '#0f0'), comparison, review), null);
  assert.equal(currentInlineReview(svg, comparison, review.replace(comparison.svgHash, '0'.repeat(64))), null);
  assert.equal(currentInlineReview(svg, { ...comparison, referenceHash: null }, review), null);
  assert.equal(currentInlineReview(svg, null, review), null);
  for (const type of ['character', 'expression', 'prop', 'scene']) {
    assert.equal(reviewRequired({ type, image: {} }), true);
  }
});
