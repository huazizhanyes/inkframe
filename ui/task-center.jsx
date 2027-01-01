import React, { useEffect, useState } from 'react';
import { ArrowUpToLine, ChevronDown, ChevronUp, CircleAlert, CircleCheck, Clock3, GripVertical, HardDrive, ListChecks, Pause, Trash2, X } from 'lucide-react';
import { modelLabel } from './settings.jsx';
import './task-center.css';
import { drawingLimit } from '../desktop/drawing-features.cjs';

const api = window.workbench;
const states = ['绘制中', '排队中', '已暂停', '失败', '已完成', '待精修', '未复核'];
const icons = [null, Clock3, Pause, CircleAlert, CircleCheck, CircleAlert, CircleAlert];

function Tool({ icon: Icon, label, ...props }) {
  return <button className="icon-btn" title={label} aria-label={label} {...props}><Icon size={15}/></button>;
}

function Header({ icon: Icon, title, subtitle, close, disabled }) {
  return <header className="work-dialog-header">
    <div className="work-dialog-icon"><Icon size={20}/></div>
    <div className="work-dialog-heading"><h2>{title}</h2><p>{subtitle}</p></div>
    <Tool icon={X} label="关闭" onClick={close} disabled={disabled} autoFocus/>
  </header>;
}

function taskState(task, retry, version) {
  if (task?.phase) return task.phase === 'queued' ? 1 : 0;
  if (task?.status === 'interrupted' || retry?.reason === 'interrupted') return 2;
  if (task?.status === 'failed' || retry) return 3;
  return version?.adopted ? 6 : version?.review?.status === 'needs_work' ? 5 : version ? 4 : -1;
}

export function TaskCenter({ items, drawings, queue, close, attempt, locked, open }) {
  const [filter, setFilter] = useState(-1);
  const [drag, setDrag] = useState('');
  const [over, setOver] = useState('');
  const positions = new Map(queue.map((task, i) => [task.runId, i]));
  const buckets = states.map(() => []);
  for (const item of items) {
    const task = drawings[item.id];
    const retry = task?.retry ?? item.drawingRetry;
    const version = item.versions[0];
    const state = taskState(task, retry, version);
    if (state < 0) continue;
    const model = task?.model || retry?.model || version?.model;
    const detail = state === 6 ? '已采用 · 未复核' : state === 5 ? version.review.notes : state === 4 ? `V${version.number}` : task?.phase
      ? task.resumeNotice || task.prompt || task.history?.prompt || retry?.prompt || (version ? '修改版' : '首次绘制')
      : task?.error || retry?.message;
    buckets[state].push({ item, task, state, model, detail, index: positions.get(task?.runId) });
  }
  buckets[1].sort((a, b) => a.index - b.index);
  buckets[4].sort((a, b) => (b.item.versions[0].date || '').localeCompare(a.item.versions[0].date || ''));
  const rows = buckets[filter] ?? buckets.flat();
  const move = (runId, targetRunId) => attempt(() => api['queue-move']({ runId, targetRunId }));
  function endDrag() { setDrag(''); setOver(''); }
  return <section className="modal work-dialog task-center" role="dialog" aria-label="任务中心" aria-modal="true"
    onKeyDown={e => { if (e.key === 'Escape') close(); }}>
    <Header title="任务中心" icon={ListChecks} subtitle={`并行绘制 ${buckets[0].length} / ${drawingLimit}　·　等待 ${queue.length}`} close={close}/>
    <nav className="task-filters" aria-label="任务状态">
      {['全部', ...states].map((label, i) => <button key={label} aria-pressed={filter === i - 1} onClick={() => setFilter(i - 1)}>
        {label}{i > 0 && <small>{buckets[i - 1].length}</small>}
      </button>)}
    </nav>
    <div className="task-list" key={filter}>
      {!rows.length && <p className="task-empty">暂无{states[filter] || ''}任务</p>}
      {rows.map(({ item, task, model, detail, state, index }) => {
        const Icon = icons[state];
        const queued = state === 1;
        const id = task?.runId;
        return <div key={item.id} className={`task-row state-${state}${over === id && drag && drag !== id ? ' drop-target' : ''}`}
          onDragOver={e => { if (queued && drag) { e.preventDefault(); setOver(id); } }}
          onDrop={e => { if (queued && drag) { e.preventDefault(); move(drag, id); endDrag(); } }}>
          {queued && <span className="queue-grip" draggable title="拖动排序" onDragStart={e => {
            e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', id); setDrag(id);
          }} onDragEnd={endDrag}><GripVertical size={16}/></span>}
          <span className="task-state">{Icon ? <Icon size={14}/> : <i className="drawing-spinner"/>}
            {queued ? `排队 ${index + 1}` : task?.waitPhase ? '重连中' : states[state]}</span>
          <button className="task-link" disabled={locked} title={'打开项目 · ' + item.name} onClick={() => open(item)}>
            <strong>{item.name}</strong><small title={detail}>{[model && modelLabel({ id: model }), detail].filter(Boolean).join(' · ') || '首次绘制'}</small>
          </button>
          {queued && <div className="queue-controls">
            <Tool icon={ArrowUpToLine} label="置顶" disabled={!index} onClick={() => move(id, queue[0].runId)}/>
            <Tool icon={ChevronUp} label="上移" disabled={!index} onClick={() => move(id, queue[index - 1].runId)}/>
            <Tool icon={ChevronDown} label="下移" disabled={index === queue.length - 1} onClick={() => move(id, queue[index + 1].runId)}/>
            <Tool icon={X} label="取消排队" onClick={() => attempt(() => api.stop({ id: item.id, queuedRunId: id }))}/>
          </div>}
        </div>;
      })}
    </div>
  </section>;
}

