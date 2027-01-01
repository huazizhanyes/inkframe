import { KeyField } from './key-field.jsx';
import { NotebookText, Palette, ScanLine, Smile } from 'lucide-react';
import { StyleChooser, ExpressionChooser, SettingsChooser, Enhance, readReference } from './studio-tools.jsx';
import { expressionPlan, fiveViewSetting, studioCaption, studioPrompt } from '../desktop/studio-templates.cjs';
import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { ArrowUp, Check, ChevronDown, Download, ImagePlus, Layers3, Lightbulb, LoaderCircle, Maximize2, MessageSquare, Minimize2, Minus, Plus, Quote, RefreshCw, RotateCcw, Search, Settings2, Sparkles, Square, SquarePen, Trash2, X } from 'lucide-react';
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

export function ImageConnectionSettings({ relayEnabled, openCodex }) {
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
    {relayEnabled && <div className={'connection-card' + (!independent ? ' active-image-connection' : '')}>
      <span className="connection-icon"><Sparkles size={19}/></span>
      <div><h3>使用绘制中转站</h3><p>{connection.drawingRelay ? '沿用绘制连接里的地址、密钥和默认模型。' : '连接支持图片生成的中转站后即可使用。'}</p>
        {connection.drawingRelay && <small>{connection.drawingRelay.model}</small>}</div>
      {independent ? <button className="button" disabled={busy} onClick={() => activate('drawing')}>切回默认</button>
        : connection.drawingRelay ? <span className="channel-current">使用中</span>
        : <button className="button" onClick={openCodex}>设置绘制连接</button>}
    </div>}
    <div className={'connection-card' + (independent ? ' active-image-connection' : '')}>
      <span className="connection-icon"><Layers3 size={19}/></span>
      <div><h3>独立生图渠道</h3><p>{independent ? independent.name + ' · ' + independent.model : '已有其他生图服务时，可在这里单独连接。'}</p></div>
      <button className="button" disabled={busy || editing} onClick={() => setEditing(true)}>{connection.channels.length ? '管理渠道' : '添加渠道'}</button>
    </div>
    {!editing && connection.channels.length > 0 && <label className="field image-channel-picker">当前生图渠道
      <select disabled={busy} value={independent?.id ?? (relayEnabled ? 'drawing' : '')} onChange={e => activate(e.target.value)}>
        {relayEnabled ? <option value="drawing">使用绘制中转站</option> : !independent && <option disabled value="">请选择生图渠道</option>}
        {connection.channels.map(channel => <option key={channel.id} value={channel.id}>{channel.name}</option>)}
      </select></label>}
    {editing && <ImageChannelForm channels={connection.channels} profile={independent} save={save} cancel={() => setEditing(false)}/>}
    {error && <p className="error-text" role="alert">{error}</p>}
  </div>;
}

function Artwork({ id, sourceInput = false, sourceIndex = 0, thumb = false, alt, onLoad, style }) {
  const [src, setSrc] = useState('');
  const [error, setError] = useState('');
  useEffect(() => {
    let current = true;
    setSrc(''); setError('');
    api['image-view']({ id, input: sourceInput, index: sourceIndex, thumb }).then(data => { if (current) setSrc(data); })
      .catch(e => { if (current) setError(message(e)); });
    return () => { current = false; };
  }, [id, sourceInput, sourceIndex, thumb]);
  return src ? <img src={src} alt={alt} onLoad={onLoad} style={style}/> : <span role="status">{error || '载入中…'}</span>;
}

function ReferenceImage({ reference }) {
  return reference.src ? <img src={reference.src} alt="参考图"/> :
    <Artwork id={reference.id} sourceInput={reference.input} sourceIndex={reference.index} thumb alt="参考图"/>;
}

function referenceList(value) {
  if (Array.isArray(value)) return value.filter(Boolean).slice(0, 5);
  return value ? [value] : [];
}

