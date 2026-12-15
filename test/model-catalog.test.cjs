const test = require('node:test');
const assert = require('node:assert/strict');
const { createServer } = require('node:http');
const { drawingCatalog, discover } = require('../desktop/model-catalog.cjs');
const sol = { id: 'gpt-6.2-sol', name: 'Sol', image: true, efforts: ['medium', 'high'] };
const astra = { id: 'gpt-6.3-astra', image: true };

test('manual Codex refresh merges new IDs, retains picker results for drawing and isolates account switches', async t => {
  let calls = 0;
  const server = { models: async () => [sol], refreshModels: async () => {
    if (++calls > 1) throw new Error('offline');
    return [astra];
  } };
  const list = (refresh = false, fingerprint = 'a') => drawingCatalog(server, fingerprint, { refresh });
  assert.deepEqual((await list()).models, [sol]);
  const [fresh, shared] = await Promise.all([list(true), list(true)]);
  assert.deepEqual(fresh.models, [sol, { ...astra, efforts: ['low', 'medium', 'high', 'xhigh'] }]);
  assert.equal(fresh, shared);
  assert.equal(await list(), fresh);
  assert.equal(calls, 1);
  const later = Date.now() + 20 * 60000;
  t.mock.method(Date, 'now', () => later);
  assert.deepEqual((await list()).models, fresh.models);
  const failed = await list(true);
  assert.match(failed.warning, /保留/);
  assert.deepEqual(failed.models, fresh.models);
  assert.deepEqual((await list(false, 'b')).models, [sol]);
});

test('relay models use the configured path, filter media-only models, preserve capabilities and fall back without redirects', async t => {
  const urls = [];
  let redirect = false;
  const http = createServer((req, res) => {
    urls.push(req.url);
    if (redirect) return res.writeHead(302, { location: '/elsewhere' }).end();
    if (req.headers.authorization !== 'Bearer dummy') return res.writeHead(401).end();
    res.end(JSON.stringify({ data: [sol, astra, { ...astra, input_modalities: ['text'] }, { id: 'gpt-image-2' }, { id: 'text', input_modalities: ['text'] }] }));
  });
  await new Promise(resolve => http.listen(0, '127.0.0.1', resolve));
  t.after(() => http.close());
  const baseUrl = 'http://127.0.0.1:' + http.address().port;
  const profile = { baseUrl: baseUrl + '/openai/v1/', model: sol.id };
  const server = { models: async () => [sol, { ...astra, image: false, efforts: ['none'] }, { id: 'bundled-only' }] };
  const list = refresh => drawingCatalog(server, 'relay', { profile, getKey: async () => 'dummy', refresh });
  const result = await list(true);
  assert.deepEqual(result.models.map(item => item.id), [sol.id, astra.id, 'text']);
  assert.deepEqual(result.models[0].efforts, sol.efforts);
  assert.equal(result.models[1].image, true);
  assert.ok(result.models[1].efforts.includes('high'));
  assert.equal(result.models[2].image, false);
  assert.equal(await list(), result);
  assert.deepEqual(urls, ['/openai/v1/models']);
  assert.ok((await discover('images', baseUrl, 'dummy')).includes('gpt-image-2'));
  assert.equal(urls[1], '/v1/models');
  redirect = true;
  const failed = await list(true);
  assert.deepEqual(failed.models, result.models);
  assert.match(failed.warning, /保留/);
  assert.ok(!urls.includes('/elsewhere'));
  assert.ok(!JSON.stringify(failed).includes('dummy'));
});
