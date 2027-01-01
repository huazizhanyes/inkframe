const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const fs = require('node:fs/promises');
const { runDirectDrawing, partialPreview, directInput, relayFailure, validateDirectRelay } = require('../desktop/drawing-relay.cjs');
const { refinementFrame } = require('../desktop/drawing-preview.cjs');
const { drawingFailure } = require('../desktop/drawing-retry.cjs');
const { drawingProjectForProvider, openDrawingThread } = require('../desktop/drawing-threads.cjs');
const { readSvg } = require('../desktop/svg.cjs');
const { digest } = require('../desktop/drawing-review.cjs');
const { checkCanvas } = require('../desktop/drawing-vision.cjs');
const { lockedDrawingSelection, projectModelBinding } = require('../desktop/reasoning.cjs');

test('durable project model binding outranks stale paused-task and toolbar overrides', () => {
  const provider = 'relay';
  const task = { phase: 'waiting', model: 'gpt-6.2-sol', effort: 'medium',
    resumeSelection: { model: 'gpt-6.3-astra', effort: 'high' } };
  const recovery = { provider, model: 'gpt-6.2-sol', effort: 'medium',
    resumeSelection: { model: 'gpt-6.3-astra', effort: 'high' } };
  const project = { versions: [{ model: 'gpt-6.1-sol', effort: 'low' }],
    drawingRetry: { model: 'gpt-6.2-sol', effort: 'medium', resumeSelection: { model: 'gpt-6.3-astra', effort: 'high' } } };
  assert.equal(projectModelBinding(project).model, 'gpt-6.2-sol');
  assert.deepEqual(lockedDrawingSelection(task, recovery, provider, project), {
    model: 'gpt-6.2-sol', effort: 'medium',
  });
  assert.deepEqual(lockedDrawingSelection(null, recovery, provider, project), { model: recovery.model, effort: 'medium' });
  assert.equal(lockedDrawingSelection(null, null, provider, { versions: [{ model: null }] }), null);
  assert.equal(projectModelBinding({ versions: [{ model: null }, ...project.versions] }).model, 'gpt-6.1-sol');
  project.modelBinding = { model: 'gpt-6.1-sol', effort: 'low' };
  assert.equal(lockedDrawingSelection(task, recovery, provider, project).model, 'gpt-6.1-sol');
  assert.equal(lockedDrawingSelection(task, recovery, 'other', project).model, 'gpt-6.1-sol');
});

async function endpoint(t, handle) {
  const server = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    await handle(JSON.parse(Buffer.concat(chunks)), res);
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => { server.closeAllConnections(); return new Promise(resolve => server.close(resolve)); });
  return 'http://127.0.0.1:' + server.address().port;
}

const tool = { name: 'inkframe_render', description: 'render', inputSchema: {
  type: 'object', properties: { svg: { type: 'string' } }, required: ['svg'], additionalProperties: false,
} };