function ReferenceImages({ references, removable = false, remove, chooseFace }) {
  return <div className="chat-reference-images">{references.map((reference, index) =>
    <div className="chat-reference-image" key={(reference.id || reference.name || 'reference') + '-' + index}>
      <ReferenceImage reference={reference}/>
      {chooseFace && (index === 0 ? <span className="face-reference">五官参考</span> :
        <button className="face-reference choose" aria-label={'将第 ' + (index + 1) + ' 张设为五官参考'} onClick={() => chooseFace(index)}>设为主图</button>)}
      {removable && <button className="remove-reference" aria-label={'移除第 ' + (index + 1) + ' 张参考图'} onClick={() => remove(index)}><X size={12}/></button>}
    </div>)}</div>;
}

function TemplateChip({ icon: Icon, title, label, open, remove, disabled }) {
  return <div className="sheet-chip">
    <button disabled={disabled} onClick={open} title={label}><Icon size={14}/><span>{label}</span></button>
    <button disabled={disabled} aria-label={'移除' + title} onClick={remove}><X size={14}/></button>
  </div>;
}

function OptionGroup({ title, options, value, change, ratios, labels = {} }) {
  return <fieldset className="chat-option-group"><legend>{title}</legend><div className={ratios ? 'ratio-options' : ''}>
    {options.map(option => <button key={option} aria-pressed={option === value} onClick={() => change(option)}>
      {ratios && <i style={{ aspectRatio: option.replace(':', ' / ') }}/>} {labels[option] || option}</button>)}
  </div></fieldset>;
}

