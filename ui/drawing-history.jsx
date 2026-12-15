import React, { useEffect, useState } from 'react';
import { Check, ChevronRight, CircleAlert, CircleCheck, CircleDashed, Clock3, Download, FileCheck2, FilePenLine, GitBranch, Pause, Play, WifiOff, X } from 'lucide-react';
import { modelLabel } from './settings.jsx';
import { effortLabels } from '../desktop/reasoning.cjs';

const time = date => new Date(date).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' });
const viewNames = { full: '全图对照', crop: '局部截图', layers: '图层截图', pose: '姿态截图' };

export function versionGroups(versions, history, active, retry, legacyDraft) {
  const groups = new Map(history.map(group => [group.id, group]));
  if (active) groups.set(active.id, active);
  if (legacyDraft && retry && !retry.historyId && !active) {
    groups.set('recovery', { id: 'recovery', number: Math.max(0, ...versions.map(v => v.number)) + 1,
      parent: retry.version, prompt: retry.prompt, model: retry.model, steps: [{ label: '中断草稿', legacy: true }] });
  }
  for (const version of versions) {
    const id = version.historyId ?? version.id;
    const stored = groups.get(id);
    const steps = [...(stored?.steps ?? [])];
    const index = steps.findIndex(step => step.hash === version.svgHash && version.svgHash);
    const final = { ...steps[index], draftLabel: steps[index]?.label, draftDate: steps[index]?.date, label: '成品', date: version.date, version: version.id };
    if (index >= 0) steps.splice(index, 1);
    steps.push(final);
    groups.set(id, { ...stored, id, number: version.number, parent: version.parent, model: version.model ?? stored?.model, version, steps });
  }
  return [...groups.values()].sort((a, b) => b.number - a.number);
}

export function VersionHistory({ groups, activeId, selected, pausedId, locked, saving, select, download }) {
  const [open, setOpen] = useState({});
  return <div className="history-tree">{groups.map(group => {
    const active = group.id === activeId;
    const expanded = open[group.id] ?? (active || group === groups[0]);
    const parent = groups.find(item => item.version && item.version.id === group.parent);
    const label = group.prompt || group.version?.prompt || group.version?.label || (parent ? '修改版' : '首次绘制');
    const current = selected.startsWith(group.id + '/');
    const status = group.version ? '已完成' : active ? '绘制中' : group.id === pausedId ? '已暂停' : '未完成';
    const Status = group.version ? CircleCheck : group.id === pausedId ? Pause : CircleDashed;
    return <section key={group.id} className={'history-group' + (active ? ' live' : current ? ' current' : '')}>
      <button className="history-heading" aria-expanded={expanded} title={label + ' · ' + group.steps.length + ' 份稿件'}
        onClick={() => setOpen(previous => ({ ...previous, [group.id]: !expanded }))}>
        <b>V{group.number}</b><span className="history-label">{label}</span><ChevronRight className="history-toggle" size={14}/>
        <span className="history-caption">
          <span className="history-state">{active ? <i className="drawing-spinner"/> : <Status size={12}/>}{status}</span>
          {parent && <span className="history-parent" title={'基于 V' + parent.number}><GitBranch size={11}/>V{parent.number}</span>}
          {group.model && <span className="history-model" title={group.model}>{modelLabel({ id: group.model })}</span>}
        </span>
      </button>
      {expanded && <div className="history-steps">{group.steps.map(step => {
        const key = step.version || step.hash || 'recovery';
        const chosen = selected === group.id + '/' + key;
        const Icon = step.version ? FileCheck2 : FilePenLine;
        const title = [step.draftLabel ? step.draftLabel + '已确认为成品' : step.label, step.model ?? group.model,
          step.date && new Date(step.date).toLocaleString('zh-CN')].filter(Boolean).join(' · ');
        return <div key={key} className={'history-step' + (chosen ? ' selected' : '')}>
          <button disabled={locked} aria-label={step.label} aria-current={chosen || undefined} title={title} onClick={() => select(group, step)}>
            <Icon size={14}/><span>{step.label}</span>{step.date && <time aria-hidden="true">{time(step.date)}</time>}
          </button>
          <button aria-label={step.version ? '另存 v' + group.number + ' 原始 SVG' : '下载 V' + group.number + ' ' + step.label + ' SVG'}
            title={'下载' + step.label + ' SVG'} disabled={saving} onClick={() => download(group, step)}><Download size={14}/></button>
        </div>;
      })}</div>}
    </section>;
  })}{!groups.length && <p className="sidebar-empty muted">暂无版本</p>}</div>;
}

const reviewPhases = ['rendering', 'reviewing', 'checkingRevision', 'verifying'];

function SavedSteps({ steps }) {
  return steps.map(step => <div className="saved-step" key={step.hash || step.version || 'recovery'}>
    <div className="log-line"><span><Check size={12}/>{step.label}已保存</span>{step.date && <time>{time(step.date)}</time>}</div>
    {step.reviews?.length > 0 && <details><summary>对照记录 · {step.reviews.length} 轮</summary>
      {step.reviews.map((item, index) => <div className="review-line" key={index}>第 {index + 1} 轮 · {item.views.map(kind => viewNames[kind] ?? kind).join('、')}<time>{time(item.date)}</time></div>)}</details>}
  </div>);
}

