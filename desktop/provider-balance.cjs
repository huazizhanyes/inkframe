const usageTimeout = 12000;
const responseLimit = 64 * 1024;

function usageEndpoint(baseUrl) {
  const url = new URL(baseUrl);
  const basePath = url.pathname.replace(/\/v1\/?$/i, '').replace(/\/+$/, '');
  url.pathname = (basePath || '') + '/v1/usage';
  return url;
}

function number(value) {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value !== 'string' || !value.trim() || !/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/.test(value.trim())) return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function usageSummary(body) {
  const data = body?.data && typeof body.data === 'object' ? body.data : body;
  if (!data || typeof data !== 'object' || data.isValid === false) return null;
  const balance = number(data.remaining) ?? number(data.quota?.remaining)
    ?? number(data.balance) ?? number(data.available_balance);
  if (balance === null) return null;
  const unit = data.unit ?? data.quota?.unit;
  return {
    state: 'ready',
    amount: balance,
    unit: typeof unit === 'string' && unit.trim() ? unit.trim().slice(0, 12) : '额度',
    planName: typeof data.planName === 'string' ? data.planName.slice(0, 64) : '',
  };
}

async function readLimited(response) {
  const reader = response.body?.getReader();
  if (!reader) return '';
  const chunks = [];
  let size = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > responseLimit) {
      await reader.cancel();
      return null;
    }
    chunks.push(Buffer.from(value));
  }
  return Buffer.concat(chunks).toString('utf8');
}

async function queryProviderBalance(baseUrl, key, request = fetch) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), usageTimeout);
  try {
    const response = await request(usageEndpoint(baseUrl), {
      method: 'GET',
      headers: { Accept: 'application/json', Authorization: 'Bearer ' + key },
      redirect: 'error',
      signal: controller.signal,
    });
    if (response.status === 404 || response.status === 405) return { state: 'unsupported' };
    if (response.status === 401 || response.status === 403) return { state: 'unavailable' };
    if (!response.ok) return { state: 'error' };
    const text = await readLimited(response);
    if (text === null) return { state: 'unsupported' };
    let body;
    try { body = JSON.parse(text); } catch { return { state: 'unsupported' }; }
    return usageSummary(body) ?? { state: 'unsupported' };
  } catch {
    return { state: 'error' };
  } finally {
    clearTimeout(timeout);
  }
}

module.exports = { queryProviderBalance, usageEndpoint, usageSummary };
