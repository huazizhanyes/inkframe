const { readSecret, storeSecret } = require('./secrets.cjs');
const fs = require('node:fs/promises');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { dialog, nativeImage } = require('electron');
const { DatabaseSync } = require('node:sqlite');
const { checkImageSize, dimensions } = require('./image-size.cjs');
const { registerLibrary } = require('./studio-library.cjs');
const { fiveViewSetting, findStyle, studioPrompt, studioCaption } = require('./studio-templates.cjs');
const { providerUrl, modelId } = require('./providers.cjs');
const { buildContext, requestRelayAgent, renderRelayImage, nativeImageTool, unsupportedImageTool } = require('./image-agent.cjs');

const protocols = ['images', 'responses', 'gemini'];
const { preserveImageOptions, renderOptions } = require('./image-options.cjs');

const { apiBase, discover, readBody } = require('./model-catalog.cjs');

const formats = { png: 'image/png', jpg: 'image/jpeg', webp: 'image/webp' };
const maxReferences = 5;
const maxReferenceBytes = 15 * 1024 * 1024;

function referenceList(value) {
  if (Array.isArray(value)) return value.filter(Boolean).slice(0, maxReferences);
  return value ? [value] : [];
}

function allReferences(value) {
  if (Array.isArray(value)) return value.filter(Boolean);
  return value ? [value] : [];
}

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

function decodeUpload(encoded) {
  if (typeof encoded !== 'string' || encoded.length > 20 * 1024 * 1024) throw new Error('每张参考图不能超过 15 MB。');
  const bytes = Buffer.from(encoded, 'base64');
  if (bytes.length > maxReferenceBytes) throw new Error('每张参考图不能超过 15 MB。');
  const ext = imageFormat(bytes);
  checkImageSize(bytes);
  const image = nativeImage.createFromBuffer(bytes);
  if (image.isEmpty()) throw new Error('参考图无法解码。');
  return { image, bytes, ext, mime: formats[ext] };
}

function localUpscale(bytes) {
  const original = nativeImage.createFromBuffer(bytes);
  if (original.isEmpty()) throw new Error('原图无法解码，无法执行本地放大。');
  const { width, height } = original.getSize();
  const scale = Math.min(2, 16384 / width, 16384 / height, Math.sqrt((32 * 1024 * 1024) / (width * height)));
  if (scale <= 1) throw new Error('原图尺寸已达到本地放大上限，无法生成更大尺寸。');
  const outputWidth = Math.floor(width * scale);
  const outputHeight = Math.floor(height * scale);
  return { bytes: original.resize({ width: outputWidth, height: outputHeight, quality: 'best' }).toPNG(),
    scale, width: outputWidth, height: outputHeight };
}

function pixelStats(image) {
  const pixels = image.toBitmap();
  const count = pixels.length / 4;
  const step = Math.max(1, Math.ceil(count / 200000));
  let samples = 0, transparent = 0, blackOpaque = 0;
  for (let pixel = 0; pixel < count; pixel += step) {
    const offset = pixel * 4;
    samples++;
    if (pixels[offset + 3] < 16) transparent++;
    else if (pixels[offset + 3] > 240 && pixels[offset] < 18 && pixels[offset + 1] < 18 && pixels[offset + 2] < 18) blackOpaque++;
  }
  return { transparent: transparent / samples, blackOpaque: blackOpaque / samples };
}

function restoreProblem(sourceBytes, resultBytes) {
  const sourceDimensions = dimensions(sourceBytes);
  const resultDimensions = dimensions(resultBytes);
  if (!sourceDimensions.length || !resultDimensions.length) return '接口没有返回有效的放大图片。';
  checkImageSize(resultBytes);
  if (resultDimensions[0] * resultDimensions[1] <= sourceDimensions[0] * sourceDimensions[1])
    return '渠道返回像素数没有增加。';
  const source = nativeImage.createFromBuffer(sourceBytes);
  const result = nativeImage.createFromBuffer(resultBytes);
  if (source.isEmpty() || result.isEmpty()) return '接口返回的图片无法解码。';
  const before = pixelStats(source), after = pixelStats(result);
  if (before.transparent > 0.08 && after.transparent < before.transparent * 0.25 && after.blackOpaque > 0.2)
    return '接口把透明区域错误地渲染成了黑底。';
  return '';
}

