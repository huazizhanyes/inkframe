const { readSvg } = require('./svg.cjs');
const { renderViews, inspectParts } = require('./drawing-render.cjs');

// IDs refer to the character's own left/right, never screen coordinates.
function armIds(side, extent) {
  const count = { none: 0, upper: 1, forearm: 2, hand: 3 }[extent] ?? 3;
  return ['upper-arm', 'forearm', 'hand'].slice(0, count).map(part => part + '-' + side);
}
function propParts(layers, expected) {
  const decoration = l => /盖钮|盖纽|盖沿|反光|高光|highlight|reflection|(?:lid|cover)[-_](?:knob|rim)|^knob/i.test(l.id + ' ' + l.label);
  const moving = layers.filter(l => l.id !== 'prop-body' && !decoration(l) && (/^prop-moving-/.test(l.id)
    || /(?:^|[-_ ])(?:lid|cover|drawer|door)(?:$|[-_ ])|碗盖|瓶盖|杯盖|壶盖|盒盖|盖面|活动盖|柜门|箱盖|抽屉/i.test(l.id + ' ' + l.label)));
  if (!expected && !moving.length) return null;
  const body = layers.find(l => l.id === 'prop-body') ?? layers.find(l => !moving.includes(l) && !decoration(l)
    && /(?:^|[-_ ])(?:body|bowl|bottle|base|container|pot|cup|box)(?:$|[-_ ])|主体|[瓶杯碗壶盒箱柜]身/i.test(l.id + ' ' + l.label));
  const loose = layers.filter(l => l !== body && decoration(l));
  return { body, moving, loose };
}
function checklist(project, stage, svg) {
  const { type, drawingQuality: quality } = project;
  if (!quality || quality === 'fast' || !stage.image || !['character', 'head', 'prop'].includes(type)) return null;
  const plan = stage.plan?.target === type ? stage.plan : null;
  if (type === 'prop') {
    const parts = propParts(svg ? readSvg(svg).layers : [], plan?.movableProp);
    if (!parts) return null;
    return { arms: [], prop: parts, required: ['主体独显','活动件独显', ...(parts.loose.length ? ['装饰归组'] : [])] };
  }
  const arms = type === 'character' ? ['left', 'right'].map(side => ({
    label: side === 'left' ? '左臂' : '右臂', ids: armIds(side, plan?.[side + 'Arm']),
  })).filter(arm => arm.ids.length) : [];
  const required = [];
  const head = type === 'character' || plan?.scope !== 'part';
  if (head) required.push('头部对照');
  if (type === 'character') {
    required.push('头层可见', '躯干独显', ...arms.map(arm => arm.label + '独显'));
    if (quality === 'animation') required.push(...arms.map(arm => arm.label + '旋转'));
    if (plan?.scope === 'full') required.push('下肢分层');
  }
  return required.length ? { arms, head, required, region: plan?.headBox ?? [] } : null;
}

function coversHead(region, expected) {
  if (!expected.length) return region[2] * region[3] < 0.95;
  const [x, y, w, h] = expected;
  const [l, t, bw, bh] = region;
  const overlap = Math.max(0, Math.min(x+w, l+bw) - Math.max(x, l)) * Math.max(0, Math.min(y+h, t+bh) - Math.max(y, t));
  return overlap >= 0.7*w*h && bw*bh <= 4*w*h;
}
function rotated(ids, rotations) {
  // The shoulder must carry the entire arm. An elbow rotation carries the hand too.
  const turns = id => rotations.filter(item => item.layer === id);
  const samePivot = (a, b) => a.pivot.every((v, i) => v === b.pivot[i]);
  const shared = layers => turns(layers[0]).filter(turn => Math.abs(turn.degrees) >= 15 && Math.abs(turn.degrees) <= 165
    && layers.every(id => turns(id).some(r => r.degrees === turn.degrees && samePivot(r, turn))));
  return shared(ids).some(shoulder => ids.length === 1 || shared(ids.slice(1)).some(elbow => !samePivot(shoulder, elbow)));
}
function recordFrames(list, evidence, frames) {
  const done = new Set(evidence.done);
  for (const frame of frames) {
    if (frame.paired && list.head && coversHead(frame.region, list.region)) done.add('头部对照');
    if (frame.kind === 'pose') {
      for (const arm of list.arms) if (rotated(arm.ids, frame.view.rotations)) done.add(arm.label + '旋转');
    }
  }
  evidence.done = [...done];
}
function reviewChecks(list, prepared, review) {
  if (!list) return review;
  const evidence = prepared.diagnostics?.evidence;
  const done = evidence?.svgHash === prepared.svgHash && evidence?.referenceHash === prepared.referenceHash
    ? list.required.filter(label => evidence?.done?.includes(label)) : [];
  const missing = list.required.filter(label => !done.includes(label));
  return { ...review, checks: { done, missing }, ...(missing.length && { status: 'needs_work' }) };
}

// A full comparison is followed by local checks, not a second model turn.
async function extraViews(svg, list, evidence, compare, signal) {
  const info = readSvg(svg);
  const ids = new Set(info.layers.map(l => l.id));
  const frames = [], warnings = [];
  const jobs = [];
  if (list.head && list.region.length && !evidence.done.includes('头部对照')) {
    const [x, y, w, h] = info.viewBox;
    const [l, t, bw, bh] = list.region;
    const box = [x+l*w, y+t*h, bw*w, bh*h];
    jobs.push(renderViews(svg, { views: [{ kind: 'crop', box }] }, null, signal, compare)
      .then(result => frames.push({ ...result.frames[0], label: '头部对照' })));
  }
  if (list.prop || list.required.includes('躯干独显')) {
    const parts = list.prop ? [] : [{ label: '头层可见', ids: ['head'] }, { label: '躯干独显', ids: ['torso'] }, ...list.arms.map(arm => ({ ...arm, chain: true, label: arm.label + '独显' }))];
    if (list.prop) {
      const { body, moving, loose } = list.prop;
      if (body) parts.push({ label:'主体独显', ids:[body.id] });
      else warnings.push('未识别到独立主体 prop-body');
      if (moving.length && moving.length <= 8) parts.push({ label:'活动件独显', ids:moving.map(l => l.id) });
      else warnings.push('请明确 1 到 8 个 prop-moving- 活动组');
      if (loose.length) warnings.push('请将 ' + loose.slice(0,8).map(l => l.id).join('、') + ' 收回所属部件，不留独立装饰层');
    }
    if (list.required.includes('下肢分层')) parts.push({ label: '下肢分层', ids: ['pelvis', ...['left','right'].flatMap(s => ['thigh-', 'shin-', 'shoe-'].map(p => p+s))] });
    const ready = parts.filter(part => {
      if (evidence.done.includes(part.label)) return false;
      const missing = part.ids.filter(id => !ids.has(id));
      if (missing.length) warnings.push('缺少独立层 ' + missing.join(', '));
      return !missing.length;
    });
    if (ready.length) jobs.push(inspectParts(svg, ready, signal).then(results => {
      results.forEach(({ png, empty, gaps }, index) => {
        const part = ready[index];
        if (empty.length) warnings.push('不可见图层 ' + empty.join(', '));
        else {
          if (gaps.length) warnings.push('疑似关节断开 ' + gaps.join('、'));
          else evidence.done.push(part.label);
          if (part.label !== '头层可见') frames.push({ kind: 'layers', png, label: part.label });
        }
      });
    }));
  }
  for (const job of await Promise.allSettled(jobs)) if (job.status === 'rejected') warnings.push(job.reason.message);
  return { frames, warnings };
}
module.exports = { checklist, recordFrames, reviewChecks, extraViews };
