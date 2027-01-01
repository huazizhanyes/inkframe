const test = require('node:test');
const assert = require('node:assert/strict');
const { Resvg } = require('@resvg/resvg-js');
const { coverageRegions, checkScene, sceneCoverage, coverageVerdict, coverageHint, repairLimit } = require('../desktop/drawing-coverage.cjs');

const svg = (body, box = '0 0 200 100') => '<svg xmlns="http://www.w3.org/2000/svg" width="200" height="100" viewBox="'
  + box + '"><g id="wall">' + body + '</g></svg>';
const rect = (x, w) => '<rect x="' + x + '" width="' + w + '" height="100" fill="#dbb590"/>';
const png = source => new Resvg(source, { font: { loadSystemFonts: false } }).render().asPng();
const reference = png(svg(rect(0, 200)));

test('scene check finds narrow transparent seams in viewBox coordinates and returns bounded paired callouts', async () => {
  const scene = svg('<path fill="#ddd" d="M10 30h170v200H10Z M190 30h220v200H190Z"/>', '10 30 400 200');
  const { coverage, frames } = await sceneCoverage(scene, reference, 'image/png');
  assert.equal(coverage.gapCount, 1);
  assert.equal(coverage.gapPixels, 500);
  assert.deepEqual(coverage.regions[0].box, [180, 30, 10, 200]);
  assert.match(coverageHint(coverage), /\[180,30,10,200\]/);
  assert.equal(frames.length, 1);
  assert.equal(frames[0].png.subarray(0, 8).toString('hex'), '89504e470d0a1a0a');
  assert.equal(frames[0].png.readUInt32BE(16), 648);
  assert.equal(frames[0].png.readUInt32BE(20), 320);
  const fixed = await sceneCoverage(svg(rect(0, 200)), reference, 'image/png');
  assert.equal(fixed.coverage.gapCount, 0);
  assert.equal(fixed.frames.length, 0);
  assert.equal(coverageHint(fixed.coverage), '');
});

test('intentional transparent reference regions, anti-aliasing, tiny specks and differing canvas ratios stay out of automatic repair', async () => {
  const cutout = svg(rect(0, 98) + rect(104, 96));
  assert.equal((await sceneCoverage(cutout, png(cutout), 'image/png')).coverage.gapCount, 0);
  const mismatch = svg(rect(0, 90), '0 0 100 100');
  assert.equal((await sceneCoverage(mismatch, reference, 'image/png')).coverage.skipped, 'aspect');
  const data = Buffer.alloc(100 * 100 * 4, 255);
  const pixels = Buffer.from(data);
  for (let i = 0; i < 100; i++) pixels[4 * (i * 100 + 50) + 3] = 128;
  for (const n of [99, 100, 5027, 5028]) pixels[4 * n + 3] = 0;
  const checked = coverageRegions({ width: 100, height: 100, pixels }, data, [0, 0, 100, 100]);
  assert.equal(checked.gapCount, 0);
  assert.equal(checked.transparentPixels, 4);
});

test('scene exclusions preserve layer edits, cutouts, line art and previous transparent intent', () => {
  const base = { project: { type: 'scene', versions: [] }, stage: { image: {} }, prompt: '' };
  assert(checkScene(base));
  assert(checkScene({ ...base, prompt: '不要透明背景，窗户之间不要有透明缝隙' }));
  for (const prompt of ['请保留透明背景', '只要线稿', '镂空窗框', 'no background']) {
    assert(!checkScene({ ...base, prompt }));
  }
  assert(!checkScene({ ...base, stage: { image: {}, base: { prompt: '背景透明' } } }));
  assert(!checkScene({ ...base, layer: 'window' }));
  assert(!checkScene({ ...base, repair: { format: 'fla' } }));
  assert(!checkScene({ ...base, stage: {} }));
  for (const type of ['expression', 'prop', 'character', 'head', 'faithful']) assert(!checkScene({ ...base, project: { type } }));
});

test('a visual pass cannot dismiss clear gaps and the repair budget is finite', () => {
  const review = { status: 'pass', notes: '已核对。' };
  const gap = { gapCount: 1, regions: [{ box: [1, 2, 3, 4] }] };
  for (let tries = 0; tries < repairLimit; tries++) assert.deepEqual(coverageVerdict(review, gap, tries), { repair: true });
  const final = coverageVerdict(review, gap, repairLimit);
  assert.equal(final.review.status, 'needs_work');
  assert.match(final.review.notes, /透明缺口/);
  assert.equal(coverageVerdict(review, { failed: true }, 0).review.status, 'needs_work');
  assert.equal(coverageVerdict(review, { gapCount: 0 }, 1).review, review);
  assert.equal(coverageVerdict(review, { skipped: 'aspect' }, 0).review, review);
  assert.equal(review.status, 'pass');
});