test('direct relay converts local images, loops tool calls, and sends tool output', async t => {
  const image = path.join(await fs.mkdtemp(path.join(os.tmpdir(), 'inkframe-relay-')), 'ref.png');
  t.after(() => fs.rm(path.dirname(image), { recursive: true, force: true }));
  await fs.writeFile(image, Buffer.from('png-bytes'));
  const requests = [];
  const streamStats = [];
  const base = await endpoint(t, async (body, res) => {
    requests.push(body);
    res.writeHead(200, { 'Content-Type': 'application/json' });
    if (requests.length === 1) {
      res.end(JSON.stringify({ output: [{ type: 'function_call', call_id: 'call-1', name: 'inkframe_render', arguments: JSON.stringify({ svg: '<svg/>' }) }] }));
    } else {
      res.end(JSON.stringify({ output: [{ type: 'message', content: [{ type: 'output_text', text: '{"status":"pass"}' }] }] }));
    }
  });
  const result = await runDirectDrawing({
    baseUrl: base, key: 'secret', model: 'drawing-model', effort: 'high',
    input: [{ type: 'text', text: '画图' }, { type: 'localImage', path: image }], tool,
    onStream: metrics => streamStats.push(metrics),
    onTool: async () => ({ success: true, contentItems: [
      { type: 'inputText', text: '已保存。' },
      { type: 'inputImage', imageUrl: 'data:image/png;base64,preview' },
    ] }),
  });
  assert.equal(result.text, '{"status":"pass"}');
  assert.equal(requests.length, 2);
  assert.equal(requests[0].tools[0].strict, false);
  assert.equal(requests[0].store, false);
  assert.equal(requests[0].stream, true);
  assert.equal(requests[1].input.at(-1).call_id, 'call-1');
  assert.equal(requests[1].previous_response_id, undefined);
  assert.equal(requests[0].input[0].content[1].type, 'input_image');
  assert.match(requests[0].input[0].content[1].image_url, /^data:image\/png;base64,/);
  assert.equal(requests[1].input.at(-1).type, 'function_call_output');
  assert.equal(streamStats[0].transport, 'json');
  assert.equal(streamStats[0].deltaEvents, 0);
  assert.equal(streamStats[0].attempts, 0);
  assert.equal(streamStats[0].inputImages, 1);
  assert.equal(streamStats[0].imageBytes, 9);
  assert.equal(streamStats[1].toolImages, 1);
  assert.deepEqual(requests[1].input.at(-1).output, [
    { type: 'input_text', text: '已保存。' },
    { type: 'input_image', image_url: 'data:image/png;base64,preview', detail: 'high' },
  ]);
});

test('stateless drawing preserves ordered encrypted context, phase and call IDs across SSE and JSON', async t => {
  const requests = [], events = [], usage = [];
  const reasoning = { type: 'reasoning', id: 'rs_1', summary: [], encrypted_content: 'opaque-test' };
  const message = { type: 'message', role: 'assistant', phase: 'commentary', content: [{ type: 'output_text', text: 'working' }] };
  const call = { type: 'function_call', name: tool.name, arguments: '{}', id: 'fc_1', call_id: 'call_1' };
  const baseUrl = await endpoint(t, (body, res) => {
    const n = requests.push(body);
    if (n === 1) {
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      for (const e of [
        { type: 'response.output_item.done', output_index: 0, item: reasoning },
        { type: 'response.completed', response: { status: 'completed', model: 'other', reasoning: { effort: 'medium' },
          output: [message, call], usage: { output_tokens: 9, output_tokens_details: { reasoning_tokens: 3 } } } },
      ]) res.write('data: ' + JSON.stringify(e) + '\n\n');
      return res.end();
    }
    res.end(JSON.stringify({ model: 'test', output: n === 2
      ? [{ ...reasoning, id: 'rs_2' }, { type: 'reasoning', id: 'unusable' }, { ...call, call_id: 'call_2', id: 'fc_2' }]
      : [{ type: 'message', content: [{ text: 'done' }] }] }));
  });
  await runDirectDrawing({ baseUrl, tool, key: 'dummy', model: 'test', effort: 'high', input: [{ type: 'text', text: 'paint' }],
    onTool: async () => ({ contentItems: [{ type: 'inputText', text: 'saved' }] }),
    onStream: e => events.push(e), onUsage: u => usage.push(u) });
  assert.deepEqual(requests[1].input.slice(1, 4), [reasoning, message, call]);
  assert.equal(requests[1].input.at(-1).call_id, call.call_id);
  assert.deepEqual(requests[2].input.slice(0, 5), requests[1].input);
  assert.equal(requests[2].input[5].id, 'rs_2');
  assert.equal(requests[2].input[6].call_id, 'call_2');
  assert.equal(events[0].modelEcho, 'different');
  assert.equal(events[0].effortEcho, 'different');
  assert.equal(events[1].modelEcho, 'same');
  assert.equal(events[1].effortEcho, 'unknown');
  assert.equal(events[2].reasoningItems, 2);
  assert.equal(usage[0].reasoning, 3);
  assert.doesNotMatch(JSON.stringify(events), /opaque-test|working/);
});

