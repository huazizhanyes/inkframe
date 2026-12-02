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
      const rx = Math.min(w / 2, n('rx', n('ry')));
      const ry = Math.min(h / 2, n('ry', rx));
      if (rx <= 0 || ry <= 0) return `M${x} ${y}h${w}v${h}h${-w}Z`;
      const corner = `a${rx} ${ry} 0 0 1`;
      return `M${x + rx} ${y}h${w - 2 * rx}${corner} ${rx} ${ry}v${h - 2 * ry}${corner} ${-rx} ${ry}h${2 * rx - w}${corner} ${-rx} ${-ry}v${2 * ry - h}${corner} ${rx} ${-ry}Z`;
    }
    case 'circle':
    case 'ellipse': {
      const [x, y] = ['cx', 'cy'].map(key => n(key));
      const rx = n('rx', n('r')), ry = n('ry', n('r'));
      if (rx <= 0 || ry <= 0) return '';
      return `M${x - rx} ${y}a${rx} ${ry} 0 1 0 ${2 * rx} 0a${rx} ${ry} 0 1 0 ${-2 * rx} 0Z`;
    }
    default: throw new Error('暂不支持 SVG 元素 <' + node.localName + '>。');
  }
}

function normalizedPath(data, matrix) {
  const path = svgpath(data);
  if (path.err) throw new Error(path.err);
  path.abs().unshort().unarc();
  if (matrix) path.matrix(matrix);
  path.iterate(() => {});
  return path;
}

function paintColor(raw) {
  const channels = colors.get.rgb(raw === 'transparent' ? 'rgba(0,0,0,0)' : raw);
  if (!channels) return null;
  const hex = channels.slice(0, 3).map(value => Math.round(value).toString(16).padStart(2, '0')).join('');
  return { hex: '#' + hex, alpha: channels[3] };
}

module.exports = { children, number, pathData, normalizedPath, paintColor, transforms };
