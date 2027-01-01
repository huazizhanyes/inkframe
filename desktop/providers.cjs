const path = require('node:path');
const fs = require('node:fs/promises');
const { Codex, isAstra63 } = require('./codex.cjs');

const recommendedUrl = 'https://sub2api.hzzy.top/';
const keyEnv = 'INKFRAME_PROVIDER_KEY';

function providerUrl(value) {
  let url;
  try { url = new URL(value); } catch { throw new Error('请输入完整的 API 基地址。'); }
  const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  if ((url.protocol !== 'https:' && !(loopback && url.protocol === 'http:'))
    || url.username || url.password || url.search || url.hash) {
    throw new Error('请输入 HTTPS API 基地址。本机回环地址支持 HTTP。');
  }
  url.pathname = url.pathname.replace(/\/+$/, '') || '/';
  return url.href;
}

function modelId(value) {
  const id = typeof value === 'string' ? value.trim() : '';
  if (!id || id.length > 200 || /\s/.test(id)) throw new Error('请输入有效的模型 ID。');
  return id;
}

function providerId(profile) {
  return profile ? profile.kind + ':' + profile.baseUrl : 'local';
}

async function providerServer(cli, runtime, profile, key) {
  // Retain the original relay home so existing projects can resume their Codex threads.
  // Never write provider credentials or settings to the user's own Codex home.
  const home = path.join(runtime, 'relay-home');
  await fs.mkdir(home, { recursive: true });
  const values = {
    model_provider: 'inkframe_relay',
    model: profile.model,
    'model_providers.inkframe_relay.name': 'Inkframe Relay',
    'model_providers.inkframe_relay.base_url': providerUrl(profile.baseUrl),
    'model_providers.inkframe_relay.env_key': keyEnv,
    'model_providers.inkframe_relay.wire_api': 'responses',
    'model_providers.inkframe_relay.requires_openai_auth': false,
    'model_providers.inkframe_relay.request_max_retries': 0,
    'model_providers.inkframe_relay.stream_max_retries': 0,
    'shell_environment_policy.exclude': [keyEnv],
  };
  const args = Object.entries(values).flatMap(([name, value]) => ['-c', name + '=' + JSON.stringify(value)]);
  const env = { ...process.env, CODEX_HOME: home, [keyEnv]: key };
  for (const name of Object.keys(env)) {
    if (/^(?:OPENAI_API_KEY|OPENAI_BASE_URL|CODEX_API_KEY)$/i.test(name)) delete env[name];
  }
  return new Codex(cli.file, runtime, args, env);
}

async function validateProvider(server, runtime, image, model) {
  const cwd = await fs.mkdtemp(path.join(runtime, 'verify-'));
  try {
    await server.ready;
    if (isAstra63(model)) await server.models();
    const { thread } = await server.request('thread/start', {
      cwd, model, sandbox: 'read-only', approvalPolicy: 'never', ephemeral: true,
    });
    await new Promise((resolve, reject) => {
      let answered = false;
      function complete(error) {
        clearTimeout(timeout);
        server.off('notification', notification);
        server.off('disconnect', complete);
        if (error) reject(error);
        else resolve();
      }
      function notification(method, params) {
        if (params.threadId !== thread.id) return;
        if (method === 'item/completed' && params.item?.type === 'agentMessage' && params.item.text?.trim()) answered = true;
        if (method === 'turn/completed') {
          complete(params.turn.status === 'completed' && answered ? null
            : new Error(params.turn.error?.message || 'Codex 未返回带图验证结果。'));
        }
      }
      const timeout = setTimeout(() => complete(new Error('Codex 带图验证超时。')), 60000);
      server.on('notification', notification);
      server.once('disconnect', complete);
      server.request('turn/start', {
        threadId: thread.id, model,
        input: [
          { type: 'text', text: '用一个词描述图片里的主体。直接回答，不使用工具。', text_elements: [] },
          { type: 'localImage', path: image },
        ],
      }).catch(complete);
    });
  } finally {
    await fs.rm(cwd, { recursive: true, force: true }).catch(() => {});
  }
}

module.exports = { recommendedUrl, providerUrl, modelId, providerId, providerServer, validateProvider };
