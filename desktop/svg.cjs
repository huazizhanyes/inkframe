const { DOMParser, XMLSerializer } = require('@xmldom/xmldom');

const svgNs = 'http://www.w3.org/2000/svg';
const inkscapeNs = 'http://www.inkscape.org/namespaces/inkscape';
const xmlns = 'http://www.w3.org/2000/xmlns/';
const shapes = new Set(['path', 'rect', 'circle', 'ellipse', 'line', 'polygon', 'polyline', 'text', 'use']);
const childElements = node => Array.from(node.childNodes).filter(child => child.nodeType === 1);
const elements = new Set([
  ...shapes, 'svg', 'g', 'title', 'desc', 'defs', 'linearGradient', 'radialGradient',
  'stop', 'clipPath', 'mask', 'pattern', 'symbol', 'tspan',
]);
const foreground = new Set(['title', 'desc', 'defs']);
const localUrl = /^url\(\s*['"]?#[\w:.-]+['"]?\s*\)$/i;
const layerId = /^[a-zA-Z0-9_][\w:.-]*$/;
const shapeLabels = {
  path: '路径', rect: '矩形', circle: '圆形', ellipse: '椭圆', line: '线段',
  polygon: '多边形', polyline: '折线', text: '文字', use: '引用', g: '分组', svg: '子画布',
};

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

function readSvg(source) {
  if (typeof source !== 'string' || Buffer.byteLength(source) > 8 * 1024 * 1024) {
    throw new Error('SVG 文件超过 8 MB。');
  }
  if (/<!DOCTYPE|<!ENTITY/i.test(source)) throw new Error('SVG 不能包含外部文档定义。');
  const document = new DOMParser({ onError(level, message) { throw new Error('SVG 语法错误: ' + message); } })
    .parseFromString(source.replace(/^\uFEFF/, ''), 'image/svg+xml');
  const root = document.documentElement;
  if (root?.localName !== 'svg' || root.namespaceURI !== svgNs) throw new Error('缺少原生 SVG 根元素。');
  const viewBox = root.getAttribute('viewBox')?.trim().split(/[\s,]+/).map(Number);
  if (viewBox?.length !== 4 || !viewBox.every(Number.isFinite) || viewBox[2] <= 0 || viewBox[3] <= 0) {
    throw new Error('SVG 需要有效的 viewBox。');
  }
  const ids = new Set();
  const layers = [];
  let geometry = 0;
  const stack = [root];
  for (const child of Array.from(document.childNodes)) {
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
      if (ids.has(id)) throw new Error('SVG 存在重复 ID: ' + id);
      ids.add(id);
    }
    for (const attr of Array.from(node.attributes)) {
      if (attr.namespaceURI === xmlns) continue;
      const name = attr.localName.toLowerCase();
      const value = attr.value.trim();
      const permitsNamespace = !attr.namespaceURI
        || attr.namespaceURI === inkscapeNs && ['label', 'groupmode'].includes(name)
        || attr.namespaceURI === 'http://www.w3.org/1999/xlink' && name === 'href';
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

module.exports = { readSvg, previewSvg, layerDetails, selectLayers, editLayers, checkLayerEdit, checkSkinBase };
