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
function inverse([a, b, c, d, x, y]) {
  const determinant = a * d - b * c;
  if (!Number.isFinite(determinant) || !determinant) throw new Error('重复纹理的坐标变换不可逆。');
  return [d, -b, -c, a, c * y - d * x, b * x - a * y].map(value => value / determinant);
}
const alpha = (node, key, fallback = 1) => {
  const raw = node.getAttribute(key);
  if (raw === null) return fallback;
  const value = raw.endsWith('%') ? Number(raw.slice(0, -1)) / 100 : Number(raw);
  if (!Number.isFinite(value)) throw new Error('无效的 ' + key + '。');
  return Math.max(0, Math.min(1, value));
};

function gradientPaint(node, bounds, opacity) {
  const objectBox = node.getAttribute('gradientUnits') !== 'userSpaceOnUse';
  const [left, top, right, bottom] = bounds;
  const w = right - left, h = bottom - top;
  if (objectBox && (!w || !h)) return '';
  if (node.hasAttribute('href') || node.hasAttribute('xlink:href')) throw new Error('暂不支持引用式渐变。');
  const radial = node.localName === 'radialGradient';
  const coordinate = (key, fallback) => {
    const raw = node.getAttribute(key);
    if (raw === null && objectBox) return fallback;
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
  return `<${name} spreadMethod="${spread}"${focal}>${matrix(mapping.toArray())}${entries.join('')}</${name}>`;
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
  const fill = filled ? (reverse ? ' fillStyle0="1"' : ' fillStyle1="1"') : '';
  const ordinary = edge.filter(piece => piece.stroke).map(piece => piece.data).join('');
  const closure = edge.filter(piece => !piece.stroke).map(piece => piece.data).join('');
  return (ordinary ? `<Edge${fill}${stroked ? ' strokeStyle="1"' : ''} edges="${ordinary}"/>` : '')
    + (closure ? `<Edge${fill} edges="${closure}"/>` : '') + cubics.join('');
}

const defaults = { fill: 'black', stroke: 'none', color: 'black', display: 'inline', visibility: 'visible',
  'fill-opacity': '1', 'stroke-opacity': '1', 'stroke-width': '1', 'stroke-linecap': 'butt',
  'stroke-linejoin': 'miter', 'stroke-miterlimit': '4', 'fill-rule': 'nonzero',
  'stroke-dasharray': 'none', 'paint-order': 'normal' };

function svgLayers(root, viewBox, addMaskedSymbol) {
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
    if (activeReferences.size >= 32 || ++referenceCount > 4096) throw new Error('<use> 引用数量超出 FLA 导出范围。');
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

  function draw(node, inherited, parentMatrix, parentOpacity, insideClip = false) {
    // Definitions can also be inline siblings of the shapes that reference them.
    if (['title', 'desc', 'defs', 'clipPath', 'linearGradient', 'radialGradient', 'pattern', 'mask'].includes(node.localName)) return '';
    const props = attributes(node, inherited);
    if (props.display === 'none') return '';
    const opacity = parentOpacity * alpha(node, 'opacity');
    if (!opacity) return '';
    for (const key of ['mask', 'filter', 'marker-start', 'marker-mid', 'marker-end', 'vector-effect']) {
      if (node.hasAttribute(key) && node.getAttribute(key) !== 'none') throw new Error('暂不支持 ' + key + '。');
    }
    const combined = transforms(node.getAttribute('transform') ?? '');
    const mapping = transforms('').matrix(parentMatrix).matrix(combined.toArray()).toArray();
    const clip = node.getAttribute('clip-path');
    if (clip && clip !== 'none' && !insideClip) {
      const definition = definitions.get(localRef(clip));
      if (!addMaskedSymbol || definition?.localName !== 'clipPath'
        || definition.getAttribute('clipPathUnits') === 'objectBoundingBox') throw new Error('暂不支持该 clip-path。');
      const name = node.getAttribute('aria-label') || node.getAttribute('id') || definition.getAttribute('id');
      const content = draw(node, inherited, parentMatrix, parentOpacity, true);
      const clipMatrix = transforms('').matrix(mapping).matrix(transforms(definition.getAttribute('transform') ?? '').toArray()).toArray();
      const mask = children(definition).map(child => drawMask(child, clipMatrix)).join('');
      return addMaskedSymbol(name, mask, content);
    }
    if (node.localName === 'g') return children(node).map(child => draw(child, props, mapping, opacity)).join('');
    if (node.localName === 'use') return drawUse(node, mapping, (target, positioned) => draw(target, props, positioned, opacity));
    if (props.visibility !== 'visible') return '';
    if (props['stroke-dasharray'] !== 'none' || props['paint-order'] !== 'normal') throw new Error('暂不支持虚线或自定义绘制顺序。');
    const data = pathData(node);
    if (!data) return '';
    const path = normalizedPath(data);
    const bounds = () => svgPathBbox(path.toString());
    const fillDefinition = definitions.get(localRef(props.fill));
    const pattern = fillDefinition?.localName === 'pattern';
    const amount = key => alpha(node, key + '-opacity', Number(props[key + '-opacity'].replace('%', ''))
      / (props[key + '-opacity'].endsWith('%') ? 100 : 1)) * opacity;
    function paint(key) {
      const raw = props[key] === 'currentColor' ? props.color : props[key];
      if (raw === 'none' || (key === 'fill' && node.localName === 'line')) return '';
      const definition = definitions.get(localRef(raw));
      if (['linearGradient', 'radialGradient'].includes(definition?.localName)) return gradientPaint(definition, bounds(), amount(key));
      const color = paintColor(raw);
      if (!color) throw new Error('暂不支持填充或描边 ' + raw + '。');
      return `<SolidColor color="${color.hex}" alpha="${round(amount(key) * color.alpha)}"/>`;
    }
    const fill = pattern && addMaskedSymbol ? '' : paint('fill');
    const stroke = paint('stroke');
    let strokeStyle = '';
    if (stroke) {
      const weight = Number(props['stroke-width'].replace(/px$/, ''));
      const cap = { butt: 'none', round: 'round', square: 'square' }[props['stroke-linecap']];
      const join = props['stroke-linejoin'];
      const miter = Number(props['stroke-miterlimit']);
      if (!Number.isFinite(weight) || !cap || !['round', 'bevel', 'miter'].includes(join) || !Number.isFinite(miter)) {
        throw new Error('暂不支持该描边属性。');
      }
      if (weight > 0) strokeStyle = `<strokes><StrokeStyle index="1"><SolidStroke weight="${weight}" caps="${cap}" joints="${join}" miterLimit="${miter}"><fill>${stroke}</fill></SolidStroke></StrokeStyle></strokes>`;
    }
    const texture = pattern && addMaskedSymbol ? drawPattern(fillDefinition, node, path, mapping, amount('fill')) : '';
    if (!fill && !strokeStyle) return texture;
    const edges = edgeGeometry(path, !!fill, !!strokeStyle, false);
    if (!edges) return texture;
    return texture + '<DOMShape isDrawingObject="true">' + matrix(mapping)
      + (fill ? '<fills><FillStyle index="1">' + fill + '</FillStyle></fills>' : '')
      + strokeStyle + '<edges>' + edges + '</edges></DOMShape>';
  }

  function filledMask(path, mapping) {
    return '<DOMShape isDrawingObject="true">' + matrix(mapping)
      + '<fills><FillStyle index="1"><SolidColor color="#000000"/></FillStyle></fills><edges>'
      + edgeGeometry(path, true, false, false) + '</edges></DOMShape>';
  }

  function drawMask(node, parentMatrix) {
    if (['title', 'desc'].includes(node.localName) || node.getAttribute('display') === 'none') return '';
    if (node.hasAttribute('clip-path') || node.hasAttribute('mask')) throw new Error('暂不支持嵌套的裁剪定义。');
    const mapping = transforms('').matrix(parentMatrix)
      .matrix(transforms(node.getAttribute('transform') ?? '').toArray()).toArray();
    if (node.localName === 'g') return children(node).map(child => drawMask(child, mapping)).join('');
    if (node.localName === 'use') return drawUse(node, mapping, drawMask);
    if (node.localName === 'line' || node.getAttribute('visibility') === 'hidden') return '';
    const data = pathData(node);
    return data ? filledMask(normalizedPath(data), mapping) : '';
  }

  const activePatterns = new Set();
  function drawPattern(definition, node, outline, mapping, opacity) {
    if (!opacity) return '';
    if (definition.getAttribute('patternUnits') !== 'userSpaceOnUse'
      || definition.getAttribute('patternContentUnits') === 'objectBoundingBox'
      || ['viewBox', 'href', 'xlink:href'].some(key => definition.hasAttribute(key))
      || activePatterns.has(definition)) throw new Error('暂不支持该重复纹理。');
    const x = number(definition, 'x'), y = number(definition, 'y');
    const width = number(definition, 'width'), height = number(definition, 'height');
    if (width <= 0 || height <= 0) return '';
    const patternMatrix = transforms(definition.getAttribute('patternTransform') ?? '').toArray();
    const inversePattern = inverse(patternMatrix);
    const [left, top, right, bottom] = svgPathBbox(normalizedPath(outline.toString(), inversePattern).toString());
    const firstX = Math.floor((left - x) / width), lastX = Math.ceil((right - x) / width);
    const firstY = Math.floor((top - y) / height), lastY = Math.ceil((bottom - y) / height);
    if ((lastX - firstX) * (lastY - firstY) > 4096
      || ![firstX, firstY, lastX, lastY].every(Number.isSafeInteger)) throw new Error('重复纹理的图块数量超出 FLA 导出范围。');
    const local = [1, 0, 0, 1, 0, 0];
    activePatterns.add(definition);
    let tile;
    try {
      const tileArt = children(definition).map(child => draw(child, attributes(definition, defaults), local, opacity)).join('');
      const tileMask = filledMask(normalizedPath(`M0 0H${width}V${height}H0Z`), local);
      tile = addMaskedSymbol(definition.getAttribute('id'), tileMask, tileArt, true);
    } finally {
      activePatterns.delete(definition);
    }
    let tiles = '';
    for (let row = firstY; row < lastY; row++) {
      for (let column = firstX; column < lastX; column++) {
        const position = transforms('').matrix(mapping).matrix(patternMatrix)
          .translate(x + column * width, y + row * height).toArray();
        tiles += tile(position);
      }
    }
    return addMaskedSymbol(node.getAttribute('id') || definition.getAttribute('id'), filledMask(outline, mapping), tiles);
  }

  const base = transforms(root.getAttribute('transform') ?? '').toArray();
  const parent = transforms('').translate(-x, -y).matrix(base).toArray();
  return new Map(children(root).filter(node => node.localName === 'g').map(node => {
    try { return [node.getAttribute('id'), draw(node, attributes(root, defaults), parent, alpha(root, 'opacity'))]; }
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

function createStaticFla({ root, viewBox, layers }, name, filename) {
  if (['clip-path', 'mask'].some(key => root.hasAttribute(key) && root.getAttribute(key) !== 'none')) {
    throw new Error('暂不支持在 SVG 根画布上应用裁剪或遮罩。');
  }
  const library = {};
  const includes = [];
  const stamp = Math.floor(Date.now() / 1000);
  function addMaskedSymbol(label, mask, content, reusable = false) {
    if (!mask || !content) return reusable ? () => '' : '';
    const index = includes.length + 1;
    const symbol = (label + ' ' + index).replace(/[<>:"/\\|?*\x00-\x1f]/g, '_');
    const itemId = stamp.toString(16) + '-' + index.toString(16).padStart(8, '0');
    const layers = '<DOMLayer name="裁剪形状" layerType="mask" color="#9933CC" locked="true"><frames>'
      + frame(0, 1, mask) + '</frames></DOMLayer>'
      + '<DOMLayer name="矢量内容" parentLayerIndex="0" color="#47816B" locked="true"><frames>'
      + frame(0, 1, content) + '</frames></DOMLayer>';
    library['LIBRARY/' + symbol + '.xml'] = strToU8(
      `<DOMSymbolItem ${namespaces} name="${xml(symbol)}" itemID="${itemId}" symbolType="graphic" lastModified="${stamp}"><timeline><DOMTimeline name="${xml(symbol)}"><layers>${layers}</layers></DOMTimeline></timeline></DOMSymbolItem>`);
    includes.push(`<Include href="${xml(symbol)}.xml" itemIcon="1" loadImmediate="false" itemID="${itemId}" lastModified="${stamp}"/>`);
    const instance = position => `<DOMSymbolInstance libraryItemName="${xml(symbol)}" symbolType="graphic" loop="single frame">`
      + (position ? matrix(position) : '<matrix><Matrix/></matrix>') + '<transformationPoint><Point/></transformationPoint></DOMSymbolInstance>';
    return reusable ? instance : instance();
  }
  const art = svgLayers(root, viewBox, addMaskedSymbol);
  if (![...art.values()].some(Boolean)) throw new Error('当前 SVG 没有可导出的可见矢量图形。');
  const timeline = [...layers].reverse().map(({ id, label }, index) => {
    const selected = index === 0 ? ' current="true" isSelected="true"' : '';
    return `<DOMLayer name="${xml(label)}" color="#47816B"${selected}><frames>${frame(0, 1, art.get(id))}</frames></DOMLayer>`;
  }).join('');
  const symbols = includes.length ? '<symbols>' + includes.join('') + '</symbols>' : '';
  return packageFla(filename, flaDocument(viewBox, 24, name, timeline, symbols), library);
}

function createFla(poses, viewBox, layers, draft, filename) {
  const art = poses.map(root => svgLayers(root, viewBox));
  const posesAt = framePoses(draft);
  const timeline = [...layers].reverse().map(({ id, label }) => {
    const active = id === draft.layer;
    let frames = '';
    for (let index = 0; index < frameCount;) {
      const shapes = art[posesAt[index]].get(id);
      let end = index + 1;
      while (end < frameCount && art[posesAt[end]].get(id) === shapes) end++;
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
  const mainLayer = `<DOMLayer name="表情" color="#47816B" current="true" isSelected="true"><frames>${frame(0, frameCount, instance)}</frames></DOMLayer>`;
  const symbols = `<symbols><Include href="${symbolName}.xml" itemIcon="1" loadImmediate="false" itemID="${itemId}" lastModified="${stamp}"/></symbols>`;
  return packageFla(filename, flaDocument(viewBox, draft.fps, draft.name, mainLayer, symbols),
    { ['LIBRARY/' + symbolName + '.xml']: strToU8(symbol) });
}

module.exports = { createFla, createStaticFla };