function ChatTurn({ turn, numbers, preview, cite, reuse, download, retry, pending, openSettings, sendToDrawing, enhance }) {
  const [sendingToDrawing, setSendingToDrawing] = useState(false);
  const rendering = turn.status === 'pending' && (!turn.agent || turn.phase === 'render');
  const ratio = rendering ? optionsIn(turn.renderPrompt || turn.prompt, 'ratio').at(-1)?.value : undefined;
  const [width, height] = ratio?.split(':').map(Number) ?? [];
  const aspect = width > 0 && height > 0 ? width / height : 1;
  return <article className="chat-turn">
    <div className="chat-bubble">{referenceList(turn.source).length > 0 && <div className="chat-sent-reference"><ReferenceImages references={referenceList(turn.source)}/></div>}{studioCaption(turn)}</div>
    <div className="chat-response">
      <div className="chat-byline"><img src="icon.png" alt=""/>闪帧Ai画师<time>{new Date(turn.created).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' })}</time>
        {turn.ext && <small>图 {numbers.get(turn.id)}{numbers.has(turn.editSource?.id) && !turn.editSource?.input ? ' · 基于图 ' + numbers.get(turn.editSource.id) : ''} · {turn.width} × {turn.height}</small>}</div>
      {turn.sizeNotice && <p className="tool-note">{turn.sizeNotice}</p>}
      {turn.text && <div className="chat-assistant-text"><Markdown remarkPlugins={[remarkGfm]} skipHtml disallowedElements={['a', 'img']} unwrapDisallowed>{turn.text}</Markdown></div>}
      {turn.status === 'done' && turn.ext ? <div className="chat-result" style={{ width: Math.min(460, 315 * turn.width / turn.height) }}>
        <button className="chat-picture" aria-label="预览原图" style={{ aspectRatio: turn.width + ' / ' + turn.height }} onClick={() => preview(turn)}>
          <Artwork id={turn.id} thumb alt={studioCaption(turn)}/><span className="chat-zoom"><Maximize2 size={15}/></span></button>
        <div className="chat-result-tools"><button onClick={() => cite(turn)}><Quote size={14}/>引用</button>
          <button onClick={() => enhance(turn)}><ScanLine size={14}/>高清放大</button>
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
          {turn.parameterRejected && <button disabled={pending} title="保留原图和提示词，不额外发送尺寸与画质参数"
            onClick={() => retry({ ...turn, promptOnly: true })}>仅用提示词重试</button>}
          {turn.mode !== 'upscale' && <button onClick={() => reuse(turn)}>编辑提示词</button>}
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
    if (!chat) { chat = { id: turn.chatId, title: studioCaption(turn), turns: [], updated: turn.created }; chats.set(chat.id, chat); }
    chat.turns.push(turn);
    chat.updated = turn.created;
  }
  return [...chats.values()].sort((a, b) => b.updated - a.updated);
}

export function ImageStudio({ visible, blocked, codex, models, openSettings, handoff, sendToDrawing, onWork }) {
  const [tool, setTool] = useState('');
  const [original, setOriginal] = useState(null);
  const [configureEnhancement, setConfigureEnhancement] = useState(null);
  const [compare, setCompare] = useState(false);
  const [previewZoom, setPreviewZoom] = useState(1);
  const [previewSize, setPreviewSize] = useState(null);
  const [deleteChat, setDeleteChat] = useState(null);
  const [deleteBusy, setDeleteBusy] = useState(false);
  const [ready, setReady] = useState(false);
  const [connections, setConnections] = useState({ channels: [], activeId: '' });
  const [drawingRelay, setDrawingRelay] = useState(null);
  const savedProfile = connections.channels.find(item => item.id === connections.activeId);
  const profile = savedProfile || drawingRelay;
  useEffect(() => {
    if (configureEnhancement && visible && !blocked && profile) {
      setOriginal(configureEnhancement);
      setConfigureEnhancement(null);
      setTool('高清放大');
    }
  }, [configureEnhancement, visible, blocked, profile]);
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
  const previewViewport = useRef(null);
  const previewStage = useRef(null);
  const previewFocal = useRef(null);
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
  const sheet = draft.expression && expressionPlan(draft.expression);
  const references = referenceList(draft.references ?? draft.reference);
  const fiveViews = draft.setting?.id === fiveViewSetting.id;
  const hasSubject = !!(sheet || draft.prompt.trim() || ((draft.style || draft.setting) && references.length)
    || (!fiveViews && draft.setting?.description));
  const modelChoices = models.filter(model => model.id !== codex.defaultModel);
  const selectedModel = modelChoices.find(model => draft.conversationModel === model.id && draft.providerId === codex.id)?.id ?? '';
  const defaultLabel = modelLabel(models.find(model => model.id === codex.defaultModel) ?? { id: codex.defaultModel, name: codex.defaultModel });
  const optionValue = field => optionsIn(draft.prompt, field).at(-1)?.value;
  const imageOptionsLabel = Object.keys(imageOptions).map(optionValue).filter(Boolean).join(' · ');
  const draftChats = Object.entries(drafts).filter(([id, item]) => !chats.some(c => c.id === id)
    && (item.prompt || item.expression || item.style || item.setting || referenceList(item.references ?? item.reference).length || item.reading))
    .map(([id, item]) => ({ id, title: item.prompt || item.setting?.name || item.style || '新对话', turns: [], updated: null }));
  const list = [...draftChats, ...chats].filter(c => !filter.trim() || [c.title, ...c.turns.map(studioCaption)].some(s => s.toLowerCase().includes(filter.trim().toLowerCase())));

  useEffect(() => {
    setPreviewZoom(1);
    setPreviewSize(null);
    previewFocal.current = null;
  }, [selected?.id, compare]);
  useLayoutEffect(() => {
    const focal = previewFocal.current;
    const viewport = previewViewport.current;
    const stage = previewStage.current;
    if (!focal || !viewport || !stage) return;
    const view = viewport.getBoundingClientRect();
    const image = stage.getBoundingClientRect();
    const left = image.left - view.left + viewport.scrollLeft;
    const top = image.top - view.top + viewport.scrollTop;
    viewport.scrollLeft = Math.max(0, left + focal.imageX * previewZoom - focal.x);
    viewport.scrollTop = Math.max(0, top + focal.imageY * previewZoom - focal.y);
    previewFocal.current = null;
  }, [previewZoom, previewSize]);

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
    if (!visible || blocked || !ready || !handoff || appliedHandoff.current === handoff.id) return;
    appliedHandoff.current = handoff.id;
    if (handoff.work) {
      selectChat(handoff.work.chatId);
      setFilter(''); setSettings(false); setCompare(false); select(handoff.work);
      return;
    }
    const id = crypto.randomUUID();
    setDrafts(previous => ({ ...previous, [id]: { ...emptyDraft, references: [{ src: handoff.src, name: handoff.name || '绘制参考图' }] } }));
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
  function askDeleteChat(event, item) {
    event.stopPropagation();
    setDeleteChat(item);
  }
  async function confirmDeleteChat() {
    if (!deleteChat || deleteBusy) return;
    setDeleteBusy(true);
    try {
      if (deleteChat.turns.length) await api['image-chat-delete']({ chatId: deleteChat.id });
      setTurns(previous => previous.filter(turn => turn.chatId !== deleteChat.id));
      setDrafts(previous => Object.fromEntries(Object.entries(previous).filter(([id]) => id !== deleteChat.id)));
      reads.current.delete(deleteChat.id);
      if (selected?.chatId === deleteChat.id) select(null);
      if (chatId === deleteChat.id) selectChat(crypto.randomUUID());
      setDeleteChat(null);
    } catch (error) {
      edit({ error: message(error) });
      setDeleteChat(null);
    } finally { setDeleteBusy(false); }
  }
  function imageLoaded(event) {
    const viewport = previewViewport.current;
    if (!viewport) return;
    const image = event.currentTarget;
    const fit = Math.min(1, (viewport.clientWidth - 16) / image.naturalWidth,
      (viewport.clientHeight - 16) / image.naturalHeight);
    setPreviewSize({ width: Math.max(1, image.naturalWidth * fit), height: Math.max(1, image.naturalHeight * fit) });
  }
  function zoomPreview(event) {
    const viewport = previewViewport.current;
    const stage = previewStage.current;
    if (!viewport || !stage || !previewSize) return;
    event.preventDefault();
    const next = Math.min(8, Math.max(0.25, previewZoom * (event.deltaY < 0 ? 1.15 : 1 / 1.15)));
    if (next === previewZoom) return;
    const view = viewport.getBoundingClientRect();
    const image = stage.getBoundingClientRect();
    previewFocal.current = { x: event.clientX - view.left, y: event.clientY - view.top,
      imageX: (event.clientX - image.left) / previewZoom, imageY: (event.clientY - image.top) / previewZoom };
    setPreviewZoom(next);
  }
  function changeZoom(next) {
    const viewport = previewViewport.current;
    const stage = previewStage.current;
    if (!viewport || !stage || !previewSize) return;
    const x = viewport.clientWidth / 2, y = viewport.clientHeight / 2;
    const view = viewport.getBoundingClientRect(), image = stage.getBoundingClientRect();
    previewFocal.current = { x, y, imageX: (view.left + x - image.left) / previewZoom,
      imageY: (view.top + y - image.top) / previewZoom };
    setPreviewZoom(Math.min(8, Math.max(0.25, next)));
  }
  function setReferences(value) {
    reads.current.delete(chatId);
    const removedPhoto = references.some(image => image.setting) && !value.some(image => image.setting);
    edit({ references: referenceList(value), reading: false, error: '',
      ...(removedPhoto && !draft.setting?.description && { setting: null }) });
  }
  function pickReference(files) {
    const chosen = Array.from(files || []);
    if (!chosen.length) return;
    const current = references;
    if (current.length + chosen.length > 5) {
      edit({ error: '最多添加 5 张参考图。' }); return;
    }
    const token = {};
    reads.current.set(chatId, token); edit({ error: '', reading: true });
    Promise.all(chosen.map(readReference)).then(added => {
      if (reads.current.get(chatId) !== token) return;
      reads.current.delete(chatId);
      edit({ references: [...current, ...added], reading: false });
    }).catch(error => {
      if (reads.current.get(chatId) !== token) return;
      reads.current.delete(chatId); edit({ reading: false, error: error.message });
    });
  }
  function cite(item) {
    if (references.some(reference => reference.id === item.id)) return;
    if (references.length >= 5) { edit({ error: '最多添加 5 张参考图。' }); return; }
    setReferences([...references, { id: item.id }]); select(null); setSettings(false); input.current?.focus();
  }
  function reuse(item) {
    reads.current.delete(chatId);
    const { extra, style, setting, rows, direction, settingImage } = item.template ?? {};
    const sources = referenceList(item.source).map((image, index) =>
      index === settingImage ? { ...image, setting: true } : image);
    edit({ prompt: extra ?? item.prompt, references: sources, reading: false, error: '',
      expression: rows ? { rows, direction } : null, mode: item.mode === 'expression' && !rows ? 'expression' : undefined,
      style: style || '', setting: setting || null });
    select(null); input.current?.focus();
  }
  async function download(item) {
    try { await api['image-export']({ id: item.id }); } catch (e) { select(null); edit({ error: message(e) }); }
  }
  function enhance(item) {
    setOriginal(item ? { id: item.id } : references[0]);
    select(null); setTool('高清放大');
  }
  function applyTemplate(patch) {
    edit({ ...patch, error: '' });
    setTool('');
    requestAnimationFrame(() => input.current?.focus());
  }
  function applySetting(setting, keepOpen = false) {
    const next = references.filter(image => !image.setting);
    if (setting?.src && !next.some(image => image.src === setting.src)) {
      if (next.length >= 5) throw new Error('最多添加 5 张参考图，请先移除一张。');
      next.unshift({ src: setting.src, name: setting.name, setting: true });
    }
    const patch = { references: next, error: '',
      setting: setting ? { id: setting.id, name: setting.name, description: setting.description } : null,
      ...(setting?.id === fiveViewSetting.id && { expression: null, mode: undefined }) };
    if (keepOpen) edit(patch);
    else applyTemplate(patch);
  }
  async function generate(agent, retryTurn, enhancement) {
    if (working.current || pending || !ready || draft.reading) return;
    const job = retryTurn || enhancement;
    if (!job && !hasSubject) { input.current?.focus(); return; }
    const mode = job ? job.mode : sheet ? 'expression' : draft.mode;
    const scale = job?.scale;
    const settingImage = references.findIndex(image => image.setting);
    const template = job ? job.template : sheet || draft.style || draft.setting ? {
      extra: draft.prompt, ...draft.expression,
      ...(draft.style && { style: draft.style }), ...(draft.setting && { setting: draft.setting }),
      ...(settingImage >= 0 && { settingImage }),
    } : undefined;
    const promptOnly = !!job?.promptOnly;
    if (mode) agent = false;
    if (agent && !codex.available) { openSettings('connection'); return; }
    if (!agent && mode !== 'upscale' && !profile) {
      if (enhancement) setConfigureEnhancement(enhancement.source[0]);
      openSettings('images'); return;
    }
    const source = job ? referenceList(job.source) : references;
    const prompt = job?.prompt ?? (template ? studioPrompt(template, source.length) : draft.prompt.trim());
    if (prompt.length > 12000) { edit({ error: '加入模板后的提示词超过 12,000 字，请缩短描述。' }); return; }
    if (!prompt) { input.current.focus(); return; }
    const omitPreviousImages = retryTurn ? retryTurn.omitPreviousImages : source.length === 0;
    const conversationModel = retryTurn?.agentModel && models.some(model => model.id === retryTurn.agentModel)
      ? retryTurn.agentModel : selectedModel;
    const turn = { id: crypto.randomUUID(), chatId, agent, agentModel: conversationModel, status: 'pending', created: Date.now(),
      prompt, source, omitPreviousImages, mode, scale, template, promptOnly };
    working.current = true; setSettings(false); expand(false); setFilter('');
    if (!job) edit({ prompt: '', references: [], error: '', expression: null, mode: undefined, setting: null, style: '' });
    setTurns(items => [turn, ...items]);
    try {
      const result = await api['image-generate']({ chatId, agent, conversationModel, omitPreviousImages, prompt, mode, scale, template, promptOnly,
        references: source.map(reference => reference.src ? reference.src.split(',')[1]
          : { id: reference.id, input: reference.input, index: reference.index }) });
      setTurns(items => items.map(item => item.id === turn.id ? result : item));
      if (result.ext) onWork();
    } catch (e) {
      setTurns(items => items.map(item => item.id === turn.id ? { ...turn, status: 'error', error: message(e) } : item));
    } finally { working.current = false; }
  }

  return <main className="image-studio" hidden={!visible} inert={!visible || blocked}
    onPaste={e => { if (e.clipboardData.files.length && !selected && !tool) { e.preventDefault(); pickReference(e.clipboardData.files); } }}>
    <aside className="chat-sidebar">
      <button className="chat-new" disabled={!ready} onClick={() => { setFilter(''); openChat(crypto.randomUUID()); }}><SquarePen size={16}/>新建对话</button>
      <label className="chat-search"><Search size={15}/><input aria-label="搜索对话" placeholder="搜索对话" value={filter} onChange={e => setFilter(e.target.value)}/></label>
      <h2>历史对话</h2>
      <nav className="chat-list" aria-label="历史对话">{list.map(c => <div className="chat-list-item" key={c.id}>
        <button className="chat-list-open" aria-current={c.id === chatId ? 'page' : undefined} onClick={() => openChat(c.id)}>
          <span>{c.title}</span><small>{c.updated ? dateLabel(c.updated) + ' · ' + c.turns.filter(t => t.status === 'done' && t.ext).length + ' 张图片' : '草稿'}</small></button>
        <button className="chat-delete" aria-label={'删除对话 ' + c.title} title="删除对话"
          disabled={c.turns.some(turn => turn.status === 'pending')} onClick={event => askDeleteChat(event, c)}><Trash2 size={14}/></button>
      </div>)}
        {!list.length && <p>{filter ? '没有匹配的对话' : '暂无历史对话'}</p>}</nav>
    </aside>
    <section className="chat-main" aria-label="生图对话">
      <header className="chat-heading"><MessageSquare size={17}/><h2 title={chat?.title}>{chat?.title || '新对话'}</h2>
        {chat && <small>{chat.turns.length} 轮对话</small>}</header>
      <div className="chat-scroll" ref={scroller} onScroll={e => {
        const el = e.currentTarget;
        followReply.current = el.scrollHeight - el.scrollTop - el.clientHeight < 48;
      }}>
        {chat ? <div className="chat-thread">{chat.turns.map(turn => <ChatTurn key={turn.id} turn={turn} numbers={numbers} preview={item => { setCompare(false); select(item); }} enhance={enhance} cite={cite} reuse={reuse} download={download}
          retry={item => generate(item.agent, item)} pending={!!pending} openSettings={openSettings} sendToDrawing={sendToDrawing}/>)}</div> :
          <div className="chat-empty"><div className="chat-empty-mark"><img src="icon.png" alt=""/></div>
            <h2>今天想画点什么？</h2><p>聊聊你的想法，或上传一张图，告诉我怎么改。</p>
            <div className="chat-starters">
              <button onClick={() => { edit({ prompt: '帮我想三个咖啡店海报的画面方案。' }); input.current?.focus(); }}><Lightbulb size={16}/>找点灵感</button>
              <button onClick={() => { edit({ prompt: '生成一张小猫跳舞的插画，16:9，2K' }); input.current?.focus(); }}><Sparkles size={16}/>试一句提示词</button>
              <button onClick={() => file.current?.click()}><ImagePlus size={16}/>上传图片来改</button>
            </div></div>}
      </div>
      <div className="chat-dock">
        <div className="studio-tools">
          {[[Palette,'风格模板'], [NotebookText,'设定'], [Smile,'三视角表情'], [ScanLine,'高清放大']].map(([Icon, title]) =>
            <button key={title} disabled={!ready || draft.reading} onClick={() => title === '高清放大' ? enhance() : setTool(title)}>
              <Icon size={15}/>{title}</button>)}
        </div>
        <div className="chat-compose" onDragOver={e => e.preventDefault()} onDrop={e => { e.preventDefault(); pickReference(e.dataTransfer.files); }}>
        {(draft.style || draft.setting || sheet || draft.mode) && <div className="sheet-chips">
          {draft.style && <TemplateChip icon={Palette} title="风格" label={draft.style} disabled={draft.reading}
            open={() => setTool('风格模板')} remove={() => edit({ style: '', error: '' })}/>}
          {draft.setting && <TemplateChip icon={NotebookText} title="设定" label={draft.setting.name} disabled={draft.reading}
            open={() => setTool('设定')} remove={() => applySetting(null)}/>}
          {(sheet || draft.mode) && <TemplateChip icon={Smile} title="表情模板" disabled={draft.reading}
            label={sheet ? sheet.count + ' 组表情 · 朝' + draft.expression.direction + ' · ' + (optionValue('ratio') || sheet.ratio) : '表情模板'}
            open={() => setTool('三视角表情')} remove={() => edit({ expression: null, mode: undefined, error: '' })}/>}
        </div>}
        {(loadError || draft.error) && <div role="alert" className="chat-alert">{loadError || draft.error}{loadError && !ready && <button onClick={() => retry(n => n + 1)}>重试</button>}</div>}
        {references.length > 0 && <div className="chat-attachment"><ReferenceImages references={references} removable
          chooseFace={sheet && (index => setReferences([references[index], ...references.filter((_, i) => i !== index)]))}
          remove={index => setReferences(references.filter((_reference, i) => i !== index))}/></div>}
        <button className="chat-expand" aria-label={expanded ? '收起输入框' : '展开输入框'} onClick={() => expand(!expanded)}>{expanded ? <Minimize2 size={13}/> : <Maximize2 size={13}/>}</button>
        <textarea ref={input} id="image-prompt" aria-label="提示词" value={draft.prompt} maxLength={12000} data-expanded={expanded}
          placeholder={sheet ? (references.length ? '按第一张图的五官生成，可补充眼型、瞳色等细节…' : '上传清晰正脸图，或直接描述想要的五官…') : fiveViews ? (references.length ? '按参考图生成五视角，可补充细节…' : '描述人物、场景或道具，或上传一张参考图…') : references.length ? '想把这些图改成什么样？' : agentMode ? '描述一个画面，或从一个想法聊起…' : '描述你要生成的图片…'} onChange={e => edit({ prompt: e.target.value })} onKeyDown={e => {
            if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing && e.keyCode !== 229) { e.preventDefault(); generate(agentMode); }
          }}/>
        <div className="chat-toolbar">
          <input type="file" ref={file} hidden multiple accept="image/png,image/jpeg,image/webp" onChange={e => { pickReference(e.target.files); e.target.value = ''; }}/>
          <button className="chat-upload" aria-label={'添加参考图（' + references.length + '/5）'} aria-busy={draft.reading} title={draft.reading ? '正在读取参考图' : '添加参考图（也可拖入或粘贴，最多 5 张）'} onClick={() => file.current.click()}>{draft.reading ? <LoaderCircle size={18}/> : <ImagePlus size={18}/>}</button>
          {codex.available ? <ConversationModelMenu key={chatId} models={modelChoices} value={selectedModel}
            defaultLabel={defaultLabel ? defaultLabel + '（默认）' : '绘制默认模型'}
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
            {sheet || draft.mode ? <small>表情直出</small> : <div className="chat-mode" role="group" aria-label="发送模式">
              <button type="button" aria-pressed={agentMode} title="可以聊想法、生成或修改图片" onClick={() => setAgentMode(true)}>Agent</button>
              <button type="button" aria-pressed={!agentMode} title="用当前提示词和参考图直接出图" onClick={() => setAgentMode(false)}>直出</button>
            </div>}
            {pending?.chatId === chatId ? <button className="chat-send" aria-label="停止等待" title="停止等待" onClick={() => api['image-stop']().catch(e => edit({error: message(e)}))}><Square size={14} fill="currentColor"/></button> :
              <button className="chat-send" aria-label="发送" title="发送（Enter），换行（Shift+Enter）"
                disabled={!ready || !!pending || draft.reading || !hasSubject} onClick={() => generate(agentMode)}><ArrowUp size={17}/><span>发送</span></button>}
          </div>
        </div></div></div>
    </section>
    {tool && <StudioDialog title={tool} wide={['三视角表情', '风格模板'].includes(tool)} close={() => setTool('')}>
      {tool === '风格模板' && <StyleChooser current={draft.style} expression={!!(sheet || draft.mode)}
        apply={style => applyTemplate({ style })}/>}
      {tool === '三视角表情' && <ExpressionChooser initial={draft.expression} fiveViews={fiveViews}
        apply={expression => applyTemplate({ expression, mode: undefined, ...(fiveViews && { setting: null }) })}/>}
      {tool === '设定' && <SettingsChooser Image={ReferenceImage} references={references} current={draft.setting?.id}
        updateCurrent={setting => applySetting(setting, true)}
        expression={!!(sheet || draft.mode)} apply={applySetting}/>}
      {tool === '高清放大' && <Enhance Image={ReferenceImage} initial={original} pending={!!pending || draft.reading} profile={profile}
        submit={job => { setTool(''); generate(false, null, job); }}/>}
    </StudioDialog>}
    {selected && <StudioDialog title={compare ? '处理前原图' : '作品预览'} wide close={() => select(null)}>
      <div className="studio-lightbox" ref={previewViewport} onWheel={zoomPreview}>
        <div className="studio-lightbox-stage" ref={previewStage}
          style={previewSize ? { width: previewSize.width * previewZoom, height: previewSize.height * previewZoom } : undefined}>
          {compare ? <Artwork id={selected.editSource.id} sourceInput={selected.editSource.input} sourceIndex={selected.editSource.index}
            alt="处理前原图" onLoad={imageLoaded} style={previewSize ? { width: '100%', height: '100%' } : undefined}/> :
            <Artwork id={selected.id} alt={studioCaption(selected)} onLoad={imageLoaded}
              style={previewSize ? { width: '100%', height: '100%' } : undefined}/>}
        </div>
        <div className="studio-zoom-controls"><button className="icon-btn" aria-label="缩小预览" title="缩小预览" onClick={() => changeZoom(previewZoom / 1.25)}><Minus size={15}/></button>
          <span>{Math.round(previewZoom * 100)}%</span><button className="icon-btn" aria-label="放大预览" title="放大预览" onClick={() => changeZoom(previewZoom * 1.25)}><Plus size={15}/></button>
          <button className="icon-btn" aria-label="重置预览缩放" title="重置预览缩放" onClick={() => changeZoom(1)}><Maximize2 size={14}/></button></div>
      </div><p className="studio-caption">{studioCaption(selected)}</p>
      <footer><small>{selected.model} · {selected.width} × {selected.height}</small>
        {selected.editSource?.id && <button className="button" onClick={() => setCompare(!compare)}>{compare ? '查看结果' : '对比原图'}</button>}
        <button className="button" onClick={() => enhance(selected)}><ScanLine size={14}/>高清放大</button>
        {selected.mode !== 'upscale' && <button className="button" onClick={() => reuse(selected)}><RotateCcw size={14}/>复用提示词</button>}
        <button className="button" onClick={() => cite(selected)}><Quote size={14}/>引用</button>
        <button className="button primary" onClick={() => download(selected)}><Download size={14}/>保存原图</button></footer>
    </StudioDialog>}
    {deleteChat && <StudioDialog title="删除对话" close={() => !deleteBusy && setDeleteChat(null)}>
      <p className="chat-delete-confirm">要从历史列表中删除「{deleteChat.title}」吗？对话里的生图作品仍会保留在素材库。</p>
      <footer><button className="button" disabled={deleteBusy} onClick={() => setDeleteChat(null)}>取消</button>
        <button className="button danger" disabled={deleteBusy} onClick={confirmDeleteChat}>{deleteBusy ? '正在删除…' : '删除对话'}</button></footer>
    </StudioDialog>}
  </main>;
}
