import { KeyField } from './key-field.jsx';
import { checkImageSize } from '../desktop/image-size.cjs';
import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { ArrowUp, Check, ChevronDown, Download, ImagePlus, Layers3, Lightbulb, LoaderCircle, Maximize2, MessageSquare, Minimize2, Quote, RefreshCw, RotateCcw, Search, Settings2, Sparkles, Square, SquarePen, X } from 'lucide-react';
import Markdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { imageOptions, optionsIn, withImageOption } from '../desktop/image-options.cjs';
import { modelLabel } from './settings.jsx';
import './image-studio.css';

const api = window.workbench;
const protocols = { images: 'OpenAI Images', responses: 'OpenAI Responses', gemini: 'Google Gemini' };
const newChannel = { name: '', baseUrl: 'https://sub2api.hzzy.top/', protocol: 'images', model: '', models: [] };
const message = error => String(error.message || error).replace(/^Error invoking remote method '[^']+': Error: /, '');

function StudioDialog({ title, close, children, wide }) {
  const dialog = useRef(null);
  useEffect(() => { dialog.current.showModal(); }, []);
  return <dialog ref={dialog} className={'image-dialog' + (wide ? ' wide' : '')} aria-label={title}
    onCancel={event => { event.preventDefault(); close(); }}
    onClick={event => { if (event.target === dialog.current) close(); }}>
    <div><header><h2>{title}</h2><button className="icon-btn" aria-label="关闭" onClick={close}><X size={17}/></button></header>{children}</div>
  </dialog>;
}

function ImageChannelForm({ channels, profile, save, cancel }) {
  const [draft, setDraft] = useState(profile ?? newChannel);
  const [key, setKey] = useState('');
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const [confirmRemove, setConfirmRemove] = useState(false);
  function edit(channel) {
    setDraft(channel); setKey(''); setError(''); setConfirmRemove(false);
  }
  function changeConnection(field, value) {
    setDraft(previous => ({ ...previous, [field]: value, models: [], model: '' }));
    setError('');
  }
  async function fetchModels() {
    setBusy('fetch'); setError('');
    try {
      const models = await api['image-models']({ ...draft, key });
      setDraft(previous => ({ ...previous, models, model: models.includes(previous.model) ? previous.model : models[0] }));
    } catch (e) { setError(message(e)); }
    finally { setBusy(''); }
  }
  async function submit(event) {
    event.preventDefault();
    setBusy('save'); setError('');
    try { save(await api['image-config']({ ...draft, key })); }
    catch (e) { setError(message(e)); }
    finally { setBusy(''); }
  }
  async function remove() {
    if (!confirmRemove) { setConfirmRemove(true); return; }
    setBusy('remove'); setError('');
    try { save(await api['image-remove']({ id: draft.id })); }
    catch (e) { setError(message(e)); }
    finally { setBusy(''); }
  }
  return <form className="image-channel-form" onSubmit={submit}>
    <fieldset disabled={!!busy}>
      {channels.length > 0 && <label className="field">编辑渠道<select value={draft.id ?? ''} onChange={e => edit(channels.find(c => c.id === e.target.value) ?? newChannel)}>
        <option value="">添加新渠道</option>{channels.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}
      </select></label>}
      <div className="channel-fields">
        <label className="field">渠道名称<input maxLength={60} placeholder="例如，我的生图服务" value={draft.name} onChange={e => setDraft({ ...draft, name: e.target.value })}/></label>
        <label className="field">接口协议<select value={draft.protocol} onChange={e => changeConnection('protocol', e.target.value)}>
          {Object.entries(protocols).map(([id, name]) => <option value={id} key={id}>{name}</option>)}
        </select></label>
      </div>
      <label className="field">API 基地址<input required type="url" value={draft.baseUrl} onChange={e => changeConnection('baseUrl', e.target.value)}/></label>
      <KeyField key={draft.id} required={!draft.id} value={key} placeholder={draft.id ? '已保存 · 留空沿用' : '粘贴密钥'}
        onChange={e => { setKey(e.target.value); changeConnection('models', []); }}/>
      <label className="field" htmlFor="channel-model">生图模型</label>
      <div className="model-fetch"><select id="channel-model" value={draft.model} disabled={!draft.models.length} onChange={e => setDraft({ ...draft, model: e.target.value })}>
        {!draft.models.length && <option value="">先获取模型列表</option>}
        {draft.models.map(id => <option key={id}>{id}</option>)}
      </select><button type="button" className="button" disabled={!draft.baseUrl || (!draft.id && !key.trim())} onClick={fetchModels}>
        <RefreshCw size={14}/>{busy === 'fetch' ? '获取中…' : '获取模型'}</button></div>
      {error && <p className="error-text" role="alert">{error}</p>}
      <div className="modal-actions">
        {draft.id && <button className="remove-channel" type="button" onClick={remove}>{confirmRemove ? '确认移除' : '移除渠道'}</button>}
        <button className="button" type="button" onClick={cancel}>取消</button>
        <button className="button primary" disabled={!draft.model}>{busy === 'save' ? '保存中…' : '保存并使用'}</button>
      </div>
    </fieldset>
  </form>;
}

