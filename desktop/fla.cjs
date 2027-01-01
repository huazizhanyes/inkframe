const { randomUUID } = require('node:crypto');
const { zipSync, strToU8 } = require('fflate');
const { svgPathBbox } = require('svg-path-bbox');
const { children, number, pathData, normalizedPath, paintColor, transforms } = require('./vector.cjs');
const { frameCount, framePoses } = require('./motion.cjs');
const namespaces = 'xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" xmlns="http://ns.adobe.com/xfl/2008/"';
const frame = (index, duration, shapes) => `<DOMFrame index="${index}" duration="${duration}" keyMode="9728"><elements>${shapes}</elements></DOMFrame>`;

const xml = value => String(value).replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' })[char]);
const round = value => Number(value.toFixed(7));
const localRef = value => value?.match(/^url\(\s*['"]?#([^)'"]+)['"]?\s*\)$/)?.[1];
const matrix = values => '<matrix><Matrix ' + ['a', 'b', 'c', 'd', 'tx', 'ty']
  .map((key, index) => key + '="' + round(values[index]) + '"').join(' ') + '/></matrix>';
const alpha = (node, key, fallback = 1) => {
  const raw = node.getAttribute(key);
  if (raw === null) return fallback;
  const value = raw.endsWith('%') ? Number(raw.slice(0, -1)) / 100 : Number(raw);
  if (!Number.isFinite(value)) throw new Error('无效的 ' + key + '。');
  return Math.max(0, Math.min(1, value));
};

function gradientPaint(node, bounds, opacity, placement) {
  const objectBox = node.getAttribute('gradientUnits') !== 'userSpaceOnUse';
  const [left, top, right, bottom] = bounds;
  const w = right - left, h = bottom - top;
  if (objectBox && (!w || !h)) return '';
  if (node.hasAttribute('href') || node.hasAttribute('xlink:href')) throw new Error('暂不支持引用式渐变。');
  const radial = node.localName === 'radialGradient';
  const coordinate = (key, fallback) => {
    const raw = node.getAttribute(key);
    if (raw === null && (objectBox || fallback === 0)) return fallback;
    if (objectBox) return alpha(node, key, fallback);
    if (raw === null || raw.endsWith('%')) throw new Error('用户坐标渐变需要明确的数值坐标。');
    return number(node, key);
  };
  const mapping = transforms((objectBox ? `translate(${left} ${top}) scale(${w} ${h}) ` : '')
    + (node.getAttribute('gradientTransform') ?? ''));
  let spread = node.getAttribute('spreadMethod') ?? 'pad';
  if (!['pad', 'reflect', 'repeat'].includes(spread)) spread = 'pad';
  let focal = '';
  if (radial) {
    const x = coordinate('cx', 0.5), y = coordinate('cy', 0.5), radius = coordinate('r', 0.5);
    const fx = node.hasAttribute('fx') ? coordinate('fx', x) : x;
    const fy = node.hasAttribute('fy') ? coordinate('fy', y) : y;
    if (node.hasAttribute('fr') && number(node, 'fr')) throw new Error('暂不支持带起始半径的径向渐变。');
    mapping.translate(x, y).rotate(Math.atan2(fy - y, fx - x) * 180 / Math.PI, 0, 0).scale(radius / 819.2, radius / 819.2);
    if (radius <= 0) return '';
    focal = ' focalPointRatio="' + round(Math.min(0.999, Math.hypot(fx - x, fy - y) / radius)) + '"';
  } else {
    const x = coordinate('x1', 0), y = coordinate('y1', 0);
    const x2 = coordinate('x2', 1), y2 = coordinate('y2', 0);
    const length = Math.hypot(x2 - x, y2 - y);
    if (length <= 0) return '';
    mapping.translate((x + x2) / 2, (y + y2) / 2)
      .rotate(Math.atan2(y2 - y, x2 - x) * 180 / Math.PI, 0, 0).scale(length / 1638.4, length / 1638.4);
  }
  let ratio = 0;
  const entries = children(node).filter(child => child.localName === 'stop').map(stop => {
    ratio = Math.max(ratio, alpha(stop, 'offset', 0));
    const color = paintColor(stop.getAttribute('stop-color') ?? 'black');
    if (!color) throw new Error('无法识别渐变颜色。');
    return `<GradientEntry color="${color.hex}" alpha="${round(color.alpha * opacity * alpha(stop, 'stop-opacity'))}" ratio="${ratio}"/>`;
  });
  if (!entries.length) return '';
  const name = radial ? 'RadialGradient' : 'LinearGradient';
  const paintMatrix = placement ? transforms('').matrix(placement).matrix(mapping.toArray()) : mapping;
  return `<${name} spreadMethod="${spread}"${focal}>${matrix(paintMatrix.toArray())}${entries.join('')}</${name}>`;
}