export function DrawingTimeline({ group, task, checkpoint, reference }) {
  const steps = group?.steps ?? [];
  const model = task?.model ?? group?.model ?? checkpoint?.model;
  const next = task?.resumeSelection;
  const record = model && <div className="timeline-model">绘制模型：{model}
    {next && (next.model !== model || next.effort !== task.effort) && <div>下次请求：{modelLabel({ id: next.model })} · {effortLabels[next.effort]}</div>}
  </div>;
  const phase = task?.phase ?? checkpoint?.phase;
  const metrics = task?.phaseMs ?? checkpoint?.phaseMs ?? group?.version?.phaseMs;
  if (!phase && !metrics) return <div className="drawing-timeline">{record}<SavedSteps steps={steps}/></div>;

  const drafts = steps.filter(step => !step.version || step.draftLabel);
  const reviewed = reviewPhases.some(key => key === phase || Object.hasOwn(metrics ?? {}, key)) || steps.some(step => step.reviews?.length);
  const final = group?.version;
  const active = final || phase === 'validating' ? 4 : reviewed ? 3 : drafts.length || phase === 'drafting' ? 2 : phase === 'drawing' ? 1 : 0;
  const reviews = steps.reduce((count, step) => count + (step.reviews?.length ?? 0), 0);
  const stages = [
    { title: '连接绘制会话', detail: '准备模型与绘制指令' },
    { title: group?.parent ? '绘制修改稿' : '绘制初稿', detail: group?.parent ? '基于所选版本调整画面' : '绘制主要轮廓与基础图层', saved: drafts.slice(0, 1) },
    { title: '完善草稿', detail: '细化线条、形状与配色', saved: drafts.slice(1) },
    { title: '对照与修订', detail: reviews ? '已记录 ' + reviews + ' 轮对照' : '与参考图核对细节', optional: !reference && !reviewed && !final?.review },
    { title: '校验并保存成品', detail: final ? 'V' + group.number + ' 已保存' : '检查 SVG 并写入版本记录' },
  ];
  return <div className="drawing-timeline">{record}{stages.map((stage, index) => {
    if (stage.optional) return null;
    const current = index === active && !final;
    const skipped = index === 2 && active > 2 && !stage.saved?.length && !Object.hasOwn(metrics ?? {}, 'drafting')
      || index === 3 && active > 3 && !reviewed && !final?.review;
    const state = skipped ? 'skipped' : current ? task ? 'current' : 'paused' : index < active || final ? 'done' : 'pending';
    const status = { done: '已完成', current: '进行中', pending: '待进行', paused: '已暂停', skipped: '未记录' }[state];
    return <div className={'log-entry ' + state} key={stage.title} aria-current={state === 'current' ? 'step' : undefined}>
      <i className="log-marker" aria-hidden="true">{state === 'done' && <Check size={11}/>}</i>
      <div><div className="log-line"><b>{stage.title}</b><span className="stage-state">{status}</span></div>
        <small>{current && task?.savingStep ? '正在保存' + task.savingStep : stage.detail}</small>
        {stage.saved?.length > 0 && <div className="saved-steps"><SavedSteps steps={stage.saved.map(step => step.draftLabel ? { ...step, label: step.draftLabel, date: step.draftDate } : step)}/></div>}
      </div></div>;
  })}{task?.historyError && <p role="alert" className="error-text">{task.historyError}</p>}</div>;
}

export function ConnectionFooter({ task, recovery, canStop, stop, resume, resumeDisabled, check, resumeHint, hasVersion, hasProject }) {
  const waiting = !!task?.waitPhase;
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (!waiting || !task.nextRetryAt) return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [waiting, task?.nextRetryAt]);
  const seconds = Math.max(0, Math.ceil((task?.nextRetryAt - now) / 1000));
  const busy = !!task?.phase;
  const paused = !busy && !!(recovery || task?.error);
  const error = paused && recovery?.reason !== 'interrupted' && (task?.error || recovery?.message || '绘制失败');
  const queued = task?.phase === 'queued';
  const planning = task?.phase === 'planning';
  const state = queued ? 'queued' : planning ? 'planning' : waiting ? 'waiting' : busy ? 'running' : error ? 'error' : paused ? 'paused' : hasVersion ? 'finished' : 'idle';
  const Icon = { queued: Clock3, waiting: WifiOff, error: CircleAlert, paused: Pause, finished: CircleCheck, idle: CircleDashed }[state];
  const title = { queued: '排队中…', planning: '识别中', waiting: '正在重连', running: '绘制中', error: '已暂停', paused: '已暂停', finished: '绘制完成', idle: hasProject ? '待绘制' : '等待选择项目' }[state];
  const detail = waiting ? seconds > 0 ? seconds + ' 秒后重试' : '正在恢复绘制连接' : error || (paused ? resumeHint : '');
  return <footer className={'drawing-connection ' + state} aria-label="绘制状态">
    <span className="status-symbol" aria-hidden="true">{Icon ? <Icon size={16}/> : <i className="drawing-spinner"/>}</span>
    <div className="status-copy" role="status"><b>{title}</b>{detail && <small className={error ? 'draft-error' : ''}>{detail}</small>}</div>
    <div className="status-actions">
      {waiting && !!task.nextRetryAt && <button className="button" onClick={check}>立即检查</button>}
      {queued && <button className="button" onClick={stop}><X size={13}/>取消排队</button>}
      {busy && !queued && !planning && <button className="button" disabled={!canStop} onClick={stop} aria-label="暂停生成"><Pause size={13}/>暂停</button>}
      {paused && recovery && <button className="button" disabled={resumeDisabled} aria-label="继续" onClick={resume}><Play size={13}/>继续</button>}
    </div>
  </footer>;
}
