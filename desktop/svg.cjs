const { DOMParser, XMLSerializer } = require('@xmldom/xmldom');
const { svgPathBbox } = require('svg-path-bbox');
const { absolutePath, animatePath, cubicPath, pathData, transforms } = require('./vector.cjs');

const svgLimit = 8 * 1024 * 1024;
const svgNs = 'http://www.w3.org/2000/svg';
const inkscapeNs = 'http://www.inkscape.org/namespaces/inkscape';
const xmlns = 'http://www.w3.org/2000/xmlns/';
const xlinkNs = 'http://www.w3.org/1999/xlink';
const shapes = new Set(['path', 'rect', 'circle', 'ellipse', 'line', 'polygon', 'polyline', 'text', 'use']);
const childElements = node => Array.from(node.childNodes).filter(child => child.nodeType === 1);
const elements = new Set([
  ...shapes, 'svg', 'g', 'title', 'desc', 'defs', 'linearGradient', 'radialGradient',
  'stop', 'clipPath', 'mask', 'pattern', 'symbol', 'tspan',
]);
const foreground = new Set(['title', 'desc', 'defs']);
const localUrl = /^url\(\s*['"]?#([\w:.-]+)['"]?\s*\)$/i;
const layerId = /^[a-zA-Z0-9_][\w:.-]*$/;
const shapeLabels = {
  path: '路径', rect: '矩形', circle: '圆形', ellipse: '椭圆', line: '线段',
  polygon: '多边形', polyline: '折线', text: '文字', use: '引用', g: '分组', svg: '子画布',
};
const pathShapes = new Map([
  ['rect', ['x', 'y', 'width', 'height', 'rx', 'ry']],
  ['circle', ['cx', 'cy', 'r']],
  ['ellipse', ['cx', 'cy', 'rx', 'ry']],
  ['line', ['x1', 'y1', 'x2', 'y2']],
  ['polygon', ['points']],
  ['polyline', ['points']],
]);
const pixelFactors = { '': 1, px: 1, in: 96, cm: 96 / 2.54, mm: 96 / 25.4, pt: 96 / 72, pc: 16, q: 96 / 101.6 };

function layerDetails(parent, prefix) {
  const counts = new Map();
  return childElements(parent).flatMap((node, index) => {
    const type = node.localName;
    if (!Object.hasOwn(shapeLabels, type)) return [];
    const number = (counts.get(type) ?? 0) + 1;
    counts.set(type, number);
    const key = prefix + '/' + index;
    const label = node.getAttributeNS(inkscapeNs, 'label') || node.getAttribute('aria-label')
      || node.getAttribute('id') || shapeLabels[type] + ' ' + number;
    const children = type === 'g' || type === 'svg' ? layerDetails(node, key) : [];
    return [{ key, label, children }];
  });
}

function parseSvg(source) {
  if (typeof source !== 'string' || Buffer.byteLength(source) > svgLimit) {
    throw new Error('SVG 文件超过 8 MB。');
  }
  if (/<!DOCTYPE|<!ENTITY/i.test(source)) throw new Error('SVG 不能包含外部文档定义。');
  const document = new DOMParser({ onError(level, message) { throw new Error('SVG 语法错误: ' + message); } })
    .parseFromString(source.replace(/^\uFEFF/, ''), 'image/svg+xml');
  const root = document.documentElement;
  if (root?.localName !== 'svg' || root.namespaceURI !== svgNs) throw new Error('缺少原生 SVG 根元素。');
  return root;
}

// Only a generated draft can opt in to this narrow repair. A unique paint
// server and an editable layer may both be named e.g. "hair". Preserve the
// layer ID and move only unambiguous paint references to a fresh gradient ID.
function separatePaintIds(root) {
  const byId = new Map();
  for (const node of svgNodes(root)) {
    const id = node.getAttribute('id');
    if (!id) continue;
    if (!byId.has(id)) byId.set(id, []);
    byId.get(id).push(node);
  }
  const gradient = node => ['linearGradient', 'radialGradient'].includes(node.localName);
  const renamed = new Map();
  for (const [id, nodes] of byId) {
    if (nodes.length !== 2 || !nodes.some(node => node.localName === 'g' && node.parentNode === root)) continue;
    const paint = nodes.find(gradient);
    if (!paint || paint.parentNode.localName !== 'defs' || !layerId.test(id)) continue;
    let name = 'paint-' + id;
    while (byId.has(name)) name = 'p-' + name;
    byId.set(name, [paint]);
    paint.setAttribute('id', name);
    renamed.set(id, name);
  }
  if (!renamed.size) return;
  for (const node of svgNodes(root)) {
    for (const attr of Array.from(node.attributes)) {
      const href = attr.localName === 'href' && gradient(node) && attr.value.trim().startsWith('#');
      if (!href && !['fill', 'stroke'].includes(attr.localName)) continue;
      const id = href ? attr.value.trim().slice(1) : localUrl.exec(attr.value.trim())?.[1];
      if (renamed.has(id)) node.setAttributeNS(attr.namespaceURI, attr.name,
        href ? '#' + renamed.get(id) : 'url(#' + renamed.get(id) + ')');
    }
  }
  return new XMLSerializer().serializeToString(root.ownerDocument);
}

function generatedSvg(source) {
  try { readSvg(source); }
  catch (error) {
    if (!error.duplicateId) throw error;
    const fixed = separatePaintIds(parseSvg(source));
    if (!fixed) throw error;
    readSvg(fixed);
    return fixed;
  }
  return source;
}

function readSvg(source) {
  const root = parseSvg(source);
  const viewBox = root.getAttribute('viewBox')?.trim().split(/[\s,]+/).map(Number);
  if (viewBox?.length !== 4 || !viewBox.every(Number.isFinite) || viewBox[2] <= 0 || viewBox[3] <= 0) {
    throw new Error('SVG 需要有效的 viewBox。');
  }
  const ids = new Set();
  const layers = [];
  let geometry = 0;
  const stack = [root];
  for (const child of Array.from(root.ownerDocument.childNodes)) {
    if (child.nodeType === 7 && child.target !== 'xml') throw new Error('SVG 不能包含处理指令。');
  }
  while (stack.length) {
    const node = stack.pop();
    if (node.nodeType === 7) throw new Error('SVG 不能包含处理指令。');
    if (node.nodeType !== 1) continue;
    if (node.namespaceURI !== svgNs || !elements.has(node.localName)) {
      throw new Error('SVG 含有不支持的元素 <' + node.nodeName + '>。');
    }
    if (shapes.has(node.localName)) geometry++;
    const id = node.getAttribute('id');
    if (id) {
      if (ids.has(id)) {
        const error = new Error('SVG 存在重复 ID: ' + id);
        error.duplicateId = true;
        throw error;
      }
      ids.add(id);
    }
    for (const attr of Array.from(node.attributes)) {
      if (attr.namespaceURI === xmlns) continue;
      const name = attr.localName.toLowerCase();
      const value = attr.value.trim();
      const permitsNamespace = !attr.namespaceURI
        || attr.namespaceURI === inkscapeNs && ['label', 'groupmode'].includes(name)
        || attr.namespaceURI === xlinkNs && name === 'href';
      if (!permitsNamespace || name.startsWith('on') || name === 'style'
        || name === 'href' && !/^#[\w:.-]+$/.test(value)
        || /url\s*\(/i.test(value) && !localUrl.test(value)) {
        throw new Error('SVG 含有不支持的属性: ' + attr.name);
      }
    }
    if (node.parentNode === root && !foreground.has(node.localName)) {
      if (node.localName !== 'g' || !layerId.test(id || '')) {
        throw new Error('每个可见对象需要独立的顶层 g 和稳定 ID。');
      }
      const label = node.getAttributeNS(inkscapeNs, 'label') || node.getAttribute('aria-label') || id;
      layers.push({ id, label, order: layers.length + 1, viewBox, file: 'parts/' + String(layers.length + 1).padStart(2, '0') + '-' + id.replace(/:/g, '-') + '.svg' });
    }
    for (let child = node.lastChild; child; child = child.previousSibling) stack.push(child);
  }
  if (!layers.length || !geometry) throw new Error('SVG 需要至少一个带有图形的对象图层。');
  return { root, layers, viewBox };
}

function previewSvg({ root, viewBox }) {
  const size = /^(?:\d+(?:\.\d+)?|\.\d+)(?:px)?$/i;
  if (['width', 'height'].every(name => {
    const value = root.getAttribute(name)?.trim();
    return size.test(value) && Number.parseFloat(value) > 0;
  })) return null;
  const copy = root.cloneNode(true);
  copy.setAttribute('width', viewBox[2]);
  copy.setAttribute('height', viewBox[3]);
  return new XMLSerializer().serializeToString(copy);
}

function selectLayers(root, keep) {
  const copy = root.cloneNode(true);
  for (const child of Array.from(copy.childNodes)) {
    if (child.nodeType === 1 && child.localName === 'g' && !keep.has(child.getAttribute('id'))) {
      copy.removeChild(child);
    }
  }
  return new XMLSerializer().serializeToString(copy);
}

function exportDimensions(root, viewBox) {
  const [width, height] = ['width', 'height'].map(name => {
    const match = /^(\+?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?)([a-z]*)$/i.exec(root.getAttribute(name)?.trim() ?? '');
    const value = match ? Number(match[1]) * pixelFactors[match[2].toLowerCase()] : NaN;
    return Number.isFinite(value) && value > 0 ? value : null;
  });
  return [width ?? (height && height * (viewBox[2] / viewBox[3])) ?? viewBox[2],
    height ?? (width && width * (viewBox[3] / viewBox[2])) ?? viewBox[3]];
}

function exportDetails({ root, viewBox }) {
  const effects = new Set();
  for (const node of [root, ...Array.from(root.getElementsByTagName('*'))]) {
    if (node.localName === 'text') effects.add('文字');
    if (['linearGradient', 'radialGradient'].includes(node.localName)) effects.add('渐变');
    if (node.localName === 'pattern') effects.add('图案填充');
    if (node.hasAttribute('clip-path')) effects.add('裁切');
    if (node.hasAttribute('mask')) effects.add('遮罩');
    if (node.hasAttribute('stroke-dasharray') && node.getAttribute('stroke-dasharray') !== 'none') effects.add('虚线');
  }
  return { dimensions: exportDimensions(root, viewBox), effects: [...effects] };
}

function svgNodes(root) {
  return [root, ...Array.from(root.getElementsByTagName('*'))];
}

function* references(root) {
  for (const node of svgNodes(root)) {
    for (const attr of Array.from(node.attributes)) {
      if (attr.namespaceURI === xmlns) continue;
      const value = attr.value.trim();
      const target = attr.localName === 'href' ? value.slice(1) : localUrl.exec(value)?.[1];
      if (target) yield { target, node };
    }
  }
}

function validateExportReferences(root, original = root) {
  const ids = new Set(svgNodes(root).map(node => node.getAttribute('id')).filter(Boolean));
  const missing = new Set([...references(root)].map(ref => ref.target).filter(id => !ids.has(id)));
  if (!missing.size) return;
  const available = new Map(svgNodes(original).filter(node => node.hasAttribute('id')).map(node => [node.getAttribute('id'), node]));
  let defs;
  let count = 0;
  let bytes = 0;
  const serializer = new XMLSerializer();
  for (const id of missing) {
    if (ids.has(id)) continue;
    const source = available.get(id);
    if (!source) {
      const error = new Error('导出范围内缺少 SVG 引用 #' + id + '。');
      error.reference = id;
      throw error;
    }
    const copy = source.cloneNode(true);
    const nodes = svgNodes(copy);
    count += nodes.length;
    bytes += Buffer.byteLength(serializer.serializeToString(copy));
    if (count > 100000 || bytes > svgLimit) throw new Error('单图层导出的引用定义过多。');
    for (const node of nodes) {
      const childId = node.getAttribute('id');
      if (!childId) continue;
      if (ids.has(childId)) node.removeAttribute('id');
      else ids.add(childId);
    }
    if (!defs) {
      defs = root.ownerDocument.createElementNS(svgNs, 'defs');
      root.insertBefore(defs, root.firstChild);
    }
    defs.appendChild(copy);
    for (const ref of references(copy)) if (!ids.has(ref.target)) missing.add(ref.target);
  }
}

function checkReferenceRepair(before, after, id) {
  const original = before.root.cloneNode(true);
  const revised = after.root.cloneNode(true);
  const originalIds = new Set(svgNodes(original).map(node => node.getAttribute('id')).filter(Boolean));
  for (const node of svgNodes(revised)) {
    if (node.getAttribute('id') === id && !originalIds.has(id)) {
      if (node.parentNode.localName !== 'defs') throw new Error('补齐的 SVG 定义需要放在 defs 中。');
      node.parentNode.removeChild(node);
    }
  }
  const source = svgNodes(original).filter(node => node.localName !== 'defs');
  const result = svgNodes(revised).filter(node => node.localName !== 'defs');
  if (source.length !== result.length) throw new Error('导出修复改动了无关图形。');
  for (const { target, node } of [...references(original)]) {
    if (target !== id) continue;
    const index = source.indexOf(node);
    if (index < 0 || result[index].localName !== node.localName) continue;
    for (const attr of Array.from(node.attributes)) {
      if ((attr.localName === 'href' ? attr.value.trim().slice(1) : localUrl.exec(attr.value.trim())?.[1]) !== id) continue;
      result[index].setAttributeNS(attr.namespaceURI, attr.name, attr.value);
    }
  }
  for (const root of [original, revised]) {
    for (const node of svgNodes(root).reverse()) {
      for (const child of Array.from(node.childNodes)) {
        if (child.nodeType === 8 || child.nodeType === 3 && !child.data.trim()
          && !['text', 'tspan', 'title', 'desc'].includes(node.localName)) node.removeChild(child);
      }
      if (node.localName === 'defs' && !node.hasChildNodes() && !node.attributes.length) node.parentNode.removeChild(node);
    }
  }
  if (!original.isEqualNode(revised)) throw new Error('导出修复改动了无关内容，已保留原版本。');
}

function svg11(root, viewBox, fixedSize) {
  root.setAttribute('version', '1.1');
  let usesXlink = false;
  for (const node of Array.from(root.getElementsByTagName('*'))) {
    if (node.hasAttribute('href')) {
      node.setAttributeNS(xlinkNs, 'xlink:href', node.getAttribute('href'));
      node.removeAttribute('href');
      usesXlink = true;
    }
  }
  if (usesXlink) root.setAttributeNS(xmlns, 'xmlns:xlink', xlinkNs);
  if (fixedSize === true) {
    const [width, height] = exportDimensions(root, viewBox);
    if (![width, height].every(value => Number.isFinite(value) && value > 0)) throw new Error('固定画布尺寸无效。');
    root.setAttribute('width', width);
    root.setAttribute('height', height);
  } else if (fixedSize === false) {
    root.removeAttribute('width');
    root.removeAttribute('height');
  }
}

function normalizePaths(root, viewBox, fixedSize) {
  const [width, height] = fixedSize === false ? viewBox.slice(2) : exportDimensions(root, viewBox);
  const viewportScale = Math.max(1, width / viewBox[2], height / viewBox[3]);
  // Definitions may be reused at unknown scales (e.g. pattern coordinates).
  const stack = [{ node: root, scale: viewportScale, reusable: false, label: '' }];
  let pathBytes = 0;
  while (stack.length) {
    const { node, scale, label, reusable } = stack.pop();
    const name = node.localName;
    const transform = node.getAttribute('transform');
    let localScale = scale;
    if (transform && transform.trim() !== 'none') {
      const [a, b, c, d] = transforms(transform).toArray();
      // The matrix norms give an upper bound on the distance magnification.
      localScale *= Math.sqrt(Math.max(Math.abs(a) + Math.abs(b), Math.abs(c) + Math.abs(d))
        * Math.max(Math.abs(a) + Math.abs(c), Math.abs(b) + Math.abs(d)));
    }
    if (name === 'path' || pathShapes.has(name)) {
      try {
        if (!Number.isFinite(localScale)) throw new Error('图形变换超出有效范围。');
        const data = cubicPath(pathData(node), .05 / Math.max(1, localScale), !reusable);
        pathBytes += Buffer.byteLength(data);
        if (pathBytes > svgLimit) throw new Error('转换后的路径数据超过 8 MB。');
        if (data && name !== 'path') {
          const path = node.ownerDocument.createElementNS(svgNs, 'path');
          for (const attr of Array.from(node.attributes)) {
            if (!pathShapes.get(name).includes(attr.name)) path.setAttributeNS(attr.namespaceURI, attr.name, attr.value);
          }
          path.setAttribute('d', data);
          node.parentNode.replaceChild(path, node);
        } else if (data) node.setAttribute('d', data);
      } catch (error) {
        throw new Error('Animate 兼容导出无法转换' + (label ? '图层「' + label + '」的' : '定义中的')
          + '<' + name + '>。' + error.message, { cause: error });
      }
    }
    for (const child of childElements(node).reverse()) {
      const layer = node === root && child.localName === 'g'
        ? child.getAttributeNS(inkscapeNs, 'label') || child.getAttribute('aria-label') || child.getAttribute('id') : label;
      stack.push({ node: child, scale: localScale, label: layer });
    }
  }
}

// Animate imports a pattern painted with other patterns as a checkerboard.
// For full-tile overlays, paint the same outline with each texture instead.
// The inner textures repeat continuously rather than restarting at tile edges.
function animatePatternLayers(root) {
  const patterns = new Map(Array.from(root.getElementsByTagNameNS(svgNs, 'pattern'))
    .map(node => [node.getAttribute('id'), node]).filter(([id]) => id));
  const composites = new Map();
  if (patterns.size < 2) return composites;
  const tileAttrs = new Set(['id', 'x', 'y', 'width', 'height', 'patternUnits', 'patternContentUnits']);
  const rectAttrs = new Set(['x', 'y', 'width', 'height', 'fill', 'opacity', 'fill-opacity', 'stroke']);
  const length = (node, key) => Number(node.getAttribute(key)?.trim().replace(/px$/, '') ?? 0);
  const plain = (node, attrs) => Array.from(node.attributes).every(attr => attrs.has(attr.name))
    && length(node, 'x') === 0 && length(node, 'y') === 0;
  for (const [id, tile] of patterns) {
    if (tile.getAttribute('patternUnits') !== 'userSpaceOnUse' || !plain(tile, tileAttrs)
      || (tile.getAttribute('patternContentUnits') ?? 'userSpaceOnUse') !== 'userSpaceOnUse') continue;
    const parts = childElements(tile);
    if (!parts.length || parts.length > 16) continue;
    const coversTile = part => {
      const inner = patterns.get(localUrl.exec(part.getAttribute('fill')?.trim())?.[1]);
      return inner && inner !== tile && inner.getAttribute('patternUnits') === 'userSpaceOnUse'
        && part.localName === 'rect' && plain(part, rectAttrs) && !childElements(part).length
        && (part.getAttribute('stroke') ?? 'none') === 'none'
        && ['width', 'height'].every(key => length(tile, key) > 0 && length(tile, key) === length(part, key));
    };
    if (parts.every(coversTile)) composites.set(id, { tile, parts });
  }
  return composites;
}

function flattenAnimatePatterns(root, composites) {
  if (!composites.size) return;

  const changed = new Set();
  const stack = [{ node: root, fillOpacity: '1', stroke: 'none' }];
  let extraBytes = 0, extraPaths = 0;
  while (stack.length) {
    const state = stack.pop();
    const { node } = state;
    const inherited = (name, value) => {
      const attr = node.getAttribute(name)?.trim();
      return !attr || attr === 'inherit' ? value : attr;
    };
    const fill = inherited('fill', state.fill);
    const fillOpacity = inherited('fill-opacity', state.fillOpacity);
    const stroke = inherited('stroke', state.stroke);
    if (['g', 'svg', 'defs', 'symbol'].includes(node.localName)) {
      for (const child of childElements(node)) stack.push({ node: child, fill, fillOpacity, stroke });
      continue;
    }
    const id = localUrl.exec(fill)?.[1];
    const parts = composites.get(id)?.parts;
    if (!parts || node.localName !== 'path' || !node.getAttribute('d') || node.hasAttribute('paint-order')) continue;
    const data = node.getAttribute('d');
    const paths = parts.length + Number(stroke !== 'none');
    extraBytes += Buffer.byteLength(data) * (paths - 1);
    extraPaths += paths;
    if (extraBytes > svgLimit || extraPaths > 100000) throw new Error('Animate 兼容导出的图案数据过多。');
    // Composite the fills before applying opacity, then draw the original stroke once.
    const group = root.ownerDocument.createElementNS(svgNs, 'g');
    for (const attr of Array.from(node.attributes)) {
      if (!['d', 'fill', 'fill-opacity'].includes(attr.name)) group.setAttributeNS(attr.namespaceURI, attr.name, attr.value);
    }
    for (const child of Array.from(node.childNodes)) group.appendChild(child);
    let paints = group;
    if (fillOpacity !== '1') {
      paints = group.appendChild(root.ownerDocument.createElementNS(svgNs, 'g'));
      paints.setAttribute('opacity', fillOpacity);
      paints.setAttribute('fill-opacity', '1');
    }
    for (const part of parts) {
      const path = root.ownerDocument.createElementNS(svgNs, 'path');
      path.setAttribute('d', data);
      path.setAttribute('fill', part.getAttribute('fill'));
      if (stroke !== 'none') path.setAttribute('stroke', 'none');
      for (const key of ['opacity', 'fill-opacity']) {
        if (part.hasAttribute(key)) path.setAttribute(key, part.getAttribute(key));
      }
      paints.appendChild(path);
    }
    if (stroke !== 'none') {
      const outline = root.ownerDocument.createElementNS(svgNs, 'path');
      outline.setAttribute('d', data);
      outline.setAttribute('fill', 'none');
      group.appendChild(outline);
    }
    node.parentNode.replaceChild(group, node);
    changed.add(id);
  }
  for (const { target } of references(root)) changed.delete(target);
  for (const id of changed) {
    const { tile } = composites.get(id);
    tile.parentNode.removeChild(tile);
  }
}

const gradientKeys = ['x1', 'y1', 'x2', 'y2'];

function animateGradientLine(gradient, data) {
  const relative = gradient.getAttribute('gradientUnits') !== 'userSpaceOnUse';
  let [x1, y1, x2, y2] = gradientKeys.map(key => {
    const raw = gradient.getAttribute(key)?.trim();
    if (raw == null) return key === 'x2' ? (relative ? 1 : NaN) : 0;
    if (relative && raw.endsWith('%')) return Number(raw.slice(0, -1)) / 100;
    return Number(relative ? raw : raw.replace(/px$/, ''));
  });
  if (y1 === y2 || ![x1, y1, x2, y2].every(Number.isFinite)) return null;
  const [left, top, right, bottom] = svgPathBbox(data);
  const w = right - left, h = bottom - top;
  if (!(w > 0 && h > 0)) return null;
  if (relative) {
    // On a non-square box it is the gradient normal, not the endpoints,
    // that scales inversely with each axis. Preserve the stop positions.
    const dx = x2 - x1, dy = y2 - y1;
    const scale = (dx ** 2 + dy ** 2) / ((dx / w) ** 2 + (dy / h) ** 2);
    x1 = left + w * x1;
    y1 = top + h * y1;
    x2 = x1 + dx * scale / w;
    y2 = y1 + dy * scale / h;
  }
  // Animate mirrors the vertical component about each shape's own bounds.
  const line = [x1, top + bottom - y1, x2, top + bottom - y2].map(v => Number(v.toFixed(6)));
  return line.every(Number.isFinite) && line[1] !== line[3] ? line : null;
}

function compensateAnimateFills(root, ids) {
  const gradients = new Map();
  for (const g of Array.from(root.getElementsByTagNameNS(svgNs, 'linearGradient'))) {
    const id = g.getAttribute('id');
    if (!id || id.startsWith('inkframe-animate-fill-') || g.hasAttribute('gradientTransform')
      || g.hasAttribute('href') || g.hasAttributeNS(xlinkNs, 'href')) continue;
    gradients.set(id, g);
  }
  if (!gradients.size) return;
  const copies = new Map();
  const sizes = new Map();
  const serializer = new XMLSerializer();
  let bytes = 0, index = 0;
  const stack = [{ node: root, fill: null }];
  while (stack.length) {
    const { node, fill } = stack.pop();
    const paint = node.getAttribute('fill')?.trim();
    const inherited = !paint || paint === 'inherit' ? fill : localUrl.exec(paint)?.[1];
    if (node.localName === 'g' || node.localName === 'svg') {
      for (const child of childElements(node).reverse()) stack.push({ node: child, fill: inherited });
      continue;
    }
    const source = gradients.get(inherited);
    if (!source || node.localName !== 'path' || !node.getAttribute('d')) continue;
    const line = animateGradientLine(source, node.getAttribute('d'));
    if (!line) continue;
    const key = inherited + ':' + line.join(',');
    let id = copies.get(key);
    if (!id) {
      if (!sizes.has(source)) sizes.set(source, Buffer.byteLength(serializer.serializeToString(source)));
      bytes += sizes.get(source);
      if (bytes > svgLimit) throw new Error('Animate 兼容导出的渐变数据超过 8 MB。');
      do { id = 'inkframe-animate-fill-' + ++index; } while (ids.has(id));
      ids.add(id);
      const copy = source.cloneNode(true);
      for (const child of Array.from(copy.getElementsByTagName('*'))) child.removeAttribute('id');
      copy.setAttribute('id', id);
      copy.setAttribute('gradientUnits', 'userSpaceOnUse');
      gradientKeys.forEach((name, i) => copy.setAttribute(name, line[i]));
      source.parentNode.appendChild(copy);
      copies.set(key, id);
    }
    node.setAttribute('fill', 'url(#' + id + ')');
  }
}

function svgExport(info, layer, fixedSize, recoverForAnimate = false) {
  const selected = layer ? readSvg(selectLayers(info.root, new Set([layer]))) : info;
  const copy = selected.root.cloneNode(true);
  validateExportReferences(copy, info.root);
  for (const node of Array.from(copy.getElementsByTagNameNS(svgNs, 'path'))) {
    try {
      const data = node.getAttribute('d') ?? '';
      let path;
      try { path = absolutePath(data, true); }
      catch (error) {
        if (!recoverForAnimate) throw error;
        node.setAttribute('d', animatePath(data).toString());
        continue;
      }
      if (path.err) node.setAttribute('d', path.toString());
    }
    catch (error) { throw new Error('SVG 导出遇到无效路径。' + error.message, { cause: error }); }
  }
  svg11(copy, info.viewBox, fixedSize);
  const output = new XMLSerializer().serializeToString(copy);
  readSvg(output);
  return output;
}

// Some SVG importers skip <use>. Keep the referenced shapes editable and
// preserve the instance's inherited paint and transform on its wrapper.
function animateSvg(info, layer, fixedSize, mode) {
  const { root } = info;
  const document = root.ownerDocument;
  const copy = root.cloneNode(true);
  const definitions = new Map(Array.from(root.getElementsByTagName('*'))
    .map(node => [node.getAttribute('id'), node]).filter(([id]) => id));
  const ids = new Set(definitions.keys());
  const serializer = new XMLSerializer();
  const sizes = new Map();
  if (root.hasAttribute('id')) ids.add(root.getAttribute('id'));
  const targets = new Set([...shapes, 'g', 'svg', 'symbol']);
  let nextId = 0;
  let references = 0;
  let clonedElements = 0;
  let clonedBytes = 0;

  function renameIds(node) {
    const nodes = [node, ...Array.from(node.getElementsByTagName('*'))];
    const replacements = new Map();
    for (const element of nodes) {
      const id = element.getAttribute('id');
      if (!id) continue;
      let name;
      do { name = 'inkframe-instance-' + ++nextId; } while (ids.has(name));
      ids.add(name);
      replacements.set(id, name);
      element.setAttribute('id', name);
    }
    for (const element of nodes) {
      for (const attr of Array.from(element.attributes)) {
        const old = attr.value.trim();
        const href = attr.localName === 'href';
        const target = href ? old.slice(1) : localUrl.exec(old)?.[1];
        if (replacements.has(target)) {
          attr.value = href ? '#' + replacements.get(target) : 'url(#' + replacements.get(target) + ')';
        }
      }
    }
  }

  function expand(use, chain) {
    const clipping = use.parentNode?.localName === 'clipPath';
    const href = use.getAttribute('href') ?? use.getAttributeNS(xlinkNs, 'href');
    const id = href?.trim().slice(1);
    const target = definitions.get(id);
    if (!target) {
      const error = new Error('Animate 兼容导出缺少 SVG 引用 #' + id + '。');
      error.reference = id;
      throw error;
    }
    if (!targets.has(target.localName)) throw new Error('Animate 兼容导出无法展开图形引用 #' + id + '。');
    if (chain.includes(id)) throw new Error('Animate 兼容导出遇到循环图形引用。');
    if (clipping && (!shapes.has(target.localName) || target.localName === 'use')) {
      throw new Error('Animate 兼容导出的裁切路径只能直接引用基本图形或文字。');
    }
    if (chain.length >= 32 || ++references > 8192) throw new Error('Animate 兼容导出的图形引用过多。');
    if (!sizes.has(id)) sizes.set(id, Buffer.byteLength(serializer.serializeToString(target)));
    clonedBytes += sizes.get(id);
    clonedElements += 1 + target.getElementsByTagName('*').length;
    if (clonedElements > 100000 || clonedBytes > svgLimit) throw new Error('Animate 兼容导出展开后的图形过多。');

    const wrapper = document.createElementNS(svgNs, 'g');
    for (const attr of Array.from(use.attributes)) {
      if (!['href', 'x', 'y', 'width', 'height'].includes(attr.localName)) {
        wrapper.setAttributeNS(attr.namespaceURI, attr.name, attr.value);
      }
    }
    let shape = target.cloneNode(true);
    if (target.localName === 'symbol') {
      if (target.hasAttribute('refX') || target.hasAttribute('refY')) {
        throw new Error('Animate 兼容导出暂不支持带参考点的 SVG 符号。');
      }
      shape = document.createElementNS(svgNs, 'svg');
      for (const attr of Array.from(target.attributes)) shape.setAttributeNS(attr.namespaceURI, attr.name, attr.value);
      for (const child of Array.from(target.childNodes)) shape.appendChild(child.cloneNode(true));
    }
    if (shape.localName === 'svg') {
      for (const name of ['width', 'height']) {
        if (use.hasAttribute(name)) shape.setAttribute(name, use.getAttribute(name));
      }
    }
    shape = expandTree(shape, [...chain, id]);
    renameIds(shape);
    const offset = ['x', 'y'].map(name => {
      const value = use.getAttribute(name)?.trim() ?? '0';
      if (!/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?(?:px)?$/i.test(value)
        || !Number.isFinite(Number.parseFloat(value))) {
        throw new Error('Animate 兼容导出需要使用数值或 px 的引用位置。');
      }
      return Number.parseFloat(value);
    });
    if (offset.some(Boolean)) {
      const transform = wrapper.getAttribute('transform')?.trim();
      const translate = 'translate(' + offset.join(' ') + ')';
      wrapper.setAttribute('transform', transform && transform !== 'none' ? transform + ' ' + translate : translate);
    }
    // A clipPath needs a direct silhouette, not the usual <g> instance wrapper.
    if (clipping) {
      const transform = [wrapper, shape].map(node => node.getAttribute('transform')?.trim())
        .filter(value => value && value !== 'none').join(' ');
      if (transform) shape.setAttribute('transform', transform);
      for (const name of ['clip-rule', 'visibility', 'font-family', 'font-size', 'font-weight', 'font-style', 'text-anchor']) {
        if (wrapper.hasAttribute(name) && !shape.hasAttribute(name)) shape.setAttribute(name, wrapper.getAttribute(name));
      }
      if (wrapper.getAttribute('display') === 'none') shape.setAttribute('display', 'none');
      if (wrapper.hasAttribute('clip-path')) {
        if (shape.hasAttribute('clip-path')) throw new Error('Animate 兼容导出不支持叠加的裁切引用。');
        shape.setAttribute('clip-path', wrapper.getAttribute('clip-path'));
      }
      if (wrapper.hasAttribute('id')) shape.setAttribute('id', wrapper.getAttribute('id'));
      return shape;
    }
    wrapper.appendChild(shape);
    return wrapper;
  }

  function expandTree(node, chain) {
    if (node.localName === 'use') return expand(node, chain);
    for (const use of Array.from(node.getElementsByTagNameNS(svgNs, 'use'))) {
      use.parentNode.replaceChild(expand(use, chain), use);
    }
    return node;
  }

  if (layer) {
    for (const node of childElements(copy)) {
      if (node.localName === 'g' && node.getAttribute('id') !== layer) copy.removeChild(node);
    }
  }
  expandTree(copy, []);
  validateExportReferences(copy, root);
  if (mode === 'fla') require('./animate-cut.cjs').outlineText(copy);
  if (mode) require('./animate-cut.cjs').cutArtwork(copy);
  if (mode === 'fla') return copy;
  const composites = animatePatternLayers(copy);
  normalizePaths(copy, info.viewBox, fixedSize);
  flattenAnimatePatterns(copy, composites);
  compensateAnimateFills(copy, ids);
  svg11(copy, info.viewBox, fixedSize);
  const output = serializer.serializeToString(copy);
  readSvg(output);
  return output;
}

function editLayers(svg, edits, protectSkin = false) {
  const { root, layers } = readSvg(svg);
  if (!Array.isArray(edits) || edits.length > 1000) throw new Error('图层编辑指令无效。');
  const groups = new Map(childElements(root).filter(node => node.localName === 'g')
    .map(node => [node.getAttribute('id'), node]));
  const protectedId = protectSkin && layers[0].id === 'skin-base' ? 'skin-base' : null;
  for (const edit of edits) {
    if (edit?.type === 'move') {
      const { id, target, above } = edit;
      if (!groups.has(id) || !groups.has(target) || id === target || typeof above !== 'boolean') {
        throw new Error('拖动的图层已不存在，请重新选择。');
      }
      if (id === protectedId || target === protectedId && !above) throw new Error('肤色底需要保留在最底层。');
      const neighbor = groups.get(target);
      const before = above ? neighbor.nextSibling : neighbor;
      if (before !== groups.get(id)) root.insertBefore(groups.get(id), before);
      continue;
    }
    if (edit?.type !== 'delete' || typeof edit.key !== 'string') throw new Error('图层编辑指令无效。');
    const [id, ...indices] = edit.key.split('/');
    if (id === protectedId) throw new Error('肤色底可以隐藏，需要保留在图层中。');
    let node = groups.get(id);
    for (const index of indices) {
      node = node && /^(?:0|[1-9]\d*)$/.test(index) ? childElements(node)[Number(index)] : null;
      if (node && !Object.hasOwn(shapeLabels, node.localName)) node = null;
    }
    if (!node) throw new Error('要删除的图层或路径已不存在。');
    const removed = new Set([node, ...Array.from(node.getElementsByTagName('*'))]
      .map(item => item.getAttribute('id')).filter(Boolean));
    node.parentNode.removeChild(node);
    if (!indices.length) groups.delete(id);
    if (removed.size) {
      for (const element of [root, ...Array.from(root.getElementsByTagName('*'))]) {
        const referenced = Array.from(element.attributes).some(attr => {
          const value = attr.value.trim();
          if (attr.localName === 'href') return removed.has(value.slice(1));
          const url = /^url\(\s*['"]?#([\w:.-]+)['"]?\s*\)$/i.exec(value);
          return url && removed.has(url[1]);
        });
        if (referenced) throw new Error('其他图形仍引用此对象，无法删除。');
      }
    }
  }
  const order = childElements(root).filter(node => node.localName === 'g');
  if (edits.every(edit => edit.type === 'move') && order.every((node, index) => node === groups.get(layers[index].id))) {
    return svg;
  }
  return new XMLSerializer().serializeToString(root);
}

function checkLayerEdit(before, after, id) {
  const sameOrder = before.layers.length === after.layers.length
    && before.layers.every((layer, index) => layer.id === after.layers[index].id);
  if (!sameOrder) throw new Error('局部修改必须保留原有图层和顺序。');
  function otherContent(root) {
    const copy = root.cloneNode(true);
    for (const child of Array.from(copy.childNodes)) {
      if (child.nodeType === 1 && child.getAttribute('id') === id) copy.removeChild(child);
    }
    const stack = [copy];
    while (stack.length) {
      const element = stack.pop();
      for (const child of Array.from(element.childNodes)) {
        if (child.nodeType === 1) stack.push(child);
        else if (child.nodeType === 8 || child.nodeType === 3 && !child.data.trim()
          && !['text', 'tspan', 'title', 'desc'].includes(element.localName)) element.removeChild(child);
      }
    }
    return copy;
  }
  if (!otherContent(before.root).isEqualNode(otherContent(after.root))) {
    throw new Error('Codex 修改了所选图层以外的 SVG 内容，请重试。');
  }
}

function checkSkinBase({ root, viewBox }) {
  const [group] = Array.from(root.childNodes).filter(node => node.nodeType === 1 && node.localName === 'g');
  const parts = Array.from(group?.childNodes ?? []).filter(node => node.nodeType === 1);
  const [rect] = parts;
  const groupAttrs = new Set(['id', 'aria-label', 'inkscape:label', 'inkscape:groupmode']);
  const rectAttrs = new Set(['id', 'x', 'y', 'width', 'height', 'fill']);
  const rootEffects = ['clip-path', 'mask', 'opacity', 'fill-opacity', 'transform', 'stroke', 'stroke-opacity', 'visibility', 'display', 'rx', 'ry'];
  const allowed = (node, attrs) => Array.from(node.attributes).every(attr => attr.namespaceURI === xmlns || attrs.has(attr.name));
  const label = group?.getAttributeNS(inkscapeNs, 'label') || group?.getAttribute('aria-label');
  const coordinates = () => ['x', 'y', 'width', 'height'].map(name => {
    const value = rect.getAttribute(name);
    if (value === null && (name === 'x' || name === 'y')) return 0;
    return /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i.test(value?.trim()) ? Number(value) : NaN;
  });
  if (rootEffects.some(name => root.hasAttribute(name))
    || group?.getAttribute('id') !== 'skin-base' || label !== '肤色底' || !allowed(group, groupAttrs)
    || parts.length !== 1 || rect.localName !== 'rect' || !allowed(rect, rectAttrs)
    || !/^#[0-9a-f]{6}$/i.test(rect.getAttribute('fill') ?? '')
    || !coordinates().every((value, index) => value === viewBox[index])) {
    throw new Error('肤色底需要一个铺满画布的纯色矩形，位于可独立隐藏的最底层。');
  }
}

module.exports = { readSvg, generatedSvg, previewSvg, layerDetails, selectLayers, validateExportReferences, exportDetails, svgExport, animateSvg, editLayers, checkLayerEdit, checkReferenceRepair, checkSkinBase };