test('only explicit relay incompatibilities adapt history, keeping screenshots and executing each tool once', async t => {
  const requests = [], events = [], calls = [];
  const baseUrl = await endpoint(t, (body, res) => {
    const n = requests.push(body);
    if (n === 2 || n === 3) return res.writeHead(n === 2 ? 400 : 422).end(JSON.stringify({
      error: { message: n === 2 ? 'invalid_encrypted_content' : 'function_call_output must be a string' },
    }));
    res.end(JSON.stringify({ output: n === 5 ? [{ type: 'message', content: [{ text: 'ok' }] }] : [
      { type: 'reasoning', encrypted_content: 'opaque', summary: [] },
      { type: 'function_call', name: tool.name, arguments: '{}', call_id: 'call_' + n },
    ] }));
  });
  const url = 'data:image/png;base64,QUJD';
  const result = await runDirectDrawing({ baseUrl, tool, key: 'dummy', model: 'test', input: [{ type: 'text', text: 'paint' }],
    onStream: e => events.push(e), onTool: async id => {
      calls.push(id);
      return { contentItems: [{ type: 'inputText', text: 'saved' }, { type: 'inputImage', imageUrl: url }] };
    } });
  assert.equal(result.rounds, 3);
  assert.deepEqual(calls, ['call_1', 'call_4']);
  assert.equal(requests[2].input.some(i => i.type === 'reasoning'), false);
  assert.equal(requests[3].input.at(-2).output, 'saved');
  assert.equal(requests[3].input.at(-1).content.at(-1).image_url, url);
  assert.equal(requests[4].input.at(-1).role, 'user');
  assert.equal(events.at(-1).reasoningFallback, true);
  assert.equal(events.at(-1).separateImages, true);
  assert.equal(events.at(-1).inputImages, 2);
});

test('incompatible chat envelopes, unrelated errors and a broken SSE stream never replay a request', async t => {
  let n = 0;
  const baseUrl = await endpoint(t, (body, res) => {
    if (++n === 1) return res.end(JSON.stringify({ choices: [{ message: { content: 'wrong protocol' } }] }));
    if (n === 2) return res.writeHead(503).end(JSON.stringify({ error: { message: 'invalid_encrypted_content' } }));
    res.writeHead(200, { 'Content-Type': 'text/event-stream' }).end('data: {"type":"response.created"}\n\n');
  });
  const send = () => runDirectDrawing({ baseUrl, tool, key: 'dummy', model: 'test', input: [] });
  await assert.rejects(send, /Chat Completions/);
  await assert.rejects(send, /503/);
  await assert.rejects(send, /提前结束/);
  assert.equal(n, 3);
});

test('drawing connection test checks the actual built-in sample instead of accepting arbitrary text', async t => {
  let n = 0;
  const baseUrl = await endpoint(t, (_, res) => {
    const text = ['OK', '没有收到图片', '橙色的橘子'][n++];
    res.end(JSON.stringify({ output: [{ type: 'message', content: [{ text }] }] }));
  });
  const send = () => validateDirectRelay({ baseUrl }, 'dummy', path.join(__dirname, '../resources/demo/orange-reference.png'), 'test');
  await assert.rejects(send, /未能识别/);
  await assert.rejects(send, /未能识别/);
  await send();
});