// Animate fills a specific side of each edge. SVG chooses the filled region by
// winding, so even-odd holes may run in exactly the same direction as the rim.
function editableEdges(path, filled, stroked, rule) {
  if (!filled) return edgeGeometry(path, false, stroked, false);
  const contours = [];
  let current, start;
  for (const segment of path.segments) {
    const [op, ...args] = segment;
    if (op === 'M') {
      start = args;
      contours.push({ segments: [], points: [start], area: 0 });
    }
    const contour = contours.at(-1);
    contour.segments.push(segment);
    const end = op === 'Z' ? start : op === 'H' ? [args[0], current[1]]
      : op === 'V' ? [current[0], args[0]] : args.slice(-2);
    // Sample only for orientation and containment. Export the actual curves.
    if (op === 'C' || op === 'Q') {
      for (let i = 1; i < 8; i++) {
        const t = i / 8, u = 1 - t;
        contour.points.push([0, 1].map(k => op === 'C'
          ? u ** 3 * current[k] + 3 * u * u * t * args[k] + 3 * u * t * t * args[k + 2] + t ** 3 * end[k]
          : u * u * current[k] + 2 * u * t * args[k] + t * t * end[k]));
      }
    }
    if (op !== 'M') contour.points.push(end);
    current = end;
  }
  for (const c of contours) {
    let prev = c.points.at(-1);
    c.left = c.right = prev[0];
    c.top = c.bottom = prev[1];
    for (const p of c.points) {
      c.left = Math.min(c.left, p[0]); c.right = Math.max(c.right, p[0]);
      c.top = Math.min(c.top, p[1]); c.bottom = Math.max(c.bottom, p[1]);
      c.area += prev[0] * p[1] - prev[1] * p[0];
      prev = p;
    }
  }
  let checks = 0;
  return contours.map(c => {
    const [x, y] = c.points[0];
    let winding = 0;
    for (const outer of contours) {
      if (++checks > 4000000) throw new Error('复合轮廓过于复杂，请拆分路径。');
      // Compound roofs, leaves etc. may start inside a neighbour and then
      // extend beyond it. Only a wholly contained contour can form a hole.
      if (c.left < outer.left || c.right > outer.right || c.top < outer.top || c.bottom > outer.bottom) continue;
      if (Math.abs(outer.area) <= Math.abs(c.area)) continue;
      let inside = false, prev = outer.points.at(-1);
      checks += outer.points.length;
      for (const [px, py] of outer.points) {
        if ((py > y) !== (prev[1] > y) && x < px + (prev[0] - px) * (y - py) / (prev[1] - py)) inside = !inside;
        prev = [px, py];
      }
      if (inside) winding += Math.sign(outer.area);
    }
    const hole = rule === 'evenodd' ? winding % 2 !== 0 : winding !== 0;
    const boundary = rule === 'evenodd' || !winding || winding + Math.sign(c.area) === 0;
    return boundary || stroked ? edgeGeometry(c, boundary && filled, stroked, (c.area < 0) !== hole) : '';
  }).join('');
}

