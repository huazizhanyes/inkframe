const test = require('node:test');
const assert = require('node:assert/strict');
const { toneDetail } = require('../desktop/drawing-review.cjs');
const { checklist, recordFrames, extraViews, detailRedraw, detailWarning } = require('../desktop/drawing-checks.cjs');

test('tonal check ignores white canvas and hard lines and detects a missing soft gradient', () => {
  const size = 128;
  const reference = new Uint8Array(size * size * 4);
  const drawing = new Uint8Array(reference.length);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const i = 4 * (y * size + x);
      reference.fill(70 + x, i, i + 3);
      drawing.fill(x < 64 ? (x < 32 ? 60 : 200) : 255, i, i + 3);
    }
  }
  const stats = toneDetail(reference, drawing, size, size);
  assert.equal(stats.samples, 62 * 124);
  assert.equal(stats.reference, stats.samples);
  assert.equal(stats.drawing, 0);
  const matching = toneDetail(reference, reference, size, size);
  assert.equal(matching.reference, matching.drawing);
});

test('detail warning requires a full faithful redraw and strong signals in both tone and colour', () => {
  const task = { direct: true, project: { type: 'character', drawingQuality: 'animation' }, stage: { image: {} } };
  const toneDetail = { samples: 75000, reference: 33000, drawing: 10300 };
  const diagnostics = { meanRgbDelta: 0.068, toneDetail };
  assert.equal(detailRedraw(task), true);
  const warning = detailWarning(task, diagnostics);
  assert.match(warning, /明暗/);
  for (const change of [{ direct: false }, { prompt: '平涂' }, { layer: 'head' }, { repair: {} }, { stage: { image: {}, base: {} } },
    { project: { type: 'scene' } }, { project: { type: 'character', drawingQuality: 'fast' } }]) {
    assert.equal(detailRedraw({ ...task, ...change }), false);
    assert.equal(detailWarning({ ...task, ...change }, diagnostics), '');
  }
  for (const change of [{ meanRgbDelta: 0.012 }, { toneDetail: undefined }, { toneDetail: { ...toneDetail, drawing: 28000 } },
    { toneDetail: { samples: 75000, reference: 2600, drawing: 100 } }]) {
    assert.equal(detailWarning(task, { ...diagnostics, ...change }), '');
  }
  const refine = { ...task, args: { refine: true }, prompt: '继续精修当前版本',
    stage: { image: {}, base: { review: { detailWarning: warning } } } };
  assert.equal(detailWarning(refine, diagnostics), warning);
  assert.equal(detailRedraw({ ...refine, stage: { image: {}, base: {} } }), false);
});

test('refining a first faithful draft with a visual warning can fix several regions without a tone warning', () => {
  const base = { review: { status: 'needs_work' }, parent: null, prompt: '', engine: 'direct' };
  const enabled = (change = {}) => detailRedraw({ direct: true, args: { refine: true }, prompt: '继续精修当前版本',
    project: { type: 'character', drawingQuality: 'animation' }, stage: { image: {}, base: { ...base, ...change } } });
  assert.equal(enabled(), true);
  for (const change of [{ parent: 'v1' }, { prompt: '改成平涂风格' }, { engine: undefined }, { review: { status: 'pass' } }]) {
    assert.equal(enabled(change), false);
  }
});

const manual = checklist({ type: 'character', drawingQuality: 'animation' }, { image: {} });
const source = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="100 20 400 800">'
  + '<g id="head" transform="translate(100 0)"><rect x="100" y="20" width="100" height="80"/></g>'
  + '<g id="torso"><rect x="200" y="100" width="100" height="200"/></g></svg>';
const pair = async png => ({ png });

test('manual character review locates the current transformed head and clips its paired crop to the canvas', async () => {
  const evidence = { done: [] };
  const feet = { kind: 'crop', paired: true, region: [0, 0.7, 0.4, 0.2] };
  recordFrames(manual, evidence, [feet]);
  assert.ok(!evidence.done.includes('头部对照'));
  const { frames } = await extraViews(source, manual, evidence, pair, undefined, [feet]);
  const head = frames.find(f => f.label === '头部对照');
  assert.ok(head.paired && head.png.length);
  assert.deepEqual(head.region, [0.1875, 0, 0.375, 0.125]);
  recordFrames(manual, evidence, frames);
  assert.ok(evidence.done.includes('头部对照'));
  const repeated = await extraViews(source, manual, evidence, pair);
  assert.equal(repeated.frames.length, 0);
});

test('a matching requested crop needs no duplicate, and an invisible head cannot pass via a different crop', async () => {
  const requested = [{ kind: 'crop', paired: true, region: [0.14, 0, 0.45, 0.2] }];
  for (const visible of [true, false]) {
    const evidence = { done: [] };
    const svg = visible ? source : source.replace('id="head"', 'id="head" opacity="0"');
    const { frames } = await extraViews(svg, manual, evidence, pair, undefined, requested);
    recordFrames(manual, evidence, [...frames, ...requested]);
    assert.equal(frames.some(f => f.label === '头部对照'), false);
    assert.equal(evidence.done.includes('头部对照'), visible);
  }
});

test('existing visibility evidence without a stored head location can be reviewed again', async () => {
  const evidence = { done: ['头层可见'] };
  const { frames } = await extraViews(source, manual, evidence, pair);
  recordFrames(manual, evidence, frames);
  assert.equal(evidence.done.filter(label => label === '头层可见').length, 1);
  assert.ok(evidence.done.includes('头部对照'));
});

test('a failed paired crop leaves evidence outstanding and can be retried for the same drawing', async () => {
  const evidence = { done: [] };
  const first = await extraViews(source, manual, evidence, async () => { throw new Error('pair failed'); });
  assert.ok(first.warnings.includes('pair failed'));
  assert.ok(!evidence.done.includes('头部对照'));
  const retry = await extraViews(source, manual, evidence, pair);
  recordFrames(manual, evidence, retry.frames);
  assert.ok(evidence.done.includes('头部对照'));
});