test('a missing-image review reattaches the source and the latest screenshots in a user message only once', async t => {
  const folder = await fs.mkdtemp(path.join(os.tmpdir(), 'inkframe-vision-'));
  t.after(() => fs.rm(folder, { recursive: true, force: true }));
  const file = path.join(folder, 'original.png');
  await fs.writeFile(file, 'source');
  const requests = [], retries = [], stats = [];
  const baseUrl = await endpoint(t, (body, res) => {
    requests.push(body);
    const output = requests.length === 1
      ? [{ type: 'function_call', call_id: 'r1', name: tool.name, arguments: '{}' }]
      : [{ type: 'message', content: [{ type: 'output_text', text: JSON.stringify({
        status: 'needs_work', notes: '工具返回了截图结果，但本轮未能查看截图内容。原参考图未出现在可用素材中。' }) }] }];
    res.end(JSON.stringify({ output }));
  });
  await assert.rejects(runDirectDrawing({
    baseUrl, key: 'local', model: 'test', tool, input: [{ type: 'localImage', path: file }],
    onStream: data => stats.push(data), onVisionRetry: reason => retries.push(reason),
    onTool: async () => ({ contentItems: [{ type: 'inputImage', imageUrl: 'data:image/png;base64,QUJD' }] }),
  }), /仍无法查看/);
  assert.deepEqual(retries, ['vision']);
  assert.equal(requests.length, 3);
  const last = requests.at(-1).input.at(-1);
  assert.equal(last.role, 'user');
  assert.deepEqual(last.content.filter(i => i.type === 'input_image').map(i => i.image_url),
    [requests[0].input[0].content[0].image_url, 'data:image/png;base64,QUJD']);
  assert.equal(stats.at(-1).inputImages, 3);
  assert.equal(stats.at(-1).toolImages, 1);
  assert.equal(stats.at(-1).imageBytes, 18);
});

test('standalone inspection only adds the original to the comparison on a visual retry', async t => {
  const folder = await fs.mkdtemp(path.join(os.tmpdir(), 'inkframe-inspect-'));
  t.after(() => fs.rm(folder, { recursive: true, force: true }));
  const comparison = path.join(folder, 'comparison.png'), reference = path.join(folder, 'reference.png');
  await fs.writeFile(comparison, 'pair');
  await fs.writeFile(reference, 'original');
  const requests = [];
  const baseUrl = await endpoint(t, (body, res) => {
    const text = requests.push(body) === 1 ? 'INKFRAME_IMAGE_UNAVAILABLE' : '{"status":"pass"}';
    res.end(JSON.stringify({ output: [{ type: 'message', content: [{ type: 'output_text', text }] }] }));
  });
  const result = await runDirectDrawing({ baseUrl, key: 'local', model: 'test', referenceForRetry: reference,
    input: [{ type: 'localImage', path: comparison }] });
  assert.equal(result.rounds, 2);
  assert.equal(requests[0].input[0].content.length, 1);
  assert.deepEqual(requests[1].input.at(-1).content.filter(i => i.type === 'input_image')
    .map(i => Buffer.from(i.image_url.split(',')[1], 'base64').toString()), ['pair', 'original']);
});

test('a wrong-size canvas can be corrected without saving the bad draft or retrying ordinary review feedback', async t => {
  const folder = await fs.mkdtemp(path.join(os.tmpdir(), 'inkframe-canvas-'));
  t.after(() => fs.rm(folder, { recursive: true, force: true }));
  const file = path.join(folder, 'original.png');
  await fs.writeFile(file, 'ref');
  const requests = [], saved = [], retries = [];
  const baseUrl = await endpoint(t, (body, res) => {
    const n = requests.push(body);
    const svg = canvas(layer('face')).replace('24 24', n === 1 ? '512 512' : '762 1647');
    const output = n < 3
      ? [{ type: 'function_call', call_id: 'r' + n, name: tool.name, arguments: JSON.stringify({ svg }) }]
      : [{ type: 'message', content: [{ type: 'output_text', text: '{"status":"needs_work","notes":"与原图仍有偏差，缺少裙摆细节。"}' }] }];
    res.end(JSON.stringify({ output }));
  });
  const result = await runDirectDrawing({ baseUrl, key: 'local', model: 'test', tool, input: [{ type: 'localImage', path: file }],
    onVisionRetry: reason => retries.push(reason),
    onTool: async (_, { svg }) => {
      checkCanvas(readSvg(svg), { width: 762, height: 1647 });
      saved.push(svg);
      return { contentItems: [] };
    },
  });
  assert.deepEqual(retries, ['canvas']);
  assert.equal(saved.length, 1);
  assert.match(saved[0], /762 1647/);
  assert.match(requests[1].input.at(-2).output[0].text, /画布/);
  assert.equal(requests[1].input.at(-1).content[1].type, 'input_image');
  assert.equal(result.rounds, 3);
  assert.equal(JSON.parse(result.text).status, 'needs_work');
});

