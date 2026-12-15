const { readSecret, storeSecret } = require('./secrets.cjs');
const fs = require('node:fs/promises');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { dialog, nativeImage } = require('electron');
const { DatabaseSync } = require('node:sqlite');
const { checkImageSize } = require('./image-size.cjs');
const { providerUrl, modelId } = require('./providers.cjs');
const { buildContext, requestRelayAgent, renderRelayImage, nativeImageTool, unsupportedImageTool } = require('./image-agent.cjs');

const protocols = ['images', 'responses', 'gemini'];
const { preserveImageOptions } = require('./image-options.cjs');

const { apiBase, discover, readBody } = require('./model-catalog.cjs');

const formats = { png: 'image/png', jpg: 'image/jpeg', webp: 'image/webp' };

function imageDataUrl(image) {
  return 'data:' + image.mime + ';base64,' + image.data;
}

function imageFormat(bytes) {
  if (bytes.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex'))) return 'png';
  if (bytes.subarray(0, 3).equals(Buffer.from('ffd8ff', 'hex'))) return 'jpg';
  if (bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WEBP') return 'webp';
  throw new Error('图片须为有效的 PNG、JPEG 或 WebP。');
}

async function readJson(file, fallback) {
  try { return JSON.parse(await fs.readFile(file, 'utf8')); }
  catch (error) { if (error.code === 'ENOENT') return fallback; throw error; }
}

async function requestImage(profile, key, prompt, reference, signal, forceEdit = false) {
  const model = profile.model;
  const base = apiBase(profile.protocol, profile.baseUrl);
  const headers = { 'Content-Type': 'application/json' };
  let endpoint, body;
  if (profile.protocol === 'gemini') {
    endpoint = '/models/' + encodeURIComponent(model) + ':generateContent';
    headers['x-goog-api-key'] = key;
    const parts = [{ text: prompt }];
    if (reference) parts.push({ inlineData: { mimeType: reference.mime, data: reference.data } });
    body = JSON.stringify({ contents: [{ parts }], generationConfig: {
      responseModalities: ['TEXT', 'IMAGE'],
    } });
  } else {
    headers.Authorization = 'Bearer ' + key;
    if (profile.protocol === 'responses') {
      endpoint = '/responses';
      const content = [{ type: 'input_text', text: prompt }];
      if (reference) content.push({ type: 'input_image', image_url: imageDataUrl(reference) });
      body = JSON.stringify({ model, input: [{ role: 'user', content }],
        tools: [forceEdit ? { type: 'image_generation', action: 'edit' } : { type: 'image_generation' }],
        tool_choice: { type: 'image_generation' }, store: false });
    } else if (reference) {
      endpoint = '/images/edits';
      delete headers['Content-Type'];
      body = new FormData();
      body.set('model', model);
      body.set('prompt', prompt);
      body.set('image', new Blob([Buffer.from(reference.data, 'base64')], { type: reference.mime }), 'reference.' + reference.ext);
    } else {
      endpoint = '/images/generations';
      body = JSON.stringify({ model, prompt });
    }
  }
  const response = await fetch(base + endpoint, { method: 'POST', headers, body, signal, redirect: 'error' });
  const bytes = await readBody(response, response.ok ? 45 * 1024 * 1024 : 64 * 1024);
  let result;
  try { result = JSON.parse(bytes.toString('utf8')); } catch {}
  if (!response.ok || result?.error) {
    const detail = String(result?.error?.message ?? '').replaceAll(key, '***').slice(0, 260);
    throw Object.assign(new Error('生图接口返回 ' + response.status + (detail ? ' · ' + detail : '，请检查接口地址、密钥和模型。')),
      { status: response.status, detail });
  }
  let encoded;
  if (profile.protocol === 'gemini') {
    const parts = result?.candidates?.[0]?.content?.parts ?? [];
    encoded = parts.find(part => part.inlineData?.data)?.inlineData.data;
  } else if (profile.protocol === 'responses') {
    const image = result?.output?.find(item => item.type === 'image_generation_call' && item.result);
    if (forceEdit && image?.action === 'generate') throw new Error('渠道返回了新图，未执行图片编辑。');
    encoded = image?.result;
  } else {
    const image = result?.data?.[0];
    encoded = image?.b64_json;
    if (!encoded && image?.url) {
      const url = new URL(image.url, base + '/');
      if (url.protocol !== 'https:' && !(url.origin === new URL(base).origin && url.protocol === 'http:')) throw new Error('图片下载地址无效。');
      const download = await fetch(url, { signal, redirect: 'error' });
      if (!download.ok) throw new Error('图片下载失败（' + download.status + '）。');
      return readBody(download, 32 * 1024 * 1024);
    }
  }
  if (typeof encoded !== 'string' || !encoded) throw new Error('接口未返回图片，请确认该模型支持所选生图协议。');
  return Buffer.from(encoded, 'base64');
}

function registerImageStudio(register, home, owner, drawingProfile, planWithCodex) {
  const root = path.join(home, 'image-studio');
  const config = path.join(root, 'connection.json');
  const index = path.join(root, 'gallery.json');
  let active;
  let activeTurn;
  let activeProgress;
  let database;

  async function metadata() {
    await fs.mkdir(root, { recursive: true });
    if (!database) {
      const connection = new DatabaseSync(path.join(root, 'studio.sqlite'));
      try {
        connection.exec('CREATE TABLE IF NOT EXISTS metadata (name TEXT PRIMARY KEY, value TEXT NOT NULL)');
        database = connection;
      } catch (error) { connection.close(); throw error; }
    }
    return database;
  }

  async function load(file, fallback) {
    const db = await metadata();
    const row = db.prepare('SELECT value FROM metadata WHERE name = ?').get(path.basename(file));
    return row ? JSON.parse(row.value) : readJson(file, fallback);
  }

  async function save(file, value) {
    const db = await metadata();
    db.prepare('INSERT OR REPLACE INTO metadata (name, value) VALUES (?, ?)').run(path.basename(file), JSON.stringify(value));
  }

  async function channels() {
    const saved = await load(config, null);
    if (saved?.channels) return saved;
    if (!saved) return { channels: [], activeId: '' };
    return { activeId: 'existing', channels: [{ ...saved, id: 'existing', name: new URL(saved.baseUrl).hostname, models: [saved.model] }] };
  }
  function publicChannels(state) {
    return { activeId: state.activeId, channels: state.channels.map(({ secret, ...channel }) => channel) };
  }
  function defaultDrawingChannel() {
    const drawing = drawingProfile();
    if (!drawing?.secret || !drawing.baseUrl || !drawing.model) return null;
    return { id: 'drawing', name: '使用 Codex 中转站', protocol: 'responses', baseUrl: drawing.baseUrl,
      model: drawing.model, models: [drawing.model], secret: drawing.secret };
  }
  let writes = Promise.resolve();
  function update(action) {
    const task = writes.then(async () => {
      const state = await channels();
      await action(state);
      await save(config, state);
      return publicChannels(state);
    });
    writes = task.catch(() => {});
    return task;
  }
  async function credentials(state, draft) {
    if (!protocols.includes(draft.protocol)) throw new Error('请选择支持的协议。');
    const baseUrl = providerUrl(draft.baseUrl.trim());
    const previous = state.channels.find(item => item.id === draft.id);
    if (draft.id && !previous) throw new Error('此渠道已被移除。');
    const key = draft.key?.trim() || (previous?.protocol === draft.protocol &&
      apiBase(draft.protocol, previous.baseUrl) === apiBase(draft.protocol, baseUrl)
      && await readSecret(previous.secret));
    if (!key) throw new Error('请填写此渠道的 API 密钥。');
    return { key, baseUrl, previous };
  }
  async function lookup(id) {
    const record = (await load(index, [])).find(item => item.id === id);
    if (!record) throw new Error('找不到这张作品。');
    return record;
  }
  async function history() {
    return (await load(index, [])).map(item => {
      if (!item.chatId) return { ...item, chatId: item.id, status: 'done' };
      if (item.status === 'pending') return item.id === activeTurn ? { ...item, ...activeProgress }
        : { ...item, status: 'stopped', error: '上次生成已中断。' };
      return item;
    });
  }
  register('image-studio', async () => {
    const turns = await history();
    const drawing = defaultDrawingChannel();
    const { secret, ...drawingRelay } = drawing || {};
    return { ...publicChannels(await channels()), drawingRelay: drawing ? drawingRelay : null,
      turns, works: turns.filter(item => item.status === 'done' && item.ext) };
  });
  async function picture(id, input, thumb) {
    return readPicture(await lookup(id), input, thumb);
  }
  function readPicture(item, input, thumb) {
    if (input ? !item.source?.input || item.source.id !== item.id : !item.ext) throw new Error('找不到这张图片。');
    const suffix = input ? (thumb ? '.input.thumb.jpg' : '.input') : (thumb ? '.thumb.jpg' : '.' + item.ext);
    return fs.readFile(path.join(root, item.id + suffix));
  }
  function thumbnailBytes(image) {
    const { width, height } = image.getSize();
    return image.resize(width >= height ? { width: Math.min(width, 512) } : { height: Math.min(height, 512) }).toJPEG(84);
  }
  register('image-models', async draft => {
    const { key, baseUrl } = await credentials(await channels(), draft);
    return discover(draft.protocol, baseUrl, key);
  });
  register('image-config', draft => update(async state => {
    const { key, baseUrl, previous } = await credentials(state, draft);
    const model = modelId(draft.model);
    const models = [...new Set((draft.models ?? []).map(modelId))];
    if (!models.includes(model)) throw new Error('请从渠道模型列表中选择模型。');
    const channel = { id: previous?.id ?? randomUUID(), name: draft.name.trim().slice(0, 60) || new URL(baseUrl).hostname,
      protocol: draft.protocol, baseUrl, model, models, secret: await storeSecret(key) };
    if (previous) state.channels[state.channels.indexOf(previous)] = channel;
    else state.channels.push(channel);
    state.activeId = channel.id;
  }));
  register('image-select', ({ id, model }) => update(state => {
    if (id === 'drawing') {
      state.activeId = 'drawing'; return;
    }
    const channel = state.channels.find(item => item.id === id);
    if (!channel || (model && !channel.models.includes(model))) throw new Error('请选择有效的渠道和模型。');
    if (model) channel.model = model;
    state.activeId = id;
  }));
  register('image-remove', ({ id }) => update(state => {
    state.channels = state.channels.filter(item => item.id !== id);
    if (state.activeId === id) state.activeId = 'drawing';
  }));
  register('image-generate', async ({ chatId, prompt, reference, source, agent = false, conversationModel, omitPreviousImages = false }) => {
    if (active) throw new Error('已有图片正在生成。');
    if (typeof prompt !== 'string' || !prompt.trim() || prompt.length > 12000) throw new Error('请输入 12,000 字以内的提示词。');
    active = new AbortController();
    activeTurn = randomUUID();
    const turn = { id: activeTurn, chatId: chatId || activeTurn, agent, prompt: prompt.trim(), omitPreviousImages, created: Date.now(), status: 'pending' };
    const signal = AbortSignal.any([active.signal, AbortSignal.timeout(300000)]);
    let file;
    let thumbnail;
    let previous;
    let recorded = false;
    let saved;
    const uploads = [];
    try {
      const state = await channels();
      const drawing = defaultDrawingChannel();
      const independent = state.channels.find(item => item.id === state.activeId);
      saved = independent || drawing;
      let ref;
      if (source) {
        const bytes = await picture(source.id, !!source.input, false);
        checkImageSize(bytes);
        const ext = imageFormat(bytes);
        ref = { ext, mime: formats[ext], data: bytes.toString('base64') };
        turn.source = { id: source.id, input: !!source.input };
      } else if (reference) {
        if (typeof reference !== 'string' || reference.length > 20 * 1024 * 1024) throw new Error('参考图不能超过 15 MB。');
        const ext = imageFormat(Buffer.from(reference.slice(0, 32), 'base64'));
        ref = { ext, mime: formats[ext], data: reference };
        const bytes = Buffer.from(reference, 'base64');
        checkImageSize(bytes);
        const image = nativeImage.createFromBuffer(bytes);
        if (image.isEmpty()) throw new Error('参考图无法解码。');
        turn.source = { id: turn.id, input: true };
        uploads.push(path.join(root, turn.id + '.input'), path.join(root, turn.id + '.input.thumb.jpg'));
        await fs.writeFile(uploads[0], bytes);
        await fs.writeFile(uploads[1], thumbnailBytes(image));
      }
      if (saved) Object.assign(turn, { channel: saved.name, model: saved.model });
      previous = await load(index, []);
      await save(index, [turn, ...previous]);
      recorded = true;
      let bytes;
      if (agent) {
        const selected = conversationModel ? modelId(conversationModel) : drawing?.model;
        if (selected) turn.agentModel = selected;
        const conversation = (await history()).filter(t => t.chatId === turn.chatId).reverse();
        const context = await buildContext(conversation, turn.prompt, ref && imageDataUrl(ref),
          async s => {
            const bytes = await picture(s.id, s.input, true);
            return 'data:' + formats[imageFormat(bytes)] + ';base64,' + bytes.toString('base64');
          }, omitPreviousImages);
        const progress = change => {
          const { delta, ...patch } = change;
          activeProgress = { ...activeProgress, ...patch };
          if (delta) activeProgress.text = (activeProgress.text || '') + delta;
          const window = owner();
          if (window && !window.isDestroyed()) window.webContents.send('workbench:image-progress', { chatId: turn.chatId, ...change });
        };
        const relay = drawing
          ? { base: apiBase(drawing.protocol, drawing.baseUrl), model: selected, protocol: drawing.protocol,
            key: await readSecret(drawing.secret),
            context, signal, progress }
          : null;
        const result = relay ? await requestRelayAgent(relay, !independent) : await planWithCodex({ model: selected, context, signal });
        signal.throwIfAborted();
        turn.text = result.text;
        turn.agentModel = selected ?? result.model;
        if (result.image) {
          turn.model = result.imageModel || turn.agentModel;
          bytes = Buffer.from(result.image, 'base64');
        }
        else if (result.renderPrompt) {
          turn.renderPrompt = preserveImageOptions(result.renderPrompt, turn.prompt);
          if (result.source === 'new') ref = null;
          else if (result.source === 'attached') turn.editSource = turn.source;
          else {
            turn.editSource = context.refs.get(result.source);
            const original = await picture(turn.editSource.id, turn.editSource.input, false);
            const ext = imageFormat(original);
            ref = { ext, mime: formats[ext], data: original.toString('base64') };
          }
          if (ref) {
            const editPrompt = turn.renderPrompt === turn.prompt
              ? turn.prompt : turn.prompt + '\n补充编辑说明：' + turn.renderPrompt;
            turn.renderPrompt = '编辑提供的原图。以用户原始要求为准，保留未要求修改的主体、姿势、构图、背景和画风。\n' + editPrompt;
          }
          progress({ phase: 'render', renderPrompt: turn.renderPrompt });
          if (relay && !independent) {
            turn.model = nativeImageTool.model;
            if (ref) {
              try {
                bytes = await requestImage({ ...drawing, model: turn.model, protocol: 'images' }, relay.key, turn.renderPrompt, ref, signal);
              } catch (error) {
                const unavailable = [404, 405, 501].includes(error.status) ||
                  (error.status === 403 && /group|channel|endpoint|分组|渠道|接口/i.test(error.detail));
                if (signal.aborted || !unavailable) throw error;
              }
            }
            if (!bytes) {
              const rendered = await renderRelayImage(relay, turn.renderPrompt, ref && imageDataUrl(ref));
              turn.model = rendered.imageModel;
              turn.text ||= rendered.text;
              bytes = Buffer.from(rendered.image, 'base64');
            }
          }
        } else {
          const reply = { ...turn, status: 'done' };
          await save(index, [reply, ...previous]);
          return reply;
        }
      }
      if (!bytes) {
        if (!saved) throw new Error('尚未配置生图渠道。');
        const key = await readSecret(saved.secret);
        bytes = await requestImage(saved, key, turn.renderPrompt || turn.prompt, ref, signal, Boolean(turn.editSource));
      }
      signal.throwIfAborted();
      const ext = imageFormat(bytes);
      checkImageSize(bytes);
      const image = nativeImage.createFromBuffer(bytes);
      if (image.isEmpty()) throw new Error('返回的图片无法解码。');
      const { width, height } = image.getSize();
      const work = { ...turn, status: 'done', ext, width, height };
      file = path.join(root, work.id + '.' + ext);
      thumbnail = path.join(root, work.id + '.thumb.jpg');
      await fs.writeFile(file, bytes);
      await fs.writeFile(thumbnail, thumbnailBytes(image));
      signal.throwIfAborted();
      await save(index, [work, ...previous]);
      return work;
    } catch (error) {
      for (const orphan of [file, thumbnail, ...(recorded ? [] : uploads)].filter(Boolean)) await fs.rm(orphan, { force: true }).catch(() => {});
      if (signal.aborted) error = new Error(active.signal.aborted ? '已停止等待生成结果。' : '生图请求超时，请检查接口任务记录。');
      else if (error.message === 'fetch failed') error = new Error('无法连接生图接口，请检查地址和网络。');
      if (recorded) {
        const needsImageSettings = !signal.aborted && (!saved && error.message === '尚未配置生图渠道。' ||
          unsupportedImageTool(error.message));
        const failed = { ...turn, status: active.signal.aborted ? 'stopped' : 'error',
          error: needsImageSettings ? (saved ? '当前模型或渠道不支持图片生成。' : '还没有可用的生图渠道。') : error.message,
          needsImageSettings };
        await save(index, [failed, ...previous]);
        if (chatId) return failed;
      }
      throw error;
    } finally { active = null; activeTurn = null; activeProgress = null; }
  });
  register('image-stop', () => active?.abort());
  register('image-view', async ({ id, input, thumb }) => {
    const bytes = await picture(id, input, thumb);
    return 'data:' + formats[imageFormat(bytes)] + ';base64,' + bytes.toString('base64');
  });
  register('image-export', async ({ id }) => {
    const item = await lookup(id);
    const result = await dialog.showSaveDialog(owner(), { defaultPath: '闪帧-' + item.id.slice(0, 8) + '.' + item.ext,
      filters: [{ name: '图片', extensions: [item.ext] }] });
    if (!result.canceled) await fs.copyFile(path.join(root, item.id + '.' + item.ext), result.filePath);
    return !result.canceled;
  });
  async function drawingReference(id) {
    const item = await lookup(id);
    const data = await readPicture(item, false, false);
    const name = `生图参考-${item.id.slice(0, 8)}.${item.ext}`;
    const title = item.prompt?.trim().replace(/\s+/g, ' ').slice(0, 40) || 'AI 生图参考';
    return { data, name, title };
  }
  return { drawingReference, isBusy: () => !!active };
}

module.exports = { registerImageStudio };
