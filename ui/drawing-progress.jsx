import React, { useEffect, useState } from 'react';
import { Check, CircleAlert, CircleDashed, Clock3, Eye, Pause, PenTool, RotateCw, Save, ScanLine, WifiOff, Zap } from 'lucide-react';
import { progressInfo } from './drawing-progress.cjs';
import './drawing-progress.css';

const symbols = {
  idle: CircleDashed, queued: Clock3, waiting: WifiOff, connecting: Zap, planning: ScanLine,
  rendering: ScanLine, reviewing: Eye, checkingRevision: ScanLine, verifying: ScanLine, validating: Save,
  completed: Check, paused: Pause, attention: CircleAlert, failed: CircleAlert,
};
function duration(elapsed) {
  const seconds = Math.max(0, Math.floor(elapsed / 1000));
  return [Math.floor(seconds / 60), seconds % 60].map(n => String(n).padStart(2, '0')).join(':');
}

export function DrawingProgress(props) {
  const [now, setNow] = useState(Date.now);
  const running = !!props.task?.phase && props.task.phase !== 'queued';
  useEffect(() => {
    if (!running) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [running]);
  const { state, title, value, detail, elapsed } = progressInfo(props, now);
  const saved = value === 100;
  const active = running && state !== 'waiting';
  const Icon = symbols[state] || PenTool;
  const percent = value == null ? '' : (saved ? '' : '约 ') + value + '%';
  const dimensions = props.view.viewBox?.slice(2).join(' × ');
  const layers = props.view.layers?.length;
  return <section className="drawing-progress" aria-label="绘制进度" data-state={state} data-active={active}>
    <div className="progress-line">
      <span className="progress-symbol" key={state}><Icon size={13} strokeWidth={saved ? 2.6 : 2}/></span>
      <strong role="status">{title}</strong>
      {props.picking ? <span className="progress-caption" title="单击选中图层，拖动部件查看，松手归位。按住 Alt 拖动子部件，按住空格或使用中键平移画布，Esc 退出。">
        拖动查看 · 松手归位　Alt 子部件　空格平移　Esc 退出</span>
        : detail && <span className="progress-caption" title={detail}>{detail}</span>}
      {saved && !props.picking && !!layers && <span className="progress-meta">
        <span>{layers} 个对象图层</span>
        {dimensions && <span className="progress-dimensions">{dimensions} px</span>}
      </span>}
      <span className="progress-space"/>
      {state === 'failed' && props.recovery && <button disabled={props.resumeDisabled} type="button" onClick={props.resume}>
        <RotateCw size={12}/>重试绘制</button>}
      {elapsed != null && <span className="progress-time"><span>{saved ? '总耗时' : '已用时'}</span>{duration(elapsed)}</span>}
      {percent && <b className="progress-number">{percent}</b>}
    </div>
    <div className="progress-track" role={value == null ? undefined : 'progressbar'} aria-label={value == null ? undefined : '当前绘制进度'}
      aria-valuemin={0} aria-valuemax={100} aria-valuenow={value}
      aria-valuetext={value == null ? undefined : title + '，' + percent}>
      <i style={{ width: (value ?? 0) + '%' }} data-empty={!value}/>
    </div>
  </section>;
}
