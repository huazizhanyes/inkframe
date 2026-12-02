import React, { useEffect, useMemo, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { ArrowUp, ArrowUpCircle, Box, Check, ChevronDown, ChevronRight, CircleAlert, CircleHelp, Clock3, Download, Eye, EyeOff, Film, Focus, FolderOpen, GitBranch, Github, History, ImagePlus, Layers3, Maximize, Minus, Moon, Mountain, Plus, Settings2, Smile, Sparkles, Square, Sun, Trash2, X } from 'lucide-react';
import { Settings, defaultModels, modelLabel } from './settings.jsx';
import { MotionEditor } from './motion.jsx';
import { DrawingParticles } from './drawing-particles.jsx';
import { CommunityDialog } from './community.jsx';
import './style.css';

const api = window.workbench;
const types = { expression: ['表情', Smile], scene: ['场景', Mountain], prop: ['道具', Box] };
const readableError = error => String(error.message || error).replace(/^Error invoking remote method '[^']+': Error: /, '');
const limitZoom = value => Math.min(500, Math.max(25, value));

function IconButton({ icon: Icon, label, ...props }) {
  return <button className="icon-btn" title={label} aria-label={label} {...props}><Icon size={16}/></button>;
}

function UpdateDialog({ close }) {
  const [result, setResult] = useState(null);
  const [error, setError] = useState('');
  useEffect(() => {
    let active = true;
    api['update-check']().then(next => { if (active) setResult(next); })
      .catch(error => { if (active) setError(readableError(error)); });
    return () => { active = false; };
  }, []);

  return <section className="modal" role="dialog" aria-modal="true" aria-labelledby="update-title"
    onKeyDown={event => { if (event.key === 'Escape') close(); }}>
    <div className="modal-title"><h2 id="update-title">检查更新</h2><IconButton icon={X} label="关闭" autoFocus onClick={close}/></div>
    <div aria-live="polite">
      {result && <p className="muted">当前版本 {result.current}</p>}
      {result?.state === 'available' && <p>有新版本 {result.tag}</p>}
      {result?.state === 'current' && <p>当前版本已是最新。</p>}
      {result?.state === 'unreleased' && <p>GitHub 暂无正式发布版本。</p>}
      {!result && !error && <p className="muted">正在检查 GitHub…</p>}
      {error && <p className="error-text" role="alert">{error}</p>}
    </div>
    {result?.state === 'available' && <div className="modal-actions">
      <button className="button primary" onClick={() => api['update-open']({ tag: result.tag })
        .catch(error => setError(readableError(error)))}><Download size={15}/>打开下载页面</button>
    </div>}
  </section>;
}

function Artboard({ view, mode, zoom, changeZoom, hidden, selected, solo, resetKey, choose, drop, canImport, busy }) {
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
    if (!solo && !hidden.length) return 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(source);
    const root = new DOMParser().parseFromString(source, 'image/svg+xml').documentElement;
    const layers = new Set(view.layers.map(item => item.id));
    const hiddenKeys = new Set(hidden);
    function hideDetails(parent, prefix) {
      Array.from(parent.children).forEach((child, index) => {
        const key = prefix + '/' + index;
        if (hiddenKeys.has(key)) child.setAttribute('display', 'none');
        else if (child.localName === 'g' || child.localName === 'svg') hideDetails(child, key);
      });
    }
    for (const group of root.children) {
      if (!layers.has(group.id)) continue;
      if (solo ? group.id !== selected : hiddenKeys.has(group.id)) group.setAttribute('display', 'none');
      else if (hidden.some(key => key.startsWith(group.id + '/'))) hideDetails(group, group.id);
    }
    return 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(new XMLSerializer().serializeToString(root));
  }, [view, hidden, solo, solo ? selected : '']);

  const panes = mode === 'compare' ? [['参考图', view.reference], ['分层 SVG', svg]]
    : [[mode === 'reference' ? '参考图' : '分层 SVG', mode === 'reference' ? view.reference : svg]];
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
      if (event.button !== 0 || !event.isPrimary || grab.current || !event.target.closest('.paper')) return;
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
    {panes.map(([label, src]) => <div className="canvas-pane" key={label}>
      {mode === 'compare' && <span className="canvas-label">{label}</span>}
      {src && label === '分层 SVG' && src === failedPreview
        ? <div className="canvas-empty" role="alert"><CircleAlert size={24}/><strong>成品预览加载失败</strong></div>
        : src ? <div className="paper" style={{ transform: 'translate(' + offset[0] + 'px,' + offset[1] + 'px) scale(' + zoom / 100 + ')' }}>
        <img src={src} alt={label} draggable={false} onError={label === '分层 SVG' ? () => setFailedPreview(src) : undefined}/>
      </div> : <div className="canvas-empty"><ImagePlus size={27}/><strong>{label === '参考图' ? '拖入参考图' : '还没有绘制版本'}</strong>
        {label === '参考图' && <button className="button" disabled={!canImport} onClick={choose}>导入参考图</button>}</div>}
    </div>)}
    {busy && <DrawingParticles/>}
    {dragging && <div className="drop-overlay"><ImagePlus size={25}/>{canImport ? '松开以导入参考图' : '当前无法导入参考图'}</div>}
  </div>;
}