function edgeGeometry(path, filled, stroked, reverse) {
  let current = [0, 0];
  let start = [0, 0];
  const edge = [];
  const cubics = [];
  const twips = point => point.map(value => {
    if (!Number.isFinite(value) || Math.abs(value) > 1000000) throw new Error('SVG 坐标超出 FLA 支持范围。');
    return Math.round(value * 20);
  });
  const same = (a, b) => a[0] === b[0] && a[1] === b[1];
  let implicit = false;
  const close = () => {
    if (implicit && filled && !same(current, start)) edge.push({ data: '!' + twips(current).join(' ') + '|' + twips(start).join(' '), stroke: false });
  };
  function cubic(points, depth = 0) {
    const [a, b, c, d] = points;
    const q = a.map((v, i) => (3 * (b[i] + c[i]) - v - d[i]) / 4);
    const error = Math.hypot(...a.map((v, i) => (d[i] - v + 3 * (b[i] - c[i])) * 0.0482));
    if (error > 0.4 && depth < 8) {
      const mid = (m, n) => m.map((value, i) => (value + n[i]) / 2);
      const ab = mid(a, b), bc = mid(b, c), cd = mid(c, d);
      const u = mid(ab, bc), v = mid(bc, cd), half = mid(u, v);
      cubic([a, ab, u, half], depth + 1);
      cubic([half, v, cd, d], depth + 1);
      return;
    }
    const [from, control1, control2, to] = points.map(twips);
    const quad = twips(q);
    edge.push({ data: `!${from.join(' ')}[${quad.join(' ')} ${to.join(' ')}`, stroke: true });
    cubics.push(`<Edge cubics="!${from.join(' ')}(;${control1.join(',')} ${control2.join(',')} ${to.join(',')}q${from.join(' ')}Q${quad.join(' ')}q${to.join(' ')});"/>`);
  }
  for (const [command, ...args] of path.segments) {
    if (command === 'M') {
      close();
      current = start = args;
      implicit = true;
      continue;
    }
    const to = command === 'Z' ? start : command === 'H' ? [args[0], current[1]]
      : command === 'V' ? [current[0], args[0]] : args.slice(-2);
    if (command === 'C') cubic([current, args.slice(0, 2), args.slice(2, 4), to]);
    else if (command === 'Q' || !same(current, to)) {
      const prefix = '!' + twips(current).join(' ');
      const operation = command === 'Q' ? '[' + twips(args.slice(0, 2)).join(' ') + ' ' : '|';
      edge.push({ data: prefix + operation + twips(to).join(' '), stroke: true });
    }
    current = to;
  }
  close();
  const fill = filled ? ` fillStyle${reverse ? 0 : 1}="${filled}"` : '';
  const ordinary = edge.filter(piece => piece.stroke).map(piece => piece.data).join('');
  const closure = edge.filter(piece => !piece.stroke).map(piece => piece.data).join('');
  return (ordinary ? `<Edge${fill}${stroked ? ' strokeStyle="' + stroked + '"' : ''} edges="${ordinary}"/>` : '')
    + (closure ? `<Edge${fill} edges="${closure}"/>` : '') + cubics.join('');
}

const defaults = { fill: 'black', stroke: 'none', color: 'black', display: 'inline', visibility: 'visible',
  'fill-opacity': '1', 'stroke-opacity': '1', 'stroke-width': '1', 'stroke-linecap': 'butt',
  'stroke-linejoin': 'miter', 'stroke-miterlimit': '4', 'fill-rule': 'nonzero',
  'stroke-dasharray': 'none', 'paint-order': 'normal' };

// Animate merges all loose edges in a frame into a single shape. Giving
// each path its own style table loses colors even for disjoint artwork.
function shapeXml(parts, placement) {
  const fills = new Map(), strokes = new Map();
  function index(styles, value) {
    if (!value) return 0;
    if (!styles.has(value)) styles.set(value, styles.size + 1);
    return styles.get(value);
  }
  function styles(entries, name, tag) {
    if (!entries.size) return '';
    return '<' + name + '>' + Array.from(entries, ([paint, id]) =>
      `<${tag} index="${id}">${paint}</${tag}>`).join('') + '</' + name + '>';
  }
  const edges = parts.map(({ path, fill, stroke, rule }) => {
    const f = index(fills, fill), s = index(strokes, stroke);
    return placement ? edgeGeometry(path, f, s, false) : editableEdges(path, f, s, rule);
  }).join('');
  if (!edges) return '';
  return (placement ? '<DOMShape isDrawingObject="true">' + matrix(placement) : '<DOMShape>')
    + styles(fills, 'fills', 'FillStyle') + styles(strokes, 'strokes', 'StrokeStyle')
    + '<edges>' + edges + '</edges></DOMShape>';
}

// Slanted strokes and foliage often have overlapping rectangular bounds
// even when the actual shapes are far apart. Test a few more axes before
// making another layer. Include curve controls so the bounds are conservative.
const axes = Array.from({ length: 12 }, (_, i) => [Math.cos(i * Math.PI / 12), Math.sin(i * Math.PI / 12)]);
function projections(part) {
  const bounds = axes.map(() => [Infinity, -Infinity]);
  const pad = part.width / 2 + 0.1;
  part.path.iterate(([op, ...args], _index, x, y) => {
    if (op === 'H') args.push(y);
    if (op === 'V') args.unshift(x);
    for (let i = 0; i < args.length; i += 2) {
      for (let j = 0; j < axes.length; j++) {
        const p = axes[j][0] * args[i] + axes[j][1] * args[i + 1];
        bounds[j][0] = Math.min(bounds[j][0], p - pad);
        bounds[j][1] = Math.max(bounds[j][1], p + pad);
      }
    }
  });
  return bounds;
}

