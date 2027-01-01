const { studioCaption } = require('./studio-templates.cjs');

// Conversation context is rebuilt locally so switching providers never reuses their response IDs.
const instructions = '你是闪帧图像创作助手。随用户语言交流，文字回复使用 Markdown。讨论构思、询问、要求先别画时，只用文字回答。明确要求画、按某方案执行、修改图片时，在本轮使用图像工具一次，不要用文字声称已画图。高清、修复、换色、增删细节都属于编辑。编辑时保持原图的主体、姿势、构图、背景和风格，只修改用户点名的内容。画幅、清晰度和画质要求用自然语言保留在生图提示词中，并沿用本对话仍然有效的要求。图号按本对话的成图顺序。底图优先顺序是本轮附件、用户指明的历史版本、最近成图、最近上传。';
const nativeImageTool = { type: 'image_generation', model: 'gpt-image-2.6-flare' };
const requestLead = /^(?:(?:请|帮我|麻烦|再|继续)[，、\s]*)+/u;
const editRequest = /^(?:高清|提高清晰度|放大|修复|去掉|移除|删除|[^，。！？\n]{1,24}(?:换成|改成|调成|变成))/u;
const newImageRequest = /^(?:画|生成|设计|做)一[张幅个]/u;

function unsupportedImageTool(message) {
  return /(?:image[_ ]generation|生图|图片生成).{0,45}(?:not supported|not enabled|unsupported|disabled|不支持|未开通)|(?:does not support|unsupported|unknown|unrecognized|not supported|不支持|未开通).{0,45}(?:image[_ ]generation|生图|图片生成)/i.test(message);
}
function imageSource(context) {
  return {
    type: 'string',
    enum: ['new', ...(context.defaultSource ? ['default'] : []), ...(context.hasAttachment ? ['attached'] : []), ...context.refs.keys()],
    description: '续改且未指定版本选 default。编辑本轮附件选 attached，用户点名旧图时选对应图号。只有独立新图或没有底图可用时选 new。只能使用列出的值。',
  };
}

async function buildContext(turns, prompt, attachment, view, omitPreviousImages) {
  const attachments = Array.isArray(attachment) ? attachment.filter(Boolean).slice(0, 5) : attachment ? [attachment] : [];
  const sourceList = value => Array.isArray(value) ? value : value ? [value] : [];
  const refs = new Map();
  const messages = [];
  const catalog = [];
  const previews = [];
  let images = 0, uploads = 0;
  function remember(label, source, caption) {
    if (omitPreviousImages) return;
    refs.set(label, source);
    catalog.push(label + '：' + caption.slice(0, 160));
    previews.push(label);
  }
  for (const turn of turns) {
    if (turn.status !== 'done') continue;
    // Keep historical template choices as labels, not fresh instructions for every later image.
    const caption = studioCaption(turn);
    for (const source of sourceList(turn.source)) {
      if (source.input && source.id === turn.id) remember('upload' + ++uploads, source, caption);
    }
    messages.push({ role: 'user', content: caption });
    let reply = turn.text || '';
    if (turn.ext) {
      const label = 'image' + ++images;
      remember(label, { id: turn.id }, turn.template ? caption : turn.renderPrompt || turn.prompt);
      reply += '［已生成 ' + label + '］';
    }
    if (reply) messages.push({ role: 'assistant', content: reply });
  }
  const recent = [];
  let budget = 30000;
  for (const m of messages.reverse()) {
    if (m.content.length > budget) break;
    budget -= m.content.length;
    recent.unshift(m);
    if (recent.length >= 32) break;
  }
  const content = [];
  if (catalog.length) content.push({ type: 'input_text', text: '本对话图片目录：\n' + catalog.join('\n') });
  // Planning uses thumbnails. The image request reads the selected original separately.
  for (const label of [...new Set([previews[0], ...previews.slice(-3)])].filter(Boolean)) {
    content.push({ type: 'input_text', text: label }, { type: 'input_image', image_url: await view(refs.get(label)) });
  }
  attachments.forEach((image, index) => {
    content.push({ type: 'input_text', text: 'attached' + (attachments.length > 1 ? (index + 1) : '') + '（本轮指定的参考图）' },
      { type: 'input_image', image_url: image });
  });
  content.push({ type: 'input_text', text: prompt });
  const defaultSource = attachments.length ? 'attached' : [...refs.keys()].findLast(label => label.startsWith('image')) ?? previews.at(-1);
  const request = prompt.replace(requestLead, '');
  const expectsEdit = !newImageRequest.test(request) && editRequest.test(request);
  return { refs, defaultSource, expectsEdit, hasAttachment: attachments.length > 0, input: [...recent, { role: 'user', content }] };
}

