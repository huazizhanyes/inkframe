const { providerUrl } = require('./providers.cjs');
const { fixAstra } = require('./codex.cjs');
const { relayRejection } = require('./provider-balance.cjs');

function apiBase(protocol, value) {
  const url = new URL(providerUrl(value.trim()));
  if (url.pathname === '/') url.pathname = protocol === 'gemini' ? '/v1beta' : '/v1';
  return url.href.replace(/\/+$/, '');
}

async function discover(protocol, baseUrl, key, { drawing = false } = {}) {
  const gemini = protocol === 'gemini';
  const url = new URL(apiBase(protocol, baseUrl) + '/models');
  const headers = gemini ? { 'x-goog-api-key': key } : { Authorization: 'Bearer ' + key };
  const models = new Map();
  const tokens = new Set();
  const signal = AbortSignal.timeout(drawing ? 8000 : 30000);
  for (;;) {
    let response = await fetch(url, { headers, signal, redirect: 'error' });
    if (drawing && response.status === 404 && new URL(baseUrl).pathname === '/') {
      await response.body?.cancel();
      response = await fetch(new URL('/models', baseUrl), { headers, signal, redirect: 'error' });
    }
    if (!response.ok) {
      const error = new Error('模型列表请求失败（HTTP ' + response.status + '），请检查地址、密钥及渠道权限。');
      if (drawing) {
        const text = await readBody(response, 65536).then(bytes => bytes.toString()).catch(() => '');
        let body;
        try { body = JSON.parse(text); } catch { body = text; }
        error.rejection = relayRejection(response.status, body);
      }
      throw error;
    }
    const data = JSON.parse((await readBody(response, 4 * 1024 * 1024)).toString());
    const entries = gemini ? data.models : data.data ?? data.models ?? (Array.isArray(data) ? data : []);
    if (!Array.isArray(entries)) throw new Error('模型目录格式无效。');
    for (const item of entries) {
      if (!item) continue;
      const id = typeof item === 'string' ? item : gemini ? item.name?.replace(/^models\//, '') : item.id;
      if (typeof id !== 'string' || !id || /\s/.test(id) || id.length > 200) continue;
      if (drawing && (item.hidden || /(?:^|[-_/])(?:image|images|imagen|dall-e|flux|embedding|tts|whisper|sora|audio|moderation)(?:[-_.\/]|$)/i.test(id))) continue;
      const inputs = item.input_modalities ?? item.inputModalities ?? item.architecture?.input_modalities;
      const levels = item.supported_reasoning_levels ?? item.efforts;
      const efforts = Array.isArray(levels) && levels.map(level => level?.effort ?? level)
        .filter(level => ['low', 'medium', 'high', 'xhigh'].includes(level));
      models.set(id, { id, ...(efforts?.length && { efforts }), ...(Array.isArray(inputs) && inputs.length > 0 && { image: inputs.includes('image') }) });
    }
    const token = gemini && data.nextPageToken;
    if (!token) break;
    if (tokens.has(token)) throw new Error('模型列表分页异常，请重试。');
    tokens.add(token);
    url.searchParams.set('pageToken', token);
  }
  if (!models.size) throw new Error('渠道没有返回可选模型，请确认协议和模型权限。');
  if (drawing) return [...models.values()];
  const preferred = id => ['responses','chat'].includes(protocol) ? !/image|imagen|dall-e|flux/i.test(id) : /image|imagen|banana|dall-e|flux/i.test(id);
  return [...models.keys()].sort((a, b) => Number(preferred(b)) - Number(preferred(a)) || a.localeCompare(b));
}

async function readBody(response, limit) {
  const chunks = [];
  let size = 0;
  for await (const chunk of response.body ?? []) {
    size += chunk.length;
    if (size > limit) throw new Error('接口返回的数据过大。');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks, size);
}

function mergeCatalog(list, configured, relay = false) {
  const models = relay ? list.map(item => ({ name: item.id, image: true, ...item })) : [...list];
  if (configured && !models.some(item => item.id === configured)) {
    models.unshift({ id: configured, name: configured, image: true });
  }
  return models.map(model => {
    // The relay often lists just model IDs. Preserve the existing reasoning
    // picker for the built-in choices, unless it supplies explicit capabilities.
    if (relay && !model.efforts?.length && /^(?:gpt-)?6\.2-(?:sol|astra)$/i.test(model.id)) {
      return { ...model, efforts: ['low', 'medium', 'high', 'xhigh'] };
    }
    return fixAstra(model);
  });
}

// One cache per live connection, shared by the picker, classification and drawing.
// A fingerprint change (including a change of account) invalidates the entire entry.
const catalogs = new WeakMap();
async function drawingCatalog(server, fingerprint, { profile, getKey, configured, refresh = false }) {
  const owner = profile ?? server;
  let cache = catalogs.get(owner);
  if (cache?.fingerprint !== fingerprint) {
    cache = { fingerprint };
    catalogs.set(owner, cache);
  }
  if (cache.pending) return cache.pending;
  if (!refresh && cache.result && Date.now() < cache.until) return cache.result;
  cache.pending = (async () => {
    const [cli, extra] = await Promise.allSettled([
      profile ? [] : server.models(),
      profile ? Promise.resolve().then(getKey).then(key => discover('responses', profile.baseUrl, key, { drawing: true }))
        : refresh ? server.refreshModels() : undefined,
    ]);
    // A long drawing can outlive the TTL. The running app-server may still
    // report its older list even after the CLI has refreshed its own cache.
    if (!profile && extra.value) cache.localRefresh = extra.value;
    const fallback = cache.result?.models;
    let warning = '';
    if (extra.status === 'rejected') {
      warning = (profile ? '中转站模型目录请求失败' : '本机 Codex 无法主动刷新目录') +
        (fallback ? '，保留上次列表。' : profile ? '，暂用已配置的模型。' : '，暂用 Codex 可读取的模型。');
    } else if (cli.status === 'rejected') warning = 'Codex 模型列表读取失败，部分模型信息可能不完整。';
    let models;
    if (profile) {
      models = extra.value ? mergeCatalog(extra.value, profile.model, true)
        : fallback ?? mergeCatalog([], profile.model, true);
    } else {
      const byId = new Map();
      for (const list of [warning ? fallback : null, cli.value, cache.localRefresh]) {
        for (const item of list ?? []) byId.set(item.id, { ...byId.get(item.id), ...item });
      }
      models = mergeCatalog([...byId.values()], configured);
    }
    if (!models.length) throw new Error('暂时无法读取模型，请检查连接后刷新。');
    cache.until = Date.now() + (warning ? 60000 : 15 * 60000);
    const rejection = extra.reason?.rejection;
    cache.result = { models, warning, ...(rejection && { rejection }) };
    return cache.result;
  })().finally(() => { cache.pending = null; });
  return cache.pending;
}

module.exports = { apiBase, discover, readBody, drawingCatalog };