function overlaps(a, b) {
  for (let i = 0; i < a.length; i++) {
    if (a[i][1] < b[i][0] || b[i][1] < a[i][0]) return false;
  }
  return true;
}

// Put each item immediately above its highest overlapping predecessor.
// A single SVG layer can require several native layers.
function shapeRows(parts) {
  const rows = [];
  for (const part of parts) {
    const box = projections(part);
    let i = rows.length;
    while (i && !rows[i - 1].boxes.some(q => overlaps(q, box))) i--;
    const row = rows[i] ??= { boxes: [], parts: [] };
    row.boxes.push(box);
    row.parts.push(part);
  }
  return rows.map(row => row.parts);
}

const wrapGroup = content => content ? '<DOMGroup><members>' + content + '</members></DOMGroup>' : '';

function groupedShapes(items) {
  const output = [];
  let parts = [];
  function flush() {
    // A bare fill and a bare line can share the group's bottom plane,
    // since neither can overwrite the other's style table.
    const rows = shapeRows(parts);
    const pair = !output.length && rows.length === 2
      && rows[0].every(p => !p.stroke) && rows[1].every(p => !p.fill);
    for (const row of rows) {
      const shape = shapeXml(row);
      if (shape) output.push(!output.length || pair ? shape : wrapGroup(shape));
    }
    parts = [];
  }
  for (const item of items) {
    if (typeof item === 'string') {
      flush();
      output.push(item);
    } else parts.push(item);
  }
  flush();
  return wrapGroup(output.join(''));
}

