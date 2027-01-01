// Geometry is sampled from the validated preview, in an inert SVG document.
// Only small arrays of normalized positions go to the animation loop.
const paths = 'path,rect,ellipse,circle,line,polyline,polygon';
const inkscape = 'http://www.inkscape.org/namespaces/inkscape';
const label = node => (node?.getAttributeNS(inkscape, 'label') || node?.getAttribute('aria-label') || node?.id || '').slice(0, 36);
const excluded = 'defs,mask,clipPath,pattern,symbol,[display="none"],[visibility="hidden"],[opacity="0"]';

function viewport(svg) {
  const box = svg.viewBox.baseVal;
  const width = parseFloat(svg.getAttribute('width')) || box.width;
  const height = parseFloat(svg.getAttribute('height')) || box.height;
  const ratio = svg.preserveAspectRatio.baseVal;
  let sx = width / box.width, sy = height / box.height;
  let x = 0, y = 0;
  if (ratio.align !== 1) {
    sx = sy = ratio.meetOrSlice === 2 ? Math.max(sx, sy) : Math.min(sx, sy);
    x = (width - box.width * sx) * ((ratio.align - 2) % 3) / 2;
    y = (height - box.height * sy) * Math.floor((ratio.align - 2) / 3) / 2;
  }
  return new DOMMatrix().scale(1 / width, 1 / height).translate(x, y).scale(sx, sy).translate(-box.x, -box.y);
}

function matrixOf(node, svg, base) {
  const ancestors = [];
  for (let element = node; element; element = element.parentElement) {
    if (element !== svg && element.localName === 'svg') return null;
    ancestors.push(element);
  }
  const matrix = DOMMatrix.fromMatrix(base);
  for (const element of ancestors.reverse()) {
    const list = element.transform?.baseVal;
    for (let i = 0; list && i < list.numberOfItems; i++) matrix.multiplySelf(list.getItem(i).matrix);
  }
  return matrix;
}

// Chromium measures detached paths, but throws for other detached SVG
// shapes. Convert their numeric geometry to a path in the same inert document.
function geometry(node, svg) {
  if (node.localName === 'path') return node;
  const box = svg.viewBox.baseVal;
  const length = name => {
    const unit = node[name].baseVal;
    if (unit.unitType !== 2) return unit.value;
    const size = name === 'r' ? Math.hypot(box.width, box.height) / Math.SQRT2
      : /x|width/.test(name) ? box.width : box.height;
    return unit.valueInSpecifiedUnits / 100 * size;
  };
  let d;
  if (node.localName === 'rect') {
    const x = length('x'), y = length('y'), w = length('width'), h = length('height');
    if (w <= 0 || h <= 0) return null;
    const rx = Math.min(w / 2, length(node.hasAttribute('rx') ? 'rx' : 'ry'));
    const ry = Math.min(h / 2, length(node.hasAttribute('ry') ? 'ry' : 'rx'));
    const arc = 'A' + rx + ' ' + ry + ' 0 0 1 ';
    d = rx > 0 && ry > 0
      ? `M${x + rx} ${y}H${x + w - rx}${arc}${x + w} ${y + ry}V${y + h - ry}${arc}${x + w - rx} ${y + h}` +
        `H${x + rx}${arc}${x} ${y + h - ry}V${y + ry}${arc}${x + rx} ${y}Z`
      : `M${x} ${y}h${w}v${h}H${x}Z`;
  } else if (node.localName === 'ellipse' || node.localName === 'circle') {
    const x = length('cx'), y = length('cy'), circle = node.localName === 'circle';
    const rx = length(circle ? 'r' : 'rx'), ry = length(circle ? 'r' : 'ry');
    if (rx <= 0 || ry <= 0) return null;
    d = `M${x - rx} ${y}a${rx} ${ry} 0 1 0 ${2 * rx} 0a${rx} ${ry} 0 1 0 ${-2 * rx} 0Z`;
  } else if (node.localName === 'line') {
    d = `M${length('x1')} ${length('y1')}L${length('x2')} ${length('y2')}`;
  } else {
    const points = node.points;
    if (points.numberOfItems < 2 || points.numberOfItems > 2000) return null;
    d = 'M' + Array.from(points, p => p.x + ' ' + p.y).join(' ') + (node.localName === 'polygon' ? 'Z' : '');
  }
  const path = svg.ownerDocument.createElementNS(svg.namespaceURI, 'path');
  path.setAttribute('d', d);
  return path;
}

