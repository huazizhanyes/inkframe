const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { buildContext, requestAgent, requestRelayAgent } = require('../desktop/image-agent.cjs');

async function endpoint(t, handle) {
  const server = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    handle(JSON.parse(Buffer.concat(chunks)), res, req.url);
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => { server.closeAllConnections(); return new Promise(resolve => server.close(resolve)); });
  return 'http://127.0.0.1:' + server.address().port;
}
const history = [
  { id: 'a', status: 'done', prompt: '两个方案', text: '1. 云 2. 橘子' },
  { id: 'b', status: 'done', prompt: '画第二种', ext: 'png', source: { input: true, id: 'b' } },
  { id: 'c', status: 'done', prompt: '把橘子改成蓝色', ext: 'png' },
  { id: 'd', status: 'error', prompt: '失败回合' },
];
const view = async () => 'data:image/jpeg;base64,YQ==';
const contextFor = () => buildContext(history, '回到第一张图，加一片叶子', null, view, false);
const baseOptions = { key: 'mock', model: 'conversation-model', progress() {} };
function event(res, value) { res.write('data: ' + JSON.stringify(value) + '\r\n\r\n'); }

test('separates spoken proposals, generated versions and user uploads, and honors detached history', async () => {
  const context = await contextFor();
  assert.deepEqual(context.refs.get('upload1'), { input: true, id: 'b' });
  assert.deepEqual(context.refs.get('image1'), { id: 'b' });
  assert.deepEqual(context.refs.get('image2'), { id: 'c' });
  assert.equal(context.defaultSource, 'image2');
  assert(context.input.some(m => m.content === history[0].text));
  assert(!JSON.stringify(context.input).includes('失败回合'));
  const detached = await buildContext(history, '重新画', null, view, true);
  assert.equal(detached.refs.size, 0);
  assert.equal(detached.defaultSource, undefined);
  assert(!detached.input.at(-1).content.some(p => p.type === 'input_image'));
});

test('previous template instructions do not leak into later image requests or the catalog', async () => {
  const prompt = '长篇排版规则和画风细节';
  const template = { extra: '古镇', style: '国风动画', setting: { name: '五视角设定图' } };
  const turn = { ...history[1], prompt, template, renderPrompt: '编辑原图。' + prompt };
  const context = await buildContext([turn], '画一幅街景', null, view, false);
  assert.equal(context.input[0].content, '古镇 · 国风动画 · 五视角设定图');
  assert.doesNotMatch(JSON.stringify(context.input), /长篇排版规则/);
  assert.equal(context.input.at(-1).content.at(-1).text, '画一幅街景');
});

test('mixed Chat Completions accepts fragmented tool calls and selects the first of two images', async t => {
  const context = await contextFor();
  let observed;
  const base = await endpoint(t, (body, res, url) => {
    observed = { url, body };
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    for (const fragment of ['{"prompt":"加一片叶子",','"source":"image1"}']) {
      event(res, { choices: [{ delta: { tool_calls: [{ index: 0, function: { name: fragment.startsWith('{') ? 'render_image' : '', arguments: fragment } }] } }] });
    }
    res.end('data: [DONE]\r\n\r\n');
  });
  const result = await requestAgent({ ...baseOptions, protocol: 'chat', base, context });
  assert.equal(observed.url, '/chat/completions');
  assert.equal(observed.body.tool_choice, 'auto');
  assert.equal(observed.body.tools[0].function.name, 'render_image');
  assert.deepEqual(observed.body.tools[0].function.parameters.properties.source.enum, ['new', 'default', 'upload1', 'image1', 'image2']);
  assert.equal(result.renderPrompt, '加一片叶子');
  assert.equal(context.refs.get(result.source).id, 'b');
});

test('a text-only proposal offers new as the only image source', async t => {
  const context = await buildContext(history.slice(0, 1), '画第二个方案', null, view, false);
  let sources;
  const base = await endpoint(t, (body, res) => {
    sources = body.tools[0].parameters.properties.source.enum;
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ output: [{ type: 'function_call', name: 'render_image', arguments: '{"prompt":"一个橘子","source":"new"}' }] }));
  });
  const result = await requestAgent({ ...baseOptions, base, context, protocol: 'responses' });
  assert.deepEqual(sources, ['new']);
  assert.equal(result.source, 'new');
});

test('native Responses delivers progress and image events even when final output is empty', async t => {
  const context = await contextFor(), progress = [];
  const base = await endpoint(t, (_, res) => {
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    event(res, { type: 'response.output_text.delta', delta: '好' });
    event(res, { type: 'response.output_item.added', output_index: 0, item: { type: 'image_generation_call' } });
    event(res, { type: 'response.image_generation_call.generating' });
    event(res, { type: 'response.image_generation_call.partial_image', partial_image_b64: 'dGVzdA==' });
    event(res, { type: 'response.output_item.done', output_index: 0, item: { type: 'image_generation_call', result: 'b3V0' } });
    event(res, { type: 'response.completed', response: { status: 'completed', output: [] } });
    res.end();
  });
  const result = await requestAgent({ ...baseOptions, protocol: 'responses', base, context, nativeTool: { type: 'image_generation' }, progress: v => progress.push(v) });
  assert.equal(result.image, 'b3V0');
  assert.equal(progress[0].delta, '好');
  assert.deepEqual(progress[1], { phase: 'render' });
  assert(progress[2].preview.endsWith('dGVzdA=='));
  assert.equal(progress.length, 3);
});

