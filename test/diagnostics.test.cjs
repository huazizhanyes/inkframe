const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { unzipSync, strFromU8 } = require('fflate');
const { createDiagnostics, classify } = require('../desktop/diagnostics.cjs');

test('diagnostics classify failures without retaining private error text', t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'inkframe-diagnostics-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const file = path.join(directory, 'diagnostics.sqlite');
  let diagnostics = createDiagnostics(file);
  assert.deepEqual(classify(new Error('绘制中转站 HTTP 503 · private key / secret / user prompt')),
    { cause: 'temporary', http: 503, code: undefined });
  assert.deepEqual(classify(Object.assign(new Error('HTTP 403'), { status: 403 })), {
    cause: 'credentials', http: 403, code: undefined,
  });
  assert.equal(classify(Object.assign(new Error('network'), { code: 'ENOSPC' })).cause, 'storage');
  diagnostics.record('drawing', 'retrying', { phase: 'reconnecting', retries: 2, run: 47 },
    new Error('绘制中转站 HTTP 503 · Authorization: Bearer super-secret · C:\private\image.svg · prompt text'));
  diagnostics.record('export', 'failed', { format: 'fla', filePath: 'C:\private\artwork.fla' },
    Object.assign(new Error('写文件失败 C:\private\artwork.fla'), { code: 'ENOSPC' }));
  for (let i = 0; i < 205; i++) diagnostics.record('drawing', 'progress', { run: i });
  diagnostics.close();

  diagnostics = createDiagnostics(file);
  const archive = unzipSync(diagnostics.archive({
    version: '1.2.3', packaged: true, provider: 'custom', codexDetected: true,
    drawing: 1, queued: 2, generating: false, exporting: false,
  }));
  const report = JSON.parse(strFromU8(archive['report.json']));
  const summary = strFromU8(archive['summary.txt']);
  assert.equal(report.events.length, 200);
  assert.equal(report.events.at(-1).run, 204);
  assert.equal(report.events[0].run, 5);
  assert.equal(report.events.every(event => !Object.hasOwn(event, 'filePath')), true);
  assert.doesNotMatch(summary, /super-secret|private|prompt text|C:\\private|artwork\.fla/);
  assert.match(summary, /最近记录/);
  assert.match(summary, /200/);
  assert.equal(report.system.provider, 'custom');
  assert.equal(report.system.codexDetected, true);
  diagnostics.close();
});

test('diagnostic observation records action results while passing values and errors through', async t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'inkframe-diagnostics-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const diagnostics = createDiagnostics(path.join(directory, 'diagnostics.sqlite'));
  const handle = diagnostics.observe('verify', async () => ({ state: 'ready' }));
  assert.deepEqual(await handle(), { state: 'ready' });
  const throws = diagnostics.observe('export', async () => {
    throw Object.assign(new Error('HTTP 503'), { status: 503 });
  });
  await assert.rejects(throws, /HTTP 503/);
  const archive = unzipSync(diagnostics.archive({ version: '1.0.0' }));
  const report = JSON.parse(strFromU8(archive['report.json']));
  assert.equal(report.events[0].state, 'ready');
  assert.equal(report.events[1].state, 'failed');
  assert.equal(report.events[1].http, 503);
  diagnostics.close();
});

test('drawing stream diagnostics retain only transport and layer counters', t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'inkframe-diagnostics-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const diagnostics = createDiagnostics(path.join(directory, 'diagnostics.sqlite'));
  diagnostics.record('drawing', 'progress', { run: 8, phase: 'drafting', provider: 'custom',
    transport: 'sse', streamEvents: 12, streamDeltas: 8, streamChars: 9021, streamAttempts: 5,
    streamSaved: 3, streamSkipped: 1, streamRejected: 1, svg: '<svg private="yes"/>',
    inputImages: 2, toolImages: 7, imageBytes: 98765, image_url: 'data:image/private',
    modelEcho: 'different', effortEcho: 'private', toolCalls: 1, reasoningItems: 3,
    reasoningFallback: 'private', separateImages: true, encrypted_content: 'private' });
  diagnostics.record('drawing', 'retrying', { cause: 'vision', inputImages: -1, imageBytes: 'private' });
  const archive = unzipSync(diagnostics.archive({ version: '1.0.0' }));
  const report = JSON.parse(strFromU8(archive['report.json']));
  const summary = strFromU8(archive['summary.txt']);
  assert.deepEqual(Object.fromEntries(Object.entries(report.events[0]).filter(([key]) => key.startsWith('stream') || key === 'transport')),
    { transport: 'sse', streamEvents: 12, streamDeltas: 8, streamChars: 9021, streamAttempts: 5,
      streamSaved: 3, streamSkipped: 1, streamRejected: 1 });
  assert.match(summary, /SSE/);
  assert.match(summary, /参数增量 8/);
  assert.match(summary, /输入图 2.*工具截图 7.*图片合计 98765 B/);
  assert.match(summary, /工具调用 1.*带回推理项 3.*模型回显不同.*工具截图单独附图/);
  assert.equal(report.events[0].effortEcho, undefined);
  assert.equal(report.events[0].reasoningFallback, undefined);
  assert.equal(report.events[1].cause, 'vision');
  assert.equal(report.events[1].inputImages, undefined);
  assert.doesNotMatch(JSON.stringify(report), /private|<svg/);
  diagnostics.close();
});