function modelPreferences() {
  try { return JSON.parse(localStorage.getItem('inkframe.modelPreferences')) ?? {}; }
  catch { return {}; }
}

function formatElapsed(ms) {
  const seconds = Math.max(0, Math.floor(ms / 1000));
  return Math.floor(seconds / 60) + ':' + String(seconds % 60).padStart(2, '0');
}

function DrawingTime({ startedAt, elapsedMs }) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (startedAt == null) return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 250);
    return () => clearInterval(timer);
  }, [startedAt]);
  const ms = startedAt == null ? elapsedMs : now - startedAt;
  return ms == null ? null : <span className="drawing-time" role="timer" aria-label="绘制用时"><Clock3 size={13}/>{formatElapsed(ms)}</span>;
}

function LayerRows({ layers, selected, hidden, solo, expanded, toggleExpanded, toggleHidden, select, parentHidden = false, depth = 0 }) {
  return layers.slice().reverse().map(layer => {
    const key = layer.id ?? layer.key;
    const open = expanded.has(key);
    const isHidden = depth === 0 && solo ? selected !== key : hidden.has(key);
    const dimmed = parentHidden || isHidden;
    return <React.Fragment key={key}>
      <div className={'layer-row' + (selected === key ? ' selected' : '') + (dimmed ? ' layer-hidden' : '')} style={{ '--depth': depth }}>
        {layer.children?.length ? <IconButton icon={open ? ChevronDown : ChevronRight}
          label={(open ? '折叠 ' : '展开 ') + layer.label} aria-expanded={open} onClick={() => toggleExpanded(key)}/>
          : <span className="layer-spacer"/>}
        {layer.id ? <button className="layer-name" aria-pressed={selected === key} title={layer.label} onClick={() => select(key)}>
          <Layers3 size={15}/><span>{layer.label}</span></button>
          : <span className="layer-name layer-detail" title={layer.label}><span>{layer.label}</span></span>}
        <IconButton icon={isHidden ? EyeOff : Eye} label={(isHidden ? '显示 ' : '隐藏 ') + layer.label}
          onClick={() => toggleHidden(key)}/>
      </div>
      {open && layer.children?.length > 0 && <LayerRows layers={layer.children} selected={selected}
        hidden={hidden} solo={solo} expanded={expanded} toggleExpanded={toggleExpanded} toggleHidden={toggleHidden}
        select={select} parentHidden={dimmed} depth={depth + 1}/>}
    </React.Fragment>;
  });
}