function unpack(result, chat) {
  if (chat) {
    const message = result.choices?.[0]?.message;
    return { text: message?.content || '', calls: (message?.tool_calls || []).map(call => call.function) };
  }
  if (result.status && result.status !== 'completed') throw new Error('对话请求未完成，请重试。');
  const output = result.output || [];
  const text = output.filter(item => item.type === 'message').flatMap(item => item.content || [])
    .map(part => part.text || part.refusal || '').join('');
  const image = output.find(item => item.type === 'image_generation_call' && item.result);
  return { text, output, model: result.model, effort: result.reasoning?.effort,
    calls: output.filter(item => item.type === 'function_call'), image: image?.result, imageModel: image?.model,
    ...(result.usage && { usage: result.usage }),
    imageAction: image?.action };
}

// Some Responses relays support streaming only, while others return a JSON response to the same request.
async function readResult(response, chat, progress, onEvent) {
  const max = 100 * 1024 * 1024;
  let bytes = 0;
  const decoder = new TextDecoder();
  let pending = '', text = '', completed, done = false, rendering = false;
  const calls = [], finishedItems = new Map();
  const stream = response.headers.get('content-type')?.includes('text/event-stream');
  function frame(value) {
    const data = value.split(/\r?\n/).filter(line => line.startsWith('data:')).map(line => line.slice(5).trimStart()).join('\n');
    if (!data) return;
    if (data === '[DONE]') { done = true; return; }
    const e = JSON.parse(data);
    onEvent?.(e);
    if (e.error || e.type === 'response.failed' || e.type === 'response.incomplete') throw new Error(e.error?.message || e.response?.error?.message || '模型中断了本次对话。');
    if (e.type === 'response.output_item.done' && e.item) finishedItems.set(e.output_index ?? finishedItems.size, e.item);
    if (e.type === 'response.completed') completed = e.response;
    if (!rendering && (e.type === 'response.output_item.added' && e.item?.type === 'image_generation_call' ||
      e.type === 'response.image_generation_call.in_progress' || e.type === 'response.image_generation_call.generating')) {
      rendering = true;
      progress({ phase: 'render' });
    }
    if (e.type === 'response.image_generation_call.partial_image' && e.partial_image_b64) progress({ phase: 'render', preview: 'data:image/png;base64,' + e.partial_image_b64 });
    const choice = e.choices?.[0];
    if (choice?.finish_reason === 'stop' || choice?.finish_reason === 'tool_calls') done = true;
    const delta = chat ? choice?.delta?.content : e.type === 'response.output_text.delta' && e.delta;
    if (typeof delta === 'string' && delta) { text += delta; progress({ delta }); }
    for (const part of choice?.delta?.tool_calls || []) {
      const call = calls[part.index] ||= { name: '', arguments: '' };
      call.name += part.function?.name || ''; call.arguments += part.function?.arguments || '';
    }
  }
  for await (const chunk of response.body) {
    bytes += chunk.length;
    if (bytes > max) throw new Error('对话接口返回的数据过大。');
    pending += decoder.decode(chunk, { stream: true });
    if (!stream) continue;
    let sep;
    while ((sep = /\r?\n\r?\n/.exec(pending))) {
      frame(pending.slice(0, sep.index)); pending = pending.slice(sep.index + sep[0].length);
    }
    // A relay can keep the HTTP stream open after the terminal Responses event.
    if (!chat && completed) { pending = ''; break; }
  }
  pending += decoder.decode();
  if (!stream) {
    const data = JSON.parse(pending);
    onEvent?.(data);
    if (data.error) throw new Error(data.error.message || '渠道返回错误。');
    return unpack(data, chat);
  }
  if (pending.trim()) frame(pending);
  if (chat && done) return { text, calls };
  if (completed) {
    const output = completed.output?.length ? [...completed.output] : [...finishedItems.values()];
    // Some relays omit reasoning from the terminal envelope but deliver it in
    // output_item.done. Restore its position without duplicating tool calls.
    for (const [index, item] of finishedItems) {
      if (item.type !== 'reasoning' || !item.encrypted_content) continue;
      const at = output.findIndex((entry, i) => entry.type === 'reasoning'
        && (entry.id && item.id ? entry.id === item.id : i === index));
      if (at < 0) output.splice(index, 0, item);
      else if (!output[at].encrypted_content) output[at] = item;
    }
    const result = unpack({ ...completed, output }, false);
    if (!result.text) result.text = text;
    return result;
  }
  throw new Error('对话连接提前结束，请检查渠道任务记录。');
}