function svgLayers(root, viewBox, grouped, editable = false) {
  const [x, y] = viewBox;
  const definitions = new Map(Array.from(root.getElementsByTagName('*'))
    .map(node => [node.getAttribute('id'), node]).filter(([id]) => id));
  const activeReferences = new Set();
  let referenceCount = 0;

  function drawUse(node, mapping, render) {
    const href = node.getAttribute('href') ?? node.getAttribute('xlink:href');
    const target = href?.startsWith('#') && definitions.get(href.slice(1));
    if (!target) throw new Error('找不到 <use> 引用的本地图形。');
    if (activeReferences.has(target)) throw new Error('<use> 包含循环引用。');
    if (activeReferences.size >= 32 || ++referenceCount > 8192) throw new Error('<use> 引用数量超出 FLA 导出范围。');
    const positioned = transforms('').matrix(mapping).translate(number(node, 'x'), number(node, 'y')).toArray();
    activeReferences.add(target);
    try { return render(target, positioned); }
    finally { activeReferences.delete(target); }
  }

  function attributes(node, inherited) {
    const next = { ...inherited };
    for (const key of Object.keys(defaults)) {
      const value = node.getAttribute(key);
      if (value !== null && value !== 'inherit') next[key] = value;
    }
    return next;
  }

  function draw(node, inherited, parentMatrix, parentOpacity, items) {
    // Definitions can also be inline siblings of the shapes that reference them.
    if (['title', 'desc', 'defs', 'clipPath', 'linearGradient', 'radialGradient', 'pattern', 'mask'].includes(node.localName)) return '';
    const props = attributes(node, inherited);
    if (props.display === 'none') return '';
    const opacity = parentOpacity * alpha(node, 'opacity');
    if (!opacity) return '';
    for (const key of ['mask', 'filter', 'marker-start', 'marker-mid', 'marker-end', 'vector-effect']) {
      if (key === 'vector-effect' && node.getAttribute(key) === 'non-scaling-stroke') continue;
      if (node.hasAttribute(key) && node.getAttribute(key) !== 'none') throw new Error('暂不支持 ' + key + '。');
    }
    const combined = transforms(node.getAttribute('transform') ?? '');
    const mapping = transforms('').matrix(parentMatrix).matrix(combined.toArray()).toArray();
    if (node.localName === 'g') {
      const named = node.hasAttribute('aria-label') || node.hasAttribute('inkscape:label') || node.hasAttribute('id');
      const group = grouped && (node.parentNode === root || named && !activeReferences.size);
      const members = group ? [] : items;
      for (const child of children(node)) draw(child, props, mapping, opacity, members);
      if (group && members.length) items.push(groupedShapes(members));
      return;
    }
    if (node.localName === 'use') return drawUse(node, mapping, (target, positioned) => draw(target, props, positioned, opacity, items));
    if (props.visibility !== 'visible') return '';
    if (props['stroke-dasharray'] !== 'none' || props['paint-order'] !== 'normal') throw new Error('暂不支持虚线或自定义绘制顺序。');
    const data = pathData(node);
    if (!data) return '';
    // Animate merges editable artwork using the edge coordinates directly.
    // Resolve transforms on the edges and paint together before that merge.
    const placement = editable ? mapping : null;
    const path = normalizedPath(data, placement);
    const bounds = () => svgPathBbox(normalizedPath(data).toString());

    const amount = key => alpha(node, key + '-opacity', Number(props[key + '-opacity'].replace('%', ''))
      / (props[key + '-opacity'].endsWith('%') ? 100 : 1)) * opacity;
    function paint(key) {
      const raw = props[key] === 'currentColor' ? props.color : props[key];
      if (raw === 'none' || (key === 'fill' && node.localName === 'line')) return '';
      const definition = definitions.get(localRef(raw));
      if (['linearGradient', 'radialGradient'].includes(definition?.localName)) return gradientPaint(definition, bounds(), amount(key), placement);
      const color = paintColor(raw);
      if (!color) throw new Error('暂不支持填充或描边 ' + raw + '。');
      return `<SolidColor color="${color.hex}" alpha="${round(amount(key) * color.alpha)}"/>`;
    }
    const fill = paint('fill');
    const stroke = paint('stroke');
    let strokeStyle = '', weight = 0;
    if (stroke) {
      weight = Number(props['stroke-width'].replace(/px$/, ''));
      const cap = { butt: 'none', round: 'round', square: 'square' }[props['stroke-linecap']];
      const join = props['stroke-linejoin'];
      const miter = Number(props['stroke-miterlimit']);
      if (!Number.isFinite(weight) || !cap || !['round', 'bevel', 'miter'].includes(join) || !Number.isFinite(miter)) {
        throw new Error('暂不支持该描边属性。');
      }
      const scale = node.getAttribute('vector-effect') === 'non-scaling-stroke' ? ' scaleMode="none"' : '';
      if (editable && !scale) weight = round(weight * Math.hypot(...mapping.slice(0, 4)) / Math.SQRT2);
      if (weight > 0) strokeStyle = `<SolidStroke${scale} weight="${weight}" caps="${cap}" joints="${join}" miterLimit="${miter}"><fill>${stroke}</fill></SolidStroke>`;
    }

    if (!fill && !strokeStyle) return '';
    const part = { path, fill, stroke: strokeStyle, width: Math.max(0, weight), rule: props['fill-rule'] };
    items.push(editable ? part : shapeXml([part], mapping));
  }

  const base = transforms(root.getAttribute('transform') ?? '').toArray();
  const parent = transforms('').translate(-x, -y).matrix(base).toArray();
  return new Map(children(root).filter(node => node.localName === 'g').map(node => {
    try {
      const items = [];
      draw(node, attributes(root, defaults), parent, alpha(root, 'opacity'), items);
      const content = editable && !grouped
        ? shapeRows(items).map(row => shapeXml(row)).filter(Boolean).reverse() : items.join('');
      return [node.getAttribute('id'), content];
    }
    catch (error) { throw new Error('图层「' + node.getAttribute('id') + '」' + error.message); }
  }));
}

function flaDocument(viewBox, fps, name, timeline, symbols = '') {
  const width = Math.round(viewBox[2]), height = Math.round(viewBox[3]);
  if ([width, height].some(value => value < 1 || value > 8192)) throw new Error('FLA 画布尺寸需在 1 到 8192 像素之间。');
  const guid = randomUUID().replaceAll('-', '').toUpperCase();
  return `<?xml version="1.0" encoding="UTF-8"?><DOMDocument ${namespaces} width="${width}" height="${height}" frameRate="${fps}" currentTimeline="1" xflVersion="23.0" creatorInfo="Adobe Animate" platform="Windows" majorVersion="24" nextSceneIdentifier="2" playOptionsPlayLoop="true" filetypeGUID="DD0DDBBF-5BEF-45B2-9F24-A3048D2A676F" fileGUID="${guid}">${symbols}<timelines><DOMTimeline name="${xml(name)}" layerDepthEnabled="true"><layers>${timeline}</layers></DOMTimeline></timelines></DOMDocument>`;
}

