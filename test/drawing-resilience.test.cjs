const assert = require('node:assert/strict');
const test = require('node:test');
const { drawingFailure, retrySchedule } = require('../desktop/drawing-retry.cjs');
const { classify } = require('../desktop/diagnostics.cjs');
const { readDrawingSource, replaceGroups } = require('../desktop/drawing-render.cjs');
const { digest } = require('../desktop/drawing-review.cjs');

test('permanent HTTP responses take precedence over the Codex connection wrapper', () => {
  for (const [status, reason] of [[400,'other'],[401,'credentials'],[402,'quota'],[403,'credentials'],[404,'other'],
    [408,'temporary'],[413,'oversize'],[422,'other'],[429,'temporary'],[503,'temporary']]) {
    const message = 'connection failed ' + JSON.stringify({ httpConnectionFailed: { httpStatusCode: status } });
    assert.equal(drawingFailure(message), reason, message);
    assert.equal(classify(message).http, status);
  }
  for (const message of ['unexpected status 413 Payload Too Large', 'HTTP/1.1 413', 'context_length_exceeded',
    'request entity too large', '请求体过大']) {
    assert.equal(drawingFailure(message), 'oversize');
    assert.equal(classify(message).cause, 'oversize');
  }
  assert.equal(retrySchedule(false).length, 3);
  assert.equal(drawingFailure('HTTP 403 insufficient_balance'), 'quota');
  assert.equal(drawingFailure('Error in D:\\projects\\413\\candidate.svg'), 'other');
  assert.equal(drawingFailure('413 Payload Too Large'), 'oversize');
  assert.equal(drawingFailure('HTTP 503 (provider detail: HTTP 413)'), 'temporary');
  assert.equal(retrySchedule(false).reduce((sum, ms) => sum + ms), 15500);
});

test('read tool returns the exact UTF-8 drawing or verified groups, bounded without cutting surrogate pairs', () => {
  const start = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 50 60"><g id="a" aria-label="腿部';
  const svg = start + '甲'.repeat(23999 - start.length) + '𠮷"><path d="M1 2L3 4"/></g><g id="b" aria-label="手部"/></svg>';
  const hash = digest(svg);
  assert.deepEqual(readDrawingSource(svg, { read: 'index' }).layerIds, ['a', 'b']);
  const first = readDrawingSource(svg, { read: 'svg' });
  assert.equal(first.nextOffset, 23999);
  const last = readDrawingSource(svg, { read: 'svg', offset: first.nextOffset, baseHash: first.svgHash });
  assert.equal(first.source + last.source, svg);
  assert.equal(first.svgHash, hash);
  const group = readDrawingSource(svg, { read: 'layers', layerIds: ['b'], baseHash: hash });
  assert.match(group.source, /手部/);
  assert.doesNotMatch(group.source, /腿部/);
  assert.throws(() => readDrawingSource(svg, { read: 'layers', layerIds: ['missing'] }));
  assert.throws(() => readDrawingSource(svg, { read: 'svg', offset: 1 }));
  assert.throws(() => readDrawingSource(svg, { read: 'svg', path: '../candidate.svg' }));
  const changed = replaceGroups(svg, { baseHash: hash, replacements: ['<g id="b" aria-label="手掌"><circle r="3"/></g>'] });
  assert.throws(() => readDrawingSource(changed, { read: 'svg', baseHash: hash }), /已更新/);
});