async function requestAgent({ base, key, model, protocol, nativeTool, context, signal, progress, forceImage = false }) {
  const chat = protocol === 'chat';
  const imageTool = nativeTool || {
    name: 'render_image', description: '生成一张新图，或按要求编辑指定底图。',
    strict: true,
    parameters: { type: 'object', properties: {
      prompt: { type: 'string', description: '结合历史讨论，完整描述成图要求或要修改和保留的细节。' },
      source: imageSource(context),
    }, required: ['prompt', 'source'], additionalProperties: false },
  };
  const tool = nativeTool || (chat ? { type: 'function', function: imageTool } : { type: 'function', ...imageTool });
  const messages = chat && context.input.map(m => typeof m.content === 'string' ? m : { ...m, content: m.content.map(p =>
    p.type === 'input_text' ? { type: 'text', text: p.text } : { type: 'image_url', image_url: { url: p.image_url } }) });
  const body = chat ? { messages: [{ role: 'system', content: instructions }, ...messages] } : { instructions, input: context.input, store: false };
  try {
    const response = await fetch(base + (chat ? '/chat/completions' : '/responses'), { method: 'POST', redirect: 'error', signal,
      headers: { Authorization: 'Bearer ' + key, 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...body, model, tools: [tool], stream: true,
        tool_choice: forceImage ? { type: 'image_generation' } : 'auto', parallel_tool_calls: false }) });
    if (!response.ok) {
      const error = await response.json().catch(() => ({}));
      throw new Error('对话渠道 HTTP ' + response.status + ' · ' + (error.error?.message || '请检查协议、模型和渠道权限。'));
    }
    const result = await readResult(response, chat, progress);
    if (result.calls.length) {
      if (result.calls.length !== 1 || result.calls[0].name !== 'render_image' || nativeTool) throw new Error('模型返回了不支持的工具调用。');
      return imagePlan(JSON.parse(result.calls[0].arguments), context, result.text);
    }
    if (forceImage && !result.image) throw new Error('生图接口没有返回图片。');
    if (nativeTool?.action === 'edit' && result.imageAction === 'generate') throw new Error('渠道返回了新图，未执行图片编辑。');
    if (!result.image && !result.text?.trim()) throw new Error('对话模型没有返回文字或图片。');
    return { text: result.text, image: result.image, imageModel: result.image && (result.imageModel || nativeTool?.model) };
  } catch (error) { throw new Error(String(error.message).replaceAll(key, '***').slice(0, 650)); }
}

async function requestRelayAgent(options, useNativeImage) {
  if (!useNativeImage || options.context.defaultSource) return requestAgent(options);
  let capabilityError;
  try {
    return await requestAgent({ ...options, nativeTool: { ...nativeImageTool, ...options.imageOptions } });
  } catch (error) {
    if (options.signal?.aborted || !unsupportedImageTool(error.message)) throw error;
    capabilityError = error;
  }
  // A relay may reject image_generation on every turn, even when the user only wants to talk.
  const result = await requestAgent(options);
  if (result.renderPrompt) throw capabilityError;
  return result;
}