test('a rejected draft may switch to remaining within the same conversation without repeating the request', async t => {
  const calls = [], requests = [];
  const first = { type: 'function_call', call_id: 'bad', name: tool.name,
    arguments: JSON.stringify({ svg: canvas(layer('a') + layer('a')) }) };
  const rest = { ...first, call_id: 'rest', arguments: JSON.stringify({ remaining: layer('b') }) };
  const baseUrl = await endpoint(t, (body, res) => {
    const n = requests.push(body);
    res.end(JSON.stringify({ output: [n === 1 ? first : n === 2 ? rest : { type: 'message', content: [{ text: 'ok' }] }] }));
  });
  const nextTool = require('../desktop/drawing-stream.cjs').continuationTool(tool);
  const result = await runDirectDrawing({ baseUrl, key: 'dummy', model: 'test', tool, input: [],
    onTool: async (id, args) => {
      calls.push(id);
      if (args.svg) readSvg(args.svg);
      assert.equal(args.remaining, layer('b'));
      return { contentItems: [{ type: 'inputText', text: 'saved' }] };
    },
    onToolError(error, args) {
      assert.equal(error.duplicateId, true);
      assert.equal(args.svg, JSON.parse(first.arguments).svg);
      return { tool: nextTool, hint: '已保留图层 a，请用 remaining 补画。' };
    },
  });
  assert.equal(result.text, 'ok');
  assert.equal(requests.length, 3);
  assert.deepEqual(calls, ['bad', 'rest']);
  assert.equal(requests[0].tools[0].parameters.properties.remaining, undefined);
  assert.equal(requests[1].tools[0].parameters.properties.remaining.type, 'string');
  assert.equal(requests[1].input.at(-1).call_id, 'bad');
  assert.match(requests[1].input.at(-1).output[0].text, /已保留图层 a/);
  assert.equal(requests[2].input.at(-1).call_id, 'rest');
});

test('a completed SSE tool call without argument deltas is recorded as non-live preview delivery', async t => {
  const call = { type: 'function_call', id: 'item-1', call_id: 'call-1', name: 'inkframe_render',
    arguments: JSON.stringify({ svg: canvas(layer('a') + layer('b')) }) };
  let request = 0;
  const base = await endpoint(t, async (_body, res) => {
    if (++request > 1) {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ output: [{ type: 'message', content: [{ type: 'output_text', text: '{"status":"pass"}' }] }] }));
      return;
    }
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    const events = [
      { type: 'response.output_item.done', output_index: 0, item: call },
      { type: 'response.completed', response: { status: 'completed', output: [call] } },
    ];
    res.end(events.map(event => 'data: ' + JSON.stringify(event) + '\n\n').join(''));
  });
  const frames = [], stats = [];
  await runDirectDrawing({ baseUrl: base, key: 'secret', model: 'drawing-model',
    input: [{ type: 'text', text: '画图' }], tool,
    onPartial: svg => { frames.push(svg); return true; }, onStream: metrics => stats.push(metrics),
    onTool: async () => ({ contentItems: [] }),
  });
  assert.deepEqual(frames, []);
  assert.equal(stats[0].transport, 'sse');
  assert.equal(stats[0].events, 2);
  assert.equal(stats[0].deltaEvents, 0);
  assert.equal(stats[0].attempts, 0);
});

test('direct retries distinguish a relay pool outage from user action', () => {
  for (const message of ['绘制中转站 HTTP 503 · no available accounts', '绘制中转站 HTTP 503 · upstream 401 quota exceeded',
    '对话连接提前结束，请检查渠道任务记录。', 'fetch failed', 'terminated UND_ERR_SOCKET', 'no healthy upstream', '无可用账号']) {
    assert.equal(drawingFailure(message), 'temporary', message);
  }
  assert.equal(drawingFailure('绘制中转站 HTTP 429 · insufficient_quota'), 'quota');
  assert.equal(drawingFailure('绘制中转站 HTTP 401 · invalid api key'), 'credentials');
  assert.equal(drawingFailure('绘制中转站 HTTP 400 · invalid model'), 'other');
});

