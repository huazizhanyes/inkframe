import React, { useEffect, useMemo, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { ArrowUp, Box, Check, CircleAlert, CircleHelp, ClipboardPaste, Clock3, Download, Film, Focus, FolderOpen, GitBranch, Github, History, ImagePlus, Layers3, Maximize, Minus, Moon, Mountain, PersonStanding, Plus, QrCode, Save, Scan, Settings2, Smile, Sparkles, Sun, Trash2, Undo2, Upload, X } from 'lucide-react';
import { VersionHistory, DrawingTimeline, ConnectionFooter, versionGroups } from './drawing-history.jsx';
import { ProjectCard } from './project-card.jsx';
import { Settings, defaultModels } from './settings.jsx';
import { ModelMenu } from './model-menu.jsx';
import { MotionEditor } from './motion.jsx';
import { CommunityDialog } from './community.jsx';
import { LayerRows } from './layer-panel.jsx';
import { FinishedWorks, TrashDialog } from './finished-works.jsx';
import { ExportDialog } from './export-dialog.jsx';
import { LayerPicker } from './layer-picker.jsx';
import { defaultEffort, modelEfforts } from '../desktop/reasoning.cjs';
import './style.css';

const api = window.workbench;
const types = {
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

function UpdateDialog({ close, status, check, download, install, canInstall }) {
  const [actionError, setActionError] = useState('');
  const invoke = async action => {
    setActionError('');
    try { await action(); }
    catch (error) { setActionError(readableError(error)); }
  };
  const progress = Math.round(status.progress?.percent ?? 0);

  return <section className="modal" role="dialog" aria-modal="true" aria-labelledby="update-title"
    onKeyDown={event => { if (event.key === 'Escape') close(); }}>
    <div className="modal-title"><h2 id="update-title">软件更新</h2><IconButton icon={X} label="关闭" autoFocus onClick={close}/></div>
    <div aria-live="polite" className="update-status">
      {status.current && <p className="muted">当前版本 {status.current}</p>}
      {status.state === 'idle' && <p className="muted">尚未检查更新。</p>}
      {status.state === 'checking' && <p className="muted">正在检查更新…</p>}
      {['available', 'manual'].includes(status.state) && <p>发现新版本 {status.version}</p>}
      {status.state === 'unreleased' && <p>暂无正式发布版本。</p>}
      {status.state === 'current' && <p>当前版本已是最新。</p>}
      {status.state === 'downloading' && <>
        <p>正在下载新版本 {status.version}</p>
        <div className="update-progress"><progress max="100" value={progress}/><span>{progress}%</span></div>
      </>}
      {status.state === 'downloaded' && <p>版本 {status.version} 已下载。可立即重启，或在下次退出软件时安装。</p>}
      {status.state === 'installing' && <p>正在启动安装程序…</p>}
      {status.state === 'unsupported' && <p className="muted">应用内更新目前仅支持 Windows 正式安装版。</p>}
      {status.state === 'not-configured' && <p className="muted">当前安装包尚未配置应用内更新服务。</p>}
      {status.error && <p className="error-text" role="alert">{status.error}</p>}
      {actionError && <p className="error-text" role="alert">{actionError}</p>}
      {status.state === 'downloaded' && !canInstall && <p className="muted">请先结束绘制、文件操作并保存图层修改。</p>}
    </div>
    <div className="update-actions">
      {api.platform === 'darwin' && <button className="button" type="button"
        onClick={() => invoke(() => api['update-open-github']())}>GitHub 下载</button>}
      {status.state === 'available' && <button className="button primary" type="button" onClick={() => invoke(download)}>
        <Download size={15}/>下载更新
      </button>}
      {status.state === 'downloaded' && <>
        <button className="button primary" type="button" disabled={!canInstall} onClick={() => invoke(install)}>立即重启并更新</button>
        <button className="button" type="button" onClick={close}>稍后</button>
      </>}
      {['idle', 'current', 'error', 'unsupported', 'not-configured'].includes(status.state) &&
        <button className="button" type="button" disabled={status.state === 'unsupported' || status.state === 'not-configured'}
          onClick={() => invoke(check)}>重新检查</button>}
      <button className="button" type="button" onClick={() => invoke(() => api['update-open-feishu']())}>
        <Download size={15}/>飞书下载页
      </button>
    </div>
  </section>;
}

function Artboard({ view, mode, zoom, changeZoom, hidden, selected, solo, resetKey, choose, drop, canImport, busy, loadingResult, resultError, showDraft, drawingPreview, draftKey, historyLabel, picking, pickLayer }) {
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
      {(mode === 'compare' || pane === 'artwork' && showDraft && src) && <span className="canvas-label">
        {pane === 'artwork' && historyLabel ? historyLabel : pane === 'artwork' && showDraft && src && busy ? '绘制中 · 草稿' : pane === 'artwork' && showDraft ? '中断草稿' : label}
      </span>}
      {src && label !== '参考图' && src === failedPreview
        ? <div className="canvas-empty" role="alert"><CircleAlert size={24}/><strong>{label}预览加载失败</strong></div>
        : src ? <div className="paper" style={{ transform: 'translate(' + offset[0] + 'px,' + offset[1] + 'px) scale(' + zoom / 100 + ')' }}>
        <img src={src} alt={label} draggable={false} onError={label !== '参考图' ? () => setFailedPreview(src) : undefined}/>
        {picking && pane === 'artwork' && !showDraft && <LayerPicker view={view} hidden={hidden}
          solo={solo ? selected : ''} select={pickLayer}/>}
      </div> : pane === 'artwork' && resultError ? <div className="canvas-empty" role="alert"><CircleAlert size={24}/><strong>成品加载失败</strong></div>
        : pane === 'artwork' && (busy || loadingResult) ? <div className="canvas-loading" role="status">
        <span className="drawing-spinner" aria-hidden="true"/><strong>{busy ? '正在绘制' : '正在载入成品'}</strong>
      </div> : <div className="canvas-empty"><ImagePlus size={27}/><strong>{label === '参考图' ? '拖入参考图' : '还没有绘制版本'}</strong>
        {label === '参考图' && <button className="button" disabled={!canImport} onClick={choose}>导入参考图</button>}</div>}
    </div>)}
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
  const pendingResult = !!version && task?.completedVersion === version && loadedVersion !== version;
  const resultError = !busy && !!version && failedVersion === version;
  const savedDraft = recoveredDraft?.id === projectId ? recoveredDraft.artwork : null;
  const draftFrame = task?.preview ?? savedDraft?.preview;
  const draftKey = task?.runId ?? projectId;
  const showDraft = !!pinned || busy || !!draftFrame && (pendingResult || !task?.completedVersion && draftVisible);
  const hasArtwork = !!version || busy || !!draftFrame || !!pinned;
  const activeCount = Object.values(drawings).filter(item => item.phase).length;
  const atCapacity = activeCount >= 5;
  const recovery = task?.retry ?? project?.drawingRetry;
  const mustContinue = recovery?.uncertain || recovery?.reason === 'quota' || recovery?.requiresContinuation;
  const selectedProject = useRef('');
  const [theme, setTheme] = useState(() => localStorage.getItem('inkframe.theme') === 'dark' ? 'dark' : 'light');
  const [modal, setModal] = useState('');
  const [updateStatus, setUpdateStatus] = useState({ state: 'idle' });
  const promptedVersion = useRef('');
  const updateAvailable = !!updateStatus.version;
  const [motionOpen, setMotionOpen] = useState(false);
  const [motionProject, setMotionProject] = useState('');
  const [settingsTab, setSettingsTab] = useState('connection');
  const [type, setType] = useState('expression');
  const [name, setName] = useState('');
  const [actionProject, setActionProject] = useState(null);
  const [renaming, setRenaming] = useState(null);
  const [notice, setNotice] = useState(null);
  const [pending, setPending] = useState(false);
  const [download, setDownload] = useState('');
  const [installError, setInstallError] = useState('');
  const [importing, setImporting] = useState(false);
  const [finalizing, setFinalizing] = useState(false);
  const [refreshing, setRefreshing] = useState(true);
  const refreshId = useRef(0);
  const activeVersion = project?.versions.find(item => item.id === version);
  const historical = !!activeVersion && project.versions[0].id !== version;
  const previewOnly = historical && branchBase !== version;
  const isFinal = !!version && project?.finalVersion === version;
  const groups = versionGroups(project?.versions ?? [], histories[projectId] ?? [], busy ? task.history : null, recovery, savedDraft);
  const pendingGroup = groups.find(group => group.id === (task?.history?.id ?? recovery?.historyId)) ??
    groups.find(group => group.id === 'recovery');
  const inspectedGroup = groups.find(group => group.id === pinned?.group) ??
    (recovery && draftVisible ? pendingGroup : groups.find(group => group.version?.id === version));
  const focused = view.layers?.find(layer => layer.id === selected);
  const layerLocked = !!layerDraft || editingLayers;
  const canStop = busy && drawingPhase !== 'validating';
  const canEditLayers = !pinned && !!activeVersion && !historical && !!savedView.svg && !busy && !mustContinue && !editingLayers && !importing && !managing && !finalizing && !exporting;
  const notify = (message, error = false) => setNotice({ message, error });
  const connectionId = status.provider?.id ?? 'local';
  const preference = preferences[connectionId];
  const profile = status.provider?.profiles?.[status.provider.kind];
  const visible = preference?.visible ?? (profile && !defaultModels.includes(profile.model) ? [...defaultModels, profile.model] : defaultModels);
  const toolbarModels = visible.map(id => models.find(item => item.id === id && item.image)).filter(Boolean);
  const selectedModel = toolbarModels.find(item => item.id === preference?.selected) ?? toolbarModels[0];
  const model = selectedModel?.id ?? '';
  const efforts = modelEfforts(selectedModel);
  const savedEffort = preference?.efforts?.[model];
  const effort = model && (efforts.includes(savedEffort)
    ? savedEffort : efforts.includes(defaultEffort) ? defaultEffort : '');
  const canPick = !!view.svg && mode !== 'reference' && !showDraft && !busy && !pendingResult;
  const canImport = !pinned && !!project && !busy && !mustContinue && !importing && !finalizing && !historical && !layerLocked && !managing;
  const openSettings = (page = 'connection') => { setSettingsTab(page); setModal('settings'); };

  function updatePreference(patch) {
    setPreferences(previous => ({ ...previous, [connectionId]: { ...previous[connectionId], ...patch } }));
  }

  function showProject(next) {
    selectedProject.current = next?.id ?? '';
    setProjectId(selectedProject.current);
    showVersion(next?.versions[0]?.id ?? '');
    setDraftVisible(true);
    if (drawings[next?.id]?.phase || next?.drawingRetry) {
      setMode('result');
      if (next.versions.length) setTab('activity');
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
    setPrompt('');
    setTab('layers');
  }
  function saveProject(next) {
    setItems(previous => [...previous.filter(item => item.id !== next.id), next]
      .sort((a, b) => b.created.localeCompare(a.created) || a.id.localeCompare(b.id)));
  }
  async function refresh() {
    const id = ++refreshId.current;
    setRefreshing(true);
    let next;
    try {
      next = await api.status();
      const available = next.authenticated ? await api.models() : [];
      if (id !== refreshId.current) return;
      setStatus(next);
      setModels(available);
      setStatusError('');
      setModelError('');
    } catch (error) {
      if (id !== refreshId.current) return;
      setStatus(next ?? {});
      setModels([]);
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
    if (updateStatus.state !== 'available' || promptedVersion.current === updateStatus.version || motionOpen) return;
    if (modal && modal !== 'updates') return;
    promptedVersion.current = updateStatus.version;
    setModal('updates');
  }, [updateStatus, modal, motionOpen]);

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
      if (event.kind === 'drawing-phase') {
        taskEvents.add(event.id);
        setDrawings(previous => ({ ...previous, [event.id]: event }));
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
        setDrawings(previous => ({ ...previous, [event.id]: { runId: event.runId, elapsedMs: event.elapsedMs, retries: event.retries,
          retry: event.retry, completedVersion, preview: previous[event.id]?.preview,
          previewSource: previous[event.id]?.previewSource,
          error: complete || stopped || event.retry?.reason === 'quota' ? '' : event.message || '绘制失败' } }));
        if (completedVersion && !sounded.has(completedVersion)) {
          sounded.add(completedVersion);
          playDrawingChime();
        }
        if (selectedProject.current === event.id) {
          if (completedVersion) {
            setDraftVisible(false);
            setVersion(completedVersion);
            setBranchBase('');
            setPrompt('');
            setTab('activity');
          }
          if (!complete) {
            setDraftVisible(true);
            setTab('activity');
          }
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
    if (!canPick || modal || motionOpen) setPicking(false);
  }, [canPick, modal, motionOpen]);
  useEffect(() => {
    if (!picking) return;
    function exit(event) {
      if (event.key === 'Escape') setPicking(false);
    }
    window.addEventListener('keydown', exit);
    return () => window.removeEventListener('keydown', exit);
  }, [picking]);
  useEffect(() => {
    if (!projectId || project?.type !== 'expression' || motionOpen) return;
    let active = true;
    api['motion-list']({ id: projectId }).then(list => {
      if (active) setMotionProject(list.length ? projectId : '');
    }).catch(error => { if (active) notify(readableError(error), true); });
    return () => { active = false; };
  }, [projectId, project?.type, motionOpen]);
  React.useLayoutEffect(() => {
    document.documentElement.dataset.platform = api.platform;
    document.documentElement.dataset.theme = theme;
    localStorage.setItem('inkframe.theme', theme);
    api.theme(theme).catch(() => {});
  }, [theme]);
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
      } else if (!await api['trash-delete'](request)) return;
      setTrashEntries(previous => previous.filter(entry => entry.key !== item.key));
      notify(restore ? '已还原「' + item.name + '」' : '已永久删除「' + item.name + '」');
    } catch (error) { setTrashError({ key: item.key, message: readableError(error) }); }
    finally { setManaging(false); }
  }
  async function renameProject(event) {
    event.preventDefault();
    if (!renaming || managing || drawings[renaming.id]?.phase || importing || finalizing || layerLocked) return;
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
    if (!canImport || modal || motionOpen) return;
    setImporting(true);
    await attempt(async () => {
      const next = paste ? await api.pasteReference(project.id, file)
        : file ? await api.dropReference(project.id, file) : await api.reference({ id: project.id });
      if (!next) return;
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
      if (!canImport || modal || motionOpen || target.closest?.('input, textarea, select, [contenteditable]:not([contenteditable=false])')) return;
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
  }, [canImport, modal, motionOpen, project, version]);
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
    setTab('activity');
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
    if (!exportRepair || busy || exporting || atCapacity || mustContinue) return;
    if (!status.authenticated || !model || !effort) {
      setExportError('请先配置 Codex 并选择模型和推理程度。');
      return;
    }
    setExporting(true);
    try {
      await api['repair-export']({ id: project.id, version, model, effort, ...exportRepair });
      setModal('');
      setTab('activity');
      setMode('result');
    } catch (error) { setExportError(readableError(error)); }
    finally { setExporting(false); }
  }
  async function send(continuing = false) {
    if (!project || busy || atCapacity || importing || pending || finalizing || layerLocked || managing) return;
    if (!continuing) {
      if (previewOnly || mustContinue || version && !prompt.trim()) return;
      if (!status.authenticated || !model) { openSettings(status.authenticated ? 'models' : 'connection'); return; }
      if (!effort) { notify('请为当前模型选择推理程度，或切换模型。', true); return; }
    }
    pin(null);
    setTab('activity');
    setDraftVisible(true);
    setMode(previous => previous === 'compare' ? previous : 'result');
    try {
      if (continuing) await api.continue({ id: project.id });
      else await api.run({ id: project.id, version, model, effort, layer: focused?.id, prompt, branch: historical });
    }
    catch (error) {
      notify(readableError(error), true);
    }
  }
  async function finalize() {
    if (!version || busy || importing || finalizing || layerLocked) return;
    setFinalizing(true);
    try {
      await attempt(async () => {
        saveProject(await api.finalize({ id: project.id, version }));
        notify(isFinal ? '已取消定稿标记' : 'v' + activeVersion.number + ' 已设为定稿');
      });
    } finally { setFinalizing(false); }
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
      await api.provider(draft);
      await refresh();
      notify(draft.kind === 'local' ? '已切回本机 Codex' : 'Codex 中转配置已启用');
    } catch (error) { return { error: readableError(error) }; }
    finally { setPending(false); }
  }
  const ProjectIcon = project ? types[project.type][1] : Smile;
  const validInput = !!project && !busy && !mustContinue && !atCapacity && !previewOnly && !layerLocked && (version ? !!prompt.trim() : !!project.reference);
  const startLabel = refreshing || pending ? '正在检测 Codex' : !status.authenticated ? '设置 Codex' : !model ? '选择绘制模型' : '开始绘制';
  const timer = <DrawingTime elapsedMs={inspectedGroup?.version?.elapsedMs ?? recovery?.elapsedMs ?? elapsedMs}/>;
  const stop = () => attempt(() => api.stop({ id: projectId }));
  const resumeHint = recovery && !draftFrame && !recovery.candidate && !recovery.visible && !recovery.uncertain && !recovery.work && !version
    ? '尚无可用草稿，继续后将从参考图绘制。' : '';
  return <div className="app">
    <header className="titlebar" inert={motionOpen || !!modal}>
      <div className="brand"><img className="brand-mark" src="icon.png" alt="" draggable={false}/><b>闪帧Ai画师</b></div>
      <div className="title-actions">
        <button className="connection" onClick={() => openSettings()}><i className={status.state === 'ready' ? 'online' : ''}/>
          {status.state === 'ready' ? 'Codex 可用' : refreshing ? '检测 Codex…' : status.state === 'detected' ? 'Codex 待验证' : '设置 Codex'}
        </button>
        <ModelMenu key={connectionId} models={toolbarModels} selected={selectedModel} effort={effort}
          savedEfforts={preference?.efforts} loading={refreshing} disabled={busy || pending}
          choose={(id, value) => updatePreference({ selected: id, efforts: { ...preference?.efforts, [id]: value } })}
          manage={() => openSettings('models')}/>
        <IconButton icon={theme === 'dark' ? Sun : Moon} label={theme === 'dark' ? '切换到日间模式' : '切换到夜间模式'}
          onClick={() => setTheme(theme === 'dark' ? 'light' : 'dark')}/>
        <IconButton icon={Settings2} label="Codex 设置" onClick={() => openSettings()}/>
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

    <div className="workspace" inert={motionOpen || !!modal}>
      <aside className="sidebar">
        <div className="section-title project-library-title"><span>项目 <small>{items.length}</small></span>
          {activeCount > 0 && <small className="project-drawing-count">绘制 {activeCount}/5</small>}
          <IconButton icon={Plus} label="新建项目" disabled={importing || managing || layerLocked || finalizing} onClick={() => { setName(''); setModal('new'); }}/></div>
        <div className="project-list">{items.map(item => {
          const phase = drawings[item.id]?.phase;
          const disabled = importing || managing || layerLocked || finalizing || motionOpen;
          if (renaming?.id === item.id) return <form key={item.id} className="project-rename" onSubmit={renameProject}>
            <input aria-label="项目名称" autoFocus maxLength={60} value={renaming.name} disabled={managing}
              onFocus={event => event.target.select()} onChange={event => setRenaming({ id: item.id, name: event.target.value })}
              onKeyDown={event => { if (event.key === 'Escape' && !managing) setRenaming(null); }}/>
            <IconButton icon={Check} label="保存名称" type="submit" disabled={disabled || !!phase || !renaming.name.trim()}/>
            <IconButton icon={X} label="取消改名" type="button" disabled={managing} onClick={() => setRenaming(null)}/>
          </form>;
          return <ProjectCard key={item.id} item={item} phase={phase} selected={item.id === projectId}
            category={types[item.type][0] + (item.demo ? ' · 示例' : '')} fallback={types[item.type][2]} disabled={disabled}
            actionsOpen={actionProject === item.id && !disabled && !phase} toggleActions={open => setActionProject(open ? item.id : null)}
            select={() => { setActionProject(null); setRenaming(null); if (item.id !== projectId) showProject(item); }}
            rename={() => { setActionProject(null); setRenaming({ id: item.id, name: item.name }); }}
            remove={() => { setActionProject(null); removeProject(item); }}/>;
        })}</div>
        <div className="section-title history-title"><span><History size={15}/>版本记录</span></div>
        <VersionHistory key={projectId} groups={groups} activeId={busy && task.history?.id} finalId={project?.finalVersion}
          pausedId={!!recovery && (recovery.historyId ?? 'recovery')}
          selected={pinned ? pinned.group + '/' + pinned.key : !showDraft && activeVersion ? (activeVersion.historyId ?? version) + '/' + version : ''}
          locked={finalizing || layerLocked} saving={savingOriginal} select={selectStep}
          download={(group, step) => step.version ? saveOriginal(step.version) : step.legacy ? saveOriginal(undefined, savedDraft.svg)
            : saveOriginal(undefined, undefined, { group: group.id, hash: step.hash })}/>
        <button className="sample-link" disabled={activeCount > 0 || importing || managing || layerLocked || finalizing} onClick={() => attempt(async () => { const demo = await api.demo(); saveProject(demo); showProject(demo); })}><CircleHelp size={15}/>打开示例</button>
      </aside>

      <main className="main-area">
        <div className="project-bar">
          <div className="project-heading"><ProjectIcon size={19}/><h1>{project?.name || '工作台'}</h1>{pinned ? <span className="version-tag">{pinned.label}</span> : activeVersion && <span className="version-tag">v{activeVersion.number}{isFinal && ' · 定稿'}</span>}</div>
          <div className="project-actions"><button className="button" onClick={choose} disabled={!canImport}><FolderOpen size={15}/>导入</button>
            <IconButton icon={ClipboardPaste} label="粘贴图片" disabled={!canImport} onClick={() => importReference(undefined, true)}/>
            {activeVersion && <button className={'button finalize-button' + (isFinal ? ' finalized' : '')}
              aria-pressed={isFinal} title={isFinal ? '取消定稿标记' : undefined} disabled={!!pinned || busy || importing || finalizing || !view.svg || layerLocked}
              onClick={finalize}><Check size={16}/>{isFinal ? '已定稿' : '设为定稿'}</button>}
            {project?.type === 'expression' && (isFinal || motionProject === projectId) && <button className="button motion-entry" disabled={!!pinned || busy || mustContinue || importing || finalizing || !view.svg || layerLocked} onClick={() => setMotionOpen(true)}><Film size={15}/>{isFinal ? '制作动态表情' : '动态表情'}</button>}
            <button className="button primary" disabled={showDraft || !activeVersion || !view.svg || busy || exporting || layerLocked} onClick={() => openExport()}><Download size={15}/>导出 SVG</button>
          </div>
        </div>
        <div className="canvas-tools">
          <div className="segmented" aria-label="画布视图">{[['result', '成品'], ['reference', '参考图'], ['compare', '对照']].map(([value, label]) =>
            <button key={value} disabled={value !== 'reference' && !hasArtwork} aria-pressed={mode === value} onClick={() => setMode(value)}>{label}</button>)}</div>
          {pinned && <button className="canvas-return" onClick={returnToCanvas}>回到{busy ? '实时' : '当前'}画布</button>}
          <div className="zoom"><IconButton icon={Scan} label="拾取图层" disabled={!canPick} aria-pressed={picking}
            onClick={() => setPicking(value => !value)}/>
            <IconButton icon={Minus} label="缩小" onClick={() => setZoom(limitZoom(zoom - 25))}/><span>{zoom}%</span><IconButton icon={Plus} label="放大" onClick={() => setZoom(limitZoom(zoom + 25))}/><IconButton icon={Maximize} label="重置画布" onClick={() => { setZoom(100); setResetKey(value => value + 1); }}/></div>
        </div>
        <Artboard view={view} zoom={zoom} changeZoom={setZoom} mode={mode} hidden={hidden} selected={selected} solo={solo}
          resetKey={resetKey} choose={choose} drop={drop} canImport={canImport} busy={busy}
          loadingResult={pendingResult && !resultError} resultError={resultError} showDraft={showDraft}
          drawingPreview={pinned ? pinned.preview : draftFrame} draftKey={pinned ? pinned.group + pinned.key : draftKey} historyLabel={pinned?.label} picking={picking && canPick}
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
          }}/>
        <footer className="canvas-status"><span>{view.viewBox ? view.viewBox.slice(2).join(' × ') + ' px' : 'SVG 画布'}</span><span>{view.layers?.length ? view.layers.length + ' 个对象图层' : ''}</span></footer>
        <FinishedWorks key={projectFolder} items={items} selected={projectId} open={finishedOpen}
          toggle={() => setFinishedOpen(value => !value)} disabled={importing || finalizing || layerLocked || managing}
          select={(item, cover) => {
            if (item.id !== projectId) showProject(item);
            if (drawings[item.id]?.phase) return;
            if (item.id !== projectId || cover !== version) showVersion(cover);
            else setMode('result');
          }} openTrash={openTrash}/>
      </main>

      <aside className="inspector">
        {busy ? <DrawingLog task={task} reference={project?.reference}/> : !version ? <div className="first-draft-panel"><div className="first-draft">
          <div className="draft-icon"><Sparkles size={22}/></div>
          <div className="draft-heading"><h2>{pendingGroup || pinned ? '绘制记录' : draftFrame ? '绘制草稿' : '绘制首稿'}</h2>{timer}</div>
          {(pendingGroup || pinned) && <DrawingTimeline group={inspectedGroup ?? pendingGroup} checkpoint={recovery} reference={project?.reference}/>}
          {project?.reference ? <>
            <p className="draft-reference" title={project.reference.name}><Check size={14}/>{project.reference.name}</p>
            {project.type === 'expression' && <p className="muted">绘制眉、眼、鼻、嘴，并添加可隐藏的满幅肤色底。</p>}
            {!mustContinue && <button className="button primary draft-action" disabled={atCapacity || refreshing || pending || importing} onClick={() => send()}><Sparkles size={15}/>{recovery ? '重新绘制' : startLabel}</button>}
          </> : <p className="muted">请先导入参考图</p>}
        </div></div> : <>
        <div className="panel-tabs">
          <button disabled={busy || !!pinned} onClick={() => setTab('layers')} aria-pressed={tab === 'layers'}><Layers3 size={15}/>图层{view.layers?.length > 0 && <span>{view.layers.length}</span>}</button>
          <button onClick={() => setTab('activity')} aria-pressed={tab === 'activity'}><Sparkles size={14}/>绘制记录</button>{timer}
        </div>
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
            {savedView.comparisonVersion === activeVersion.id && <img src={savedView.comparison} alt="最终稿与参考图对照"/>}
          </section>}
        </div>}
        {!pinned && <div className="composer">
          <div className="compose-title"><Sparkles size={15}/><b>{previewOnly ? '历史版本预览' : historical || isFinal ? '基于 v' + activeVersion.number + ' 修改' : '绘制指令'}</b>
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
            onChange={event => setPrompt(event.target.value)}
            onKeyDown={event => { if (event.ctrlKey && event.key === 'Enter' && validInput) { event.preventDefault(); send(); } }}/>
            <div className="input-footer"><span>{focused ? '局部修改' : '整图修改'}</span>
              <button className="send" onClick={() => send()} disabled={!validInput || pending || refreshing || finalizing} title="发送修改" aria-label="发送修改"><ArrowUp size={19}/></button>
            </div>
          </div>}
        </div>}
        </>}
        <ConnectionFooter task={task} recovery={recovery} hasProject={!!project} hasVersion={!!version}
          canStop={canStop} stop={stop} resume={() => send(true)} resumeHint={resumeHint}
          resumeDisabled={atCapacity || pending || layerLocked || importing || finalizing || managing}
          check={() => attempt(() => api.continue({ id: projectId }))}/>
      </aside>
    </div>

    {modal && <div className="modal-backdrop" onMouseDown={event => { if (!pending && !managing && !exporting && event.target === event.currentTarget) setModal(''); }}>
      {modal === 'community' ? <CommunityDialog close={() => setModal('')}/>
        : modal === 'updates' ? <UpdateDialog close={() => setModal('')} status={updateStatus}
          check={() => api['update-check']().then(setUpdateStatus)} download={() => api['update-download']()}
          install={() => api['update-install']({ unsavedChanges: layerLocked })}
          canInstall={!activeCount && !pending && !layerLocked && !managing && !finalizing && !importing && !exporting && !savingOriginal}/>
        : modal === 'trash' ? <TrashDialog entries={trashEntries} loading={trashLoading} error={trashError} managing={managing}
          close={() => setModal('')} retry={openTrash} restore={item => trashAction(item, true)} remove={item => trashAction(item, false)}/>
        : modal === 'export' ? <ExportDialog project={project?.name}
          version={activeVersion && 'v' + activeVersion.number + (isFinal ? ' 定稿' : '')}
          layer={view.layers?.find(layer => layer.id === exportLayer)?.label ?? exportLayer}
          details={view.exportDetails} busy={exporting || savingOriginal} error={exportError} close={() => setModal('')} save={exportVersion}
          repair={exportRepair && !mustContinue ? repairExport : null} onOptionsChange={() => { setExportError(''); setExportRepair(null); }}
          saveOriginal={() => saveOriginal(version)}/>
        : <section className={'modal ' + (modal === 'settings' ? 'settings-modal' : '')} role="dialog" aria-modal="true" aria-labelledby="modal-title">
        <div className="modal-title"><h2 id="modal-title">{modal === 'new' ? '新建项目' : settingsTab === 'relay' ? '配置 Codex 中转站' : 'Codex 设置'}</h2>
          <IconButton icon={X} label="关闭" disabled={pending || managing} onClick={() => settingsTab === 'relay' && modal === 'settings' ? setSettingsTab('connection') : setModal('')}/></div>
        {modal === 'new' ? <form onSubmit={event => { event.preventDefault(); attempt(async () => {
          const next = await api.create({ name, type }); saveProject(next); showProject(next); setModal('');
        }); }}>
          <div className="type-options">{Object.entries(types).map(([id, [label, Icon]]) =>
            <button type="button" key={id} onClick={() => setType(id)} aria-pressed={type === id}><Icon size={20}/>{label}</button>)}</div>
          <label className="field">项目名称<input autoFocus required maxLength={60} value={name} onChange={event => setName(event.target.value)} placeholder="输入名称"/></label>
          <div className="modal-actions"><button className="button primary" disabled={!name.trim()}>创建项目</button></div>
        </form> : <Settings status={status} models={models} modelError={modelError} visible={visible}
          toggleModel={id => updatePreference({ visible: visible.includes(id) ? visible.filter(value => value !== id) : [...visible, id] })}
          resetModels={() => updatePreference({ visible: undefined, selected: undefined })}
          tab={settingsTab} setTab={setSettingsTab} pending={pending} busy={activeCount > 0} refreshing={refreshing}
          download={download} installError={installError} installCodex={installCodex} statusError={statusError}
          setup={setup} connect={connectProvider} verify={() => api.verify(profile?.model || model || status.configuredModel)} refresh={refresh}
          close={() => setModal('')} projectFolder={projectFolder} changeProjectFolder={changeProjectFolder} managing={managing} layerLocked={layerLocked}/>}
      </section>}
    </div>}
    {motionOpen && <MotionEditor project={project} version={version} layers={view.layers ?? []} svg={view.svg} model={model} effort={effort}
      connectionAction={() => openSettings(status.authenticated ? 'models' : 'connection')} close={() => setMotionOpen(false)}/>}
    {notice && <div className={'toast ' + (notice.error ? 'error' : '')} role="status">{notice.error ? <CircleHelp size={17}/> : <Check size={17}/>}<span>{notice.message}</span><IconButton icon={X} label="关闭通知" onClick={() => setNotice(null)}/></div>}
  </div>;
}

createRoot(document.getElementById('root')).render(<App/>);
