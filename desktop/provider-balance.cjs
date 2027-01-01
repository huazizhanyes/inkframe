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
  if (!data || typeof data !== 'object' || data.isValid === false || body.isValid === false
      || body.success === false || body.error || data.error || Number(body.code) >= 400) return null;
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

// A relay may report an empty account as HTTP 403. A missing usage
// permission alone says nothing about whether the key can draw.
function relayRejection(status, body) {
  if (status >= 500 || status === 404 || status === 405) return '';
  const error = body?.error ?? body;
  const detail = [error?.code, error?.type, error?.message, body?.code, body?.message,
    typeof error === 'string' && error].filter(Boolean).join(' ');
  if (status === 402 || /insufficient[_ ](?:quota|balance|credits)|(?:quota|balance)[_ ](?:exhausted|insufficient)|(?:余额|额度)不足|欠费/i.test(detail)) return 'quota';
  if (/invalid[_ ](?:api[_ ]?)?key|(?:api[_ ]?)?key[_ ](?:invalid|revoked|expired|not[_ ]found)|无效的?\s*(?:API\s*)?密钥|密钥(?:无效|已失效|已过期)/i.test(detail)) return 'invalid';
  return status === 401 ? 'unauthorized' : '';
}

async function queryProviderBalance(baseUrl, key, request = fetch, timeoutMs = usageTimeout) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await request(usageEndpoint(baseUrl), {
      method: 'GET',
      headers: { Accept: 'application/json', Authorization: 'Bearer ' + key },
      redirect: 'error',
      signal: controller.signal,
    });
    if (response.status === 404 || response.status === 405) return { state: 'unsupported' };
    const text = await readLimited(response);
    let body;
    try { body = JSON.parse(text); } catch { body = text; }
    const rejection = relayRejection(response.status, body);
    if (rejection === 'quota' || rejection === 'invalid') return { state: rejection };
    if (response.status === 401 || response.status === 403) return { state: 'unavailable' };
    if (!response.ok) return { state: 'error' };
    return usageSummary(body) ?? { state: 'unsupported' };
  } catch {
    return { state: 'error' };
  } finally {
    clearTimeout(timeout);
  }
}

module.exports = { queryProviderBalance, usageEndpoint, usageSummary, relayRejection };
