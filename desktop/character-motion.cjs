const fs = require('node:fs/promises');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { XMLSerializer } = require('@xmldom/xmldom');
const { Resvg } = require('@resvg/resvg-js');
const { GIFEncoder, quantize, applyPalette } = require('gifenc');
const { readSvg } = require('./svg.cjs');
const { transforms } = require('./vector.cjs');
const { createFla } = require('./fla.cjs');

const frameCount = 16;
const defaults = Object.freeze({ stride: 58, lift: 48, speed: 12 });
const serializer = new XMLSerializer();
const serialize = root => serializer.serializeToString(root);
const groups = root => new Map(Array.from(root.childNodes).filter(node => node.nodeType === 1 && node.localName === 'g')
  .map(node => [node.getAttribute('id'), node]));
const roles = {
  thigh: /thigh|upper[-_ ]?leg|leg[-_ ]?upper|大腿/i,
  shin: /shin|calf|lower[-_ ]?leg|leg[-_ ]?lower|小腿|胫/i,
  shoe: /shoe|boot|foot|sock|鞋|袜/i,
  upperArm: /upper[-_ ]?arm|arm[-_ ]?upper|上臂|大臂/i,
  forearm: /forearm|lower[-_ ]?arm|arm[-_ ]?lower|小臂|前臂/i,
  hand: /hand|手/i,
};
const sidePattern = { left: /(?:^|[-_ ])(?:left|screen-left|l)(?:$|[-_ ])|左/i,
  right: /(?:^|[-_ ])(?:right|screen-right|r)(?:$|[-_ ])|右/i };
const finite = (value, minimum, maximum) => Number.isFinite(value) && value >= minimum && value <= maximum;

function settingsOf(value = {}) {
  const settings = { stride: value.stride ?? defaults.stride, lift: value.lift ?? defaults.lift,
    speed: value.speed ?? defaults.speed };
  if (!finite(settings.stride, 0, 100) || !finite(settings.lift, 0, 100) || !finite(settings.speed, 6, 18)) {
    throw new Error('动作参数超出允许范围。');
  }
  return { stride: Math.round(settings.stride), lift: Math.round(settings.lift), speed: Math.round(settings.speed) };
}

function multiply(left, right) {
  const [a, b, c, d, e, f] = left, [g, h, i, j, k, l] = right;
  return [a * g + c * h, b * g + d * h, a * i + c * j, b * i + d * j,
    a * k + c * l + e, b * k + d * l + f];
}

function move(x, y) { return [1, 0, 0, 1, x, y]; }
function rotateAt(x, y, degrees) {
  const angle = degrees * Math.PI / 180, a = Math.cos(angle), b = Math.sin(angle);
  return [a, b, -b, a, x - a * x + b * y, y - b * x - a * y];
}
function matrixText(matrix) { return 'matrix(' + matrix.map(value => Number(value.toFixed(5))).join(' ') + ')'; }
function bboxFor(root, id) {
  const copy = root.cloneNode(true);
  for (const node of Array.from(copy.childNodes)) {
    if (node.nodeType === 1 && node.localName === 'g' && node.getAttribute('id') !== id) copy.removeChild(node);
  }
  const bounds = new Resvg(serialize(copy), { font: { loadSystemFonts: false } }).getBBox();
  if (!bounds || bounds.width <= 0 || bounds.height <= 0) throw new Error('图层「' + id + '」没有可用绘制边界。');
  return { x: bounds.x, y: bounds.y, width: bounds.width, height: bounds.height };
}