export function ImageConnectionSettings({ openCodex }) {
  const [connection, setConnection] = useState(null);
  const [editing, setEditing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let current = true;
    api['image-studio']().then(state => { if (current) setConnection(state); })
      .catch(e => { if (current) setError(message(e)); });
    return () => { current = false; };
  }, [attempt]);
  const independent = connection?.channels.find(channel => channel.id === connection.activeId);
  function save(state) {
    setConnection(previous => ({ ...previous, ...state }));
    setEditing(false);
  }
  async function activate(id) {
    setBusy(true); setError('');
    try { save(await api['image-select']({ id })); }
    catch (e) { setError(message(e)); }
    finally { setBusy(false); }
  }
  if (!connection) return <div className="connection-card" role="status">{error || '正在读取生图设置…'}
    {error && <button className="button" onClick={() => { setError(''); setAttempt(value => value + 1); }}>重试</button>}
  </div>;
  return <div className="image-connection-settings">
    <div className={'connection-card' + (!independent ? ' active-image-connection' : '')}>
      <span className="connection-icon"><Sparkles size={19}/></span>
      <div><h3>使用 Codex 中转站</h3><p>{connection.drawingRelay ? '沿用 Codex 连接里的地址、密钥和默认模型。' : '连接支持图片生成的 Codex 中转站后即可使用。'}</p>
        {connection.drawingRelay && <small>{connection.drawingRelay.model}</small>}</div>
      {independent ? <button className="button" disabled={busy} onClick={() => activate('drawing')}>切回默认</button>
        : connection.drawingRelay ? <span className="channel-current">使用中</span>
        : <button className="button" onClick={openCodex}>设置 Codex</button>}
    </div>
    <div className={'connection-card' + (independent ? ' active-image-connection' : '')}>
      <span className="connection-icon"><Layers3 size={19}/></span>
      <div><h3>独立生图渠道</h3><p>{independent ? independent.name + ' · ' + independent.model : '已有其他生图服务时，可在这里单独连接。'}</p></div>
      <button className="button" disabled={busy || editing} onClick={() => setEditing(true)}>{connection.channels.length ? '管理渠道' : '添加渠道'}</button>
    </div>
    {!editing && connection.channels.length > 0 && <label className="field image-channel-picker">当前生图渠道
      <select disabled={busy} value={independent?.id ?? 'drawing'} onChange={e => activate(e.target.value)}>
        <option value="drawing">使用 Codex 中转站</option>
        {connection.channels.map(channel => <option key={channel.id} value={channel.id}>{channel.name}</option>)}
      </select></label>}
    {editing && <ImageChannelForm channels={connection.channels} profile={independent} save={save} cancel={() => setEditing(false)}/>}
    {error && <p className="error-text" role="alert">{error}</p>}
  </div>;
}

