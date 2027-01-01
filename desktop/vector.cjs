const svgpath = require('svgpath');
const colors = require('color-string');

const children = node => Array.from(node.childNodes).filter(child => child.nodeType === 1);
const transforms = require('svgpath/lib/transform_parse');
const unitNumber = /^[+-]?(?:\d*\.\d+|\d+\.?\d*)(?:e[+-]?\d+)?$/i;

function number(node, key, fallback = 0) {
  const raw = node.getAttribute(key);
  if (raw === null) return fallback;
  const cleaned = raw.trim().replace(/px$/, '');
  if (!unitNumber.test(cleaned) || !Number.isFinite(Number(cleaned))) throw new Error('暂不支持属性 ' + key + '=' + raw);
  return Number(cleaned);
}

function pathData(node) {
  const n = (key, fallback) => number(node, key, fallback);
  switch (node.localName) {
    case 'path': return node.getAttribute('d') ?? '';
    case 'line': return `M${n('x1')} ${n('y1')}L${n('x2')} ${n('y2')}`;
    case 'polygon':
    case 'polyline': {
      const points = (node.getAttribute('points') ?? '').trim().split(/[\s,]+/);
      if (points.length < 4 || points.length % 2 || !points.every(point => unitNumber.test(point))) {
        throw new Error('无效的多边形坐标。');
      }
      return 'M' + points.join(' ') + (node.localName === 'polygon' ? 'Z' : '');
    }
    case 'rect': {
      const [x, y, w, h] = ['x', 'y', 'width', 'height'].map(key => n(key));
      if (w <= 0 || h <= 0) return '';
      const radiusX = n('rx', n('ry'));
      const rx = Math.min(w / 2, radiusX);
      const ry = Math.min(h / 2, n('ry', radiusX));
      if (rx <= 0 || ry <= 0) return `M${x} ${y}h${w}v${h}h${-w}Z`;
      const corner = `a${rx} ${ry} 0 0 1`;
      return `M${x + rx} ${y}h${w - 2 * rx}${corner} ${rx} ${ry}v${h - 2 * ry}${corner} ${-rx} ${ry}h${2 * rx - w}${corner} ${-rx} ${-ry}v${2 * ry - h}${corner} ${rx} ${-ry}Z`;
    }
    case 'circle':
    case 'ellipse': {
      const [x, y] = ['cx', 'cy'].map(key => n(key));
      const rx = n('rx', n('r')), ry = n('ry', n('r'));
      if (rx <= 0 || ry <= 0) return '';
      return `M${x + rx} ${y}a${rx} ${ry} 0 1 1 ${-2 * rx} 0a${rx} ${ry} 0 1 1 ${2 * rx} 0Z`;
    }
    default: throw new Error('暂不支持 SVG 元素 <' + node.localName + '>。');
  }
}

function absolutePath(data, allowIncompleteClose = false) {
  const path = svgpath(data);
  if (path.err) {
    const offset = Number(/at pos (\d+)\)$/.exec(path.err)?.[1]);
    const trailingClose = Number.isInteger(offset) && /^z\s*$/i.test(data.slice(offset));
    if (!allowIncompleteClose || !trailingClose || path.segments.length < 2) throw new Error(path.err);
    // Ignore an incomplete trailing command before Z. SVG renderers keep the
    // valid path prefix, and filling that open subpath closes it implicitly.
  }
  return toAbsolute(path);
}

function toAbsolute(path) {
  path.abs().unshort();
  if (path.segments.some(segment => !segment.slice(1).every(Number.isFinite))) {
    throw new Error('路径坐标超出有效范围。');
  }
  return path;
}

function animatePath(data) {
  let path = svgpath(data);
  if (!path.err) return toAbsolute(path);

  // Commas separate numbers; replacing them with spaces also fixes stray
  // commas next to commands without merging adjacent coordinates.
  const cleaned = data.replace(/[,，]/g, ' ').replace(/[−－]/g, '-');
  if (cleaned !== data) path = svgpath(cleaned);
  if (path.err) {
    const offset = Number(/at pos (\d+)\)$/.exec(path.err)?.[1]);
    if (!Number.isInteger(offset) || !path.segments.length) throw new Error(path.err);
    const rest = cleaned.slice(offset);
    const trailingClose = /^z\s*$/i.test(rest);
    if (!trailingClose && !/^SvgPath: (param should start|missed param)/.test(path.err)) throw new Error(path.err);

    // svgpath retains complete parameter groups. Resume at an explicit
    // command, never guessing the missing endpoint or closing a broken tail.
    if (rest && !trailingClose) {
      // A broken move has no known origin. Don't join two separate contours.
      if (!/^[mlhvcsqtaz]/i.test(rest) || /m\s*(?:[+\d.e-]+\s*)?$/i.test(cleaned.slice(0, offset))) {
        throw new Error(path.err);
      }
      const tail = svgpath('M0 0 ' + rest);
      if (tail.err) throw new Error(path.err);
      // Discard the parser-only move before resolving relative coordinates.
      path.segments = path.segments.concat(tail.segments.slice(1));
    }
  }
  if (!path.segments.some(([command]) => /[lhvcsqta]/i.test(command))) {
    throw new Error('路径缺少完整的绘制坐标。');
  }
  return toAbsolute(path);
}

