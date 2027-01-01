const { XMLSerializer } = require('@xmldom/xmldom');
const { Resvg } = require('@resvg/resvg-js');
const { readSvg } = require('./svg.cjs');
const { children } = require('./vector.cjs');

const frameCount = 6;
const poseFrames = 3;
const blinkFrame = 4;
const fps = 8;
const serializer = new XMLSerializer();
const serialize = node => serializer.serializeToString(node);
const groups = root => new Map(children(root).filter(node => node.localName === 'g')
  .map(node => [node.getAttribute('id'), node]));
const localRef = value => value.match(/^url\(\s*['"]?#([\w:.-]+)['"]?\s*\)$/i)?.[1];
const eyeLayers = layers => layers.filter(({ id, label }) =>
  /(?:^|[-_ ])eyes?(?:[-_ ]|$)/i.test(id) || /^(?:画面)?(?:左|右)?(?:双眼|眼睛|眼部|眼睑|眼|眼白|瞳孔|虹膜)$/.test(label))
  .map(layer => layer.id);

function replaceGroups(root, replacements, ids) {
  const copy = root.cloneNode(true);
  const original = groups(copy);
  for (const id of ids) {
    copy.replaceChild(copy.ownerDocument.importNode(replacements.get(id), true), original.get(id));
  }
  return copy;
}

function localizeGradients(patch, source) {
  const topDefs = children(patch).filter(node => node.localName === 'defs');
  if (!topDefs.length) return;
  const gradients = new Map(topDefs.flatMap(children).map(node => [node.getAttribute('id'), node]));
  if ([...gradients.values()].some(node => !['linearGradient', 'radialGradient'].includes(node.localName)
    || node.hasAttribute('href') || node.hasAttribute('xlink:href'))) {
    throw new Error('动作图层只支持独立的线性或径向渐变。');
  }
  const used = new Set([source, patch].flatMap(root => Array.from(root.getElementsByTagName('*'),
    node => node.getAttribute('id'))));
  for (const [id, layer] of groups(patch)) {
    const names = new Map();
    const defs = patch.ownerDocument.createElementNS(patch.namespaceURI, 'defs');
    for (const node of [layer, ...Array.from(layer.getElementsByTagName('*'))]) {
      for (const attr of Array.from(node.attributes)) {
        const ref = localRef(attr.value);
        if (!gradients.has(ref)) continue;
        if (!names.has(ref)) {
          let name = id + '-motion-' + ref;
          while (used.has(name)) name += '-alt';
          used.add(name);
          names.set(ref, name);
          const gradient = gradients.get(ref).cloneNode(true);
          gradient.setAttribute('id', name);
          defs.appendChild(gradient);
        }
        attr.value = 'url(#' + names.get(ref) + ')';
      }
    }
    if (defs.hasChildNodes()) layer.insertBefore(defs, layer.firstChild);
  }
  for (const defs of topDefs) patch.removeChild(defs);
}

function validatePose(source, artwork, mouth, eyes) {
  if (Buffer.byteLength(artwork) > 512 * 1024) throw new Error('Codex 生成的动作图层超过 512 KB。');
  const patch = readSvg(artwork);
  if (patch.viewBox.some((value, index) => value !== source.viewBox[index])) {
    throw new Error('Codex 返回的动作画布与定稿不同。请重试。');
  }
  const ids = [mouth, ...eyes];
  const changed = groups(patch.root);
  if (changed.size !== ids.length || ids.some(id => !changed.has(id))
      || children(patch.root).some(node => !['g', 'defs', 'title', 'desc'].includes(node.localName))) {
    throw new Error('Codex 必须交付且仅交付选中的嘴型和眼睛图层。');
  }
  localizeGradients(patch.root, source.root);
  const merged = readSvg(serialize(replaceGroups(source.root, changed, ids)));
  const commonDefinitions = new Set(children(merged.root).filter(node => node.localName === 'defs')
    .flatMap(node => Array.from(node.getElementsByTagName('*'), child => child.getAttribute('id'))).filter(Boolean));
  const [x, y, width, height] = source.viewBox;
  const paintable = new Set(['g', 'path', 'rect', 'circle', 'ellipse', 'line', 'polyline', 'polygon',
    'linearGradient', 'radialGradient', 'stop', 'defs', 'title', 'desc']);
  for (const id of ids) {
    const layer = changed.get(id);
    const ownDefinitions = new Set(Array.from(layer.getElementsByTagName('*'), node => node.getAttribute('id')).filter(Boolean));
    for (const node of [layer, ...Array.from(layer.getElementsByTagName('*'))]) {
      if (!paintable.has(node.localName)) throw new Error('动作图层只能使用可编辑的原生形状与渐变。');
      for (const attr of Array.from(node.attributes)) {
        if (attr.localName === 'href' || (attr.localName === 'display' && attr.value === 'none')
          || (attr.localName === 'visibility' && ['hidden', 'collapse'].includes(attr.value))
          || (['clip-path', 'mask', 'filter', 'vector-effect', 'marker-start', 'marker-mid', 'marker-end']
          .includes(attr.localName) && attr.value !== 'none')) {
          throw new Error('动作图层包含 FLA 无法直接编辑的效果或引用。');
        }
        const ref = localRef(attr.value);
        if (ref && !ownDefinitions.has(ref) && !commonDefinitions.has(ref)) {
          throw new Error('动作图层引用了缺失或不在当前图层的渐变：' + ref);
        }
      }
    }
    const renderLayer = root => {
      const isolated = root.cloneNode(true);
      for (const [key, group] of groups(isolated)) if (key !== id) isolated.removeChild(group);
      isolated.setAttribute('width', width);
      isolated.setAttribute('height', height);
      return new Resvg(serialize(isolated), { font: { loadSystemFonts: false },
        fitTo: { mode: width >= height ? 'width' : 'height', value: 480 } });
    };
    const newLayer = renderLayer(merged.root);
    const bounds = newLayer.getBBox();
    const tolerance = 0.5;
    if (!bounds || bounds.width <= 0 || bounds.height <= 0 || bounds.x < x - tolerance || bounds.y < y - tolerance
      || bounds.x + bounds.width > x + width + tolerance || bounds.y + bounds.height > y + height + tolerance) {
      throw new Error('动作图层「' + id + '」为空或超出定稿画布。请重试。');
    }
    const before = renderLayer(source.root).render().pixels;
    const after = newLayer.render().pixels;
    let changedPixels = 0;
    for (let index = 0; index < after.length; index += 4) {
      if (Math.abs(before[index] - after[index]) + Math.abs(before[index + 1] - after[index + 1])
        + Math.abs(before[index + 2] - after[index + 2]) + Math.abs(before[index + 3] - after[index + 3]) > 75) changedPixels++;
    }
    if (changedPixels < Math.max(12, Math.round(bounds.width * bounds.height / (width * height) * 480))) {
      throw new Error('动作图层「' + id + '」的可见变化太小。可以补充动作要求并重试。');
    }
  }
  return serialize(patch.root);
}

function poseRoots(root, draft) {
  const changed = groups(readSvg(draft.artwork).root);
  const speech = replaceGroups(root, changed, [draft.layer]);
  return draft.eyes.length ? [root, speech, replaceGroups(speech, changed, draft.eyes)] : [root, speech];
}

function framePoses(draft) {
  if (Array.isArray(draft.poseAt) && draft.poseAt.length > 0 && draft.poseAt.length <= 240 &&
      draft.poseAt.every(index => Number.isInteger(index) && index >= 0)) return draft.poseAt;
  return Array.from({ length: frameCount }, (_, index) =>
    draft.eyes.length && index === blinkFrame ? 2 : Number(index >= poseFrames));
}

function animatedSvg(roots, draft) {
  const root = roots[0].cloneNode(true);
  const base = groups(root);
  const changes = new Map([[draft.layer, groups(roots[1]).get(draft.layer)]]);
  for (const id of draft.eyes) changes.set(id, groups(roots[2]).get(id));
  const used = new Set([root, ...Array.from(root.getElementsByTagName('*'))].map(node => node.getAttribute('id')).filter(Boolean));
  for (const [id, changed] of changes) {
    const original = base.get(id);
    const alternate = root.ownerDocument.importNode(changed, true);
    const nodes = [alternate, ...Array.from(alternate.getElementsByTagName('*'))];
    const names = new Map();
    for (const node of nodes) {
      const previous = node.getAttribute('id');
      if (!previous) continue;
      let next = previous + '-motion';
      while (used.has(next)) next += '-alt';
      names.set(previous, next);
      used.add(next);
      node.setAttribute('id', next);
    }
    for (const node of nodes) {
      for (const attr of Array.from(node.attributes)) {
        const ref = localRef(attr.value);
        if (names.has(ref)) node.setAttribute(attr.name, 'url(#' + names.get(ref) + ')');
      }
    }
    const start = id === draft.layer ? poseFrames : blinkFrame;
    const end = id === draft.layer ? frameCount : blinkFrame + 1;
    const keyTimes = [0, start / frameCount, ...(end < frameCount ? [end / frameCount] : []), 1];
    const pair = root.ownerDocument.createElementNS(root.namespaceURI, 'g');
    root.replaceChild(pair, original);
    [original, alternate].forEach((layer, index) => {
      const wrap = root.ownerDocument.createElementNS(root.namespaceURI, 'g');
      const animate = root.ownerDocument.createElementNS(root.namespaceURI, 'animate');
      const visible = index === 0 ? ['inline', 'none'] : ['none', 'inline'];
      const values = [visible[0], visible[1], ...(end < frameCount ? [visible[0]] : []), visible[0]];
      wrap.setAttribute('display', visible[0]);
      for (const [key, value] of Object.entries({ attributeName: 'display', values: values.join(';'),
        keyTimes: keyTimes.join(';'), dur: (frameCount / (draft.fps ?? fps)).toFixed(8) + 's',
        calcMode: 'discrete', repeatCount: 'indefinite' })) animate.setAttribute(key, value);
      wrap.appendChild(layer);
      wrap.appendChild(animate);
      pair.appendChild(wrap);
    });
  }
  return serialize(root);
}

module.exports = { frameCount, poseFrames, blinkFrame, fps, eyeLayers, validatePose, poseRoots, framePoses, animatedSvg };
