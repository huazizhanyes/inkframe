const { children, number, pathData, normalizedPath, transforms, paintColor } = require('./vector.cjs');
const { svgPathBbox } = require('svg-path-bbox');
const ref = value => value?.match(/^url[(] *['"]?#([a-zA-Z0-9_.:-]+)['"]? *[)]$/)?.[1];
const identity = [1, 0, 0, 1, 0, 0];
const combine = (a, b) => transforms('').matrix(a).matrix(b).toArray();
const transform = node => transforms(node.getAttribute('transform') || '').toArray();
const ignored = new Set(['defs', 'title', 'desc', 'clipPath', 'mask', 'pattern', 'linearGradient', 'radialGradient', 'symbol']);

// Convert lettering to paths with the same font renderer used by the preview.
// Only ask for outlines. The original transforms, paint and clips stay on
// the exported path and are applied exactly once by the normal pipeline.
function outlineText(root) {
  const texts = Array.from(root.getElementsByTagName('text'));
  if (!texts.length) return;
  const { Resvg } = require('@resvg/resvg-js');
  const { DOMParser, XMLSerializer } = require('@xmldom/xmldom');
  const layout = ['font-family', 'font-size', 'font-weight', 'font-style', 'font-stretch',
    'letter-spacing', 'word-spacing', 'text-anchor', 'dominant-baseline', 'direction', 'writing-mode'];
  const positions = ['x', 'y', 'dx', 'dy', 'rotate', 'textLength', 'lengthAdjust'];
  const svg = root.ownerDocument.createElementNS(root.namespaceURI, 'svg');
  svg.setAttribute('viewBox', root.getAttribute('viewBox'));
  for (const text of texts) {
    if (!text.textContent.trim()) { text.parentNode.removeChild(text); continue; }
    if (children(text).some(n => n.localName === 'tspan')) throw new Error('分段文字需要先转换为轮廓。');
    const label = root.ownerDocument.createElementNS(root.namespaceURI, 'text');
    for (const key of layout) {
      let n = text;
      while (n?.getAttribute && (!n.hasAttribute(key) || n.getAttribute(key) === 'inherit')) n = n.parentNode;
      if (n?.getAttribute) label.setAttribute(key, n.getAttribute(key));
    }
    for (const key of positions) if (text.hasAttribute(key)) label.setAttribute(key, text.getAttribute(key));
    label.textContent = text.textContent;
    svg.appendChild(label);
    const outlines = new Resvg(new XMLSerializer().serializeToString(svg)).toString();
    svg.removeChild(label);
    const paths = new DOMParser().parseFromString(outlines, 'image/svg+xml').getElementsByTagName('path');
    if (!paths.length) throw new Error('无法生成文字轮廓，请检查字体。');
    const path = root.ownerDocument.createElementNS(root.namespaceURI, 'path');
    for (const a of Array.from(text.attributes)) {
      if (!positions.includes(a.name) && !layout.includes(a.name)) path.setAttributeNS(a.namespaceURI, a.name, a.value);
    }
    path.setAttribute('d', Array.from(paths, n => n.getAttribute('d')).join(' '));
    text.parentNode.replaceChild(path, text);
  }
}

// Work on an expanded export copy. Regions live in document space and are
// mapped back to each leaf so stroke weights stay in local units.
function cutArtwork(root) {
  const nodes = Array.from(root.getElementsByTagName('*'));
  const defs = new Map(nodes.map(n => [n.getAttribute('id'), n]).filter(([id]) => id));
  if (![root, ...nodes].some(n => n.hasAttribute('clip-path') || n.hasAttribute('mask') || n.localName === 'pattern' || n.hasAttribute('stroke-dasharray'))) return;
  const paper = require('paper');
  if (!paper.project) paper.setup([1, 1]);
  const element = tag => root.ownerDocument.createElementNS(root.namespaceURI, tag);
  const compound = (d, rule) => new paper.CompoundPath({ pathData: d, fillRule: rule || 'nonzero', insert: false });
  const op = { insert: false };
  const soft = () => { throw new Error('软遮罩无法无损转换为形状，请改用实际边界或另存 SVG 1.1。'); };
  let budget = 100000, serial = 0;
  const fades = new WeakMap();
  function defineGradient(gradient) {
    let id;
    do { id = 'cut-gradient-' + ++serial; } while (defs.has(id));
    gradient.setAttribute('id', id);
    for (const child of children(gradient)) child.removeAttribute('id');
    const container = element('defs');
    container.appendChild(gradient);
    root.appendChild(container);
    return 'url(#' + id + ')';
  }
  // Map a linear gradient's unit interval to document coordinates. This
  // also works for rotated groups and non-square object bounding boxes.
  function readFade(gradient, matrix, data, alphaOnly) {
    if (gradient.localName !== 'linearGradient' || (gradient.getAttribute('spreadMethod') || 'pad') !== 'pad') soft();
    const relative = gradient.getAttribute('gradientUnits') !== 'userSpaceOnUse';
    const fraction = (node, key, fallback) => {
      const raw = node.getAttribute(key);
      return raw?.endsWith('%') ? parseFloat(raw) / 100 : number(node, key, fallback);
    };
    const m = transforms('').matrix(matrix);
    if (relative) {
      const [x, y, r, b] = svgPathBbox(data);
      m.translate(x, y).scale(r - x, b - y);
    }
    const [x, y, r, b] = ['x1', 'y1', 'x2', 'y2'].map(key => {
      if (!relative && (gradient.getAttribute(key)?.endsWith('%') || key === 'x2' && !gradient.hasAttribute(key))) soft();
      return fraction(gradient, key, key === 'x2' ? 1 : 0);
    });
    const length = Math.hypot(r - x, b - y);
    if (!length) soft();
    m.matrix(transforms(gradient.getAttribute('gradientTransform') || '').toArray()).translate(x, y)
      .rotate(Math.atan2(b - y, r - x) * 180 / Math.PI, 0, 0).scale(length, length);
    let offset = 0;
    const stops = children(gradient).filter(n => n.localName === 'stop').map(n => {
      const color = paintColor(n.getAttribute('stop-color') || 'black');
      if (!color || !alphaOnly && !/^#([0-9a-f]{2})\1\1$/.test(color.hex)) soft();
      offset = Math.max(offset, Math.min(1, fraction(n, 'offset', 0)));
      const opacity = color.alpha * Math.min(1, Math.max(0, fraction(n, 'stop-opacity', 1)));
      return { offset, opacity: opacity * (alphaOnly ? 1 : parseInt(color.hex.slice(1, 3), 16) / 255) };
    });
    if (!stops.length || !new paper.Matrix(...m.toArray()).isInvertible()) soft();
    return { matrix: m.toArray(), stops };
  }

  function fadePaint(fade, matrix, paint, path, stroke, rule, emit) {
    const local = new paper.Matrix(...matrix).inverted().append(new paper.Matrix(...fade.matrix));
    const color = paintColor(paint);
    if (color) {
      const gradient = element('linearGradient');
      gradient.setAttribute('gradientUnits', 'userSpaceOnUse');
      gradient.setAttribute('gradientTransform', 'matrix(' + local.values.join(' ') + ')');
      gradient.setAttribute('x2', '1');
      for (const { offset, opacity } of fade.stops) {
        const stop = element('stop');
        stop.setAttribute('offset', String(offset));
        stop.setAttribute('stop-color', color.hex);
        stop.setAttribute('stop-opacity', String(opacity * color.alpha));
        gradient.appendChild(stop);
      }
      emit(path, defineGradient(gradient), 1);
      return;
    }
    // Independent color and opacity gradients cannot share a single XFL
    // matrix. Composite nested coverage levels. Adjacent strips would
    // leave antialiased seams between them, especially at high opacity.
    if (stroke) soft();
    const area = compound(path, rule).transform(local.inverted());
    const { left, right, top, bottom } = area.bounds;
    const stops = [{ offset: Math.min(left, 0) - 1, opacity: fade.stops[0].opacity }, ...fade.stops,
      { offset: Math.max(right, 1) + 1, opacity: fade.stops.at(-1).opacity }];
    const levels = 32;
    for (let level = 0; level < levels; level++) {
      const threshold = (level + .5) / levels;
      let start = stops[0].offset;
      for (let i = 1; i < stops.length; i++) {
        const a = stops[i - 1], b = stops[i];
        const from = a.opacity >= threshold, to = b.opacity >= threshold;
        if (!from && !to) continue;
        const cross = from === to ? b.offset
          : a.offset + (b.offset - a.offset) * (threshold - a.opacity) / (b.opacity - a.opacity);
        if (!from) start = cross;
        if (to && i < stops.length - 1) continue;
        const end = to ? b.offset : cross;
        if (end <= left || start >= right || start >= end) continue;
        if (--budget < 0) throw new Error('渐变分段过多。');
        const band = compound(`M${start} ${top - 1}H${end}V${bottom + 1}H${start}Z`);
        const piece = area.intersect(band, op);
        if (!piece.isEmpty()) emit(piece.transform(local).pathData, paint, 1 / (levels - level));
      }
    }
  }
  function region(def, matrix, mask) {
    if (!def || def.localName !== (mask ? 'mask' : 'clipPath')) throw new Error('无效的裁切或遮罩引用。');
    if (def.getAttribute(mask ? 'maskContentUnits' : 'clipPathUnits') === 'objectBoundingBox') throw new Error('暂不支持相对包围盒裁切。');
    let result = compound(''), fade;
    function visit(n, parent, color, rule) {
      if (['title','desc'].includes(n.localName) || n.getAttribute('display') === 'none' || n.getAttribute('visibility') === 'hidden') return;
      if (n.hasAttribute('clip-path') || n.hasAttribute('mask')) throw new Error('裁切定义内不能再引用遮罩。');
      const m = combine(parent, transform(n));
      color = n.getAttribute('fill') || color;
      rule = n.getAttribute(mask ? 'fill-rule' : 'clip-rule') || rule;
      if (mask && (['opacity','fill-opacity'].some(k => Number(n.getAttribute(k) ?? 1) !== 1) || (n.getAttribute('stroke') || 'none') !== 'none')) soft();
      if (n === def || n.localName === 'g') return children(n).forEach(c => visit(c, m, color, rule));
      if (mask && color === 'none') return;
      const data = pathData(n);
      if (!data || n.localName === 'line') return;
      const paint = mask && paintColor(color);
      const gradient = mask && defs.get(ref(color));
      if (gradient && n.parentNode === def && children(def).length === 1) {
        fade = readFade(gradient, m, data, def.getAttribute('mask-type') === 'alpha');
      } else if (mask && (paint?.alpha !== 1 || !['#ffffff','#000000'].includes(paint.hex))) soft();
      const part = compound(normalizedPath(data, m).toString(), rule);
      if (mask && paint?.hex === '#000000' && def.getAttribute('mask-type') !== 'alpha') result = result.subtract(part, op);
      else result = result.isEmpty() ? part : result.unite(part, op);
    }
    visit(def, matrix, 'black', 'nonzero');
    if (mask && def.getAttribute('maskUnits') === 'userSpaceOnUse' && ['x','y','width','height'].every(k => def.hasAttribute(k))) {
      const box = element('rect');
      for (const k of ['x','y','width','height']) box.setAttribute(k, def.getAttribute(k));
      result = result.intersect(compound(normalizedPath(pathData(box), matrix).toString()), op);
    }
    if (fade) fades.set(result, fade);
    return result;
  }
  // Split before clipping so gaps stay aligned with the uncut path.
  function dashed(data, props) {
    const value = props['stroke-dasharray'];
    if (value === 'none') return data;
    const lengths = value.trim().split(/[ ,]+/).map(v => Number(v.replace(/px$/, '')));
    if (lengths.length % 2) lengths.push(...lengths);
    const offset = Number(props['stroke-dashoffset'].replace(/px$/, ''));
    if (!Number.isFinite(offset) || lengths.some(n => !Number.isFinite(n) || n < 0)) throw new Error('虚线间距无效。');
    const period = lengths.reduce((sum, n) => sum + n, 0);
    if (!period) return data;
    let output = '';
    for (let line of compound(data).removeChildren()) {
      if (line.closed) line.splitAt(0);
      let start = -((offset % period + period) % period);
      for (let i = 0; line; i++) {
        if (--budget < 0) throw new Error('虚线段过多。');
        const size = lengths[i % lengths.length];
        const step = start + size;
        start = Math.min(0, step);
        if (step <= 0) continue;
        const rest = step < line.length - 1e-7 ? line.splitAt(step) : null;
        if (i % 2 === 0) output += line.pathData;
        line = rest;
      }
    }
    return output;
  }
  function crop(data, matrix, clips, rule, stroke) {
    const inverse = new paper.Matrix(...matrix).inverted();
    if (!inverse) throw new Error('裁切变换不可逆。');
    let art = compound(data, rule);
    for (const clip of clips) {
      if (clip.isEmpty()) return '';
      const local = clip.clone(false).transform(inverse);
      if (!art.bounds.intersects(local.bounds, 1e-7)) return '';
      if (stroke) {
        // Keep only the original centerline, never stroke the cut edge.
        const pieces = art.removeChildren().map(line => line.intersect(local, { insert: false, trace: false }).pathData);
        art = compound(pieces.join(''));
      } else art = art.intersect(local, op);
      if (art.isEmpty()) return '';
    }
    return art.pathData;
  }
  const active = new Set();
  function tiles(def, data, matrix, clips, props, group) {
    if (active.has(def) || def.getAttribute('patternUnits') !== 'userSpaceOnUse' || def.getAttribute('patternContentUnits') === 'objectBoundingBox'
      || ['viewBox','href','xlink:href'].some(k => def.hasAttribute(k))) throw new Error('暂不支持该重复纹理。');
    const w = number(def, 'width'), h = number(def, 'height'), x = number(def, 'x'), y = number(def, 'y');
    if (w <= 0 || h <= 0) return;
    const pattern = transforms(def.getAttribute('patternTransform') || '').toArray();
    const inverse = new paper.Matrix(...pattern).inverted();
    if (!inverse) throw new Error('纹理变换不可逆。');
    const outline = compound(data, props['fill-rule']);
    const bounds = outline.clone(false).transform(inverse).bounds;
    const left = Math.floor((bounds.left-x)/w), top = Math.floor((bounds.top-y)/h);
    const right = Math.ceil((bounds.right-x)/w), bottom = Math.ceil((bounds.bottom-y)/h);
    if (![left,top,right,bottom].every(Number.isSafeInteger) || (right-left)*(bottom-top) > 4096) throw new Error('重复纹理过多。');
    active.add(def);
    const boundary = outline.transform(new paper.Matrix(...matrix));
    for (let i = top; i < bottom; i++) for (let j = left; j < right; j++) {
      const offset = transforms('').matrix(pattern).translate(x+j*w, y+i*h).toArray();
      const m = combine(matrix, offset);
      const tile = element('g');
      tile.setAttribute('transform', 'matrix(' + offset.join(' ') + ')');
      tile.setAttribute('fill', def.getAttribute('fill') || 'black');
      tile.setAttribute('stroke', def.getAttribute('stroke') || 'none');
      tile.setAttribute('opacity', props['fill-opacity']);
      tile.setAttribute('fill-opacity', '1');
      const box = compound('M0 0H'+w+'V'+h+'H0Z').transform(new paper.Matrix(...m));
      for (const child of children(def)) {
        const copy = child.cloneNode(true);
        for (const n of [copy, ...Array.from(copy.getElementsByTagName('*'))]) n.removeAttribute('id');
        tile.appendChild(copy);
      }
      walk(tile, matrix, [...clips, boundary, box], defaults);
      if (tile.firstChild) group.appendChild(tile);
    }
    active.delete(def);
  }
  const defaults = { fill: 'black', stroke: 'none', 'fill-rule': 'nonzero', 'fill-opacity': '1', 'stroke-dasharray': 'none', 'stroke-dashoffset': '0' };
  function walk(n, parent, clips, inherited) {
    if (ignored.has(n.localName)) return;
    if (--budget < 0) throw new Error('展开后图形过多。');
    const props = { ...inherited };
    for (const key of Object.keys(props)) if (n.hasAttribute(key) && n.getAttribute(key) !== 'inherit') props[key] = n.getAttribute(key);
    // Keep the inherited values in props only. Neither the split fill nor
    // the shortened stroke should receive the original dash pattern again.
    n.removeAttribute('stroke-dasharray');
    n.removeAttribute('stroke-dashoffset');
    const matrix = combine(parent, transform(n));
    for (const key of ['clip-path','mask']) {
      const value = n.getAttribute(key);
      if (value && value !== 'none') clips = [...clips, region(defs.get(ref(value)), matrix, key === 'mask')];
      n.removeAttribute(key);
    }
    const pattern = defs.get(ref(props.fill))?.localName === 'pattern';
    if (n.localName === 'g' || n.localName === 'svg') {
      if (pattern) n.removeAttribute('fill');
      for (const child of children(n)) {
        try { walk(child, matrix, clips, props); }
        catch (error) { if (n !== root) throw error; throw new Error('图层「' + child.getAttribute('id') + '」' + error.message); }
      }
      return;
    }
    if (!clips.length && !pattern && props['stroke-dasharray'] === 'none') return;
    const data = pathData(n);
    if (!data) return n.parentNode.removeChild(n);
    const d = normalizedPath(data).toString();
    const group = element('g');
    for (const a of Array.from(n.attributes)) {
      if (!['d','x','y','width','height','cx','cy','rx','ry','r','x1','x2','y1','y2','points','fill','stroke'].includes(a.name)) group.setAttributeNS(a.namespaceURI, a.name, a.value);
    }
    function emit(key, path) {
      if (!path) return;
      let paint = props[key];
      const gradient = defs.get(ref(paint));
      if (gradient && gradient.localName.endsWith('Gradient') && gradient.getAttribute('gradientUnits') !== 'userSpaceOnUse') {
        const [x,y,r,b] = svgPathBbox(d);
        const clone = gradient.cloneNode(true);
        clone.setAttribute('gradientUnits','userSpaceOnUse');
        clone.setAttribute('gradientTransform','translate('+x+' '+y+') scale('+(r-x)+' '+(b-y)+') '+(gradient.getAttribute('gradientTransform') || ''));
        const coords = clone.localName === 'linearGradient' ? { x1:0,y1:0,x2:1,y2:0 } : { cx:.5,cy:.5,r:.5,fx:null,fy:null };
        for (const [k,v] of Object.entries(coords)) {
          const raw = clone.getAttribute(k);
          if (raw?.endsWith('%')) clone.setAttribute(k, String(parseFloat(raw)/100));
          else if (raw === null && v !== null) clone.setAttribute(k, String(v));
        }
        paint = defineGradient(clone);
      }
      function add(data, value, opacity) {
        const leaf = element('path');
        leaf.setAttribute('d', data);
        leaf.setAttribute(key, value);
        if (opacity !== 1) leaf.setAttribute('opacity', String(opacity));
        leaf.setAttribute(key === 'fill' ? 'stroke' : 'fill', 'none');
        if (key === 'stroke') {
          leaf.setAttribute('stroke-dasharray', 'none');
          if (n.hasAttribute('vector-effect')) leaf.setAttribute('vector-effect', n.getAttribute('vector-effect'));
        }
        group.appendChild(leaf);
      }
      const activeFades = clips.map(clip => fades.get(clip)).filter(Boolean);
      if (activeFades.length > 1) soft();
      if (activeFades.length) fadePaint(activeFades[0], matrix, paint, path, key === 'stroke', props['fill-rule'], add);
      else add(path, paint, 1);
    }
    if (pattern) tiles(defs.get(ref(props.fill)), d, matrix, clips, props, group);
    else if (props.fill !== 'none' && n.localName !== 'line') {
      emit('fill', clips.length ? crop(d, matrix, clips, props['fill-rule'], false) : d);
    }
    if (props.stroke !== 'none') {
      const line = dashed(d, props);
      if (line) emit('stroke', clips.length ? crop(line, matrix, clips, props['fill-rule'], true) : line);
    }
    if (group.firstChild) n.parentNode.replaceChild(group, n);
    else n.parentNode.removeChild(n);
  }
  walk(root, identity, [], defaults);
  for (const n of nodes) {
    if (['clipPath','mask','pattern'].includes(n.localName)) n.parentNode?.removeChild(n);
    n.removeAttribute('clip-path');
    n.removeAttribute('mask');
  }
}

module.exports = { cutArtwork, outlineText };