function App() {
  const [items, setItems] = useState([]);
  const [projectFolder, setProjectFolder] = useState('');
  const [managing, setManaging] = useState(false);
  const [projectId, setProjectId] = useState('');
  const project = items.find(item => item.id === projectId);
  const [version, setVersion] = useState('');
  const [view, setView] = useState({});
  const [preferences, setPreferences] = useState(modelPreferences);
  const [models, setModels] = useState([]);
  const [modelError, setModelError] = useState('');
  const [status, setStatus] = useState({});
  const [statusError, setStatusError] = useState('');
  const [tab, setTab] = useState('layers');
  const [mode, setMode] = useState('result');
  const [exportFormat, setExportFormat] = useState('svg');
  const [exporting, setExporting] = useState(false);
  const [selected, setSelected] = useState('');
  const [hidden, setHidden] = useState([]);
  const [expanded, setExpanded] = useState(() => new Set());
  const [solo, setSolo] = useState(false);
  const [zoom, setZoom] = useState(100);
  const [resetKey, setResetKey] = useState(0);
  const [prompt, setPrompt] = useState('');
  const [branchBase, setBranchBase] = useState('');
  const [resumeError, setResumeError] = useState('');
  const [startedAt, setStartedAt] = useState(null);
  const [elapsedMs, setElapsedMs] = useState(null);
  const [busy, setBusy] = useState(false);
  const [drawingStatus, setDrawingStatus] = useState('');
  const [draftError, setDraftError] = useState('');
  const [theme, setTheme] = useState(() => localStorage.getItem('inkframe.theme') === 'dark' ? 'dark' : 'light');
  const [modal, setModal] = useState('');
  const [motionOpen, setMotionOpen] = useState(false);
  const [motionProject, setMotionProject] = useState('');
  const [settingsTab, setSettingsTab] = useState('connection');
  const [type, setType] = useState('expression');
  const [name, setName] = useState('');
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
  const versionNumbers = new Map(project?.versions.map(item => [item.id, item.number]));
  const focused = view.layers?.find(layer => layer.id === selected);
  const notify = (message, error = false) => setNotice({ message, error });
  const connectionId = status.provider?.id ?? 'local';
  const preference = preferences[connectionId];
  const profile = status.provider?.profiles?.[status.provider.kind];
  const visible = preference?.visible ?? (profile && !defaultModels.includes(profile.model) ? [...defaultModels, profile.model] : defaultModels);
  const toolbarModels = visible.map(id => models.find(item => item.id === id && item.image)).filter(Boolean);
  const model = toolbarModels.find(item => item.id === preference?.selected)?.id ?? toolbarModels[0]?.id ?? '';
  const canImport = !!project && !busy && !importing && !finalizing && !historical;
  const openSettings = (page = 'connection') => { setSettingsTab(page); setModal('settings'); };

  function updatePreference(patch) {
    setPreferences(previous => ({ ...previous, [connectionId]: { ...previous[connectionId], ...patch } }));
  }

  function showProject(next) {
    setProjectId(next?.id ?? '');
    showVersion(next?.versions[0]?.id ?? '');
    setZoom(100);
  }
  function showVersion(id) {
    setVersion(id);
    setMode(id ? 'result' : 'reference');
    setBranchBase('');
    setResumeError('');
    setElapsedMs(null);
    setPrompt('');
    setDrawingStatus('');
    setDraftError('');
    setTab('layers');
  }
  function saveProject(next) {
    setItems(previous => [next, ...previous.filter(item => item.id !== next.id)]);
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
    return api.events(event => {
      if (event.kind === 'connection') refresh();
      if (event.kind === 'notice') notify(event.message, event.error);
      if (event.kind === 'download') {
        const progress = event.total ? Math.min(100, Math.floor(100 * event.bytes / event.total)) + '%'
          : event.bytes ? Math.floor(event.bytes / 1048576) + ' MB' : '';
        setDownload(event.phase === 'install' ? '正在校验和安装' : ['正在下载 Codex', progress].filter(Boolean).join(' · '));
      }
      if (event.kind === 'finished') {
        setBusy(false);
        setStartedAt(null);
        if (event.project) {
          saveProject(event.project);
          showProject(event.project);
          setDrawingStatus('已保存新版本');
          notify('已保存新版本');
        }
        else {
          setElapsedMs(event.elapsedMs);
          const message = event.status === 'interrupted' ? '任务已停止' : event.message || '绘制失败';
          const label = event.status === 'interrupted' ? '任务已停止' : '绘制失败';
          setDrawingStatus(label);
          setDraftError(event.status === 'interrupted' ? '' : message);
          notify(label, event.status !== 'interrupted');
        }
      }
    });
  }, []);

  useEffect(() => {
    setView({});
    setHidden([]);
    setExpanded(new Set());
    setSelected('');
    setSolo(false);
    setResetKey(key => key + 1);
    if (!projectId) return;
    let current = true;
    api.view({ id: projectId, version }).then(next => { if (current) setView(next); })
      .catch(error => { if (current) notify(readableError(error), true); });
    return () => { current = false; };
  }, [projectId, version, project?.reference?.file, projectFolder]);
  useEffect(() => { localStorage.setItem('inkframe.modelPreferences', JSON.stringify(preferences)); }, [preferences]);
  useEffect(() => {
    if (!projectId || project?.type !== 'expression' || motionOpen) return;
    let active = true;
    api['motion-list']({ id: projectId }).then(list => {
      if (active) setMotionProject(list.length ? projectId : '');
    }).catch(error => { if (active) notify(readableError(error), true); });
    return () => { active = false; };
  }, [projectId, project?.type, motionOpen]);
  React.useLayoutEffect(() => {
    document.documentElement.dataset.theme = theme;
    localStorage.setItem('inkframe.theme', theme);
    api.theme(theme).catch(() => {});
  }, [theme]);
  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => setNotice(null), notice.error ? 9000 : 3600);
    return () => clearTimeout(timer);
  }, [notice]);

  async function attempt(action) {
    try { return await action(); } catch (error) { notify(readableError(error), true); }
  }
  async function changeProjectFolder() {
    setManaging(true);
    try {
      await attempt(async () => {
        const result = await api['project-folder-pick']();
        if (!result) return;
        setProjectFolder(result.folder);
        setItems(result.items);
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
        setItems(remaining);
        if (projectId === item.id) showProject(remaining[0]);
        notify('「' + item.name + '」已移到回收站');
      });
    } finally { setManaging(false); }
  }
  async function importReference(file) {
    if (!canImport) return;
    setImporting(true);
    await attempt(async () => {
      const next = file ? await api.dropReference(project.id, file) : await api.reference({ id: project.id });
      if (next) { saveProject(next); setMode('reference'); setZoom(100); }
    });
    setImporting(false);
  }
  const choose = () => importReference();
  function drop(files) {
    if (files.length === 1) importReference(files[0]);
    else notify('每个项目可导入一张参考图。', true);
  }
  async function exportVersion(format, layer) {
    setExporting(true);
    try {
      await attempt(async () => {
        const saved = await api.export({ id: project.id, version, layer, format });
        if (saved) notify(format.toUpperCase() + ' 已导出');
      });
    } finally {
      setExporting(false);
    }
  }
  async function send(fresh = false) {
    if (!project || busy || importing || pending || finalizing || previewOnly) return;
    if (!status.authenticated || !model) { openSettings(status.authenticated ? 'models' : 'connection'); return; }
    if (version && !prompt.trim()) return;
    setBusy(true);
    const submittedAt = Date.now();
    setStartedAt(submittedAt);
    setElapsedMs(null);
    setResumeError('');
    setDrawingStatus('');
    setDraftError('');
    setTab('activity');
    try {
      const result = await api.run({ id: project.id, version, model, layer: selected, prompt, branch: historical, fresh });
      if (result?.resumeFailed) {
        setBusy(false);
        setStartedAt(null);
        setDrawingStatus('会话续接失败');
        setElapsedMs(result.elapsedMs);
        setResumeError(result.message);
      }
    }
    catch (error) {
      const message = readableError(error);
      setBusy(false);
      setStartedAt(null);
      setElapsedMs(Date.now() - submittedAt);
      setDrawingStatus('绘制失败');
      setDraftError(message);
      notify(version ? '绘制失败' : message, true);
    }
  }
  async function finalize() {
    if (!version || busy || importing || finalizing) return;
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
  const validInput = !!project && !previewOnly && (version ? !!prompt.trim() : !!project.reference);
  const startLabel = refreshing || pending ? '正在检测 Codex' : !status.authenticated ? '设置 Codex' : !model ? '选择绘制模型' : '开始绘制';
  const timer = <DrawingTime startedAt={startedAt} elapsedMs={elapsedMs ?? activeVersion?.elapsedMs}/>;
  const recover = resumeError && <div className="resume-error">
    <p className="error-text" role="alert">{resumeError}</p>
    <button className="button" disabled={!validInput || pending || refreshing} onClick={() => send()}>重试续接</button>
    <button className="button" disabled={!validInput || pending || refreshing} onClick={() => send(true)}>新建绘制会话</button>
  </div>;
  return <div className="app">
    <header className="titlebar" inert={motionOpen || !!modal}>
      <div className="brand"><img className="brand-mark" src="icon.png" alt="" draggable={false}/><b>闪帧Ai画师</b></div>
      <div className="title-actions">
        <button className="connection" onClick={() => openSettings()}><i className={status.state === 'ready' ? 'online' : ''}/>
          {status.state === 'ready' ? 'Codex 可用' : refreshing ? '检测 Codex…' : status.state === 'detected' ? 'Codex 待验证' : '设置 Codex'}
        </button>
        <div className="select-wrap"><select aria-label="Codex 模型" value={model} disabled={busy || pending} onChange={event => {
          if (event.target.value === '__models__') openSettings('models');
          else updatePreference({ selected: event.target.value });
        }}>
          <option value="" disabled>{refreshing ? '读取模型…' : '选择模型'}</option>
          {toolbarModels.map(item => <option key={item.id} value={item.id}>{modelLabel(item)}</option>)}
          <option value="__models__">管理显示模型…</option>
        </select><ChevronDown size={13}/></div>
        <IconButton icon={theme === 'dark' ? Sun : Moon} label={theme === 'dark' ? '切换到日间模式' : '切换到夜间模式'}
          onClick={() => setTheme(theme === 'dark' ? 'light' : 'dark')}/>
        <IconButton icon={Settings2} label="Codex 设置" onClick={() => openSettings()}/>
        <IconButton icon={Github} label="打开 GitHub 仓库" onClick={() => attempt(api.github)}/>
        <IconButton icon={ArrowUpCircle} label="检查更新" onClick={() => setModal('updates')}/>
        <button className="button community-entry" onClick={() => setModal('community')}><Sparkles size={14}/>许愿池</button>
      </div>
    </header>

    <div className="workspace" inert={motionOpen || !!modal}>
      <aside className="sidebar">
        <div className="section-title"><span>项目</span><IconButton icon={Plus} label="新建项目" disabled={busy || importing || managing} onClick={() => { setName(''); setModal('new'); }}/></div>
        <div className="project-list">{items.map(item => {
          const Icon = types[item.type][1];
          return <div key={item.id} className={'project-row ' + (item.id === projectId ? 'active' : '')}>
            <button className="project" onClick={() => showProject(item)} disabled={busy || importing || managing}>
            <span className={'project-icon ' + item.type}><Icon size={15}/></span><span>{item.name}<small>{types[item.type][0]}{item.demo ? ' · 示例' : ''}</small></span>
            </button>
            <IconButton icon={Trash2} label={'移除项目 ' + item.name} disabled={busy || importing || finalizing || managing} onClick={() => removeProject(item)}/>
          </div>;
        })}</div>
        <div className="section-title history-title"><span><History size={15}/>版本记录</span></div>
        <div className="versions">{project?.versions.map(item => <button key={item.id} disabled={busy || finalizing} onClick={() => { if (version !== item.id) showVersion(item.id); else setMode('result'); }} className={version === item.id ? 'chosen' : ''}>
          <span className="version-dot"/><span><b>v{item.number} · {item.label}{project.finalVersion === item.id && <em>定稿</em>}</b>
            <small>{[item.parent && versionNumbers.has(item.parent) && '基于 v' + versionNumbers.get(item.parent),
              item.model || new Intl.DateTimeFormat('zh-CN', { month: 'long', day: 'numeric' }).format(new Date(item.date)),
              item.elapsedMs != null && formatElapsed(item.elapsedMs)].filter(Boolean).join(' · ')}</small></span>
        </button>)}</div>
        {!project?.versions.length && <span className="muted sidebar-empty">暂无版本</span>}
        <button className="sample-link" disabled={busy || importing} onClick={() => attempt(async () => { const demo = await api.demo(); saveProject(demo); showProject(demo); })}><CircleHelp size={15}/>打开示例</button>
      </aside>

      <main className="main-area">
        <div className="project-bar">
          <div className="project-heading"><ProjectIcon size={19}/><h1>{project?.name || '工作台'}</h1>{activeVersion && <span className="version-tag">v{activeVersion.number}{isFinal && ' · 定稿'}</span>}</div>
          <div className="project-actions"><button className="button" onClick={choose} disabled={!canImport}><FolderOpen size={15}/>导入</button>
            {activeVersion && <button className={'button finalize-button' + (isFinal ? ' finalized' : '')}
              aria-pressed={isFinal} title={isFinal ? '取消定稿标记' : undefined} disabled={busy || importing || finalizing || !view.svg}
              onClick={finalize}><Check size={16}/>{isFinal ? '已定稿' : '设为定稿'}</button>}
            {project?.type === 'expression' && (isFinal || motionProject === projectId) && <button className="button motion-entry" disabled={busy || importing || finalizing || !view.svg} onClick={() => setMotionOpen(true)}><Film size={15}/>{isFinal ? '制作动态表情' : '动态表情'}</button>}
            <div className="static-export">
              <button className="button primary" disabled={!view.svg || exporting} onClick={() => exportVersion(exportFormat)}><Download size={15}/>导出</button>
              <label className="export-format">
                <select aria-label="静态导出格式" value={exportFormat} disabled={!view.svg || exporting}
                  onChange={event => setExportFormat(event.target.value)}>
                  <option value="svg">SVG</option><option value="fla">FLA</option>
                </select><ChevronDown size={12} aria-hidden="true"/>
              </label>
            </div>
          </div>
        </div>
        <div className="canvas-tools">
          <div className="segmented" aria-label="画布视图">{[['result', '成品'], ['reference', '参考图'], ['compare', '对照']].map(([value, label]) =>
            <button key={value} disabled={value !== 'reference' && !version} aria-pressed={mode === value} onClick={() => setMode(value)}>{label}</button>)}</div>
          <div className="zoom"><IconButton icon={Minus} label="缩小" onClick={() => setZoom(limitZoom(zoom - 25))}/><span>{zoom}%</span><IconButton icon={Plus} label="放大" onClick={() => setZoom(limitZoom(zoom + 25))}/><IconButton icon={Maximize} label="重置画布" onClick={() => { setZoom(100); setResetKey(value => value + 1); }}/></div>
        </div>
        <Artboard view={view} zoom={zoom} changeZoom={setZoom} mode={mode} hidden={hidden} selected={selected} solo={solo}
          resetKey={resetKey} choose={choose} drop={drop} canImport={canImport} busy={busy}/>
        <footer className="canvas-status"><span>{view.viewBox ? view.viewBox.slice(2).join(' × ') + ' px' : 'SVG 画布'}</span><span>{view.layers?.length ? view.layers.length + ' 个对象图层' : ''}</span></footer>
      </main>

      <aside className="inspector">
        {!version ? <div className="first-draft">
          <div className="draft-icon"><Sparkles size={22}/></div>
          <div className="draft-heading"><h2>{busy ? '正在绘制首稿' : '绘制首稿'}</h2>{timer}</div>
          {busy ? <>
            <p className="working" role="status"><i/>绘制中</p>
            <button className="button" onClick={() => attempt(api.stop)}><Square size={13}/>停止生成</button>
          </> : project?.reference ? <>
            <p className="draft-reference" title={project.reference.name}><Check size={14}/>{project.reference.name}</p>
            {project.type === 'expression' && <p className="muted">绘制眉、眼、鼻、嘴，并添加可隐藏的满幅肤色底。</p>}
            {!resumeError && <button className="button primary draft-action" disabled={refreshing || pending || importing} onClick={() => send()}><Sparkles size={15}/>{startLabel}</button>}
          </> : <p className="muted">请先导入参考图</p>}
          {!busy && draftError && <p className="error-text draft-error" role="status">{draftError}</p>}
          {!busy && !draftError && drawingStatus && <p className="muted" role="status">{drawingStatus}</p>}
          {recover}
        </div> : <>
        <div className="panel-tabs">
          <button onClick={() => setTab('layers')} aria-pressed={tab === 'layers'}><Layers3 size={15}/>图层{view.layers?.length > 0 && <span>{view.layers.length}</span>}</button>
          <button onClick={() => setTab('activity')} aria-pressed={tab === 'activity'}><Sparkles size={14}/>绘制记录</button>{timer}
        </div>
        {tab === 'layers' ? <div className="layer-list">
          {!(view.layers?.length) && <div className="panel-empty">暂无图层</div>}
          {view.layers?.length > 0 && <LayerRows layers={view.layers} selected={selected} hidden={new Set(hidden)}
            solo={solo} expanded={expanded} toggleExpanded={key => setExpanded(previous => {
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
          <p role="status" className={busy ? 'working' : 'muted'}>{busy && <i/>}
            {busy ? '修改中' : drawingStatus || (activeVersion?.turn ? '已保存新版本' : '暂无绘制记录')}</p>
          {!busy && draftError && <p className="error-text" role="alert">{draftError}</p>}
        </div>}
        <div className="composer">
          <div className="compose-title"><Sparkles size={15}/><b>{previewOnly ? '历史版本预览' : historical || isFinal ? '基于 v' + activeVersion.number + ' 修改' : '绘制指令'}</b>
          </div>
          {focused && <div className="layer-focus"><span>修改范围 · {focused.label}</span>
            <IconButton icon={Focus} label={solo ? '退出独显' : '独显图层'} aria-pressed={solo} onClick={() => setSolo(!solo)}/>
            <IconButton icon={Download} label="导出图层" disabled={exporting} onClick={() => exportVersion('svg', focused.id)}/>
            <IconButton icon={X} label="清除选中" onClick={() => { setSelected(''); setSolo(false); }}/>
          </div>}
          {previewOnly ? <button className="button primary branch-action" onClick={() => setBranchBase(version)}><GitBranch size={16}/>从 v{activeVersion.number} 继续</button> :
          <div className="input-box"><textarea value={prompt} maxLength={12000} disabled={!project || busy} aria-label="绘制指令"
            placeholder={project?.type === 'prop' ? '例如：把屏幕边框画窄一点' : '例如：让嘴角抬高一点'}
            onChange={event => setPrompt(event.target.value)}
            onKeyDown={event => { if (event.ctrlKey && event.key === 'Enter' && validInput) { event.preventDefault(); send(); } }}/>
            <div className="input-footer"><span>{focused ? '局部修改' : '整图修改'}</span>
              {busy ? <button className="send" onClick={() => attempt(api.stop)} title="停止生成" aria-label="停止生成"><Square size={15}/></button>
                : <button className="send" onClick={() => send()} disabled={!validInput || pending || refreshing || finalizing} title="发送修改" aria-label="发送修改"><ArrowUp size={19}/></button>}
            </div>
          </div>}
          {recover}
        </div>
        </>}
      </aside>
    </div>

    {modal && <div className="modal-backdrop" onMouseDown={event => { if (!pending && !managing && event.target === event.currentTarget) setModal(''); }}>
      {modal === 'community' ? <CommunityDialog close={() => setModal('')}/>
        : modal === 'updates' ? <UpdateDialog close={() => setModal('')}/> : <section className={'modal ' + (modal === 'settings' ? 'settings-modal' : '')} role="dialog" aria-modal="true" aria-labelledby="modal-title">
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
          tab={settingsTab} setTab={setSettingsTab} pending={pending} busy={busy} refreshing={refreshing}
          download={download} installError={installError} installCodex={installCodex} statusError={statusError}
          setup={setup} connect={connectProvider} verify={() => api.verify(profile?.model || model || status.configuredModel)} refresh={refresh}
          close={() => setModal('')} projectFolder={projectFolder} changeProjectFolder={changeProjectFolder} managing={managing}/>}
      </section>}
    </div>}
    {motionOpen && <MotionEditor project={project} version={version} layers={view.layers ?? []} svg={view.svg} model={model}
      connectionAction={() => openSettings(status.authenticated ? 'models' : 'connection')} close={() => setMotionOpen(false)}/>}
    {notice && <div className={'toast ' + (notice.error ? 'error' : '')} role="status">{notice.error ? <CircleHelp size={17}/> : <Check size={17}/>}<span>{notice.message}</span><IconButton icon={X} label="关闭通知" onClick={() => setNotice(null)}/></div>}
  </div>;
}

createRoot(document.getElementById('root')).render(<App/>);
