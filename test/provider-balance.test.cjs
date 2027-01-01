const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { queryProviderBalance, usageEndpoint, usageSummary } = require('../desktop/provider-balance.cjs');

async function endpoint(t, handle) {
  const server = http.createServer(handle);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => {
    server.closeAllConnections();
    return new Promise(resolve => server.close(resolve));
  });
  return 'http://127.0.0.1:' + server.address().port;
}

test('builds the usage endpoint from a Codex API base URL', () => {
  assert.equal(usageEndpoint('https://relay.example/team/v1/').href, 'https://relay.example/team/v1/usage');
  assert.equal(usageEndpoint('https://relay.example/').href, 'https://relay.example/v1/usage');
});

test('queries usage with the saved key and returns a compact balance', async t => {
  let observed;
  const base = await endpoint(t, (request, response) => {
    observed = { url: request.url, authorization: request.headers.authorization };
    response.writeHead(200, { 'Content-Type': 'application/json' });
    response.end(JSON.stringify({ remaining: '12.5', unit: 'USD', planName: 'Pro' }));
  });
  const result = await queryProviderBalance(base + '/v1', 'secret-test-key');
  assert.deepEqual(observed, { url: '/v1/usage', authorization: 'Bearer secret-test-key' });
  assert.deepEqual(result, { state: 'ready', amount: 12.5, unit: 'USD', planName: 'Pro' });
});

test('recognizes wrapped usage and quota remaining responses', () => {
  assert.deepEqual(usageSummary({ data: { quota: { remaining: '65', unit: 'credits' } } }), {
    state: 'ready', amount: 65, unit: 'credits', planName: '',
  });
  assert.deepEqual(usageSummary({ quota: { limit: 100, used: 35, unit: 'credits' } }), null);
  assert.deepEqual(usageSummary({ remaining: 12 }), {
    state: 'ready', amount: 12, unit: '额度', planName: '',
  });
});

test('keeps unsupported endpoints and rejected keys as separate UI states', async t => {
  const base = await endpoint(t, (_request, response) => response.writeHead(404).end());
  assert.deepEqual(await queryProviderBalance(base + '/v1', 'key'), { state: 'unsupported' });
  const unauthorized = await queryProviderBalance(base + '/v1', 'key', async () => new Response('', { status: 401 }));
  assert.deepEqual(unauthorized, { state: 'unavailable' });
});

test('only successful, numeric balances can produce a zero balance notice', () => {
  assert.equal(usageSummary({ data: { remaining: '0.00' } }).amount, 0);
  assert.equal(usageSummary({ balance: 0.004 }).amount, 0.004);
  for (const body of [
    { balance: '' }, { balance: null }, { success: false, balance: 0 },
    { code: 403, data: { remaining: 0 } }, { data: { error: 'unavailable', balance: 0 } },
    { isValid: false, data: { remaining: 0 } },
  ]) assert.equal(usageSummary(body), null);
});

test('usage errors distinguish a quota refusal, an invalid key and an upstream outage', async () => {
  const check = (status, code) => queryProviderBalance('https://relay.example/', 'test',
    async () => Response.json({ error: { code }, balance: 0 }, { status }));
  assert.deepEqual(await check(403, 'insufficient_balance'), { state: 'quota' });
  assert.deepEqual(await check(403, 'invalid_api_key'), { state: 'invalid' });
  assert.deepEqual(await check(403, 'forbidden'), { state: 'unavailable' });
  assert.deepEqual(await check(503, 'invalid_api_key'), { state: 'error' });
});