function analyze(root, layers) {
  const byId = groups(root);
  const candidates = layers.map(layer => ({ ...layer, text: layer.id + ' ' + layer.label }));
  const found = {};
  for (const [role, expression] of Object.entries(roles)) {
    for (const side of ['left', 'right']) {
      const match = candidates.find(layer => expression.test(layer.text) && sidePattern[side].test(layer.text));
      if (match && byId.has(match.id)) found[role + side[0].toUpperCase() + side.slice(1)] = match.id;
    }
  }
  const missing = ['thighLeft', 'thighRight', 'shinLeft', 'shinRight', 'shoeLeft', 'shoeRight',
    'upperArmLeft', 'upperArmRight', 'forearmLeft', 'forearmRight', 'handLeft', 'handRight']
    .filter(role => !found[role]);
  if (missing.length) throw new Error('暂时无法生成走路动作，缺少可识别的独立图层：' + missing.join('、') + '。');

  const bounds = Object.fromEntries(Object.values(found).map(id => [id, bboxFor(root, id)]));
  const idOf = (role, side) => found[role + side[0].toUpperCase() + side.slice(1)];
  const body = candidates.find(layer => /^(?:torso|body)$|躯干|身体|上衣|毛衣/i.test(layer.text));
  const pelvis = candidates.find(layer => /pelvis|waist|hip|skirt|骨盆|腰胯|裙/i.test(layer.text));
  const head = candidates.find(layer => /head|头|脸/i.test(layer.text) && !/hair|发/i.test(layer.text));
  const hair = candidates.filter(layer => /hair|发|帽/i.test(layer.text));
  const bodyBounds = body && bounds[body.id] || bounds[idOf('thigh', 'left')];
  const center = bodyBounds.x + bodyBounds.width / 2;
  const legs = {}, arms = {};
  for (const side of ['left', 'right']) {
    const thigh = bounds[idOf('thigh', side)], shin = bounds[idOf('shin', side)], shoe = bounds[idOf('shoe', side)];
    const upper = bounds[idOf('upperArm', side)], hand = bounds[idOf('hand', side)];
    const outerLeft = upper.x + upper.width / 2 < center;
    const handLeft = hand.x + hand.width / 2 < center;
    const shoulder = { x: outerLeft ? upper.x + upper.width - 6 : upper.x + 6, y: upper.y + upper.height * 0.06 };
    const elbow = { x: outerLeft ? upper.x + upper.width * 0.18 : upper.x + upper.width * 0.82,
      y: upper.y + upper.height * 0.68 };
    const wrist = { x: handLeft ? hand.x + hand.width * 0.88 : hand.x + hand.width * 0.12,
      y: hand.y + hand.height * 0.12 };
    legs[side] = {
      hip: { x: thigh.x + thigh.width / 2, y: thigh.y + 10 },
      knee: { x: shin.x + shin.width / 2, y: shin.y + 12 },
      ankle: { x: shoe.x + shoe.width / 2, y: shoe.y + shoe.height * 0.08 },
      thigh: idOf('thigh', side), shin: idOf('shin', side), shoe: idOf('shoe', side),
    };
    arms[side] = { shoulder, elbow, wrist, upper: idOf('upperArm', side),
      forearm: idOf('forearm', side), hand: idOf('hand', side) };
  }
  return { found, bounds, legs, arms, center, bob: [body?.id, pelvis?.id, head?.id, ...hair.map(item => item.id)].filter(Boolean) };
}

function poseRoot(source, mapping, index, settings) {
  const pose = source.cloneNode(true), current = groups(pose);
  const phase = index / frameCount * Math.PI * 2;
  const bob = (1 - Math.cos(phase * 2)) * (0.75 + settings.lift * 0.035);
  const rootMove = move(0, bob);
  const matrices = new Map(mapping.bob.map(id => [id, rootMove]));
  const stride = 1 + settings.stride * 0.04;
  for (const side of ['left', 'right']) {
    const offset = side === 'left' ? 0 : Math.PI;
    const step = phase + offset;
    const leg = mapping.legs[side];
    const screenDirection = leg.hip.x < mapping.center ? -1 : 1;
    const hipAngle = Math.sin(step) * stride * -screenDirection;
    const lateral = move(Math.sin(step) * settings.stride * 0.65 * screenDirection, 0);
    const footLift = Math.max(0, Math.sin(step)) * settings.lift * 0.2;
    const kneeAngle = Math.max(0, Math.sin(step)) * (3 + settings.lift * 0.12) * -screenDirection;
    const footAngle = -hipAngle * 0.55 - kneeAngle * 0.35 + Math.sin(step) * 1.5;
    const hip = multiply(lateral, rotateAt(leg.hip.x, leg.hip.y, hipAngle));
    const knee = rotateAt(leg.knee.x, leg.knee.y, kneeAngle);
    const ankle = rotateAt(leg.ankle.x, leg.ankle.y, footAngle);
    matrices.set(leg.thigh, multiply(rootMove, hip));
    const liftedLeg = multiply(hip, move(0, -footLift));
    matrices.set(leg.shin, multiply(rootMove, multiply(liftedLeg, knee)));
    matrices.set(leg.shoe, multiply(rootMove, multiply(multiply(liftedLeg, knee), ankle)));

    const arm = mapping.arms[side], armPhase = step + Math.PI;
    const upperAngle = Math.sin(armPhase) * (2 + settings.stride * 0.09);
    const elbowAngle = Math.sin(armPhase + 0.28) * (1 + settings.stride * 0.045);
    const wristAngle = Math.sin(armPhase + 0.55) * 1.5;
    const shoulder = rotateAt(arm.shoulder.x, arm.shoulder.y, upperAngle);
    const elbow = rotateAt(arm.elbow.x, arm.elbow.y, elbowAngle);
    const wrist = rotateAt(arm.wrist.x, arm.wrist.y, wristAngle);
    matrices.set(arm.upper, multiply(rootMove, shoulder));
    matrices.set(arm.forearm, multiply(rootMove, multiply(shoulder, elbow)));
    matrices.set(arm.hand, multiply(rootMove, multiply(multiply(shoulder, elbow), wrist)));
  }
  for (const [id, matrix] of matrices) {
    const group = current.get(id);
    if (!group) continue;
    const original = group.getAttribute('transform');
    const existing = original ? transforms(original).toArray() : [1, 0, 0, 1, 0, 0];
    group.setAttribute('transform', matrixText(multiply(matrix, existing)));
  }
  return pose;
}