test('rejects unknown image references and interrupted responses without resubmitting', async t => {
  const context = await contextFor();
  let requests = 0;
  const base = await endpoint(t, (_, res) => {
    if (++requests === 1) {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ output: [{ type: 'function_call', name: 'render_image', arguments: '{"prompt":"画","source":"another-chat"}' }] }));
    } else {
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      event(res, { type: 'response.output_text.delta', delta: '未完成' });
      res.end();
    }
  });
  const send = () => requestAgent({ ...baseOptions, base, context, protocol: 'responses' });
  await assert.rejects(send(), /底图不在/);
  await assert.rejects(send(), /提前结束/);
  assert.equal(requests, 2);
});

test('the default relay uses the selected conversation model and returns its image in one request', async t => {
  const context = await buildContext(history.slice(0, 1), '画第二个方案，16:9，2K', null, view, false);
  const requests = [];
  const base = await endpoint(t, (body, res) => {
    requests.push(body);
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ output: [{ type: 'image_generation_call', result: 'b3V0' }] }));
  });
  const result = await requestRelayAgent({ ...baseOptions, base, context, protocol: 'responses' }, true);
  assert.equal(result.image, 'b3V0');
  assert.equal(requests.length, 1);
  assert.equal(requests[0].model, baseOptions.model);
  assert.equal(requests[0].tool_choice, 'auto');
  assert.deepEqual(requests[0].tools, [{ type: 'image_generation', model: 'gpt-image-2.6-flare' }]);
  assert.equal(result.imageModel, 'gpt-image-2.6-flare');
  assert.match(requests[0].input.at(-1).content.at(-1).text, /16:9，2K/);
});

test('a relay without native images can still chat and keeps image capability errors for drawing requests', async t => {
  const context = await buildContext(history, '继续', null, view, true);
  let draw = false;
  const requests = [];
  const base = await endpoint(t, (body, res) => {
    const tool = body.tools[0];
    requests.push(tool.type);
    res.writeHead(tool.type === 'image_generation' ? 400 : 200, { 'Content-Type': 'application/json' });
    const output = draw
      ? [{ type: 'function_call', name: 'render_image', arguments: '{"prompt":"画一个橘子","source":"new"}' }]
      : [{ type: 'message', content: [{ text: '可以一起想画面。' }] }];
    res.end(JSON.stringify(tool.type === 'image_generation'
      ? { error: { message: 'This model does not support image generation.' } } : { output }));
  });
  const send = native => requestRelayAgent({ ...baseOptions, base, context, protocol: 'responses' }, native);
  assert.equal((await send(true)).text, '可以一起想画面。');
  draw = true;
  await assert.rejects(send(true), /does not support image generation/);
  assert.equal((await send(false)).source, 'new');
  assert.deepEqual(requests, ['image_generation', 'function', 'image_generation', 'function', 'function']);
});

test('temporary relay failures surface without another image request', async t => {
  const context = await contextFor();
  let requests = 0;
  const base = await endpoint(t, (_, res) => {
    requests++;
    res.writeHead(503, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: { message: 'Image generation is temporarily not available' } }));
  });
  await assert.rejects(requestRelayAgent({ ...baseOptions, base, context, protocol: 'responses' }, true), /temporarily not available/);
  assert.equal(requests, 1);
});

test('image context keeps up to five attached references as separate image inputs', async () => {
  const context = await buildContext([
    { status: 'done', id: 'upload-turn', prompt: '上传了两张参考图', source: [
      { id: 'upload-turn', input: true }, { id: 'upload-turn', input: true, index: 1 },
    ] },
  ], '把两张图融合成一张海报', [
    'data:image/png;base64,one', 'data:image/jpeg;base64,two', 'data:image/webp;base64,three',
  ], async source => 'thumb:' + (source.index ?? 0), false);

  assert.equal(context.hasAttachment, true);
  assert.equal(context.defaultSource, 'attached');
  assert.deepEqual([...context.refs.keys()], ['upload1', 'upload2']);
  const content = context.input.at(-1).content;
  assert.deepEqual(content.filter(part => part.type === 'input_image').map(part => part.image_url), [
    'thumb:0', 'thumb:1', 'data:image/png;base64,one', 'data:image/jpeg;base64,two', 'data:image/webp;base64,three',
  ]);
  assert.equal(content.filter(part => part.type === 'input_image').length, 5);
});