function Artwork({ id, sourceInput = false, thumb = false, alt }) {
  const [src, setSrc] = useState('');
  const [error, setError] = useState('');
  useEffect(() => {
    let current = true;
    setSrc(''); setError('');
    api['image-view']({ id, input: sourceInput, thumb }).then(data => { if (current) setSrc(data); })
      .catch(e => { if (current) setError(message(e)); });
    return () => { current = false; };
  }, [id, sourceInput, thumb]);
  return src ? <img src={src} alt={alt}/> : <span role="status">{error || '载入中…'}</span>;
}

function ReferenceImage({ reference }) {
  return reference.src ? <img src={reference.src} alt="参考图"/> :
    <Artwork id={reference.id} sourceInput={reference.input} thumb alt="参考图"/>;
}

function OptionGroup({ title, options, value, change, ratios, labels = {} }) {
  return <fieldset className="chat-option-group"><legend>{title}</legend><div className={ratios ? 'ratio-options' : ''}>
    {options.map(option => <button key={option} aria-pressed={option === value} onClick={() => change(option)}>
      {ratios && <i style={{ aspectRatio: option.replace(':', ' / ') }}/>} {labels[option] || option}</button>)}
  </div></fieldset>;
}

function ChatTurn({ turn, numbers, preview, cite, reuse, download, retry, pending, openSettings, sendToDrawing }) {
  const [sendingToDrawing, setSendingToDrawing] = useState(false);
  const rendering = turn.status === 'pending' && (!turn.agent || turn.phase === 'render');
  const ratio = rendering ? optionsIn(turn.renderPrompt || turn.prompt, 'ratio').at(-1)?.value : undefined;
  const [width, height] = ratio?.split(':').map(Number) ?? [];
  const aspect = width > 0 && height > 0 ? width / height : 1;
  return <article className="chat-turn">
    <div className="chat-bubble">{turn.source && <div className="chat-sent-reference"><ReferenceImage reference={turn.source}/></div>}{turn.prompt}</div>
    <div className="chat-response">
      <div className="chat-byline"><img src="icon.png" alt=""/>闪帧<time>{new Date(turn.created).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' })}</time>
        {turn.ext && <small>图 {numbers.get(turn.id)}{numbers.has(turn.editSource?.id) && !turn.editSource?.input ? ' · 基于图 ' + numbers.get(turn.editSource.id) : ''}</small>}</div>
      {turn.text && <div className="chat-assistant-text"><Markdown remarkPlugins={[remarkGfm]} skipHtml disallowedElements={['a', 'img']} unwrapDisallowed>{turn.text}</Markdown></div>}
      {turn.status === 'done' && turn.ext ? <div className="chat-result" style={{ width: Math.min(460, 315 * turn.width / turn.height) }}>
        <button className="chat-picture" aria-label="预览原图" style={{ aspectRatio: turn.width + ' / ' + turn.height }} onClick={() => preview(turn)}>
          <Artwork id={turn.id} thumb alt={turn.prompt}/><span className="chat-zoom"><Maximize2 size={15}/></span></button>
        <div className="chat-result-tools"><button onClick={() => cite(turn)}><Quote size={14}/>引用</button>
          <button className="chat-result-draw" disabled={sendingToDrawing} onClick={async () => {
            setSendingToDrawing(true);
            try { await sendToDrawing(turn); } finally { setSendingToDrawing(false); }
          }}><SquarePen size={14}/>{sendingToDrawing ? '正在准备' : '去绘制'}</button>
          <button aria-label="保存原图" title="保存原图" onClick={() => download(turn)}><Download size={15}/></button></div>
      </div> : turn.status === 'done' ? null : rendering ?
        <div className="chat-rendering" data-preview={Boolean(turn.preview)} style={{ aspectRatio: aspect, width: Math.min(460, 315 * aspect) }}>
          {turn.preview && <img src={turn.preview} alt="生成中预览"/>}
          <div className="chat-rendering-label" role="status"><Sparkles size={15} aria-hidden="true"/>正在生成图片…</div>
        </div> : turn.status === 'pending' ? <div className="chat-pending" role="status"><LoaderCircle size={16} aria-hidden="true"/>正在回复…</div> :
        <div className="chat-failure"><span>{turn.error}</span><div>
          {turn.needsImageSettings ? <button onClick={() => openSettings('images')}>设置生图渠道</button>
            : <button disabled={pending} onClick={() => retry(turn)}>重试</button>}
          <button onClick={() => reuse(turn)}>编辑提示词</button>
        </div></div>}
    </div>
  </article>;
}

const emptyDraft = { prompt: '', reading: false, error: '' };

function ConversationModelMenu({ models, value, defaultLabel, onChange }) {
  const [open, setOpen] = useState(false);
  const root = useRef(null);
  const trigger = useRef(null);
  const menu = useRef(null);
  const label = value ? modelLabel(models.find(model => model.id === value)) : defaultLabel;

  function close(restoreFocus = false) {
    if (restoreFocus) trigger.current?.focus();
    setOpen(false);
  }
  useLayoutEffect(() => {
    if (open) menu.current.querySelector('[aria-checked="true"]')?.focus();
  }, [open]);
  useEffect(() => {
    if (!open) return;
    function dismiss(event) {
      if (!root.current?.contains(event.target)) close();
    }
    document.addEventListener('pointerdown', dismiss);
    return () => document.removeEventListener('pointerdown', dismiss);
  }, [open]);

  function navigate(event) {
    if (event.key === 'Escape') {
      event.preventDefault();
      close(true);
      return;
    }
    if (!['ArrowUp', 'ArrowDown', 'Home', 'End'].includes(event.key)) return;
    event.preventDefault();
    const options = [...menu.current.querySelectorAll('button')];
    const current = options.indexOf(document.activeElement);
    const step = event.key === 'ArrowUp' ? -1 : 1;
    const next = event.key === 'Home' ? 0 : event.key === 'End' ? options.length - 1
      : (current + step + options.length) % options.length;
    options[next]?.focus();
  }

  return <div className="chat-model" ref={root} onBlur={event => {
    if (event.relatedTarget && !event.currentTarget.contains(event.relatedTarget)) close();
  }}>
    <button type="button" className="chat-model-trigger" ref={trigger} aria-label={'对话模型：' + label}
      aria-haspopup="menu" aria-expanded={open} aria-controls={open ? 'chat-model-menu' : undefined}
      onClick={() => setOpen(!open)} onKeyDown={event => {
        if (['ArrowUp', 'ArrowDown'].includes(event.key)) { event.preventDefault(); setOpen(true); }
      }}>
      <MessageSquare size={14} aria-hidden="true"/><span>{label}</span><ChevronDown size={12} aria-hidden="true"/>
    </button>
    {open && <div className="chat-model-menu" id="chat-model-menu" role="menu" aria-label="对话模型" ref={menu} onKeyDown={navigate}>
      {[{ id: '', label: defaultLabel }, ...models.map(model => ({ id: model.id, label: modelLabel(model) }))].map(option =>
        <button type="button" key={option.id} role="menuitemradio" aria-checked={option.id === value} tabIndex={-1}
          onClick={() => { onChange(option.id); close(true); }}>
          <span>{option.label}</span>{option.id === value && <Check size={15} aria-hidden="true"/>}
        </button>)}
    </div>}
  </div>;
}

const dateLabel = time => new Date(time).toLocaleDateString('zh-CN', { month: 'short', day: 'numeric' });
function organize(turns) {
  const chats = new Map();
  for (const turn of [...turns].reverse()) {
    let chat = chats.get(turn.chatId);
    if (!chat) { chat = { id: turn.chatId, title: turn.prompt, turns: [], updated: turn.created }; chats.set(chat.id, chat); }
    chat.turns.push(turn);
    chat.updated = turn.created;
  }
  return [...chats.values()].sort((a, b) => b.updated - a.updated);
}

export function ImageStudio({ visible, blocked, codex, models, openSettings, handoff, sendToDrawing }) {
  const [ready, setReady] = useState(false);
  const [connections, setConnections] = useState({ channels: [], activeId: '' });
  const [drawingRelay, setDrawingRelay] = useState(null);
  const savedProfile = connections.channels.find(item => item.id === connections.activeId);
  const profile = savedProfile || drawingRelay;
  const [turns, setTurns] = useState([]);
  const [chatId, selectChat] = useState(() => crypto.randomUUID());
  const [drafts, setDrafts] = useState({});
  const [filter, setFilter] = useState('');
  const [settings, setSettings] = useState(false);
  const [selected, select] = useState(null);
  const [expanded, expand] = useState(false);
  const [agentMode, setAgentMode] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [attempt, retry] = useState(0);
  const file = useRef(null);
  const input = useRef(null);
  const panel = useRef(null);
  const scroller = useRef(null);
  const initialized = useRef(false);
  const appliedHandoff = useRef('');
  const followReply = useRef(true);
  const working = useRef(false);
  const reads = useRef(new Map());
  const chats = React.useMemo(() => organize(turns), [turns]);
  const chat = chats.find(item => item.id === chatId);
  const numbers = new Map(chat?.turns.filter(t => t.ext).map((t, i) => [t.id, i + 1]));
  const pending = turns.find(item => item.status === 'pending');
  const draft = drafts[chatId] || emptyDraft;
  const reference = draft.reference;
  const modelChoices = models.filter(model => model.id !== codex.defaultModel);
  const selectedModel = modelChoices.find(model => draft.conversationModel === model.id && draft.providerId === codex.id)?.id ?? '';
  const defaultLabel = modelLabel(models.find(model => model.id === codex.defaultModel) ?? { id: codex.defaultModel, name: codex.defaultModel });
  const optionValue = field => optionsIn(draft.prompt, field).at(-1)?.value;
  const imageOptionsLabel = Object.keys(imageOptions).map(optionValue).filter(Boolean).join(' · ');
  const draftChats = Object.entries(drafts).filter(([id, item]) => !chats.some(c => c.id === id) && (item.prompt || item.reference || item.reading))
    .map(([id, item]) => ({ id, title: item.prompt || '新对话', turns: [], updated: null }));
  const list = [...draftChats, ...chats].filter(c => !filter.trim() || [c.title, ...c.turns.map(t => t.prompt)].some(s => s.toLowerCase().includes(filter.trim().toLowerCase())));

  function edit(patch, id = chatId) {
    setDrafts(previous => ({ ...previous, [id]: { ...emptyDraft, ...previous[id], ...patch } }));
  }
  useEffect(() => {
    if (!visible || blocked) return;
    let current = true;
    api['image-studio']().then(state => {
      if (!current) return;
      setDrawingRelay(state.drawingRelay);
      setConnections({ channels: state.channels, activeId: state.activeId });
      setLoadError('');
      if (!initialized.current) {
        setTurns(state.turns);
        if (state.turns.length) selectChat(state.turns[0].chatId);
        initialized.current = true;
        setReady(true);
      }
    }).catch(e => { if (current) setLoadError(message(e)); });
    return () => { current = false; };
  }, [visible, blocked, attempt]);
  useEffect(() => {
    if (!visible || blocked || !ready || !handoff?.src || appliedHandoff.current === handoff.id) return;
    appliedHandoff.current = handoff.id;
    const id = crypto.randomUUID();
    setDrafts(previous => ({ ...previous, [id]: { ...emptyDraft, reference: { src: handoff.src, name: handoff.name || '绘制参考图' } } }));
    selectChat(id);
    setFilter('');
    setAgentMode(true);
    setSettings(false);
    select(null);
    requestAnimationFrame(() => input.current?.focus());
  }, [visible, blocked, ready, handoff]);
  useEffect(() => api.imageProgress(({ chatId, delta, ...change }) => {
    setTurns(items => items.map(t => t.chatId === chatId && t.status === 'pending'
      ? { ...t, ...change, text: (t.text || '') + (delta || '') } : t));
  }), []);
  // Rejoin a request already running in the main process after a renderer reload.
  useEffect(() => {
    if (!pending || working.current || !visible) return;
    let current = true;
    const timer = setInterval(() => api['image-studio']().then(state => { if (current) setTurns(state.turns); })
      .catch(e => { if (current) setLoadError(message(e)); }), 1200);
    return () => { current = false; clearInterval(timer); };
  }, [pending?.id, visible]);
  useEffect(() => {
    if (visible && scroller.current) scroller.current.scrollTop = scroller.current.scrollHeight;
  }, [chatId, chat?.turns.length, chat?.turns.at(-1)?.status, visible]);
  const latestReply = chat?.turns.at(-1);
  useEffect(() => {
    if (visible && followReply.current && scroller.current) scroller.current.scrollTop = scroller.current.scrollHeight;
  }, [latestReply?.text, latestReply?.phase, latestReply?.preview, visible]);
  useEffect(() => {
    if (!visible || blocked) setSettings(false);
    if (!settings) return;
    const outside = e => { if (!panel.current?.contains(e.target)) setSettings(false); };
    const escape = e => { if (e.key === 'Escape') { setSettings(false); panel.current?.querySelector('.chat-params')?.focus(); } };
    document.addEventListener('pointerdown', outside); document.addEventListener('keydown', escape);
    return () => { document.removeEventListener('pointerdown', outside); document.removeEventListener('keydown', escape); };
  }, [settings, visible, blocked]);

  function openChat(id) {
    selectChat(id); setSettings(false); expand(false); input.current?.focus();
  }
  function setReference(value) {
    reads.current.delete(chatId); edit({ reference: value, reading: false, error: '' });
  }
  function pickReference(files) {
    const chosen = files?.[0];
    if (!chosen) return;
    if (files.length !== 1 || chosen.size > 15 * 1024 * 1024 || !['image/png','image/jpeg','image/webp'].includes(chosen.type)) {
      edit({ error: '请选择一张 15 MB 以内的 PNG、JPEG 或 WebP 图片。' }); return;
    }
    const reader = new FileReader();
    reads.current.set(chatId, reader); edit({ error: '', reading: true });
    reader.onloadend = () => {
      if (reads.current.get(chatId) !== reader) return;
      if (reader.result instanceof ArrayBuffer) {
        try { checkImageSize(new Uint8Array(reader.result)); }
        catch (error) {
          reads.current.delete(chatId);
          edit({ reading: false, error: error.message }, chatId);
          return;
        }
        reader.readAsDataURL(chosen);
        return;
      }
      reads.current.delete(chatId);
      edit(reader.error ? { reading: false, error: '读取参考图失败。' } :
        { reference: { src: reader.result, name: chosen.name }, reading: false }, chatId);
    };
    reader.readAsArrayBuffer(chosen);
  }
  function cite(item) { setReference({ id: item.id }); select(null); setSettings(false); input.current?.focus(); }
  function reuse(item) {
    reads.current.delete(chatId); edit({ prompt: item.prompt, reference: item.source || null, reading: false, error: '' });
    select(null); input.current?.focus();
  }
  async function download(item) {
    try { await api['image-export']({ id: item.id }); } catch (e) { select(null); edit({ error: message(e) }); }
  }
  async function generate(agent, retryTurn) {
    if (working.current || pending || !ready || draft.reading) return;
    if (agent && !codex.available) { openSettings('connection'); return; }
    if (!agent && !profile) { openSettings('images'); return; }
    const prompt = (retryTurn?.prompt ?? draft.prompt).trim();
    if (!prompt) { input.current.focus(); return; }
    const source = retryTurn ? retryTurn.source : reference;
    const omitPreviousImages = retryTurn ? retryTurn.omitPreviousImages : reference === null;
    const conversationModel = retryTurn?.agentModel && models.some(model => model.id === retryTurn.agentModel)
      ? retryTurn.agentModel : selectedModel;
    const turn = { id: crypto.randomUUID(), chatId, agent, agentModel: conversationModel, status: 'pending', created: Date.now(),
      prompt, source, omitPreviousImages };
    working.current = true; setSettings(false); expand(false); setFilter('');
    if (!retryTurn) edit({ prompt: '', reference: undefined, error: '' });
    setTurns(items => [turn, ...items]);
    try {
      const result = await api['image-generate']({ chatId, agent, conversationModel, omitPreviousImages, prompt,
        reference: source?.src?.split(',')[1], source: source?.id ? source : undefined });
      setTurns(items => items.map(item => item.id === turn.id ? result : item));
    } catch (e) {
      setTurns(items => items.map(item => item.id === turn.id ? { ...turn, status: 'error', error: message(e) } : item));
    } finally { working.current = false; }
  }

  return <main className="image-studio" hidden={!visible} inert={!visible || blocked}
    onPaste={e => { if (e.clipboardData.files.length && !selected) { e.preventDefault(); pickReference(e.clipboardData.files); } }}>
    <aside className="chat-sidebar">
      <button className="chat-new" disabled={!ready} onClick={() => { setFilter(''); openChat(crypto.randomUUID()); }}><SquarePen size={16}/>新建对话</button>
      <label className="chat-search"><Search size={15}/><input aria-label="搜索对话" placeholder="搜索对话" value={filter} onChange={e => setFilter(e.target.value)}/></label>
      <h2>历史对话</h2>
      <nav className="chat-list" aria-label="历史对话">{list.map(c => <button key={c.id} aria-current={c.id === chatId ? 'page' : undefined} onClick={() => openChat(c.id)}>
        <span>{c.title}</span><small>{c.updated ? dateLabel(c.updated) + ' · ' + c.turns.filter(t => t.status === 'done' && t.ext).length + ' 张图片' : '草稿'}</small></button>)}
        {!list.length && <p>{filter ? '没有匹配的对话' : '暂无历史对话'}</p>}</nav>
    </aside>
    <section className="chat-main" aria-label="生图对话">
      <header className="chat-heading"><MessageSquare size={17}/><h2 title={chat?.title}>{chat?.title || '新对话'}</h2>
        {chat && <small>{chat.turns.length} 轮对话</small>}</header>
      <div className="chat-scroll" ref={scroller} onScroll={e => {
        const el = e.currentTarget;
        followReply.current = el.scrollHeight - el.scrollTop - el.clientHeight < 48;
      }}>
        {chat ? <div className="chat-thread">{chat.turns.map(turn => <ChatTurn key={turn.id} turn={turn} numbers={numbers} preview={select} cite={cite} reuse={reuse} download={download}
          retry={item => generate(item.agent, item)} pending={!!pending} openSettings={openSettings} sendToDrawing={sendToDrawing}/>)}</div> :
          <div className="chat-empty"><div className="chat-empty-mark"><img src="icon.png" alt=""/></div>
            <h2>今天想画点什么？</h2><p>聊聊你的想法，或上传一张图，告诉我怎么改。</p>
            <div className="chat-starters">
              <button onClick={() => { edit({ prompt: '帮我想三个咖啡店海报的画面方案。' }); input.current?.focus(); }}><Lightbulb size={16}/>找点灵感</button>
              <button onClick={() => { edit({ prompt: '生成一张小猫跳舞的插画，16:9，2K' }); input.current?.focus(); }}><Sparkles size={16}/>试一句提示词</button>
              <button onClick={() => file.current?.click()}><ImagePlus size={16}/>上传图片来改</button>
            </div></div>}
      </div>
      <div className="chat-dock"><div className="chat-compose" onDragOver={e => e.preventDefault()} onDrop={e => { e.preventDefault(); pickReference(e.dataTransfer.files); }}>
        {(loadError || draft.error) && <div role="alert" className="chat-alert">{loadError || draft.error}{loadError && !ready && <button onClick={() => retry(n => n + 1)}>重试</button>}</div>}
        {reference && <div className="chat-attachment"><ReferenceImage reference={reference}/><button aria-label="移除参考图" onClick={() => setReference(null)}><X size={12}/></button></div>}
        <button className="chat-expand" aria-label={expanded ? '收起输入框' : '展开输入框'} onClick={() => expand(!expanded)}>{expanded ? <Minimize2 size={13}/> : <Maximize2 size={13}/>}</button>
        <textarea ref={input} id="image-prompt" aria-label="提示词" value={draft.prompt} maxLength={12000} data-expanded={expanded}
          placeholder={reference ? '想把这张图改成什么样？' : agentMode ? '描述一个画面，或从一个想法聊起…' : '描述你要生成的图片…'} onChange={e => edit({ prompt: e.target.value })} onKeyDown={e => {
            if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing && e.keyCode !== 229) { e.preventDefault(); generate(agentMode); }
          }}/>
        <div className="chat-toolbar">
          <input type="file" ref={file} hidden accept="image/png,image/jpeg,image/webp" onChange={e => { pickReference(e.target.files); e.target.value = ''; }}/>
          <button className="chat-upload" aria-label="添加参考图" aria-busy={draft.reading} title={draft.reading ? '正在读取参考图' : '添加参考图（也可拖入或粘贴）'} onClick={() => file.current.click()}>{draft.reading ? <LoaderCircle size={18}/> : <ImagePlus size={18}/>}</button>
          {codex.available ? <ConversationModelMenu key={chatId} models={modelChoices} value={selectedModel}
            defaultLabel={defaultLabel ? defaultLabel + '（默认）' : 'Codex 默认模型'}
            onChange={conversationModel => edit({ conversationModel, providerId: codex.id })}/>
            : <button className="chat-params" onClick={() => openSettings(codex.setupPage || 'connection')}>
              <Settings2 size={14}/>{codex.setupLabel || '去配置'}</button>}
          <div className="chat-controls" ref={panel}>
            <button className="chat-params" aria-expanded={settings} disabled={!ready} onClick={() => setSettings(!settings)}>
              <span>{imageOptionsLabel || '画幅与清晰度'}</span><ChevronDown size={12}/>
            </button>
            {settings && <section className="chat-popover" aria-label="画幅与清晰度">
              <header><strong>加入提示词</strong><button aria-label="关闭画幅选项" onClick={() => setSettings(false)}><X size={15}/></button></header>
              {Object.entries({ ratio: '画幅', resolution: '清晰度', quality: '画质' }).map(([field, title]) =>
                <OptionGroup key={field} title={title} options={imageOptions[field]} ratios={field === 'ratio'} value={optionValue(field)}
                  change={value => {
                    const prompt = withImageOption(draft.prompt, field, value);
                    if (prompt.length <= 12000) edit({ prompt });
                    else edit({ error: '提示词最多 12,000 字。' });
                  }}/>)}
            </section>}
          </div>
          <div className="chat-actions">
            <div className="chat-mode" role="group" aria-label="发送模式">
              <button type="button" aria-pressed={agentMode} title="可以聊想法、生成或修改图片" onClick={() => setAgentMode(true)}>Agent</button>
              <button type="button" aria-pressed={!agentMode} title="用当前提示词和参考图直接出图" onClick={() => setAgentMode(false)}>直出</button>
            </div>
            {pending?.chatId === chatId ? <button className="chat-send" aria-label="停止等待" title="停止等待" onClick={() => api['image-stop']().catch(e => edit({error: message(e)}))}><Square size={14} fill="currentColor"/></button> :
              <button className="chat-send" aria-label="发送" title="发送（Enter），换行（Shift+Enter）"
                disabled={!ready || !!pending || draft.reading || !draft.prompt.trim()} onClick={() => generate(agentMode)}><ArrowUp size={17}/><span>发送</span></button>}
          </div>
        </div></div></div>
    </section>
    {selected && <StudioDialog title="作品预览" wide close={() => select(null)}>
      <div className="studio-lightbox"><Artwork id={selected.id} alt={selected.prompt}/></div><p className="studio-caption">{selected.prompt}</p>
      <footer><small>{selected.model}</small>
        <button className="button" onClick={() => reuse(selected)}><RotateCcw size={14}/>复用提示词</button>
        <button className="button" onClick={() => cite(selected)}><Quote size={14}/>引用</button>
        <button className="button primary" onClick={() => download(selected)}><Download size={14}/>保存原图</button></footer>
    </StudioDialog>}
  </main>;
}