function sourceAspect(images) {
  if (images.length !== 1) return;
  const [width, height] = dimensions(Buffer.from(images[0].data, 'base64'));
  return width / height;
}

async function requestImage(profile, key, prompt, references, signal, { forceEdit, promptOnly, expression }) {
  const images = referenceList(references);
  const params = promptOnly ? {} : renderOptions(profile, prompt, images.length === 1 ? sourceAspect(images) : undefined);
  const model = profile.model;
  const base = apiBase(profile.protocol, profile.baseUrl);
  const headers = { 'Content-Type': 'application/json' };
  let endpoint, body;
  if (profile.protocol === 'gemini') {
    endpoint = '/models/' + encodeURIComponent(model) + ':generateContent';
    headers['x-goog-api-key'] = key;
    const parts = [{ text: prompt }];
    images.forEach(reference => parts.push({ inlineData: { mimeType: reference.mime, data: reference.data } }));
    body = JSON.stringify({ contents: [{ parts }], generationConfig: {
      responseModalities: ['TEXT', 'IMAGE'],
      ...(Object.keys(params).length && { imageConfig: params }),
    } });
  } else {
    headers.Authorization = 'Bearer ' + key;
    if (profile.protocol === 'responses') {
      endpoint = '/responses';
      const content = [{ type: 'input_text', text: prompt }];
      images.forEach((reference, i) => content.push({ type: 'input_image', image_url: imageDataUrl(reference),
        ...(expression && i === 0 && { detail: 'high' }) }));
      body = JSON.stringify({ model, input: [{ role: 'user', content }],
        ...(expression && images.length && { instructions: '先观察第一张图中人物的五官。调用图片编辑工具时，将实际看到的眼型、眼尾方向、虹膜色与高光、眉形和鼻口特点具体写进编辑指令，沿用原图五官制作整张表情表。保持用户指定的每行视角、表情顺序和数量。' }),
        tools: [{ type: 'image_generation', ...(forceEdit && { action: 'edit' }), ...params }],
        tool_choice: { type: 'image_generation' }, store: false });
    } else if (images.length) {
      endpoint = '/images/edits';
      delete headers['Content-Type'];
      body = new FormData();
      body.set('model', model);
      body.set('prompt', prompt);
      for (const [name, value] of Object.entries(params)) body.set(name, value);
      images.forEach((reference, index) => body.append('image',
        new Blob([Buffer.from(reference.data, 'base64')], { type: reference.mime }),
        'reference' + (index ? '-' + index : '') + '.' + reference.ext));
    } else {
      endpoint = '/images/generations';
      body = JSON.stringify({ model, prompt, ...params });
    }
  }
  const response = await fetch(base + endpoint, { method: 'POST', headers, body, signal, redirect: 'error' });
  const bytes = await readBody(response, response.ok ? 45 * 1024 * 1024 : 64 * 1024);
  let result;
  try { result = JSON.parse(bytes.toString('utf8')); } catch {}
  if (!response.ok || result?.error) {
    const detail = String(result?.error?.message ?? '').replaceAll(key, '***').slice(0, 260);
    const hint = [400, 422].includes(response.status) && Object.keys(params).length && /size|quality|aspect|imageConfig|尺寸|分辨率|画质/i.test(detail)
      ? ' · 当前渠道可能不支持所选尺寸或画质，请更换渠道或移除对应选项。' : '';
    throw Object.assign(new Error('生图接口返回 ' + response.status + (detail ? ' · ' + detail : '，请检查接口地址、密钥和模型。') + hint),
      { status: response.status, detail, parameterRejected: !!hint });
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

// The drawing relay can bind a generation-only tool to Responses. Use its
// image model directly for edits, and fall back only if that route is absent.
async function editOnDrawingRelay(drawing, key, prompt, refs, signal, promptOnly) {
  try {
    return await requestImage({ ...drawing, model: nativeImageTool.model, protocol: 'images' },
      key, prompt, refs, signal, { forceEdit: true, promptOnly });
  } catch (error) {
    const unavailable = [404, 405, 501].includes(error.status) ||
      (error.status === 403 && /group|channel|endpoint|分组|渠道|接口/i.test(error.detail));
    if (signal.aborted || !unavailable) throw error;
  }
}

function registerImageStudio(register, home, owner, drawingProfile, planWithCodex, record = () => {}) {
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
    return { id: 'drawing', name: '使用绘制中转站', protocol: 'responses', baseUrl: drawing.baseUrl,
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
      if (item.chatDeleted) return null;
      if (!item.chatId) return { ...item, chatId: item.id, status: 'done' };
      if (item.status === 'pending') return item.id === activeTurn ? { ...item, ...activeProgress }
        : { ...item, status: 'stopped', error: '上次生成已中断。' };
      return item;
    }).filter(Boolean);
  }
  register('image-studio', async () => {
    const turns = await history();
    const allTurns = await load(index, []);
    const drawing = defaultDrawingChannel();
    const { secret, ...drawingRelay } = drawing || {};
    return { ...publicChannels(await channels()), drawingRelay: drawing ? drawingRelay : null,
      turns, works: allTurns.filter(item => item.status === 'done' && item.ext) };
  });
  register('image-chat-delete', async ({ chatId }) => {
    if (typeof chatId !== 'string' || !chatId || chatId.length > 100) throw new Error('对话记录无效。');
    const turns = await load(index, []);
    const matching = turns.filter(item => (item.chatId || item.id) === chatId && !item.chatDeleted);
    if (!matching.length) return false;
    if (matching.some(item => item.id === activeTurn)) throw new Error('图片生成完成后才能删除这段对话。');
    await save(index, turns.map(item => (item.chatId || item.id) === chatId ? { ...item, chatDeleted: true } : item));
    return true;
  });
  const thumbnailSuffix = '.thumb-v2';
  const thumbnails = new Map();
  let rebuilding = Promise.resolve();
  async function picture(id, input, thumb, sourceIndex = 0) {
    return readPicture(await lookup(id), input, thumb, sourceIndex);
  }
  function readPicture(item, input, thumb, sourceIndex = 0) {
    const sources = referenceList(item.source);
    if (input && !sources.some(source => source.input && source.id === item.id && (source.index ?? 0) === sourceIndex)) {
      throw new Error('找不到这张图片。');
    }
    if (!input && !item.ext) throw new Error('找不到这张图片。');
    const prefix = path.join(root, item.id + (input ? (sourceIndex ? '.input-' + sourceIndex : '.input') : ''));
    const original = input ? prefix : prefix + '.' + item.ext;
    if (!thumb) return fs.readFile(original);
    if (!thumbnails.has(prefix)) {
      thumbnails.set(prefix, readThumbnail(prefix, original).finally(() => thumbnails.delete(prefix)));
    }
    return thumbnails.get(prefix);
  }
  // v1 always used JPEG, which flattened transparent pixels to black. Repair only
  // requested previews, one original at a time even when the gallery opens.
  async function readThumbnail(prefix, original) {
    const cache = prefix + thumbnailSuffix;
    const legacy = prefix + '.thumb.jpg';
    try { return await fs.readFile(cache); }
    catch (error) { if (error.code !== 'ENOENT') throw error; }
    if (original.endsWith('.jpg')) {
      try { return await fs.readFile(legacy); }
      catch (error) { if (error.code !== 'ENOENT') throw error; }
    }
    const task = rebuilding.then(async () => {
      const bytes = await fs.readFile(original);
      checkImageSize(bytes);
      const image = nativeImage.createFromBuffer(bytes);
      if (image.isEmpty()) throw new Error('原图无法解码。');
      const thumb = thumbnailBytes(image);
      const staged = cache + '.' + randomUUID() + '.tmp';
      try {
        await fs.writeFile(staged, thumb);
        await fs.rename(staged, cache);
      } catch {
        await fs.rm(staged, { force: true }).catch(() => {});
      }
      return thumb;
    });
    rebuilding = task.then(() => {}, () => {});
    return task.catch(() => fs.readFile(legacy));
  }
  function resizeThumbnail(image, limit) {
    const { width, height } = image.getSize();
    return image.resize(width >= height ? { width: Math.min(width, limit) } : { height: Math.min(height, limit) });
  }
  function thumbnailBytes(image) {
    const preview = resizeThumbnail(image, 512);
    const pixels = preview.toBitmap();
    for (let i = 3; i < pixels.length; i += 4) {
      if (pixels[i] !== 255) return preview.toPNG();
    }
    return preview.toJPEG(84);
  }
  registerLibrary(register, metadata, data => {
    const { image, bytes, mime } = decodeUpload(data);
    return { bytes, mime, thumb: 'data:image/png;base64,' + resizeThumbnail(image, 128).toPNG().toString('base64') };
  });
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
      if (!defaultDrawingChannel()) throw new Error('请先选择可用的生图渠道。');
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
  register('image-generate', async ({ chatId, prompt, reference, references, source, agent = false, conversationModel,
    omitPreviousImages = false, mode, scale, template, promptOnly = false }) => {
    if (active) throw new Error('已有图片正在生成。');
    const local = mode === 'upscale';
    const enhance = local || mode === 'restore';
    // Keep uploads and gallery references in the displayed order. Older callers
    // may still supply gallery references separately in source.
    const inputs = [...allReferences(source), ...allReferences(references ?? reference)];
    if (enhance && inputs.length !== 1) throw new Error('请选择一张需要放大或修复的原图。');
    if (inputs.length > maxReferences) throw new Error('最多添加 5 张参考图。');
    if (local && ![2, 4].includes(scale)) throw new Error('请选择放大倍数。');
    if (enhance || mode === 'expression') agent = false;
    if (template && !enhance) {
      const { extra, style, setting, rows, direction, settingImage } = template;
      if (typeof extra !== 'string' || extra.length > 12000 || (style != null && !findStyle(style)))
        throw new Error('请重新选择风格模板。');
      template = { extra, ...(style && { style }) };
      if (setting) {
        const { id, name, description } = setting;
        if (typeof id !== 'string' || id.length > 80 || typeof name !== 'string' || !name.trim() || name.length > 40 ||
            typeof description !== 'string' || description.length > 1500) throw new Error('请重新选择设定。');
        template.setting = id === fiveViewSetting.id ? fiveViewSetting : { id, name, description };
        if (Number.isInteger(settingImage) && settingImage >= 0 && settingImage < inputs.length)
          template.settingImage = settingImage;
      }
      if (mode === 'expression') {
        if (!Array.isArray(rows) || rows.length !== 3 ||
            !rows.every(row => Array.isArray(row) && row.length <= 12 && row.every(value => typeof value === 'string' && value.length <= 8)) ||
            !['左', '右'].includes(direction)) throw new Error('表情模板无效。');
        Object.assign(template, { rows, direction });
      }
      prompt = studioPrompt(template, inputs.length);
    }
    if (typeof prompt !== 'string' || !prompt.trim() || prompt.length > 12000) throw new Error('请输入 12,000 字以内的提示词。');
    active = new AbortController();
    activeTurn = randomUUID();
    const turn = { id: activeTurn, chatId: chatId || activeTurn, agent, prompt: prompt.trim(), omitPreviousImages, created: Date.now(), status: 'pending' };
    if (enhance || mode === 'expression') turn.mode = mode;
    if (template && !enhance) turn.template = template;
    if (promptOnly) turn.promptOnly = true;
    if (local) turn.scale = scale;
    const signal = AbortSignal.any([active.signal, AbortSignal.timeout(300000)]);
    let file;
    let thumbnail;
    let previous;
    let recorded = false;
    let saved;
    const operation = enhance || mode === 'expression' ? mode : 'image-generate';
    const report = (state, error) => record(operation, state, {
      ms: Date.now() - turn.created, protocol: local ? 'local' : saved?.protocol,
    }, error);
    const uploads = [];
    try {
      const state = await channels();
      const drawing = defaultDrawingChannel();
      const independent = state.channels.find(item => item.id === state.activeId);
      saved = independent || drawing;
      report('started');
      let refs = [];
      const stored = [];
      let uploadIndex = 0;
      for (const input of inputs) {
        if (typeof input !== 'string') {
          if (!input?.id) throw new Error('参考图来源无效。');
          const bytes = await picture(input.id, !!input.input, false, input.index);
          checkImageSize(bytes);
          const ext = imageFormat(bytes);
          refs.push({ ext, mime: formats[ext], data: bytes.toString('base64') });
          stored.push({ id: input.id, input: !!input.input, ...(input.index ? { index: input.index } : {}) });
          continue;
        }
        const index = uploadIndex++;
        const { bytes, ext, image } = decodeUpload(input);
        refs.push({ ext, mime: formats[ext], data: input });
        const source = { id: turn.id, input: true, ...(index ? { index } : {}) };
        const suffix = index ? '.input-' + index : '.input';
        const files = [path.join(root, turn.id + suffix), path.join(root, turn.id + suffix + thumbnailSuffix)];
        uploads.push(...files);
        await fs.writeFile(files[0], bytes);
        await fs.writeFile(files[1], thumbnailBytes(image));
        stored.push(source);
      }
      if (stored.length) turn.source = stored.length === 1 ? stored[0] : stored;
      if (stored.length && (enhance || mode === 'expression' || !agent && template?.setting?.id === fiveViewSetting.id)) turn.editSource = stored[0];
      if (enhance && !turn.editSource.input) {
        const parent = await lookup(turn.editSource.id);
        if (parent.mode === 'expression' || parent.expression) turn.expression = true;
      }
      if (local) Object.assign(turn, { channel: '本地', model: '本地放大 ' + scale + '×' });
      else if (saved) Object.assign(turn, { channel: saved.name, model: saved.model });
      previous = await load(index, []);
      await save(index, [turn, ...previous]);
      recorded = true;
      let bytes;
      if (local) {
        const original = nativeImage.createFromBuffer(Buffer.from(refs[0].data, 'base64'));
        if (original.isEmpty()) throw new Error('原图无法解码。');
        const size = original.getSize();
        const width = size.width * scale, height = size.height * scale;
        if (width > 16384 || height > 16384 || width * height > 32 * 1024 * 1024)
          throw new Error('放大后尺寸过大，请降低倍数或选择更小的原图。');
        bytes = original.resize({ width, height, quality: 'best' }).toPNG();
      } else if (mode === 'restore') {
        const sourceBytes = Buffer.from(refs[0].data, 'base64');
        const fallback = (reason, error = reason) => {
          report('fallback', error);
          const result = localUpscale(sourceBytes);
          bytes = result.bytes;
          turn.channel = '本地兜底';
          turn.model = '本地放大 ' + result.scale.toFixed(2).replace(/0+$/, '').replace(/\.$/, '') + '×';
          turn.sizeNotice = reason + '已自动切换为本地放大。';
        };
        try {
          if (!saved) throw new Error('尚未配置生图渠道。');
          const key = await readSecret(saved.secret);
          if (!independent && turn.editSource) {
            bytes = await editOnDrawingRelay(drawing, key, turn.prompt, refs, signal, promptOnly);
          }
          if (!bytes) bytes = await requestImage(saved, key, turn.renderPrompt || turn.prompt, refs, signal,
            { forceEdit: Boolean(turn.editSource), expression: false, promptOnly });
          signal.throwIfAborted();
          const issue = restoreProblem(sourceBytes, bytes);
          if (issue) fallback(issue + ' ');
          else {
            const sourceSize = dimensions(sourceBytes), resultSize = dimensions(bytes);
            if (Math.abs(resultSize[0] * sourceSize[1] / (sourceSize[0] * resultSize[1]) - 1) > 0.03)
              turn.sizeNotice = '渠道返回的画幅与原图不同，请对照原图检查。';
          }
        } catch (error) {
          signal.throwIfAborted();
          fallback('AI 放大未完成。 ', error);
        }
      } else if (agent) {
        const selected = conversationModel ? modelId(conversationModel) : drawing?.model;
        if (selected) turn.agentModel = selected;
        const conversation = (await history()).filter(t => t.chatId === turn.chatId).reverse();
        const context = await buildContext(conversation, turn.prompt, refs.map(imageDataUrl),
          async s => {
            const bytes = await picture(s.id, s.input, true, s.index);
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
            context, signal, progress, imageOptions: promptOnly ? {} : renderOptions(drawing, turn.prompt) }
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
          turn.renderPrompt = result.renderPrompt;
          if (result.source === 'new') refs = [];
          else if (result.source === 'attached') turn.editSource = turn.source;
          else {
            turn.editSource = context.refs.get(result.source);
            const original = await picture(turn.editSource.id, turn.editSource.input, false, turn.editSource.index);
            const ext = imageFormat(original);
            refs = [{ ext, mime: formats[ext], data: original.toString('base64') }];
          }
          // An agent can summarize a request and omit its selected style or layout.
          if ((refs.length || template) && !turn.renderPrompt.includes(turn.prompt)) {
            turn.renderPrompt = turn.prompt + '\n' + (refs.length ? '补充编辑说明' : '补充画面细节（以用户描述和所选模板为准）') + '：' + turn.renderPrompt;
          }
          if (refs.length) {
            turn.renderPrompt = '编辑提供的原图。以用户原始要求为准，保留未要求修改的主体、姿势、构图、背景和画风。\n' + turn.renderPrompt;
          }
          turn.renderPrompt = preserveImageOptions(turn.renderPrompt, turn.prompt);
          progress({ phase: 'render', renderPrompt: turn.renderPrompt });
          if (relay && !independent) {
            turn.model = nativeImageTool.model;
            if (refs.length) bytes = await editOnDrawingRelay(drawing, relay.key, turn.renderPrompt, refs, signal, promptOnly);
            if (!bytes) {
              const rendered = await renderRelayImage({ ...relay, imageOptions: promptOnly ? {} : renderOptions(drawing, turn.renderPrompt, sourceAspect(refs)) },
                turn.renderPrompt, refs.map(imageDataUrl));
              turn.model = rendered.imageModel;
              turn.text ||= rendered.text;
              bytes = Buffer.from(rendered.image, 'base64');
            }
          }
        } else {
          const reply = { ...turn, status: 'done' };
          await save(index, [reply, ...previous]);
          report('completed');
          return reply;
        }
      }
      if (!bytes) {
        if (!saved) throw new Error('尚未配置生图渠道。');
        const key = await readSecret(saved.secret);
        if (!independent && turn.editSource) {
          bytes = await editOnDrawingRelay(drawing, key, turn.prompt, refs, signal, promptOnly);
          if (bytes) turn.model = nativeImageTool.model;
        }
        if (!bytes) bytes = await requestImage(saved, key, turn.renderPrompt || turn.prompt, refs, signal,
          { forceEdit: Boolean(turn.editSource), expression: mode === 'expression', promptOnly });
      }
      signal.throwIfAborted();
      const ext = imageFormat(bytes);
      checkImageSize(bytes);
      const image = nativeImage.createFromBuffer(bytes);
      if (image.isEmpty()) throw new Error('返回的图片无法解码。');
      const { width, height } = image.getSize();
      const work = { ...turn, status: 'done', ext, width, height };
      file = path.join(root, work.id + '.' + ext);
      thumbnail = path.join(root, work.id + thumbnailSuffix);
      await fs.writeFile(file, bytes);
      await fs.writeFile(thumbnail, thumbnailBytes(image));
      signal.throwIfAborted();
      await save(index, [work, ...previous]);
      report('completed');
      return work;
    } catch (error) {
      report(active.signal.aborted ? 'cancelled' : 'failed', active.signal.aborted ? undefined : signal.aborted ? 'timeout' : error);
      for (const orphan of [file, thumbnail, ...(recorded ? [] : uploads)].filter(Boolean)) await fs.rm(orphan, { force: true }).catch(() => {});
      if (signal.aborted) error = new Error(active.signal.aborted ? '已停止等待生成结果。' : '生图请求超时，请检查接口任务记录。');
      else if (error.message === 'fetch failed') error = new Error('无法连接生图接口，请检查地址和网络。');
      if (recorded) {
        const needsImageSettings = !signal.aborted && (!saved && error.message === '尚未配置生图渠道。' ||
          unsupportedImageTool(error.message));
        const failed = { ...turn, status: active.signal.aborted ? 'stopped' : 'error',
          error: needsImageSettings ? (saved ? '当前模型或渠道不支持图片生成。' : '还没有可用的生图渠道。') : error.message,
          parameterRejected: !promptOnly && (error.parameterRejected || /HTTP (400|422).*?(size|quality|aspect|尺寸|分辨率|画质)/i.test(error.message)),
          needsImageSettings };
        await save(index, [failed, ...previous]);
        if (chatId) return failed;
      }
      throw error;
    } finally { active = null; activeTurn = null; activeProgress = null; }
  });
  register('image-stop', () => active?.abort());
  register('image-view', async ({ id, input, index, thumb }) => {
    const bytes = await picture(id, input, thumb, Number.isInteger(index) ? index : 0);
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
    const title = studioCaption(item)?.trim().replace(/\s+/g, ' ').slice(0, 40) || 'AI 生图参考';
    return { data, name, title, expression: item.mode === 'expression' || item.expression === true };
  }
  return { drawingReference, isBusy: () => !!active };
}

module.exports = { registerImageStudio };