function sample(node, svg, base) {
  if (node.closest(excluded) || node.getAttribute('d')?.length > 24000) return null;
  const matrix = matrixOf(node, svg, base);
  if (!matrix) return null;
  const path = geometry(node, svg);
  if (!path) return null;
  const length = path.getTotalLength();
  if (!Number.isFinite(length) || length <= 0) return null;
  const runs = [[]];
  const count = Math.min(56, Math.max(16, Math.ceil(length / 6)));
  for (let i = 0; i <= count; i++) {
    const point = path.getPointAtLength(length * i / count);
    const { x, y } = matrix.transformPoint(point);
    const last = runs.at(-1).at(-1);
    const visible = x >= 0 && y >= 0 && x <= 1 && y <= 1;
    // A single path can contain multiple independent subpaths.
    if (last && (!visible || Math.hypot(x - last.x, y - last.y) > .19)) runs.push([]);
    if (visible) runs.at(-1).push({ x, y });
  }
  const longest = runs.sort((a, b) => b.length - a.length)[0];
  return longest.length >= 4 ? longest : null;
}

function collect(group, previous, svg, base) {
  const prior = previous?.querySelectorAll(paths);
  const nodes = Array.from(group.querySelectorAll(paths)).slice(0, 400);
  const changed = prior && nodes.filter((node, i) => !node.isEqualNode(prior[i] ?? null));
  const candidates = changed?.length ? changed : nodes;
  const strokes = [];
  for (const node of candidates.slice(0, 16)) {
    try {
      const points = sample(node, svg, base);
      if (points) strokes.push({ id: group.id, points });
    } catch { /* Some SVG geometries require layout. Leave them out. */ }
    if (strokes.length === 5) break;
  }
  return strokes;
}

function penPaths(source, previous, nextLayer) {
  // Keep large drawings responsive. Skipping an animation must never delay delivery.
  if (!source || source.length > 1500000) return {};
  const svg = new DOMParser().parseFromString(source, 'image/svg+xml').documentElement;
  if (svg.localName !== 'svg' || !svg.viewBox?.baseVal.width) return {};
  // Serializers can re-indent untouched groups when a different layer changes.
  // Ignore those nodes so the pen stays on the actual correction.
  const walker = svg.ownerDocument.createTreeWalker(svg, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_COMMENT);
  const formatting = [];
  while (walker.nextNode()) {
    const node = walker.currentNode;
    if (node.nodeType === Node.COMMENT_NODE || !node.data.trim()) formatting.push(node);
  }
  formatting.forEach(node => node.remove());
  const groups = new Map(Array.from(svg.children).filter(node => node.localName === 'g' && node.id)
    .map(node => [node.id, node]));
  const base = viewport(svg);
  const planned = nextLayer && groups.get(nextLayer);
  const next = planned ? collect(planned, null, svg, base) : [];
  const actual = [];
  const changes = [];
  if (!next.length || previous) {
    for (const [id, group] of groups) {
      if (group.isEqualNode(previous?.get(id) ?? null)) continue;
      const strokes = collect(group, previous?.get(id), svg, base);
      if (!strokes.length) continue;
      changes.push(group);
      actual.push(...strokes.slice(0, 3));
      if (changes.length >= (previous ? 12 : 3)) break;
    }
  }
  return { groups, next, actual, changed: !!previous && actual.length > 0, nextLabel: next.length ? label(planned) : '',
    label: previous && changes.length === 1 ? label(changes[0]) : '' };
}

module.exports = { penPaths };