function size(bytes) {
  return bytes < 1024 ? `${bytes} B` : bytes < 1048576 ? `${(bytes / 1024).toFixed(1)} KB` : `${(bytes / 1048576).toFixed(2)} MB`;
}

export function DraftStorage({ project, close, managing, setManaging, cleaned }) {
  const [info, setInfo] = useState(null);
  const [error, setError] = useState('');
  const [selection, setSelection] = useState([]);
  const [confirming, setConfirming] = useState(false);
  const id = project.id;
  useEffect(() => {
    api['history-storage']({ id }).then(setInfo).catch(err => setError(err.message));
  }, [id]);
  const groups = info?.groups ?? [];
  const selected = new Set(selection);
  const total = groups.reduce((sum, group) => sum + group.bytes, 0);
  const bytes = groups.reduce((sum, group) => sum + (selected.has(group.id) ? group.bytes : 0), 0);
  async function clean() {
    setManaging(true);
    try {
      const { freed, history } = await api['history-clean']({ id, groups: selection });
      cleaned({ freed: freed && size(freed), history });
    } catch (err) { setError(err.message); setConfirming(false); }
    finally { setManaging(false); }
  }
  return <section className="modal work-dialog draft-storage" role="dialog" aria-label="历史草稿空间" aria-modal="true"
    onKeyDown={e => { if (e.key === 'Escape' && !managing) close(); }}>
    <Header icon={HardDrive} title="历史草稿空间" subtitle={project.name} close={close} disabled={managing}/>
    <div className="work-dialog-body">
      {info && <div className="storage-summary">草稿总计 {size(info.total)}<strong>可清理 {size(total)}</strong></div>}
      {!!groups.length && <label className="storage-option"><input type="checkbox" disabled={confirming} checked={selection.length === groups.length}
        onChange={e => setSelection(e.target.checked ? groups.map(g => g.id) : [])}/>全选已完成版本</label>}
      <div className="storage-versions">{groups.map(group => <label key={group.id} className="storage-option">
        <input type="checkbox" disabled={confirming} checked={selected.has(group.id)} onChange={e => setSelection(e.target.checked ? [...selection, group.id] : selection.filter(key => key !== group.id))}/>
        <b>V{group.number}</b><span title={group.label}>{group.label}</span><small>{group.count} 份 · {size(group.bytes)}</small>
      </label>)}</div>
      {!groups.length && !error && <p className="task-empty">{info ? '暂无可清理的历史草稿' : '正在统计…'}</p>}
      {confirming && <p role="alert">永久删除所选 {selection.length} 个版本的历史草稿和成品副本？此操作无法撤销。成品、参考图和续画记录会保留。</p>}
      {error && <p role="alert">{error}</p>}
    </div>
    <footer className="work-dialog-footer">
      {confirming && <button className="button" disabled={managing} onClick={() => setConfirming(false)}>返回</button>}
      <button className={'button primary' + (confirming ? ' confirm-clean' : '')} disabled={!bytes || managing} onClick={confirming ? clean : () => setConfirming(true)}>
        <Trash2 size={14}/>{managing ? '清理中…' : confirming ? '确认永久清理' : `清理所选 · ${size(bytes)}`}
      </button>
    </footer>
  </section>;
}
