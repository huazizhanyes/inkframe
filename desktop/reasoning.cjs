const effortLabels = { low: '低', medium: '中', high: '高', xhigh: '极高' };
const defaultEffort = 'high';

function modelEfforts(model) {
  const advertised = model?.efforts;
  return advertised?.length
    ? Object.keys(effortLabels).filter(effort => advertised.includes(effort))
    : [defaultEffort];
}

function projectModelBinding(project) {
  const saved = project?.modelBinding;
  if (saved && typeof saved.model === 'string' && saved.model) return saved;
  // A pending operation owns its original model, even if an older build let
  // the toolbar selection change before the request was resumed.
  const pending = project?.drawingRetry;
  if (typeof pending?.model === 'string' && pending.model) {
    return { model: pending.model, effort: pending.effort, legacy: true, pending: true };
  }
  const latest = project?.versions?.find(version => typeof version?.model === 'string' && version.model);
  return latest ? { model: latest.model, effort: latest.effort, legacy: true } : null;
}

function lockedDrawingSelection(task, recovery, connectionId, project) {
  // A saved toolbar override from an earlier version is never a task input.
  const current = task?.phase ? task : recovery && (!recovery.provider || recovery.provider === connectionId) ? recovery : null;
  const binding = projectModelBinding(project);
  const model = binding?.model ?? current?.model;
  if (!model) return null;
  return { model, effort: current?.model === model ? current.effort ?? binding?.effort : binding?.effort };
}

module.exports = { effortLabels, defaultEffort, modelEfforts, projectModelBinding, lockedDrawingSelection };