function posesFor(root, mapping, settings) {
  return Array.from({ length: frameCount }, (_, index) => poseRoot(root, mapping, index, settings));
}

function paddedViewBox(viewBox) {
  const horizontal = viewBox[2] * 0.12;
  const vertical = viewBox[3] * 0.015;
  return [viewBox[0] - horizontal, viewBox[1] - vertical,
    viewBox[2] + horizontal * 2, viewBox[3] + vertical * 2];
}

function setMotionViewBox(poses, viewBox) {
  for (const root of poses) root.setAttribute('viewBox', viewBox.join(' '));
}

function animatedSvg(poses, draft) {
  const result = poses[0].cloneNode(true);
  const sourceGroups = groups(result);
  const dynamic = new Set([...draft.mapping.bob,
    ...Object.values(draft.mapping.legs).flatMap(leg => [leg.thigh, leg.shin, leg.shoe]),
    ...Object.values(draft.mapping.arms).flatMap(arm => [arm.upper, arm.forearm, arm.hand])]);
  const poseGroups = poses.map(groups);
  const rules = [];
  let sequence = 0;
  for (const id of dynamic) {
    const group = sourceGroups.get(id);
    if (!group) continue;
    const className = 'ink-walk-' + sequence;
    const matrices = poseGroups.map(frame => frame.get(id)?.getAttribute('transform') || 'matrix(1 0 0 1 0 0)');
    const declarations = matrices.map((matrix, index) => (index / frameCount * 100).toFixed(4) + '%{transform:' + matrix.replaceAll(' ', ',') + '}');
    declarations.push('100%{transform:' + matrices[0].replaceAll(' ', ',') + '}');
    rules.push('@keyframes ' + className + '{' + declarations.join('') + '}');
    group.setAttribute('class', ((group.getAttribute('class') || '') + ' ' + className).trim());
    sequence++;
  }
  const style = result.ownerDocument.createElementNS(result.namespaceURI, 'style');
  style.appendChild(result.ownerDocument.createTextNode(rules.join('\n') + '\n' +
    Array.from({ length: sequence }, (_, index) => '.ink-walk-' + index + '{transform-box:view-box;transform-origin:0 0;animation:ink-walk-' + index + ' ' +
      (frameCount / draft.settings.speed) + 's linear infinite}').join('\n')));
  const defs = Array.from(result.childNodes).find(node => node.nodeType === 1 && node.localName === 'defs');
  if (defs) defs.appendChild(style);
  else result.insertBefore(style, result.firstChild);
  return serialize(result);
}

function gifFor(poses, speed) {
  const gif = GIFEncoder();
  const rendered = poses.map(root => {
    const render = new Resvg(serialize(root), { font: { loadSystemFonts: false } }).render();
    const pixels = Uint8Array.from(render.pixels);
    const palette = quantize(pixels, 255, { format: 'rgba4444', oneBitAlpha: true });
    const transparentIndex = palette.length;
    const bitmap = applyPalette(pixels, palette, 'rgba4444');
    let transparent = false;
    for (let index = 0; index < bitmap.length; index++) {
      if (pixels[index * 4 + 3] < 128) { bitmap[index] = transparentIndex; transparent = true; }
    }
    if (transparent) palette.push([0, 0, 0]);
    return { bitmap, width: render.width, height: render.height, palette, transparent, transparentIndex };
  });
  for (const item of rendered) gif.writeFrame(item.bitmap, item.width, item.height, {
    palette: item.palette, repeat: 0, delay: Math.round(1000 / speed),
    transparent: item.transparent, transparentIndex: item.transparentIndex, dispose: 2,
  });
  gif.finish();
  return Buffer.from(gif.bytes());
}