function packageFla(filename, document, library = {}) {
  return zipSync({
    mimetype: [strToU8('application/vnd.adobe.fla'), { level: 0 }],
    [filename + '.xfl']: strToU8('PROXY-CS5'),
    'DOMDocument.xml': strToU8(document),
    'LIBRARY/': new Uint8Array(),
    ...library,
    'META-INF/': new Uint8Array(),
    'publishtemplates/': new Uint8Array(),
  });
}

function createStaticFla({ root, viewBox, layers }, name, filename, grouped = true) {
  const needsCut = [root, ...Array.from(root.getElementsByTagName('*'))].some(n =>
    n.hasAttribute('clip-path') || n.hasAttribute('mask') || n.localName === 'pattern' || n.hasAttribute('stroke-dasharray') || n.localName === 'text');
  if (needsCut) root = require('./svg.cjs').animateSvg({ root, viewBox }, null, true, 'fla');
  const art = svgLayers(root, viewBox, grouped, true);
  if (![...art.values()].some(value => value.length)) throw new Error('当前 SVG 没有可导出的可见矢量图形。');
  const planes = [];
  let first = true;
  for (const { id, label } of [...layers].reverse()) {
    const value = art.get(id) ?? (grouped ? '' : []);
    const parts = grouped ? [value] : value.length ? value : [''];
    const parent = parts.length > 1 ? ` parentLayerIndex="${planes.length}"` : '';
    if (parent) planes.push(`<DOMLayer name="${xml(label)}" color="#47816B" open="false" layerType="folder"/>`);
    parts.forEach((content, i) => {
      const selected = first ? ' current="true" isSelected="true"' : '';
      first = false;
      const title = parent ? label + '_' + (i + 1) : label;
      planes.push(`<DOMLayer name="${xml(title)}" color="#47816B"${parent}${selected}><frames>${frame(0, 1, content)}</frames></DOMLayer>`);
    });
  }
  return packageFla(filename, flaDocument(viewBox, 24, name, planes.join('')));
}

function createFla(poses, viewBox, layers, draft, filename) {
  const art = poses.map(root => {
    const requiresConversion = [root, ...Array.from(root.getElementsByTagName('*'))].some(node =>
      node.hasAttribute('clip-path') || node.hasAttribute('mask') || node.localName === 'pattern' ||
      node.hasAttribute('stroke-dasharray') || node.getAttribute('paint-order') && node.getAttribute('paint-order') !== 'normal' ||
      node.localName === 'text');
    const converted = requiresConversion ? require('./svg.cjs').animateSvg({ root, viewBox }, null, true, 'fla') : root;
    return svgLayers(converted, viewBox);
  });
  const posesAt = framePoses(draft);
  const totalFrames = posesAt.length;
  const timeline = [...layers].reverse().map(({ id, label }) => {
    const active = id === draft.layer;
    let frames = '';
    for (let index = 0; index < totalFrames;) {
      const shapes = art[posesAt[index]].get(id);
      let end = index + 1;
      while (end < totalFrames && art[posesAt[end]].get(id) === shapes) end++;
      frames += frame(index, end - index, shapes);
      index = end;
    }
    return `<DOMLayer name="${xml(label)}" color="#47816B"${active ? ' current="true" isSelected="true"' : ''}><frames>${frames}</frames></DOMLayer>`;
  }).join('');
  const symbolName = 'Expression';
  const stamp = Math.floor(Date.now() / 1000);
  const itemId = stamp.toString(16) + '-00000001';
  const symbol = `<DOMSymbolItem ${namespaces} name="${symbolName}" itemID="${itemId}" symbolType="graphic" lastModified="${stamp}"><timeline><DOMTimeline name="${symbolName}" layerDepthEnabled="true"><layers>${timeline}</layers></DOMTimeline></timeline></DOMSymbolItem>`;
  const instance = `<DOMSymbolInstance libraryItemName="${symbolName}" symbolType="graphic" loop="loop"><matrix><Matrix/></matrix><transformationPoint><Point/></transformationPoint></DOMSymbolInstance>`;
  const mainLayer = `<DOMLayer name="${xml(draft.name || '动态')}" color="#47816B" current="true" isSelected="true"><frames>${frame(0, totalFrames, instance)}</frames></DOMLayer>`;
  const symbols = `<symbols><Include href="${symbolName}.xml" itemIcon="1" loadImmediate="false" itemID="${itemId}" lastModified="${stamp}"/></symbols>`;
  return packageFla(filename, flaDocument(viewBox, draft.fps, draft.name, mainLayer, symbols),
    { ['LIBRARY/' + symbolName + '.xml']: strToU8(symbol) });
}

module.exports = { createFla, createStaticFla };
