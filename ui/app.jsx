import React, { useEffect, useMemo, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { ArrowRight, ArrowUp, ArrowUpRight, Box, Check, ChevronDown, CircleAlert, CircleHelp, ClipboardPaste, Clock3, Download, Focus, FolderOpen, GitBranch, Github, HardDrive, History, ImagePlus, Layers3, ListChecks, Maximize, Minus, Moon, Mountain, MousePointer2, PersonStanding, Plus, QrCode, RotateCw, Save, Settings2, Smile, Sparkles, Sun, Trash2, Undo2, Upload, Wallet, X } from 'lucide-react';
import { VersionHistory, DrawingTimeline, ConnectionFooter, versionGroups } from './drawing-history.jsx';
import { ProjectCard } from './project-card.jsx';
import { ProjectCarousel } from './project-carousel.jsx';
import { DrawingTips } from './drawing-tips.jsx';
import { TaskCenter, DraftStorage } from './task-center.jsx';
import { Settings, defaultModels, modelLabel } from './settings.jsx';
import { ModelMenu } from './model-menu.jsx';
import { CommunityDialog } from './community.jsx';
import { ImageConnectionSettings, ImageStudio } from './image-studio.jsx';
import { LayerRows } from './layer-panel.jsx';
import { FinishedWorks, TrashDialog } from './finished-works.jsx';
import { ExportDialog } from './export-dialog.jsx';
import { LayerPicker } from './layer-picker.jsx';
import { defaultEffort, modelEfforts } from '../desktop/reasoning.cjs';
import { autoRecognition, newProjectType, imageProjectType } from '../desktop/drawing-features.cjs';
import './style.css';

const api = window.workbench;
const inputKey = (id, version) => `inkframe.input.${id}.${version || 'first'}`;
const unsavedInputs = new Map();
function readInput(key) {
  try { return unsavedInputs.get(key) ?? localStorage.getItem(key) ?? ''; }
  catch { return unsavedInputs.get(key) ?? ''; }
}
function storeInput(key, text) {
  try {
    if (text) localStorage.setItem(key, text);
    else localStorage.removeItem(key);
    unsavedInputs.delete(key);
  } catch { unsavedInputs.set(key, text); }
}
const descriptions = {
  auto: '按参考图和要求选择类型，目标不明确时先确认。',
  character: '按原姿势拆分可动人物，补齐被挡部件，不补画幅外肢体。',
  head: '完整头像或单个身体部件，保留原图裁切，不扩成全身。',
  expression: '只提取眉眼鼻嘴，附可隐藏的满幅肤色底。完整头像请选择头像/部件。',
  prop: '只画独立物件，背景透明，不带持物的人。',
  scene: '按景深和物件分层绘制环境。保留人物与背景请选原图精绘。',
  faithful: '按原构图保留画面全部主体，以还原度为先，不强拆可动关节。',
};
const draftExamples = {
  auto: '只画左侧主体，去掉背景',
  character: '保留抱臂姿势，左右手臂分层',
  head: '只画头像，保留发饰和耳环',
  expression: '保留挑眉和嘴角的弧度',
  scene: '保留走廊光影，去掉路人',
  prop: '杯盖和杯身分层绘制',
  faithful: '保留原构图和光影，去掉文字',
};
const types = {
  ...(autoRecognition && { auto: ['自动识别', Sparkles, './project-icons/scene.png'] }),
  head: ['头像/部件', Focus, './project-icons/character.png'],
  faithful: ['原图精绘', Layers3, './project-icons/scene.png'],
  expression: ['表情', Smile, './project-icons/expression.png'],
  scene: ['场景', Mountain, './project-icons/scene.png'],
  prop: ['道具', Box, './project-icons/prop.png'],
  character: ['人物', PersonStanding, './project-icons/character.png'],
};
const readableError = error => String(error.message || error).replace(/^Error invoking remote method '[^']+': Error: /, '');
const limitZoom = value => Math.min(500, Math.max(25, value));


function IconButton({ icon: Icon, label, ...props }) {
  return <button className="icon-btn" title={label} aria-label={label} {...props}><Icon size={16}/></button>;
}

function ProviderBalance() {
  const [balance, setBalance] = useState({ state: 'loading' });
  const [refreshId, setRefreshId] = useState(0);
  useEffect(() => {
    let current = true;
    api['provider-balance']().then(result => { if (current) setBalance(result); })
      .catch(() => { if (current) setBalance({ state: 'error' }); });
    return () => { current = false; };
  }, [refreshId]);
  function refreshBalance() {
    setBalance({ state: 'loading', amount: balance.amount });
    setRefreshId(id => id + 1);
  }
  const loading = balance.state === 'loading';
  const label = Number.isFinite(balance.amount)
    ? new Intl.NumberFormat('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(balance.amount)
    : loading ? '…' : '—';
  const hint = { loading: '正在刷新余额', unsupported: '中转站不支持查询余额',
    unavailable: '无法读取余额，请检查密钥或权限', error: '余额查询失败，点击重试' }[balance.state];
  return <div className="provider-balance" data-state={balance.state}>
    <button className="provider-balance-value" title="点击打开当前中转站" aria-label={'中转站余额 ' + label}
      onClick={() => api['provider-open']().catch(() => {})}>
      <Wallet size={14}/><span>{label}</span>
    </button>
    <button type="button" className="provider-balance-refresh" title={hint || '刷新余额'} aria-label="刷新余额"
      disabled={loading} onClick={refreshBalance}>
      <RotateCw size={13} className={loading ? 'connection-spinner' : undefined} aria-hidden="true"/>
    </button>
  </div>;
}

function ModelSetupButton({ label, disabled, onClick }) {
  return <button className="model-setup-trigger" type="button" disabled={disabled} onClick={onClick}>
    <Settings2 size={15} aria-hidden="true"/><span>{label}</span><ArrowRight size={14} aria-hidden="true"/>
  </button>;
}

const palettes = [
  { id: 'mono', label: '黑白', mood: '经典默认', swatch: '#171717', surface: '#ffffff', canvas: '#ededed' },
  { id: 'sage', label: '松岚', mood: '青苔与薄雾', swatch: '#356d52', surface: '#f5f8f1', canvas: '#e3eadd' },
  { id: 'ocean', label: '海盐', mood: '海风与浅湾', swatch: '#34758a', surface: '#f3f8fa', canvas: '#e0ebef' },
  { id: 'clay', label: '暖陶', mood: '陶土与日光', swatch: '#a65b3d', surface: '#fbf5ef', canvas: '#eee0d4' },
  { id: 'lilac', label: '雾紫', mood: '暮色与鸢尾', swatch: '#785b9a', surface: '#f8f5fb', canvas: '#eae2f1' },
  { id: 'berry', label: '莓红', mood: '蔓越莓色', swatch: '#a73154', surface: '#fff7fa', canvas: '#f4d9e3' },
];

function ThemePicker({ theme, palette, setTheme, setPalette }) {
  const [open, setOpen] = useState(false);
  const root = useRef(null);
  useEffect(() => {
    if (!open) return;
    function dismiss(event) {
      if (!root.current?.contains(event.target)) setOpen(false);
      if (event.key === 'Escape') setOpen(false);
    }
    document.addEventListener('pointerdown', dismiss);
    document.addEventListener('keydown', dismiss);
    return () => {
      document.removeEventListener('pointerdown', dismiss);
      document.removeEventListener('keydown', dismiss);
    };
  }, [open]);
  return <div className="appearance-picker" ref={root}>
    <button className="icon-btn appearance-trigger" type="button" title="外观与主题" aria-label="外观与主题"
      aria-expanded={open} onClick={() => setOpen(value => !value)}>
      {theme === 'dark' ? <Sun size={16}/> : <Moon size={16}/>}
    </button>
    {open && <section className="appearance-popover" aria-label="外观与主题">
      <strong>界面外观</strong>
      <div className="appearance-mode" role="group" aria-label="明暗模式">
        <button type="button" aria-pressed={theme === 'light'} onClick={() => setTheme('light')}><Sun size={14}/>浅色</button>
        <button type="button" aria-pressed={theme === 'dark'} onClick={() => setTheme('dark')}><Moon size={14}/>深色</button>
      </div>
      <div className="palette-options" role="radiogroup" aria-label="主题配色">
        {palettes.map(item => <button key={item.id} type="button" role="radio" aria-checked={palette === item.id}
          className="palette-card" style={{ '--palette-accent': item.swatch, '--palette-surface': item.surface, '--palette-canvas': item.canvas }}
          onClick={() => setPalette(item.id)}>
          <span className="palette-preview" aria-hidden="true"><i/><i/><i/></span>
          <span className="palette-copy"><b>{item.label}</b><small>{item.mood}</small></span>
          {palette === item.id && <Check size={14} aria-hidden="true"/>}
        </button>)}
      </div>
    </section>}
  </div>;
}

function UpdateDialog({ close, status, check, download, install, canInstall }) {
  const [actionError, setActionError] = useState('');
  const invoke = async action => {
    setActionError('');
    try { await action(); }
    catch (error) { setActionError(readableError(error)); }
  };
  const progress = Math.round(status.progress?.percent ?? 0);
  const headline = {
    idle: '检查软件更新', checking: '正在检查更新…', available: '发现新版本', manual: '发现新版本', 'mac-dmg': '发现新版本',
    unreleased: '暂无正式发布版本', current: '已是最新版本', downloading: '正在下载更新',
    downloaded: '更新已就绪', installing: '正在启动安装程序…', error: '检查更新失败',
    unsupported: '手动下载更新', 'not-configured': '手动下载更新',
  }[status.state];

  return <section className="modal update-dialog" role="dialog" aria-modal="true" aria-labelledby="update-title"
    onKeyDown={event => { if (event.key === 'Escape') close(); }}>
    <header className="update-cover">
      <div className="update-masthead"><img src="icon.png" alt=""/><h2 id="update-title">软件更新</h2><IconButton icon={X} label="关闭" autoFocus onClick={close}/></div>
      <div className="update-cover-content" aria-live="polite">
        <h3>{headline}</h3>
        {status.current && <div className="update-versions"><span>当前版本 {status.current}</span>
          {status.version && <><ArrowRight size={14} aria-label="升级至"/><strong>{status.version}</strong></>}
        </div>}
      </div>
    </header>
    <div className="update-status" aria-live="polite">
      {status.state === 'mac-dmg' && <p>下载完成后退出闪帧Ai画师，打开 DMG，将应用拖入「应用程序」并选择替换。</p>}
      {status.state === 'downloading' && <div className="update-progress"><progress aria-label="更新下载进度" max="100" value={progress}/><b>{progress}%</b></div>}
      {status.state === 'downloaded' && <p className="update-ready"><Check size={17}/>安装包已下载，稍后退出软件时也会自动安装。</p>}
      {status.state === 'unsupported' && <p className="muted">请在安装版中检查软件更新。</p>}
      {status.state === 'not-configured' && <p className="muted">当前安装包尚未配置应用内更新服务。</p>}
      {status.error && <p className="error-text" role="alert">{status.error}</p>}
      {actionError && <p className="error-text" role="alert">{actionError}</p>}
      {status.state === 'downloaded' && !canInstall && <p className="muted">请先结束绘制、文件操作并保存图层修改。</p>}
    </div>
    <div className="update-actions">
      <button className="update-link" type="button" onClick={() => invoke(() => api['update-open-feishu']())}>飞书下载页<ArrowUpRight size={13}/></button>
      {api.platform === 'darwin' && status.state !== 'mac-dmg' && <button className="button" type="button"
        onClick={() => invoke(() => api['update-open-github']())}>GitHub 下载</button>}
      {status.state === 'mac-dmg' && <button className="button primary" type="button" onClick={() => invoke(download)}>
        <Download size={15}/>下载 DMG（{status.arch === 'arm64' ? 'Apple 芯片' : 'Intel'}）
      </button>}
      {status.state === 'available' && <button className="button primary" type="button" onClick={() => invoke(download)}>
        <Download size={15}/>下载更新
      </button>}
      {status.state === 'downloaded' && <>
        <button className="button" type="button" onClick={close}>稍后</button>
        <button className="button primary" type="button" disabled={!canInstall} onClick={() => invoke(install)}><RotateCw size={15}/>立即重启并更新</button>
      </>}
      {['idle', 'current', 'unreleased', 'error', 'unsupported', 'not-configured'].includes(status.state) &&
        <button className="button" type="button" disabled={status.state === 'unsupported' || status.state === 'not-configured'}
          onClick={() => invoke(check)}>重新检查</button>}
    </div>
  </section>;
}

function Artboard({ view, mode, zoom, changeZoom, hidden, selected, solo, resetKey, choose, drop, canImport, busy, queuePosition, showTips, loadingResult, resultError, showDraft, drawingPreview, draftKey, historyLabel, picking, pickLayer, sendReferenceToImages }) {
  const [offset, setOffset] = useState([0, 0]);
  const [dragging, setDragging] = useState(false);
  const [panning, setPanning] = useState(false);
  const [failedPreview, setFailedPreview] = useState(null);
  const grab = useRef(null);
  const board = useRef(null);
  const dragDepth = useRef(0);
  const currentZoom = useRef(zoom);
  function endPan(event) {
    if (!grab.current || (event?.pointerId !== undefined && event.pointerId !== grab.current.id)) return;
    const { id } = grab.current;
    grab.current = null;
    setPanning(false);
    if (board.current?.hasPointerCapture(id)) board.current.releasePointerCapture(id);
  }
  useEffect(() => {
    window.addEventListener('blur', endPan);
    return () => window.removeEventListener('blur', endPan);
  }, []);
  useEffect(() => setOffset([0, 0]), [resetKey, mode]);
  useEffect(() => { currentZoom.current = zoom; }, [zoom]);
  useEffect(() => {
    const element = board.current;
    function wheel(event) {
      if (!element.querySelector('.paper') || !event.deltaY) return;
      event.preventDefault();
      const previous = currentZoom.current;
      const delta = event.deltaY * (event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? 300 : 1);
      const next = limitZoom(Math.round(previous * Math.exp(-Math.max(-180, Math.min(180, delta)) * 0.0019)));
      if (next === previous) return;
      currentZoom.current = next;
      changeZoom(next);
      const pane = event.target.closest('.canvas-pane') ?? element;
      const bounds = pane.getBoundingClientRect();
      const x = event.clientX - bounds.left - bounds.width / 2;
      const y = event.clientY - bounds.top - bounds.height / 2;
      const ratio = next / previous;
      setOffset(([left, top]) => [x - (x - left) * ratio, y - (y - top) * ratio]);
    }
    element.addEventListener('wheel', wheel, { passive: false });
    return () => element.removeEventListener('wheel', wheel);
  }, [changeZoom]);
  const svg = useMemo(() => {
    if (!view.svg) return null;
    const source = view.preview ?? view.svg;
    if (!solo && !hidden.length && !selected) return 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(source);
    const root = new DOMParser().parseFromString(source, 'image/svg+xml').documentElement;
    const layers = new Set(view.layers.map(item => item.id));
    const hiddenKeys = new Set(hidden);
    let activeNode;
    function decorate(node, key) {
      if (hiddenKeys.has(key) || node.getAttribute('display') === 'none') {
        node.setAttribute('display', 'none');
        return;
      }
      if (key === selected) activeNode = node;
      if (node.localName === 'g' || node.localName === 'svg') {
        Array.from(node.children).forEach((child, index) => decorate(child, key + '/' + index));
      }
    }
    for (const group of Array.from(root.children)) {
      if (!layers.has(group.id)) continue;
      if (solo && group.id !== selected) group.setAttribute('display', 'none');
      else if (solo) {
        if (group.getAttribute('display') !== 'none') activeNode = group;
        Array.from(group.children).forEach((child, index) => decorate(child, group.id + '/' + index));
      } else decorate(group, group.id);
    }
    if (activeNode && !solo) highlightSelection(root, activeNode, view.viewBox);
    return 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(new XMLSerializer().serializeToString(root));
  }, [view, hidden, solo, selected]);

  const [decodedDraft, setDecodedDraft] = useState(null);
  useEffect(() => {
    if (!drawingPreview) { setDecodedDraft(null); return; }
    let current = true;
    const image = new Image();
    try { image.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(drawingPreview); }
    catch { return; }
    image.decode().then(() => {
      if (!current) return;
      setDecodedDraft({ key: draftKey, src: image.src });
    }).catch(() => {});
    return () => { current = false; };
  }, [drawingPreview, draftKey]);
  const draft = decodedDraft?.key === draftKey ? decodedDraft?.src : null;
  const artwork = ['artwork', showDraft && draft ? '绘制草稿' : '分层 SVG', showDraft ? draft : svg];
  const reference = ['reference', '参考图', view.reference];
  const panes = mode === 'compare' ? [reference, artwork] : [mode === 'reference' ? reference : artwork];
  const fileDrag = event => event.dataTransfer.types.includes('Files');
  return <div ref={board} className={'artboard' + (mode === 'compare' ? ' compare' : '') + (panning ? ' panning' : '')}
    onDragStart={event => event.preventDefault()}
    onDragEnter={event => {
      if (!fileDrag(event)) return;
      event.preventDefault();
      dragDepth.current++;
      setDragging(true);
    }}
    onDragOver={event => {
      event.preventDefault();
      event.dataTransfer.dropEffect = fileDrag(event) && canImport ? 'copy' : 'none';
    }}
    onDragLeave={() => { dragDepth.current = Math.max(0, dragDepth.current - 1); if (!dragDepth.current) setDragging(false); }}
    onDrop={event => {
      event.preventDefault();
      dragDepth.current = 0;
      setDragging(false);
      if (canImport && fileDrag(event)) drop(event.dataTransfer.files);
    }}
    onPointerDown={event => {
      if (event.button !== 0 || !event.isPrimary || grab.current || !event.target.closest('.paper')
        || event.target.closest('.layer-picker')) return;
      event.preventDefault();
      window.getSelection()?.removeAllRanges();
      event.currentTarget.setPointerCapture(event.pointerId);
      grab.current = { id: event.pointerId, x: event.clientX - offset[0], y: event.clientY - offset[1] };
      setPanning(true);
    }}
    onPointerMove={event => {
      const pointer = grab.current;
      if (pointer?.id !== event.pointerId) return;
      if ((event.buttons & 1) === 0) endPan(event);
      else setOffset([event.clientX - pointer.x, event.clientY - pointer.y]);
    }}
    onPointerUp={endPan} onPointerCancel={endPan} onLostPointerCapture={endPan}>
    {panes.map(([pane, label, src]) => <div className="canvas-pane" key={pane}>
      {pane === 'reference' && src && <button className="canvas-handoff" onPointerDown={event => event.stopPropagation()}
        onClick={event => { event.stopPropagation(); sendReferenceToImages?.(); }}><Sparkles size={14}/>去生图</button>}
      {(mode === 'compare' || pane === 'artwork' && showDraft && src) && <span className="canvas-label">
        {pane !== 'artwork' || !showDraft ? label : historyLabel || (busy
          ? <span className="live-draft" role="status"><i className="drawing-spinner" aria-hidden="true"/>绘制中 · 草稿</span>
          : loadingResult ? '正在载入成品' : '中断草稿')}
      </span>}
      {src && label !== '参考图' && src === failedPreview
        ? <div className="canvas-empty" role="alert"><CircleAlert size={24}/><strong>{label}预览加载失败</strong></div>
        : src ? <div className="paper" style={{ transform: 'translate(' + offset[0] + 'px,' + offset[1] + 'px) scale(' + zoom / 100 + ')' }}>
        <img src={src} alt={label} draggable={false} onError={label !== '参考图' ? () => setFailedPreview(src) : undefined}/>
        {picking && pane === 'artwork' && !showDraft && <LayerPicker view={view} hidden={hidden}
          solo={solo ? selected : ''} select={pickLayer}/>}
      </div> : pane === 'artwork' && resultError ? <div className="canvas-empty" role="alert"><CircleAlert size={24}/><strong>成品加载失败</strong></div>
        : pane === 'artwork' && (busy || loadingResult) ? <div className="canvas-loading" role="status">
        <span className="drawing-spinner" aria-hidden="true"/><strong>{queuePosition ? `排队中… 第 ${queuePosition} 位` : busy ? '正在绘制' : '正在载入成品'}</strong>
      </div> : <div className="canvas-empty"><ImagePlus size={27}/><strong>{label === '参考图' ? '拖入参考图' : '还没有绘制版本'}</strong>
        {label === '参考图' && <button className="button" disabled={!canImport} onClick={choose}>导入参考图</button>}</div>}
    </div>)}
    {showTips && <DrawingTips/>}
    {dragging && <div className="drop-overlay"><ImagePlus size={25}/>{canImport ? '松开以导入参考图' : '当前无法导入参考图'}</div>}
  </div>;
}

function highlightSelection(root, target, viewBox) {
  const document = root.ownerDocument;
  const ns = root.namespaceURI;
  let id = 'inkframe-selection';
  while (document.getElementById(id)) id += '-preview';
  const defs = document.createElementNS(ns, 'defs');
  const filter = document.createElementNS(ns, 'filter');
  filter.setAttribute('id', id);
  filter.setAttribute('color-interpolation-filters', 'sRGB');
  filter.setAttribute('filterUnits', 'userSpaceOnUse');
  filter.setAttribute('x', viewBox[0] - viewBox[2] * 2);
  filter.setAttribute('y', viewBox[1] - viewBox[3] * 2);
  filter.setAttribute('width', viewBox[2] * 5);
  filter.setAttribute('height', viewBox[3] * 5);
  const flood = document.createElementNS(ns, 'feFlood');
  flood.setAttribute('flood-color', '#40ddff');
  flood.setAttribute('flood-opacity', '.52');
  const tint = document.createElementNS(ns, 'feComposite');
  tint.setAttribute('in2', 'SourceAlpha');
  tint.setAttribute('operator', 'in');
  const blend = document.createElementNS(ns, 'feBlend');
  blend.setAttribute('in2', 'SourceGraphic');
  filter.append(flood, tint, blend);
  defs.append(filter);
  root.append(defs);
  target.setAttribute('filter', 'url(#' + id + ')');
}

function modelPreferences() {
  try { return JSON.parse(localStorage.getItem('inkframe.modelPreferences')) ?? {}; }
  catch { return {}; }
}

function uniqueModels(items) {
  const byId = new Map();
  for (const item of items) {
    if (item?.id) byId.set(item.id, { ...byId.get(item.id), ...item });
  }
  return [...byId.values()];
}

function formatElapsed(ms) {
  const seconds = Math.max(0, Math.floor(ms / 1000));
  return Math.floor(seconds / 60) + ':' + String(seconds % 60).padStart(2, '0');
}

function DrawingTime({ elapsedMs, label = '绘制用时' }) {
  return elapsedMs == null ? null : <span className="drawing-time" role="timer" aria-label={label}><Clock3 size={13}/>{formatElapsed(elapsedMs)}</span>;
}

function DrawingLog({ task, reference }) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  return <section className="drawing-log" aria-label="绘制记录">
    <header className="drawing-log-header"><h2>绘制记录{task.history && <small>V{task.history.number}</small>}</h2>
      <DrawingTime elapsedMs={now - task.startedAt} label="绘制总耗时"/>
    </header>
    <DrawingTimeline group={task.history} task={task} reference={reference}/>
  </section>;
}

function playDrawingChime() {
  try {
    const audio = new AudioContext();
    audio.resume().then(() => {
      const start = audio.currentTime + 0.02;
      const notes = [660, 880];
      notes.forEach((frequency, index) => {
        const time = start + index * 0.13;
        const tone = audio.createOscillator();
        const volume = audio.createGain();
        tone.frequency.value = frequency;
        volume.gain.setValueAtTime(0, time);
        volume.gain.linearRampToValueAtTime(0.075, time + 0.025);
        volume.gain.exponentialRampToValueAtTime(0.001, time + 0.25);
        tone.connect(volume).connect(audio.destination);
        if (index === notes.length - 1) tone.onended = () => audio.close().catch(() => {});
        tone.start(time);
        tone.stop(time + 0.26);
      });
    }).catch(() => audio.close().catch(() => {}));
  } catch { /* Drawing completion is independent of audio availability. */ }
}

function App() {
  const [page, setPage] = useState('drawing');
  const [imageHandoff, setImageHandoff] = useState(null);
  const [items, setItems] = useState([]);
  const [projectFolder, setProjectFolder] = useState('');
  const [managing, setManaging] = useState(false);
  const [projectId, setProjectId] = useState('');
  const project = items.find(item => item.id === projectId);
  const [version, setVersion] = useState('');
  const [savedView, setView] = useState({});
  const [loadedVersion, setLoadedVersion] = useState('');
  const [failedVersion, setFailedVersion] = useState('');
  const [layerDraft, setLayerDraft] = useState(null);
  const [editingLayers, setEditingLayers] = useState(false);
  const view = layerDraft?.view ?? savedView;
  const [preferences, setPreferences] = useState(modelPreferences);
  const [models, setModels] = useState([]);
  const [modelError, setModelError] = useState('');
  const [status, setStatus] = useState({});
  const [balanceRevision, setBalanceRevision] = useState(0);
  const [statusError, setStatusError] = useState('');
  const [tab, setTab] = useState('layers');
  const [mode, setMode] = useState('result');
  const [exporting, setExporting] = useState(false);
  const [exportLayer, setExportLayer] = useState();
  const [exportError, setExportError] = useState('');
  const [exportRepair, setExportRepair] = useState(null);
  const [histories, setHistories] = useState({});
  const [pinned, setPinned] = useState(null);
  const selectedStep = useRef(null);
  function pin(step) { selectedStep.current = step; setPinned(step); }
  const [savingOriginal, setSavingOriginal] = useState(false);
  const [draftVisible, setDraftVisible] = useState(true);
  const [recoveredDraft, setRecoveredDraft] = useState(null);
  const [selected, setSelected] = useState('');
  const [hidden, setHidden] = useState([]);
  const [expanded, setExpanded] = useState(() => new Set());
  const [solo, setSolo] = useState(false);
  const [zoom, setZoom] = useState(100);
  const [resetKey, setResetKey] = useState(0);
  const [prompt, setPrompt] = useState('');
  function editPrompt(text) {
    setPrompt(text);
    storeInput(inputKey(projectId, version), text);
  }
  const [branchBase, setBranchBase] = useState('');
  const [drawings, setDrawings] = useState({});
  const [finishedOpen, setFinishedOpen] = useState(false);
  const [trashEntries, setTrashEntries] = useState([]);
  const [trashLoading, setTrashLoading] = useState(false);
  const [trashError, setTrashError] = useState(null);
  const [picking, setPicking] = useState(false);
  const task = drawings[projectId];
  const { phase: drawingPhase, elapsedMs } = task ?? {};
  const busy = !!drawingPhase;
  const planning = drawingPhase === 'planning';
  const queue = useMemo(() => Object.values(drawings).filter(item => item.phase === 'queued').sort((a, b) => a.order - b.order), [drawings]);
  const queuePosition = queue.indexOf(task) + 1;
  const pendingResult = !!version && task?.completedVersion === version && loadedVersion !== version;
  const resultError = !busy && !!version && failedVersion === version;
  const savedDraft = recoveredDraft?.id === projectId ? recoveredDraft.artwork : null;
  const draftFrame = task?.preview ?? savedDraft?.preview;
  const draftKey = task?.runId ?? projectId;
  const showDraft = !!pinned || busy || !!draftFrame && (pendingResult || !task?.completedVersion && draftVisible);
  const hasArtwork = !!version || busy || !!draftFrame || !!pinned;
  const activeCount = Object.values(drawings).filter(item => item.phase).length;
  const recovery = task?.retry ?? project?.drawingRetry;
  const mustContinue = recovery?.uncertain || recovery?.reason === 'quota' || recovery?.requiresContinuation;
  const selectedProject = useRef('');
  const [theme, setTheme] = useState(() => localStorage.getItem('inkframe.theme') === 'dark' ? 'dark' : 'light');
  const [palette, setPalette] = useState(() => palettes.some(item => item.id === localStorage.getItem('inkframe.palette'))
    ? localStorage.getItem('inkframe.palette') : 'mono');
  const [modal, setModal] = useState('');
  const [updateStatus, setUpdateStatus] = useState({ state: 'idle' });
  const promptedVersion = useRef('');
  const updateAvailable = !!updateStatus.version;
  const [settingsTab, setSettingsTab] = useState('connection');
  const [type, setType] = useState(() => {
    const saved = localStorage.getItem('inkframe.projectType');
    return Object.hasOwn(types, saved) ? saved : newProjectType;
  });
  const [draftTargets, setDraftTargets] = useState(() => {
    try { return JSON.parse(localStorage.getItem('inkframe.draftTargets')) ?? {}; }
    catch { return {}; }
  });
  useEffect(() => { localStorage.setItem('inkframe.draftTargets', JSON.stringify(draftTargets)); }, [draftTargets]);
  function projectType(item) {
    const saved = draftTargets[item.id];
    if (!item.versions.length && Object.hasOwn(types, saved)) return saved;
    return item.type === 'auto' ? imageProjectType : item.type;
  }
  function forgetDraftTarget(id) {
    setDraftTargets(previous => {
      if (!Object.hasOwn(previous, id)) return previous;
      const { [id]: removed, ...rest } = previous;
      return rest;
    });
  }
  const target = project ? projectType(project) : newProjectType;
  const [name, setName] = useState('');
  const [actionProject, setActionProject] = useState(null);
  const [renaming, setRenaming] = useState(null);
  const [notice, setNotice] = useState(null);
  const [pending, setPending] = useState(false);
  const [download, setDownload] = useState('');
  const [installError, setInstallError] = useState('');
  const [importing, setImporting] = useState(false);
  const [refreshing, setRefreshing] = useState(true);
  const refreshId = useRef(0);
  const activeVersion = project?.versions.find(item => item.id === version);
  const historical = !!activeVersion && project.versions[0].id !== version;
  const previewOnly = historical && branchBase !== version;
  const groups = versionGroups(project?.versions ?? [], histories[projectId] ?? [], busy ? task.history : null, recovery, savedDraft);
  const pendingGroup = groups.find(group => group.id === (task?.history?.id ?? recovery?.historyId)) ??
    groups.find(group => group.id === 'recovery');
  const inspectedGroup = groups.find(group => group.id === pinned?.group) ??
    (recovery && draftVisible ? pendingGroup : groups.find(group => group.version?.id === version));
  const focused = view.layers?.find(layer => layer.id === selected);
  const layerLocked = !!layerDraft || editingLayers;
  const canStop = busy && drawingPhase !== 'validating';
  const canEditLayers = !pinned && !!activeVersion && !historical && !!savedView.svg && !busy && !mustContinue && !editingLayers && !importing && !managing && !exporting;
  const notify = (message, error = false) => setNotice({ message, error });
  const connectionId = status.provider?.id ?? 'local';
  const preference = preferences[connectionId];
  const profile = status.provider?.profiles?.[status.provider.kind];
  const availableById = useMemo(() => new Map(models.filter(item => item.image).map(item => [item.id, item])), [models]);
  const availableIds = [...availableById.keys()];
  const defaults = defaultModels.map(id => availableById.has(id) ? id : id.slice(4)).filter(id => availableById.has(id));
  // The old visible/known lists auto-added every discovered model. Only save
  // explicit toolbar choices going forward, separately for each connection.
  const fallback = [profile?.model, status.configuredModel, ...availableIds].find(id => availableById.has(id));
  const visible = preference?.toolbar ?? (defaults.length || !fallback ? defaults : [fallback]);
  const toolbarModels = visible.map(id => availableById.get(id)).filter(Boolean);
  const taskSelection = busy ? task.resumeSelection ?? task : null;
  const selectedModel = taskSelection?.model ? availableById.get(taskSelection.model) ?? { id: taskSelection.model }
    : toolbarModels.find(item => item.id === preference?.selected) ?? toolbarModels[0];
  const modelReady = (status.state === 'ready' || !!task?.waitPhase || recovery && status.state === 'server-error') && !!selectedModel;
  const model = modelReady ? selectedModel.id : '';
  const efforts = modelEfforts(modelReady ? selectedModel : undefined);
  const savedEffort = taskSelection?.effort ?? preference?.efforts?.[model];
  const effort = model && (efforts.includes(savedEffort)
    ? savedEffort : efforts.includes(defaultEffort) ? defaultEffort : '');
  const canPick = !!view.svg && mode !== 'reference' && !showDraft && !busy && !pendingResult;
  const proposal = task?.proposal;
  const suggestion = target === 'auto' && proposal && proposal.file === project?.reference?.file && proposal.model === model
    && proposal.prompt === prompt && proposal.connectionId === connectionId ? proposal : null;
  const canImport = !pinned && !!project && !busy && !mustContinue && !importing && !historical && !layerLocked && !managing;
  const openSettings = (page = 'connection') => { setSettingsTab(page); setModal('settings'); };

  function openImagesWithReference() {
    if (!view.reference) return;
    setImageHandoff({ id: crypto.randomUUID(), src: view.reference, name: view.referenceName || '绘制参考图' });
    setPage('images');
  }

  async function sendImageToDrawing(item) {
    if (layerLocked) return notify('请先保存或放弃当前项目的图层更改。', true);
    if (managing || importing) return notify('请等待当前操作完成。', true);
    setManaging(true);
    try {
      const next = await api['create-from-image']({ imageId: item.id });
      saveProject(next);
      showProject(next);
      setPage('drawing');
    } catch (error) { notify(readableError(error), true); }
    finally { setManaging(false); }
  }

  function closeModal() {
    setModal('');
  }

  function updatePreference(patch) {
    setPreferences(previous => ({ ...previous, [connectionId]: { ...previous[connectionId], ...patch } }));
  }

  async function chooseDrawingModel(id, value) {
    if (busy) {
      const changed = await api['retry-model']({ id: projectId, runId: task.runId, model: id, effort: value });
      if (!changed) return notify('重连状态已变化，本轮模型未更换。');
    }
    updatePreference({ selected: id, efforts: { ...preference?.efforts, [id]: value } });
  }

  function clearProposal(id) {
    setDrawings(previous => {
      if (!previous[id]?.proposal) return previous;
      const { [id]: removed, ...rest } = previous;
      return rest;
    });
  }
  function showProject(next) {
    selectedProject.current = next?.id ?? '';
    setProjectId(selectedProject.current);
    showVersion(next?.versions[0]?.id ?? '');
    setDraftVisible(true);
    const drawing = drawings[next?.id];
    if (drawing?.proposal) setPrompt(drawing.proposal.prompt);
    if (drawing?.phase === 'planning') setPrompt(drawing.prompt);
    else if (drawing?.phase || next?.drawingRetry) {
      setMode('result');
    }
    setZoom(100);
  }
  function showVersion(id) {
    pin(null);
    setPicking(false);
    setDraftVisible(false);
    setVersion(id);
    setMode(id ? 'result' : 'reference');
    setResetKey(key => key + 1);
    setBranchBase('');
    setLayerDraft(null);
    setPrompt(readInput(inputKey(selectedProject.current, id)));
    setTab('layers');
  }
  function saveProject(next) {
    if (next.versions.length) forgetDraftTarget(next.id);
    setItems(previous => [...previous.filter(item => item.id !== next.id), next]
      .sort((a, b) => b.created.localeCompare(a.created) || a.id.localeCompare(b.id)));
  }
  async function refresh(force = false) {
    const id = ++refreshId.current;
    setRefreshing(true);
    let next;
    try {
      next = await api.status();
      const catalog = next.authenticated ? await api.models({ refresh: force }) : { models: [] };
      const available = uniqueModels(catalog.models);
      if (id !== refreshId.current) return;
      setStatus(next);
      // Keep the last usable list for the retry picker during a temporary disconnect.
      if (next.state !== 'server-error' || next.provider?.id !== status.provider?.id) setModels(available);
      setStatusError('');
      setModelError(catalog.warning || '');
      if (force && !catalog.warning) notify(next.authenticated ? '模型列表已刷新，共 ' + available.length + ' 个模型' : '请先连接 Codex 或中转站', !next.authenticated);
    } catch (error) {
      if (id !== refreshId.current) return;
      setStatus(next ?? {});
      if (next && next.provider?.id !== status.provider?.id) setModels([]);
      setStatusError(next ? '' : '暂时无法检测 Codex。请重新检测。');
      setModelError(next ? readableError(error) : '');
    } finally { if (id === refreshId.current) setRefreshing(false); }
  }

  useEffect(() => {
    const checkForUpdate = () => api['update-check']().then(setUpdateStatus)
      .catch(error => setUpdateStatus(previous => ({ ...previous, state: 'error', error: readableError(error) })));
    checkForUpdate();
    const timer = setInterval(checkForUpdate, 6 * 60 * 60 * 1000);
    return () => {
      clearInterval(timer);
    };
  }, []);

  useEffect(() => {
    if (!['available', 'mac-dmg'].includes(updateStatus.state) || promptedVersion.current === updateStatus.version) return;
    if (modal && modal !== 'updates') return;
    promptedVersion.current = updateStatus.version;
    setModal('updates');
  }, [updateStatus, modal]);

  useEffect(() => {
    api['project-folder']().then(setProjectFolder).catch(error => notify(readableError(error), true));
    (async () => {
      const existing = await api.projects();
      if (existing.length) { setItems(existing); showProject(existing[0]); }
      else if (!localStorage.getItem('inkframe.opened')) {
        const demo = await api.demo();
        saveProject(demo);
        showProject(demo);
      }
      localStorage.setItem('inkframe.opened', 'true');
    })().catch(error => notify(readableError(error), true));
    refresh();
    const taskEvents = new Set();
    const sounded = new Set();
    const unsubscribe = api.events(event => {
      if (event.kind === 'update-status') setUpdateStatus(event);
      if (event.kind === 'connection') refresh();
      if (event.kind === 'notice') notify(event.message, event.error);
      if (event.kind === 'drawing-classified') saveProject(event.project);
      if (event.kind === 'queue-order') {
        setDrawings(previous => {
          const next = { ...previous };
          for (const { id, runId, order } of event.entries) {
            if (next[id]?.runId === runId && next[id].phase === 'queued') next[id] = { ...next[id], order };
          }
          return next;
        });
      }
      if (event.kind === 'drawing-phase') {
        taskEvents.add(event.id);
        setDrawings(previous => ({ ...previous, [event.id]: event }));
        if (selectedProject.current === event.id && event.phase === 'planning') {
          setPrompt(event.prompt);
          setMode('reference');
        }
        if (selectedProject.current === event.id && event.phase === 'connecting') setMode(previous => previous === 'compare' ? previous : 'result');
      }
      if (event.kind === 'drawing-released') {
        taskEvents.add(event.id);
        setDrawings(previous => {
          const next = { ...previous };
          if (event.proposal) next[event.id] = { proposal: event.proposal };
          else delete next[event.id];
          return next;
        });
        if (selectedProject.current === event.id) {
          if (event.prompt != null) setPrompt(event.prompt);
          if (event.firstDraft) setMode('reference');
        }
      }
      if (event.kind === 'drawing-history') {
        setHistories(previous => ({ ...previous, [event.id]: [...(previous[event.id] ?? []).filter(group => group.id !== event.history.id), event.history] }));
        setDrawings(previous => previous[event.id]?.runId === event.runId && previous[event.id].phase
          ? { ...previous, [event.id]: { ...previous[event.id], history: event.history, savingStep: event.savingStep, historyError: event.historyError } } : previous);
      }
      if (event.kind === 'drawing-preview') {
        setDrawings(previous => previous[event.id]?.phase && previous[event.id].runId === event.runId
          ? { ...previous, [event.id]: { ...previous[event.id], preview: event.preview, previewSource: event.previewSource } } : previous);
      }
      if (event.kind === 'download') {
        const progress = event.total ? Math.min(100, Math.floor(100 * event.bytes / event.total)) + '%'
          : event.bytes ? Math.floor(event.bytes / 1048576) + ' MB' : '';
        setDownload(event.phase === 'install' ? '正在校验和安装' : ['正在下载 Codex', progress].filter(Boolean).join(' · '));
      }
      if (event.kind === 'finished') {
        taskEvents.add(event.id);
        if (event.project) saveProject(event.project);
        const complete = event.status === 'completed';
        const stopped = event.status === 'interrupted';
        const completedVersion = complete ? event.project?.versions[0]?.id : undefined;
        const key = inputKey(event.id, event.version);
        if (complete && readInput(key) === event.submitted) storeInput(key, '');
        setDrawings(previous => ({ ...previous, [event.id]: { runId: event.runId, elapsedMs: event.elapsedMs, retries: event.retries,
          status: event.status, retry: event.retry, completedVersion, preview: previous[event.id]?.preview,
          previewSource: previous[event.id]?.previewSource,
          error: complete || stopped || event.retry?.reason === 'quota' ? '' : event.message || '绘制失败' } }));
        if (completedVersion && !sounded.has(completedVersion)) {
          sounded.add(completedVersion);
          playDrawingChime();
        }
        if (selectedProject.current === event.id) {
          pin(null);
          setTab('layers');
          if (completedVersion) {
            setDraftVisible(false);
            setVersion(completedVersion);
            setBranchBase('');
            setPrompt('');
          } else setDraftVisible(true);
          if (complete) notify(event.project?.versions[0]?.review?.status === 'needs_work' ? '已保存待精修稿' : '已保存新版本');
        }
      }
    });
    api.tasks().then(list => {
      setDrawings(previous => ({ ...Object.fromEntries(list.filter(task => !taskEvents.has(task.id)).map(task => [task.id, task])), ...previous }));
    }).catch(() => {});
    return unsubscribe;
  }, []);

  useEffect(() => {
    setView(pendingResult ? previous => ({ reference: previous.reference, referenceName: previous.referenceName }) : {});
    setFailedVersion('');
    setHidden([]);
    setExpanded(new Set());
    setSelected('');
    setSolo(false);
    setPicking(false);
    if (!projectId) return;
    let current = true;
    api.view({ id: projectId, version }).then(next => {
      if (!current) return;
      setView(next);
      setLoadedVersion(version);
      setDrawings(previous => previous[projectId]?.completedVersion === version && version && previous[projectId].preview
        ? { ...previous, [projectId]: { ...previous[projectId], preview: undefined } } : previous);
    })
      .catch(error => {
        if (!current) return;
        setFailedVersion(version);
        notify(readableError(error), true);
      });
    return () => { current = false; };
  }, [projectId, version, project?.reference?.file, projectFolder]);
  useEffect(() => {
    if (!projectId) return;
    let current = true;
    api['drawing-history']({ id: projectId }).then(groups => {
      if (current) setHistories(previous => ({ ...previous, [projectId]: groups }));
    }).catch(error => { if (current) notify(readableError(error), true); });
    return () => { current = false; };
  }, [projectId, projectFolder, task?.completedVersion, task?.runId]);
  useEffect(() => {
    setRecoveredDraft(null);
    if (!projectId || !recovery) return;
    let current = true;
    api['recovery-artwork']({ id: projectId }).then(artwork => {
      if (current && artwork) {
        setRecoveredDraft({ id: projectId, artwork });
        if (!version) setMode(previous => previous === 'reference' ? 'result' : previous);
      }
    }).catch(() => {});
    return () => { current = false; };
  }, [projectId, projectFolder, recovery?.visible, recovery?.candidate, recovery?.work, !!recovery]);
  useEffect(() => { localStorage.setItem('inkframe.modelPreferences', JSON.stringify(preferences)); }, [preferences]);
  useEffect(() => {
    if (!canPick || modal) setPicking(false);
  }, [canPick, modal]);
  useEffect(() => {
    if (!picking) return;
    function exit(event) {
      if (event.key === 'Escape') setPicking(false);
    }
    window.addEventListener('keydown', exit);
    return () => window.removeEventListener('keydown', exit);
  }, [picking]);
  React.useLayoutEffect(() => {
    document.documentElement.dataset.platform = api.platform;
    document.documentElement.dataset.theme = theme;
    document.documentElement.dataset.palette = palette;
    localStorage.setItem('inkframe.theme', theme);
    localStorage.setItem('inkframe.palette', palette);
  }, [theme, palette]);
  useEffect(() => {
    const style = getComputedStyle(document.documentElement);
    api.theme({ titlebar: style.getPropertyValue('--topbar-bg').trim(),
      background: style.getPropertyValue('--app-bg').trim(), foreground: style.getPropertyValue('--ink').trim() }).catch(() => {});
  }, [theme, palette]);
  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => setNotice(null), notice.error ? 9000 : 3600);
    return () => clearTimeout(timer);
  }, [notice]);
  useEffect(() => {
    if (!layerLocked) return;
    function protectDraft(event) {
      event.preventDefault();
      event.returnValue = false;
    }
    window.addEventListener('beforeunload', protectDraft);
    return () => window.removeEventListener('beforeunload', protectDraft);
  }, [layerLocked]);

  async function attempt(action) {
    try { return await action(); } catch (error) { notify(readableError(error), true); }
  }
  async function changeProjectFolder() {
    if (layerLocked || managing || activeCount) return;
    setManaging(true);
    try {
      await attempt(async () => {
        const result = await api['project-folder-pick']();
        if (!result) return;
        setProjectFolder(result.folder);
        setItems(result.items);
        setDrawings({});
        showProject(result.items.find(item => item.id === projectId) ?? result.items[0]);
        notify('已切换项目存储位置');
      });
    } finally { setManaging(false); }
  }
  async function removeProject(item) {
    setManaging(true);
    try {
      await attempt(async () => {
        if (!await api['project-remove']({ id: item.id })) return;
        const remaining = items.filter(next => next.id !== item.id);
        setItems(previous => previous.filter(next => next.id !== item.id));
        if (selectedProject.current === item.id) showProject(remaining[0]);
        setDrawings(previous => {
          const next = { ...previous };
          delete next[item.id];
          return next;
        });
        notify('「' + item.name + '」已移到回收站');
      });
    } finally { setManaging(false); }
  }
  async function openTrash() {
    setTrashEntries([]);
    setTrashError(null);
    setTrashLoading(true);
    setModal('trash');
    try { setTrashEntries(await api['trash-list']()); }
    catch (error) { setTrashError({ message: readableError(error) }); }
    finally { setTrashLoading(false); }
  }
  async function trashAction(item, restore) {
    setManaging(true);
    setTrashError(null);
    try {
      const request = { id: item.id, key: item.key };
      if (restore) {
        const project = await api['trash-restore'](request);
        saveProject(project);
        if (!selectedProject.current) showProject(project);
      } else {
        if (!await api['trash-delete'](request)) return;
        forgetDraftTarget(item.id);
        for (const key of [...Object.keys(localStorage), ...unsavedInputs.keys()]) {
          if (key.startsWith(`inkframe.input.${item.id}.`)) storeInput(key, '');
        }
      }
      setTrashEntries(previous => previous.filter(entry => entry.key !== item.key));
      notify(restore ? '已还原「' + item.name + '」' : '已永久删除「' + item.name + '」');
    } catch (error) { setTrashError({ key: item.key, message: readableError(error) }); }
    finally { setManaging(false); }
  }
  async function renameProject(event) {
    event.preventDefault();
    if (!renaming || managing || drawings[renaming.id]?.phase || importing || layerLocked) return;
    setManaging(true);
    try {
      await attempt(async () => {
        const next = await api['project-rename'](renaming);
        setItems(previous => previous.map(item => item.id === next.id ? next : item));
        setRenaming(null);
      });
    } finally { setManaging(false); }
  }
  function resetDeletedSelection(edits, undo = false) {
    const invalid = edits.filter(edit => edit.type === 'delete').map(({ key }) => {
      const lastSlash = key.lastIndexOf('/');
      return lastSlash < 0 ? (undo ? null : key) : key.slice(0, lastSlash) + '/';
    }).filter(Boolean);
    const valid = key => !invalid.some(prefix => prefix.endsWith('/')
      ? key.startsWith(prefix) : key === prefix || key.startsWith(prefix + '/'));
    setHidden(previous => previous.filter(valid));
    setExpanded(previous => new Set([...previous].filter(valid)));
    if (!valid(selected)) { setSelected(''); setSolo(false); }
  }
  async function editLayer(edit) {
    if (!canEditLayers) return;
    setEditingLayers(true);
    try {
      await attempt(async () => {
        const edits = [...(layerDraft?.edits ?? []), edit];
        const next = await api['layer-preview']({ id: projectId, version, edits });
        if (next.svg === view.svg) return;
        if (edit.type === 'delete') resetDeletedSelection([edit]);
        setLayerDraft(next.svg === savedView.svg ? null : {
          edits, view: { ...savedView, ...next }, previous: layerDraft,
        });
        if (mode === 'reference') setMode('result');
      });
    } finally { setEditingLayers(false); }
  }
  function undoLayerEdit(all = false) {
    if (!layerDraft || editingLayers) return;
    const reverted = all ? layerDraft.edits : layerDraft.edits.slice(-1);
    resetDeletedSelection(reverted, true);
    setLayerDraft(all ? null : layerDraft.previous);
  }
  async function saveLayerEdits() {
    if (!canEditLayers || !layerDraft) return;
    setEditingLayers(true);
    try {
      await attempt(async () => {
        const next = await api['layer-save']({ id: projectId, version, edits: layerDraft.edits });
        saveProject(next);
        if (next.versions[0].id !== version) showVersion(next.versions[0].id);
        else setLayerDraft(null);
      });
    } finally { setEditingLayers(false); }
  }
  async function importReference(file, paste = false) {
    if (!canImport || modal) return;
    setImporting(true);
    await attempt(async () => {
      const next = paste ? await api.pasteReference(project.id, file)
        : file ? await api.dropReference(project.id, file) : await api.reference({ id: project.id });
      if (!next) return;
      clearProposal(next.id);
      saveProject(next);
      if (!version && next.versions.length) {
        showVersion(next.versions[0].id);
        setMode('compare');
      } else setMode('reference');
      setZoom(100);
    });
    setImporting(false);
  }
  const choose = () => importReference();
  useEffect(() => {
    function paste(event) {
      const target = event.target;
      if (page !== 'drawing' || !canImport || modal || target.closest?.('input, textarea, select, [contenteditable]:not([contenteditable=false])')) return;
      const files = event.clipboardData?.files;
      if (files?.length > 1) {
        event.preventDefault();
        notify('每个项目可导入一张参考图。', true);
        return;
      }
      event.preventDefault();
      importReference(files?.[0], true);
    }
    window.addEventListener('paste', paste);
    return () => window.removeEventListener('paste', paste);
  }, [page, canImport, modal, project, version]);
  function drop(files) {
    if (files.length === 1) importReference(files[0]);
    else notify('每个项目可导入一张参考图。', true);
  }
  async function selectStep(group, step) {
    if (step.version && !busy) { showVersion(step.version); return; }
    const selection = { group: group.id, key: step.version || step.hash || 'recovery', label: 'V' + group.number + ' · ' + step.label };
    pin(selection);
    setMode('result');
    setTab('activity');
    try {
      const preview = step.legacy ? savedDraft.preview : step.version
        ? await api.view({ id: projectId, version: step.version }).then(data => data.preview ?? data.svg)
        : await api['history-preview']({ id: projectId, group: group.id, hash: step.hash });
      if (selectedStep.current === selection) pin({ ...selection, preview });
    } catch (error) {
      if (selectedStep.current === selection) { pin(null); notify(readableError(error), true); }
    }
  }
  function returnToCanvas() {
    showVersion(project?.versions[0]?.id ?? '');
    setDraftVisible(true);
    setMode('result');
  }
  async function saveOriginal(versionId, svg, archive) {
    if (!project || savingOriginal) return;
    setSavingOriginal(true);
    try {
      const saved = await api['original-svg'](archive ? { id: projectId, ...archive } : svg === undefined
        ? { id: project.id, version: versionId } : { id: project.id, svg });
      if (saved) notify('已保存原始 SVG');
    } catch (error) { notify(readableError(error), true); }
    finally { setSavingOriginal(false); }
  }
  function openExport(layer) {
    setExportLayer(layer);
    setExportError('');
    setExportRepair(null);
    setModal('export');
  }
  async function exportVersion(format, fixedSize) {
    if (layerLocked || exporting) return;
    setExportError('');
    setExportRepair(null);
    setExporting(true);
    try {
      const saved = await api.export({ id: project.id, version, layer: exportLayer, format, fixedSize });
      if (saved?.reference) {
        setExportError(saved.message);
        setExportRepair({ layer: exportLayer, format, fixedSize });
      } else if (saved) {
        setModal('');
        notify(format === 'animate-svg' ? 'Animate 兼容 SVG 已导出' : 'SVG 已导出');
      }
    } catch (error) {
      setExportError(readableError(error));
    } finally {
      setExporting(false);
    }
  }
  async function repairExport() {
    if (!exportRepair || busy || exporting || mustContinue) return;
    if (status.state !== 'ready' || !model || !effort) {
      setExportError('请先配置 Codex 并选择模型和推理程度。');
      return;
    }
    setExporting(true);
    try {
      await api['repair-export']({ id: project.id, version, model, effort, ...exportRepair });
      setModal('');
      setMode('result');
    } catch (error) { setTab('layers'); setExportError(readableError(error)); }
    finally { setExporting(false); }
  }
  async function send(continuing = false, override) {
    if (!project || busy || importing || pending || layerLocked || managing) return;
    if (!continuing && (previewOnly || mustContinue || version && !prompt.trim())) return;
    if (!model || !continuing && status.state !== 'ready') { openSettings(status.state === 'ready' ? 'models' : 'connection'); return; }
    if (!effort) { notify('请为当前模型选择推理程度，或切换模型。', true); return; }
    let draft;
    if (!continuing && !version) {
      const file = project.reference?.file;
      draft = { file, target: override || target, connectionId };
      if (override) draft.key = suggestion?.key;
    }
    pin(null);
    setTab('layers');
    setDraftVisible(true);
    setMode(previous => previous === 'compare' ? previous : 'result');
    try {
      if (continuing) await api.continue({ id: project.id, model, effort });
      else await api.run({ id: project.id, version, model, effort, draft, layer: focused?.id, prompt, branch: historical });
    }
    catch (error) {
      notify(readableError(error), true);
    }
  }
  async function setup(action) {
    setPending(true);
    try { await attempt(async () => { await action(); await refresh(); }); }
    finally { setPending(false); }
  }
  async function installCodex() {
    if (pending) return;
    setPending(true);
    setInstallError('');
    setDownload('正在准备安装');
    try {
      await api.install();
      setDownload('正在检查 Codex');
      await refresh();
    } catch (error) {
      setInstallError(readableError(error));
    } finally {
      setDownload('');
      setPending(false);
    }
  }
  async function connectProvider(draft) {
    setPending(true);
    try {
      const next = await api.provider(draft);
      // Replacing a key on the same relay does not change its connection ID.
      if (draft.kind !== 'local' && next.provider?.id === connectionId) setBalanceRevision(value => value + 1);
      await refresh();
      notify(draft.kind === 'local' ? '已切回本机 Codex' : 'Codex 中转配置已启用');
    } catch (error) { return { error: readableError(error) }; }
    finally { setPending(false); }
  }
  const ProjectIcon = project ? types[target][1] : Smile;
  const validInput = !!project && modelReady && !busy && !mustContinue && !previewOnly && !layerLocked && (version ? !!prompt.trim() : !!project.reference);
  const startLabel = refreshing || pending ? '正在检测 Codex' : status.state !== 'ready' ? '去配置 Codex' : !model ? '选择绘制模型'
    : target === 'auto' ? '识别并绘制' : '开始绘制';
  const timer = <DrawingTime elapsedMs={inspectedGroup?.version?.elapsedMs ?? recovery?.elapsedMs ?? elapsedMs}/>;
  const showFirstAttempt = !version && !!(task?.runId && !planning || recovery || pendingGroup || pinned);
  const stop = () => attempt(() => api.stop({ id: projectId, queuedRunId: queuePosition ? task.runId : undefined }));
  const resumeHint = recovery && !draftFrame && !recovery.candidate && !recovery.visible && !recovery.uncertain && !recovery.work && !version
    ? '尚无可用草稿，继续后将从参考图绘制。' : '';
  return <div className="app">
    <header className="titlebar" inert={!!modal}>
      <div className="brand"><img className="brand-mark" src="icon.png" alt="" draggable={false}/><b>{page === 'images' ? '闪帧图坊' : '闪帧Ai画师'}</b></div>
      <nav className="studio-switch" aria-label="工作台">
        <button aria-pressed={page === 'drawing'} onClick={() => setPage('drawing')}>绘制</button>
        <button aria-pressed={page === 'images'} onClick={() => setPage('images')}>生图</button>
      </nav>
      <div className="title-actions">
        <div className="drawing-model-slot" hidden={page !== 'drawing'} inert={page !== 'drawing'}>
          {modelReady && toolbarModels.length > 0
            ? <ModelMenu key={connectionId} models={toolbarModels} selected={selectedModel} effort={effort}
              savedEfforts={preference?.efforts} loading={refreshing} disabled={busy && !task.waitPhase || pending}
              choose={(id, value) => attempt(() => chooseDrawingModel(id, value))}
              manage={() => openSettings('models')}/>
            : <ModelSetupButton label={refreshing ? '正在检测…' : status.state === 'ready' ? '配置模型' : '去配置'}
              disabled={refreshing} onClick={() => openSettings(status.state === 'ready' ? 'models' : 'connection')}/>}
        </div>
        {status.provider?.kind && status.provider.kind !== 'local' && profile?.hasKey &&
          <ProviderBalance key={connectionId + ':' + balanceRevision}/>}
        <IconButton icon={ListChecks} label="任务中心" onClick={() => setModal('tasks')}/>
        <IconButton icon={Settings2} label="连接设置" onClick={() => openSettings(page === 'images' ? 'images' : 'connection')}/>
        <ThemePicker theme={theme} palette={palette} setTheme={setTheme} setPalette={setPalette}/>
        <IconButton icon={Github} label="打开 GitHub 仓库" onClick={() => attempt(api.github)}/>
        <button className={'icon-btn update-trigger' + (updateAvailable ? ' has-update' : '')}
          title={updateAvailable ? '发现新版本' : '检查更新'} aria-label={updateAvailable ? '发现新版本，检查更新' : '检查更新'}
          onClick={() => {
            setModal('updates');
            if (['current', 'idle', 'error'].includes(updateStatus.state)) attempt(() => api['update-check']().then(setUpdateStatus));
          }}>
          <Upload size={16} aria-hidden="true"/>
          {updateAvailable && <span className="update-dot" aria-hidden="true"/>}
        </button>
        <button className="icon-btn community-entry" title="许愿池二维码" aria-label="许愿池二维码"
          onClick={() => setModal('community')}><QrCode size={17} aria-hidden="true"/></button>
      </div>
    </header>

    <div className="workspace" hidden={page !== 'drawing'} inert={!!modal || page !== 'drawing'}>
      <aside className="sidebar">
        <div className="section-title project-library-title"><span>项目 <small>{items.length}</small></span>
          {activeCount > 0 && <small className="project-drawing-count">绘制 {activeCount - queue.length}/5</small>}
          <IconButton icon={Plus} label="新建项目" disabled={importing || managing || layerLocked} onClick={() => { setName(''); setModal('new'); }}/></div>
        {queue.length > 0 && <button className="queue-summary" onClick={() => setModal('tasks')}><Clock3 size={13}/><span>排队 {queue.length}</span><ArrowUpRight size={13}/></button>}
        <div className="project-list">{items.map(item => {
          const phase = drawings[item.id]?.phase;
          const disabled = importing || managing || layerLocked;
          if (renaming?.id === item.id) return <form key={item.id} className="project-rename" onSubmit={renameProject}>
            <input aria-label="项目名称" autoFocus maxLength={60} value={renaming.name} disabled={managing}
              onFocus={event => event.target.select()} onChange={event => setRenaming({ id: item.id, name: event.target.value })}
              onKeyDown={event => { if (event.key === 'Escape' && !managing) setRenaming(null); }}/>
            <IconButton icon={Check} label="保存名称" type="submit" disabled={disabled || !!phase || !renaming.name.trim()}/>
            <IconButton icon={X} label="取消改名" type="button" disabled={managing} onClick={() => setRenaming(null)}/>
          </form>;
          const [category, , fallback] = types[projectType(item)];
          return <ProjectCard key={item.id} item={item} phase={phase} proposal={drawings[item.id]?.proposal} selected={item.id === projectId}
            category={category + (item.demo ? ' · 示例' : '')} fallback={fallback} disabled={disabled}
            actionsOpen={actionProject === item.id && !disabled && !phase} toggleActions={open => setActionProject(open ? item.id : null)}
            select={() => { setActionProject(null); setRenaming(null); if (item.id !== projectId) showProject(item); }}
            rename={() => { setActionProject(null); setRenaming({ id: item.id, name: item.name }); }}
            remove={() => { setActionProject(null); removeProject(item); }}/>;
        })}</div>
        <div className="section-title history-title"><span><History size={15}/>版本记录{groups.length > 0 && <small>{groups.length}</small>}</span>
          <IconButton icon={HardDrive} label="历史草稿空间" disabled={!project || busy || importing || managing || layerLocked || exporting} onClick={() => setModal('storage')}/></div>
        <VersionHistory key={projectId} groups={groups} activeId={busy && task.history?.id}
          pausedId={!!recovery && (recovery.historyId ?? 'recovery')}
          selected={pinned ? pinned.group + '/' + pinned.key : !showDraft && activeVersion ? (activeVersion.historyId ?? version) + '/' + version : ''}
          locked={layerLocked} saving={savingOriginal} select={selectStep}
          download={(group, step) => step.version ? saveOriginal(step.version) : step.legacy ? saveOriginal(undefined, savedDraft.svg)
            : saveOriginal(undefined, undefined, { group: group.id, hash: step.hash })}/>
        <button className="sample-link" disabled={activeCount > 0 || importing || managing || layerLocked} onClick={() => attempt(async () => { const demo = await api.demo(); saveProject(demo); showProject(demo); })}><CircleHelp size={15}/>打开示例</button>
      </aside>

      <main className="main-area">
        <div className="project-bar">
          <div className="project-heading"><ProjectIcon size={19}/><h1 title={project?.name}>{project?.name || '工作台'}</h1>{pinned ? <span className="version-tag">{pinned.label}</span> : activeVersion && <><span className="version-tag">v{activeVersion.number}</span>
            {!showDraft && activeVersion.model && <span className="version-model" title={'绘制模型：' + activeVersion.model}>{modelLabel({ id: activeVersion.model })}</span>}</>}</div>
          <div className="project-actions"><button className="button" popoverTarget="import-options" disabled={!canImport}><FolderOpen size={15}/>导入<ChevronDown size={13}/></button>
            {canImport && <div key={projectId} id="import-options" popover="auto" role="group" aria-label="导入方式">
              <button popoverTarget="import-options" popoverTargetAction="hide" onClick={choose}><FolderOpen size={15}/>选择文件</button>
              <button popoverTarget="import-options" popoverTargetAction="hide" onClick={() => importReference(undefined, true)}><ClipboardPaste size={15}/>粘贴图片</button>
            </div>}
            <button className="button primary" disabled={showDraft || !activeVersion || !view.svg || busy || exporting || layerLocked} onClick={() => openExport()}><Download size={15}/>导出 SVG</button>
          </div>
        </div>
        <div className="canvas-tools">
          <div className="segmented" aria-label="画布视图">{[['result', '成品'], ['reference', '参考图'], ['compare', '对照']].map(([value, label]) =>
            <button key={value} disabled={value !== 'reference' && !hasArtwork} aria-pressed={mode === value} onClick={() => setMode(value)}>{label}</button>)}</div>
          {pinned && <button className="canvas-return" onClick={returnToCanvas}>回到{busy ? '实时' : '当前'}画布</button>}
          <div className="zoom"><IconButton icon={MousePointer2} label="拾取图层" disabled={!canPick} aria-pressed={picking}
            onClick={() => setPicking(value => !value)}/>
            <IconButton icon={Minus} label="缩小" onClick={() => setZoom(limitZoom(zoom - 25))}/><span>{zoom}%</span><IconButton icon={Plus} label="放大" onClick={() => setZoom(limitZoom(zoom + 25))}/><IconButton icon={Maximize} label="重置画布" onClick={() => { setZoom(100); setResetKey(value => value + 1); }}/></div>
        </div>
        <Artboard view={view} zoom={zoom} changeZoom={setZoom} mode={mode} hidden={hidden} selected={selected} solo={solo}
          resetKey={resetKey} choose={choose} drop={drop} canImport={canImport} busy={busy} queuePosition={queuePosition} showTips={activeCount > 0}
          loadingResult={pendingResult && !resultError} resultError={resultError} showDraft={showDraft}
          drawingPreview={pinned ? pinned.preview : draftFrame} draftKey={pinned ? pinned.group + pinned.key : draftKey} historyLabel={pinned?.label || (queuePosition ? '排队中…' : '')} picking={picking && canPick}
          pickLayer={key => {
            setTab('layers');
            setSelected(key);
            setSolo(false);
            setExpanded(previous => {
              const next = new Set(previous);
              const parts = key.split('/');
              while (parts.length > 1) {
                parts.pop();
                next.add(parts.join('/'));
              }
              return next;
            });
            setPicking(false);
          }} sendReferenceToImages={openImagesWithReference}/>
        <footer className="canvas-status"><span>{view.viewBox ? view.viewBox.slice(2).join(' × ') + ' px' : 'SVG 画布'}</span><span>{view.layers?.length ? view.layers.length + ' 个对象图层' : ''}</span></footer>
        <FinishedWorks key={projectFolder} items={items} selected={projectId} open={finishedOpen}
          toggle={() => setFinishedOpen(value => !value)} disabled={importing || layerLocked || managing}
          select={(item, cover) => {
            if (item.id !== projectId) showProject(item);
            if (drawings[item.id]?.phase) return;
            if (item.id !== projectId || cover !== version) showVersion(cover);
            else setMode('result');
          }} openTrash={openTrash}/>
      </main>

      <aside className="inspector">
        {!busy && (!!version || showFirstAttempt) && <div className="panel-tabs">
          <button disabled={busy || !!pinned} onClick={() => setTab('layers')} aria-pressed={tab === 'layers'}><Layers3 size={15}/>图层{view.layers?.length > 0 && <span>{view.layers.length}</span>}</button>
          <button onClick={() => setTab('activity')} aria-pressed={tab === 'activity'}><Sparkles size={14}/>绘制记录</button>{timer}
        </div>}
        {queuePosition ? <section className="queue-detail" aria-label="排队信息">
          <h2><Clock3 size={17}/>排队中…</h2>
          <p role="status">当前第 {queuePosition} 位，共 {queue.length} 个任务等待绘制</p>
          {(task.model || recovery?.model) && <small>绘制模型：{task.model || recovery.model}</small>}
          {task.prompt && <p>{task.prompt}</p>}
        </section> : busy && !planning ? <DrawingLog task={task} reference={project?.reference}/> : !version ? <div className="first-draft-panel"><div className="first-draft">
          {showFirstAttempt && (tab === 'activity'
            ? <DrawingTimeline group={inspectedGroup ?? pendingGroup} checkpoint={recovery} reference={project?.reference}/>
            : <h2>暂无成品图层</h2>)}
          {!project?.reference ? <p className="muted">请先导入参考图</p> :
            !mustContinue && <fieldset className="draft-options" disabled={planning || importing || refreshing || pending}>
              <ProjectCarousel compact types={types} value={target}
                onChange={id => { clearProposal(projectId); setDraftTargets(previous => ({ ...previous, [projectId]: id })); }}/>
              <textarea aria-label="首稿要求" rows={3} placeholder={'可选：' + draftExamples[target]} maxLength={12000} value={prompt} onChange={e => editPrompt(e.target.value)}/>
              {suggestion?.plan && <div role="status">
                <p>{suggestion.plan.reason} {suggestion.plan.ambiguous && '请确认绘制范围或补充要求。'}</p>
                <button className="button primary" onClick={() => send(false, suggestion.plan.target)}>按{types[suggestion.plan.target][0]}绘制</button>
              </div>}
              {suggestion?.error && <small role="alert">识别未完成：{suggestion.error}。可手动选择类型直接绘制。</small>}
              {!suggestion?.plan && <button className="button primary draft-action" onClick={() => send()}>{planning ? <i className="drawing-spinner"/> : <Sparkles size={15}/>}{planning ? '正在识别主体与遮挡…' : recovery && target !== 'auto' ? '重新绘制' : startLabel}</button>}
            </fieldset>}
        </div></div> : <>
        {layerDraft && <div className="layer-edit-bar">
          <span>图层更改未保存</span>
          <IconButton icon={Undo2} label="撤销图层编辑" disabled={editingLayers} onClick={() => undoLayerEdit()}/>
          <IconButton icon={X} label="放弃图层更改" disabled={editingLayers} onClick={() => undoLayerEdit(true)}/>
          <button className="button" disabled={!canEditLayers} onClick={saveLayerEdits}><Save size={14}/>保存</button>
        </div>}
        {tab === 'layers' ? <div className="layer-list">
          {!(view.layers?.length) && <div className="panel-empty">暂无图层</div>}
          {view.layers?.length > 0 && <LayerRows layers={view.layers} selected={selected} hidden={new Set(hidden)}
            solo={solo} expanded={expanded} editable={canEditLayers}
            protectedId={project.type === 'expression' && view.layers[0]?.id === 'skin-base' ? 'skin-base' : null}
            onEdit={editLayer} toggleExpanded={key => setExpanded(previous => {
              const next = new Set(previous);
              if (!next.delete(key)) next.add(key);
              return next;
            })}
            toggleHidden={key => {
              setSolo(false);
              setHidden(previous => previous.includes(key) ? previous.filter(item => item !== key) : [...previous, key]);
              if (mode === 'reference') setMode('result');
            }}
            select={key => { setSelected(selected === key ? '' : key); setSolo(false); if (mode === 'reference') setMode('result'); }}/>}
        </div> : <div className="run-log">
          <DrawingTimeline group={inspectedGroup} checkpoint={inspectedGroup && inspectedGroup === pendingGroup ? recovery : null} reference={inspectedGroup?.version?.reference ?? project?.reference}/>
          {!inspectedGroup && <p className="muted">暂无绘制记录</p>}
          {!busy && inspectedGroup?.version?.id === activeVersion?.id && activeVersion?.review && <section className="artwork-review" aria-label="视觉复核">
            <p><b>{activeVersion.review.status === 'pass' ? 'Codex 已复核' : '待精修'}</b><br/>{activeVersion.review.notes}</p>
            {activeVersion.review.checks && <p>最终稿检查：{activeVersion.review.checks.done.join('、') || '仅全图'}
              {!!activeVersion.review.checks.missing.length && <><br/>缺少：{activeVersion.review.checks.missing.join('、')}</>}</p>}
            {savedView.comparisonVersion === activeVersion.id && <img src={savedView.comparison} alt="最终稿与参考图对照"/>}
          </section>}
        </div>}
        {!pinned && <div className="composer">
          <div className="compose-title"><Sparkles size={15}/><b>{previewOnly ? '历史版本预览' : historical ? '基于 v' + activeVersion.number + ' 修改' : '绘制指令'}</b>
          </div>
          {focused && <div className="layer-focus"><span>修改范围 · {focused.label}</span>
            <IconButton icon={Focus} label={solo ? '退出独显' : '独显图层'} aria-pressed={solo} onClick={() => setSolo(!solo)}/>
            <IconButton icon={Download} label="导出图层" disabled={!activeVersion || busy || exporting || layerLocked} onClick={() => openExport(focused.id)}/>
            <IconButton icon={X} label="清除选中" onClick={() => { setSelected(''); setSolo(false); }}/>
          </div>}
          {previewOnly && !busy ? <button className="button primary branch-action" disabled={mustContinue} onClick={() => setBranchBase(version)}><GitBranch size={16}/>从 v{activeVersion.number} 继续</button> :
          <div className="input-box"><textarea value={prompt} maxLength={12000} disabled={!project || busy || mustContinue} aria-label="绘制指令"
            placeholder={project?.type === 'character' ? '例如：补齐右臂抬起时露出的腋下衣料'
              : project?.type === 'prop' ? '例如：把屏幕边框画窄一点' : '例如：让嘴角抬高一点'}
            onChange={event => editPrompt(event.target.value)}
            onKeyDown={event => { if (event.ctrlKey && event.key === 'Enter' && validInput) { event.preventDefault(); send(); } }}/>
            <div className="input-footer"><span>{focused ? '局部修改' : '整图修改'}</span>
              <button className="send" onClick={() => send()} disabled={!validInput || pending || refreshing} title="发送修改" aria-label="发送修改"><ArrowUp size={19}/></button>
            </div>
          </div>}
        </div>}
        </>}
        <ConnectionFooter task={task} recovery={recovery} hasProject={!!project} hasVersion={!!version}
          canStop={canStop} stop={stop} resume={() => send(true)} resumeHint={resumeHint}
          resumeDisabled={pending || layerLocked || importing || managing}
          check={() => attempt(() => api.continue({ id: projectId }))}/>
      </aside>
    </div>

    <ImageStudio visible={page === 'images'} blocked={!!modal} models={models} openSettings={openSettings}
      handoff={imageHandoff} sendToDrawing={sendImageToDrawing}
      codex={{ id: connectionId, defaultModel: profile?.model ?? status.configuredModel ?? models.find(item => item.default)?.id,
        available: status.state === 'ready' && models.length > 0,
        setupLabel: status.state === 'ready' ? '设置模型' : '去配置',
        setupPage: status.state === 'ready' ? 'models' : 'connection'}}/>
    {modal && <div className="modal-backdrop" onMouseDown={event => { if (!pending && !managing && !exporting && event.target === event.currentTarget) closeModal(); }}>
      {modal === 'community' ? <CommunityDialog close={() => setModal('')}/>
        : modal === 'tasks' ? <TaskCenter items={items} drawings={drawings} queue={queue} close={closeModal} attempt={attempt}
          locked={importing || managing || layerLocked} open={item => { closeModal(); setPage('drawing'); showProject(item); }}/>
        : modal === 'storage' ? <DraftStorage project={project} close={closeModal} managing={managing} setManaging={setManaging}
          cleaned={({ history, freed }) => {
            setHistories(previous => ({ ...previous, [projectId]: history }));
            if (pinned) returnToCanvas();
            closeModal();
            notify(freed ? `已释放 ${freed}` : '没有可清理的草稿');
          }}/>
        : modal === 'updates' ? <UpdateDialog close={() => setModal('')} status={updateStatus}
          check={() => api['update-check']().then(setUpdateStatus)} download={() => api['update-download']()}
          install={() => api['update-install']({ unsavedChanges: layerLocked })}
          canInstall={!activeCount && !pending && !layerLocked && !managing && !importing && !exporting && !savingOriginal}/>
        : modal === 'trash' ? <TrashDialog entries={trashEntries} loading={trashLoading} error={trashError} managing={managing}
          close={() => setModal('')} retry={openTrash} restore={item => trashAction(item, true)} remove={item => trashAction(item, false)}/>
        : modal === 'export' ? <ExportDialog project={project?.name}
          version={activeVersion && 'v' + activeVersion.number}
          layer={view.layers?.find(layer => layer.id === exportLayer)?.label ?? exportLayer}
          details={view.exportDetails} busy={exporting || savingOriginal} error={exportError} close={() => setModal('')} save={exportVersion}
          repair={exportRepair && !mustContinue ? repairExport : null} onOptionsChange={() => { setExportError(''); setExportRepair(null); }}
          saveOriginal={() => saveOriginal(version)}/>
        : <section className={'modal ' + (modal === 'settings' ? 'settings-modal' : 'new-project-modal')} role="dialog" aria-modal="true" aria-labelledby="modal-title">
        <div className="modal-title"><h2 id="modal-title">{modal === 'new' ? '新建项目' : settingsTab === 'relay' ? '配置 Codex 中转站' : '连接设置'}</h2>
          <IconButton icon={X} label="关闭" disabled={pending || managing} onClick={() => settingsTab === 'relay' && modal === 'settings' ? setSettingsTab('connection') : closeModal()}/></div>
        {modal === 'new' ? <form onSubmit={event => { event.preventDefault(); attempt(async () => {
          const created = await api.create({ name, type });
          saveProject(created); showProject(created); setModal('');
        }); }}>
          <ProjectCarousel types={types} value={type} description={descriptions[type]} onChange={id => {
            setType(id);
            localStorage.setItem('inkframe.projectType', id);
          }}/>
          <label className="field">项目名称<input autoFocus required maxLength={60} value={name} onChange={event => setName(event.target.value)} placeholder="输入名称"/></label>
          <div className="modal-actions"><button className="button primary" disabled={!name.trim()}>创建项目</button></div>
        </form> : <Settings status={status} models={models} modelError={modelError} visible={visible}
          toggleModel={id => updatePreference({ toolbar: visible.includes(id) ? visible.filter(value => value !== id) : [...visible, id] })}
          resetModels={() => updatePreference({ toolbar: undefined, selected: undefined })}
          tab={settingsTab} setTab={setSettingsTab} pending={pending} busy={activeCount > 0} refreshing={refreshing}
          download={download} installError={installError} installCodex={installCodex} statusError={statusError}
          setup={setup} connect={connectProvider} verify={() => api.verify(profile?.model || model || status.configuredModel)} refresh={refresh}
          projectFolder={projectFolder} changeProjectFolder={changeProjectFolder} managing={managing} layerLocked={layerLocked}
          imageSettings={<ImageConnectionSettings openCodex={() => setSettingsTab('connection')}/>}/>}
      </section>}
    </div>}
    {notice && <div className={'toast ' + (notice.error ? 'error' : '')} role="status">{notice.error ? <CircleHelp size={17}/> : <Check size={17}/>}<span>{notice.message}</span><IconButton icon={X} label="关闭通知" onClick={() => setNotice(null)}/></div>}
  </div>;
}

createRoot(document.getElementById('root')).render(<App/>);