function normalizedPath(data, matrix) {
  const path = absolutePath(data).unarc();
  if (matrix) path.matrix(matrix);
  path.iterate(() => {});
  return path;
}

function cubicArc(x, y, [rx, ry, angle, large, sweep, endX, endY], tolerance) {
  if (x === endX && y === endY) return [];
  if (!rx || !ry) return [['L', endX, endY]];
  const rotation = (angle % 360) * Math.PI / 180;
  const cos = Math.cos(rotation), sin = Math.sin(rotation);
  const dx = (x - endX) / 2, dy = (y - endY) / 2;
  rx = Math.abs(rx);
  ry = Math.abs(ry);
  let u = (cos * dx + sin * dy) / rx;
  let v = (-sin * dx + cos * dy) / ry;
  const scale = Math.hypot(u, v);
  if (scale > 1) {
    rx *= scale;
    ry *= scale;
    u /= scale;
    v /= scale;
  }
  const distance = Math.min(1, Math.hypot(u, v));
  const offset = (large === sweep ? -1 : 1) * Math.sqrt(1 - distance ** 2);
  const cx = offset * (v / distance), cy = -offset * (u / distance);
  const start = Math.atan2(v - cy, u - cx);
  const end = Math.atan2(-v - cy, -u - cx);
  let sweepAngle = end - start;
  if (sweep && sweepAngle < 0) sweepAngle += 2 * Math.PI;
  if (!sweep && sweepAngle > 0) sweepAngle -= 2 * Math.PI;
  if (![rx, ry, start, sweepAngle].every(Number.isFinite) || !sweepAngle) {
    throw new Error('圆弧坐标超出有效范围。');
  }
  let count = Math.ceil(Math.abs(sweepAngle) / (Math.PI / 2));
  while (true) {
    const half = sweepAngle / count / 2;
    const leading = 8 * Math.tan(half / 2) * Math.cos(half) - 4 * Math.sin(half);
    // The squared radial error peaks at leading² / 432 on a unit arc.
    if (Math.max(rx, ry) * leading ** 2 / 864 <= tolerance) break;
    count *= 2;
    if (count > 2048) throw new Error('圆弧过大，无法在误差范围内转换。');
  }
  const midpointX = x / 2 + endX / 2, midpointY = y / 2 + endY / 2;
  const project = (a, b) => [midpointX + cos * rx * (a + cx) - sin * ry * (b + cy),
    midpointY + sin * rx * (a + cx) + cos * ry * (b + cy)];
  const step = sweepAngle / count;
  const k = 4 / 3 * Math.tan(step / 4);
  return Array.from({ length: count }, (_unused, index) => {
    const a = start + step * index, b = a + step;
    return ['C', ...project(Math.cos(a) - k * Math.sin(a), Math.sin(a) + k * Math.cos(a)),
      ...project(Math.cos(b) + k * Math.sin(b), Math.sin(b) - k * Math.cos(b)),
      ...(index === count - 1 ? [endX, endY] : project(Math.cos(b), Math.sin(b)))];
  });
}

function cubicPath(data, tolerance = .01, compact = false) {
  // Round generated controls only, never endpoints. Respect magnification.
  const digits = Math.min(15, Math.max(3, Math.ceil(-Math.log10(tolerance / 50))));
  const path = animatePath(data);
  const commands = [];
  path.iterate(([command, ...values], _index, x, y) => {
    if (!'MLHVQCAZ'.includes(command)) throw new Error('暂不支持路径指令 ' + command + '。');
    let segment = [command, ...values];
    if (command === 'H') segment = ['L', values[0], y];
    if (command === 'V') segment = ['L', x, values[0]];
    if (command === 'Q') {
      const [cx, cy, endX, endY] = values;
      segment = ['C', x + (cx - x) * 2 / 3, y + (cy - y) * 2 / 3,
        endX + (cx - endX) * 2 / 3, endY + (cy - endY) * 2 / 3, endX, endY];
    }
    const parts = command === 'A' ? cubicArc(x, y, values, tolerance) : [segment];
    for (const part of parts) {
      if (!part.slice(1).every(Number.isFinite)) throw new Error('路径坐标超出有效范围。');
      if (compact && (command === 'Q' || command === 'A') && part[0] === 'C') {
        for (let i = 1; i <= 4; i++) part[i] = Number(part[i].toFixed(digits));
      }
      commands.push(part.join(' '));
      if (commands.length > 100000) throw new Error('转换后的路径包含过多节点。');
    }
  });
  return commands.join(' ');
}

function paintColor(raw) {
  const channels = colors.get.rgb(raw === 'transparent' ? 'rgba(0,0,0,0)' : raw);
  if (!channels) return null;
  const hex = channels.slice(0, 3).map(value => Math.round(value).toString(16).padStart(2, '0')).join('');
  return { hex: '#' + hex, alpha: channels[3] };
}

module.exports = { children, number, pathData, absolutePath, animatePath, normalizedPath, cubicPath, paintColor, transforms };