function renderRelayImage(options, prompt, imageUrl) {
  const content = [{ type: 'input_text', text: prompt }];
  const images = Array.isArray(imageUrl) ? imageUrl : imageUrl ? [imageUrl] : [];
  images.slice(0, 5).forEach(image => content.push({ type: 'input_image', image_url: image, detail: 'high' }));
  return requestAgent({
    ...options,
    nativeTool: { ...nativeImageTool, ...options.imageOptions, action: images.length ? 'edit' : 'generate' },
    forceImage: true,
    context: { input: [{ role: 'user', content }] },
  });
}

function imagePlan(args, context, text) {
  if (typeof args?.prompt !== 'string' || !args.prompt.trim() || args.prompt.length > 20000) throw new Error('模型没有提供有效的生图描述。');
  let source = args.source === 'default' ? context.defaultSource : args.source;
  if (source !== 'new' && !(source === 'attached' && context.hasAttachment) && !context.refs.has(source)) {
    throw new Error('模型选择的底图不在这段对话中。');
  }
  if (context.hasAttachment) source = 'attached';
  else if (source === 'new' && context.expectsEdit && context.defaultSource) source = context.defaultSource;
  return { text, renderPrompt: args.prompt.trim(), source };
}

async function planWithLocalCodex(server, cwd, { model, context, signal }) {
  signal.throwIfAborted();
  const { thread, model: activeModel } = await server.request('thread/start', {
    cwd, model, ephemeral: true, sandbox: 'read-only', approvalPolicy: 'never',
    developerInstructions: instructions + '这里由应用负责出图。不要调用工具或读写文件。讨论时返回 text，prompt 留空，source 用 new。出图时返回完整的 prompt 和 source。按文字方案生成新图时 source 用 new。',
  });
  signal.throwIfAborted();
  const input = context.input.flatMap(({ role, content }) => typeof content === 'string'
    ? [{ type: 'text', text: (role === 'assistant' ? '历史回复：' : '历史请求：') + content, text_elements: [] }]
    : content.map(part => part.type === 'input_image'
      ? { type: 'image', url: part.image_url }
      : { type: 'text', text: part.text, text_elements: [] }));
  const outputSchema = {
    type: 'object', properties: { text: { type: 'string' }, prompt: { type: 'string' }, source: imageSource(context) },
    required: ['text', 'prompt', 'source'], additionalProperties: false,
  };
  const response = await new Promise((resolve, reject) => {
    let turnId;
    let reply;
    const interrupt = () => {
      if (turnId) server.request('turn/interrupt', { threadId: thread.id, turnId }).catch(() => {});
    };
    function finish(error) {
      server.off('notification', notification);
      server.off('disconnect', finish);
      signal.removeEventListener('abort', abort);
      if (error) reject(error);
      else resolve(reply);
    }
    function abort() {
      interrupt();
      finish(signal.reason);
    }
    function notification(method, params) {
      if (params.threadId !== thread.id) return;
      if (method === 'item/completed' && params.item?.type === 'agentMessage') reply = params.item.text;
      if (method === 'turn/completed') finish(params.turn.status === 'completed' && reply ? null
        : new Error(params.turn.error?.message || 'Codex 没有完成本轮对话。'));
    }
    server.on('notification', notification);
    server.once('disconnect', finish);
    signal.addEventListener('abort', abort, { once: true });
    server.request('turn/start', { threadId: thread.id, input, outputSchema }).then(({ turn }) => {
      turnId = turn.id;
      if (signal.aborted) interrupt();
    }, finish);
  });
  let result;
  try { result = JSON.parse(response); }
  catch { throw new Error('Codex 未返回有效的创作回复，请重试。'); }
  if (result?.prompt) return { ...imagePlan(result, context, result.text), model: activeModel };
  if (!result?.text?.trim()) throw new Error('Codex 没有返回文字或生图描述。');
  return { text: result.text, model: activeModel };
}

module.exports = { buildContext, requestAgent, requestRelayAgent, renderRelayImage, nativeImageTool, unsupportedImageTool, planWithLocalCodex, readResult };
