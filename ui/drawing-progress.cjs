// The engine reports milestones, not a percentage. Time only interpolates within
// an observed stage. Repeated inspections never count as new drawing batches.
const phases = {
  planning: [0, 5, 18, '正在分析参考图'],
  connecting: [0, 5, 6, '正在连接绘制会话'],
  drawing: [5, 29, 48, '正在绘制初稿'],
  drafting: [30, 79, 155, '正在完善细节'],
  rendering: [80, 85, 10, '正在生成对照图'],
  reviewing: [85, 93, 46, '正在复核画面与图层'],
  checkingRevision: [94, 97, 22, '正在检查修订稿'],
  verifying: [94, 97, 19, '正在核对最终稿'],
  validating: [98, 99, 3, '正在校验并保存'],
};

function estimate(task, now) {
  if (!task) return 0;
  if (task.frozenProgress != null) return task.frozenProgress;
  let value = task.progressFloor || 0;
  const times = task.phaseMs || {};
  for (const [key, [start, end, pace]] of Object.entries(phases)) {
    const current = task.phase === key;
    if (!current && times[key] == null) continue;
    const elapsed = (times[key] || 0) + (current && !task.waitPhase && task.phaseStartedAt
      ? Math.max(0, now - task.phaseStartedAt) : 0);
    const updates = key === 'drafting' ? Math.max(0, (task.history?.steps?.length || 1) - 1) : 0;
    const weight = elapsed / (pace * 1000) + Math.min(2, updates * .24);
    value = Math.max(value, Math.round(start + (end - start) * (1 - Math.exp(-weight))));
  }
  return Math.min(99, value);
}

function trackPhase(previous, event, now) {
  if (previous?.runId !== event.runId || !previous) return event;
  return { ...event, progressFloor: estimate(previous, now) };
}

function progressInfo({ task, recovery, version, queuePosition, pinned, hasProject, resultError, focus }, now) {
  const phase = task?.phase;
  if (phase === 'queued') return { state: 'queued', title: '排队中', detail: '第 ' + queuePosition + ' 位' };
  if (phase) {
    const value = estimate(task, now);
    const elapsed = task.startedAt ? Math.max(0, now - task.startedAt) : undefined;
    if (task.waitPhase) return { state: 'waiting', title: '正在重连', value, elapsed, detail: '保留当前进度' };
    let title = phases[phase]?.[3] || '正在绘制';
    if (phase === 'drawing' && task.history?.parent) title = '正在绘制修改稿';
    if (phase === 'drafting' && value >= 80) title = '正在修订画面';
    if (task.coverageRepairs && ['drawing', 'drafting'].includes(phase)) title = '正在补绘透明缺口';
    const count = task.history?.steps?.length;
    const age = focus ? now - focus.at : Infinity;
    const justUpdated = phase === 'drafting' && focus?.label && age < (focus.nextLabel ? 4500 : 18000);
    const detail = pinned ? '正在查看历史稿' : justUpdated ? '刚更新 · ' + focus.label
      : phase === 'drafting' && focus?.nextLabel && age < 58500
      ? '下一处 · ' + focus.nextLabel
      : count ? '已保存 ' + count + ' 份稿件' : '';
    return { state: phase, value, title, detail, elapsed };
  }
  if (recovery || task?.status === 'interrupted' || task?.status === 'failed' || task?.error) {
    const paused = task?.status === 'interrupted' || recovery?.reason === 'interrupted';
    return { state: paused ? 'paused' : 'failed', title: paused ? '已暂停' : '绘制未完成',
      value: task?.frozenProgress ?? estimate(recovery, now), elapsed: task?.elapsedMs ?? recovery?.elapsedMs,
      detail: paused ? '可继续绘制' : recovery?.reason === 'quota' ? '额度不足' : task?.error || recovery?.message };
  }
  if (pinned) return { state: 'idle', title: '历史稿预览', detail: pinned.label };
  if (version) {
    const needsWork = version.review?.status === 'needs_work';
    return { state: needsWork || version.adopted || resultError ? 'attention' : 'completed', value: 100,
      title: resultError ? '已保存 · 预览加载失败' : version.adopted ? '已采用 · 未复核' : needsWork ? '已保存 · 待精修' : '绘制完成',
      detail: 'V' + version.number, elapsed: version.elapsedMs };
  }
  return { state: 'idle', title: hasProject ? '准备就绪' : '等待选择项目', detail: hasProject ? '等待绘制' : '' };
}

module.exports = { estimate, trackPhase, progressInfo };