const canvas = groups => '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24">' + groups + '</svg>';
const layer = (id, color = 'red') => '<g id="' + id + '"><rect width="10" height="10" fill="' + color + '"/></g>';

test('legacy relay threads stay archived and cannot be resumed in a local account', async () => {
  const previous = { id: 'old-relay', provider: 'recommended:https://example.org/' };
  const local = { id: 'mine', provider: 'local', renderTool: true };
  const project = { drawingThread: previous, drawingThreads: [local], versions: [{ thread: previous.id, provider: previous.provider }] };
  const migrated = drawingProjectForProvider(project, 'local');
  assert.equal(project.drawingThread, previous);
  assert.equal(migrated.drawingThread, undefined);
  assert.deepEqual(migrated.drawingThreads, [local, previous]);
  const resumed = await openDrawingThread(null, migrated, 'local', {}, new Set([local.id]));
  assert.equal(resumed.id, local.id);
  const switchedBack = drawingProjectForProvider({ ...migrated, drawingThread: local }, previous.provider);
  assert.equal((await openDrawingThread(null, switchedBack, previous.provider, {}, new Set([previous.id]))).id, previous.id);
  assert.equal(drawingProjectForProvider(project, previous.provider), project);
  const other = 'custom:https://other.example/';
  const created = await openDrawingThread({ request: async method => {
    assert.equal(method, 'thread/start');
    return { thread: { id: 'new-relay' } };
  } }, drawingProjectForProvider(project, other), other, {}, new Set());
  assert.equal(created.provider, other);
  assert.equal(created.created, true);
  const pending = { ...project, drawingRetry: { thread: previous.id, provider: previous.provider } };
  assert.equal(drawingProjectForProvider(pending, 'local'), pending);
  await assert.rejects(openDrawingThread(null, pending, 'local', {}, new Set()), { code: 'DRAWING_RESUME_FAILED' });
});

test('stream and JSON errors retain their status and billing codes for the retry decision', () => {
  assert.equal(relayFailure({ type: 'response.completed', response: { status: 'completed', error: null } }), '');
  assert.equal(drawingFailure(relayFailure({ error: { code: 'insufficient_quota', message: 'limit' } }, 429)), 'quota');
  assert.equal(drawingFailure(relayFailure({ type: 'response.failed', response: {
    error: { status_code: 503, message: 'upstream 401' },
  } })), 'temporary');
  assert.equal(drawingFailure(relayFailure({ status: 'failed', error: { code: 'server_error' } })), 'temporary');
  assert.equal(drawingFailure(relayFailure({ type: 'error', code: 'invalid_api_key' })), 'credentials');
  assert.equal(drawingFailure(relayFailure({ type: 'response.incomplete', response: {} })), 'temporary');
  for (const reason of ['max_output_tokens', 'content_filter']) {
    const failure = relayFailure({ status: 'incomplete', incomplete_details: { reason } });
    assert.ok(failure);
    assert.equal(drawingFailure(failure), 'other');
  }
});

test('streamed tool previews stop at closed groups, even with fragmented strings', async () => {
  const frames = [];
  const feed = partialPreview(svg => frames.push(svg));
  const args = JSON.stringify({ previewOnly: true, svg: canvas(layer('a') + layer('b')) });
  const boundary = args.indexOf('</g>') + 2;
  const event = delta => ({ type: 'response.function_call_arguments.delta', delta });
  feed({ type: 'response.output_text.delta', delta: args });
  feed(event(args.slice(0, boundary)));
  assert.equal(frames.length, 0);
  feed(event(args.slice(boundary, boundary + 8)));
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(frames, [canvas(layer('a'))]);
  assert.deepEqual(readSvg(frames[0]).layers.map(item => item.id), ['a']);
});