class CharacterMotionProjects {
  constructor(projects) { this.projects = projects; }
  folder(id) { return path.join(this.projects.directory(id), 'motions'); }
  file(id, draft) {
    if (!/^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i.test(draft ?? '')) throw new Error('动态稿 ID 无效。');
    return path.join(this.folder(id), draft + '.json');
  }
  async source(id, version) {
    const project = await this.projects.get(id);
    const base = project.versions.find(item => item.id === version);
    if (project.type !== 'character' || !base) throw new Error('请从已完成的人物项目创建走路动作。');
    const svg = await fs.readFile(this.projects.versionPath(project, base), 'utf8');
    const artwork = readSvg(svg);
    const mapping = analyze(artwork.root, artwork.layers);
    return { project, base, svg, artwork, mapping };
  }
  async list(id) {
    let entries;
    try { entries = await fs.readdir(this.folder(id)); }
    catch (error) { if (error.code === 'ENOENT') return []; throw error; }
    const drafts = await Promise.all(entries.filter(file => /^[a-f\d-]{36}\.json$/i.test(file))
      .map(file => fs.readFile(path.join(this.folder(id), file), 'utf8').then(JSON.parse)));
    return drafts.filter(item => item.kind === 'character-walk').sort((a, b) => b.updated.localeCompare(a.updated));
  }
  async preview(id, version, input = defaults) {
    const source = await this.source(id, version);
    const settings = settingsOf(input);
    const poses = posesFor(source.artwork.root, source.mapping, settings);
    const viewBox = paddedViewBox(source.artwork.viewBox);
    setMotionViewBox(poses, viewBox);
    return { poses: poses.map(serialize), frames: poses.map((_, index) => index), fps: settings.speed,
      settings, viewBox };
  }
  async save(id, { version, draftId, name, settings: input }) {
    const source = await this.source(id, version);
    if (typeof name !== 'string' || !name.trim() || name.trim().length > 40) throw new Error('请输入有效的动作名称。');
    const settings = settingsOf(input);
    let prior;
    if (draftId) {
      prior = JSON.parse(await fs.readFile(this.file(id, draftId), 'utf8'));
      if (prior.kind !== 'character-walk' || prior.version !== version) throw new Error('动态稿与当前人物版本不匹配。');
    }
    const now = new Date().toISOString();
    const draft = { kind: 'character-walk', id: prior?.id ?? randomUUID(), version, name: name.trim(), settings,
      created: prior?.created ?? now, updated: now };
    await fs.mkdir(this.folder(id), { recursive: true });
    await fs.writeFile(this.file(id, draft.id), JSON.stringify(draft, null, 2), 'utf8');
    return draft;
  }
  async get(id, draftId) {
    const draft = JSON.parse(await fs.readFile(this.file(id, draftId), 'utf8'));
    if (draft.kind !== 'character-walk') throw new Error('动态稿类型无效。');
    return draft;
  }
  async remove(id, draftId) {
    await fs.unlink(this.file(id, draftId));
  }
  async prepareExport(id, draftId, format) {
    if (!['fla', 'svg', 'gif'].includes(format)) throw new Error('动态导出格式无效。');
    const draft = await this.get(id, draftId);
    const source = await this.source(id, draft.version);
    const poses = posesFor(source.artwork.root, source.mapping, settingsOf(draft.settings));
    const viewBox = paddedViewBox(source.artwork.viewBox);
    setMotionViewBox(poses, viewBox);
    const safeName = (source.project.name + '-' + draft.name).replace(/[<>:"/\\|?*\x00-\x1f]/g, '_');
    const filename = safeName + '.' + format;
    const data = format === 'fla'
      ? createFla(poses, viewBox, source.artwork.layers,
        { name: draft.name, fps: draft.settings.speed, poseAt: poses.map((_, index) => index) }, safeName)
      : format === 'gif' ? gifFor(poses, draft.settings.speed)
        : Buffer.from(animatedSvg(poses, { ...draft, mapping: source.mapping }));
    return { filename, format, data: Buffer.from(data) };
  }
}

module.exports = { CharacterMotionProjects, defaults, frameCount, settingsOf, analyze, posesFor, animatedSvg };