test('refinement previews preserve remaining layers and skip mismatched canvases', () => {
  const original = canvas(layer('room') + layer('desk') + layer('tools'));
  const update = canvas(layer('room', 'blue') + layer('shelf'));
  const merged = refinementFrame(original, update);
  assert.deepEqual(readSvg(merged).layers.map(item => item.id), ['room', 'shelf', 'desk', 'tools']);
  assert.match(merged, /fill="blue"/);
  assert.equal(refinementFrame(original, update.replace('24 24', '12 12')), null);
  assert.equal(refinementFrame(original, canvas(layer('desk'))), null);
  const reordered = refinementFrame(original, canvas(layer('room', 'blue') + layer('tools', 'green') + layer('desk', 'yellow')));
  assert.deepEqual(readSvg(reordered).layers.map(l => l.id), ['room', 'desk', 'tools']);
  assert.match(reordered, /id="tools"><rect[^>]*fill="green"/);
});

test('a direct edit includes the selected layer and full base hash, never an unrelated project file', async t => {
  const cwd = await fs.mkdtemp(path.join(os.tmpdir(), 'inkframe-edit-'));
  t.after(() => fs.rm(cwd, { recursive: true, force: true }));
  const base = canvas(layer('body') + layer('mouth'));
  const candidate = canvas(layer('body') + layer('mouth', 'blue'));
  await fs.writeFile(path.join(cwd, 'base.svg'), base);
  await fs.writeFile(path.join(cwd, 'candidate.svg'), candidate);
  await fs.writeFile(path.join(cwd, 'other.svg'), 'other-file-data');
  const stage = { cwd, base: { id: 'v1' } };
  const task = { stage, layer: 'mouth' };
  const [edit] = await directInput([], task);
  assert.ok(edit.text.includes(digest(base)));
  assert.match(edit.text, /id="mouth"/);
  assert.doesNotMatch(edit.text, /id="body"|other-file-data/);
  const [inspect] = await directInput([], { ...task, hasCandidate: true, retry: { review: 'inspect' } });
  assert.ok(inspect.text.includes(digest(candidate)));
  assert.match(inspect.text, /fill="blue"/);
  const verify = [{ type: 'text', text: 'review' }];
  assert.deepEqual(await directInput(verify, { ...task, hasCandidate: true, retry: { review: 'verify' } }), verify);
});

test('direct input carries the complete large base and uses candidate plus skill on recovery', async t => {
  const cwd = await fs.mkdtemp(path.join(os.tmpdir(), 'inkframe-draft-'));
  t.after(() => fs.rm(cwd, { recursive: true, force: true }));
  const stage = { cwd, base: { id: 'v1' }, skillPath: path.join(cwd, 'SKILL.md') };
  const base = canvas(layer('old') + ' '.repeat(33000));
  const draft = canvas(layer('new'));
  await fs.writeFile(path.join(cwd, 'base.svg'), base);
  await fs.writeFile(path.join(cwd, 'candidate.svg'), draft);
  await fs.writeFile(stage.skillPath, '---\nname: internal\n---\nfixed rules');
  assert.ok((await directInput([], { stage }))[0].text.endsWith(base));
  const result = await directInput([], { stage, hasCandidate: true });
  assert.match(result[0].text, /fixed rules/);
  assert.doesNotMatch(result[0].text, /internal/);
  assert.ok(result[1].text.endsWith(draft));
});

test('direct continuation carries only the staged skirt construction images', async t => {
  const cwd = await fs.mkdtemp(path.join(os.tmpdir(), 'inkframe-skirt-'));
  t.after(() => fs.rm(cwd, { recursive: true, force: true }));
  const front = path.join(cwd, 'skirt-front.png');
  const profile = path.join(cwd, 'skirt-profile.png');
  const skillPath = path.join(cwd, 'SKILL.md');
  await fs.writeFile(path.join(cwd, 'candidate.svg'), canvas(layer('body')));
  await fs.writeFile(skillPath, '---\nname: test\n---\ncharacter rules');
  const stage = { cwd, skillPath, skirtSheets: [front, profile] };
  const images = [{ type: 'localImage', path: front }, { type: 'localImage', path: profile }];
  const result = await directInput(images, { stage, hasCandidate: true });
  assert.deepEqual(result.slice(0, 2), images);
  assert.equal(result.filter(item => item.type === 'localImage').length, 2);
});
