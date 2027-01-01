const { Resvg } = require('@resvg/resvg-js');
const { readSvg, exportDetails, validateExportReferences } = require('./svg.cjs');
const { isolatedSvgAtSize, sizedSvg } = require('./drawing-render.cjs');

const maxCanvasPixels = 32_000_000;
const maxLayerPixels = 96_000_000;
const withoutSystemFonts = { font: { loadSystemFonts: false } };

function exportSize(info, scale = 1) {
  if (scale !== 1 && scale !== 2) throw new Error('导出倍率只能为 1× 或 2×。');
  const [width, height] = exportDetails(info).dimensions.map(value => Math.max(1, Math.round(value * scale)));
  if (width > 30000 || height > 30000 || width * height > maxCanvasPixels) {
    throw new Error('导出尺寸过大。请选择 1×，或使用矢量格式导出。');
  }
  return [width, height];
}

function renderPixels(svg) {
  const hasText = /<(?:[^\s:<>]+:)?(?:text|tspan)(?=[\s/>])/.test(svg);
  return new Resvg(svg, hasText ? undefined : withoutSystemFonts).render();
}

// resvg returns premultiplied RGBA. PSD pixel channels require straight alpha,
// otherwise partially transparent colored edges are visibly too dark.
function straightAlpha(data) {
  for (let i = 0; i < data.length; i += 4) {
    const alpha = data[i + 3];
    if (!alpha || alpha === 255) continue;
    const factor = 255 / alpha;
    data[i] = Math.min(255, Math.round(data[i] * factor));
    data[i + 1] = Math.min(255, Math.round(data[i + 1] * factor));
    data[i + 2] = Math.min(255, Math.round(data[i + 2] * factor));
  }
  return data;
}

function trimPixels(image) {
  const { width, height, pixels } = image;
  let left = width, top = height, right = -1, bottom = -1;
  for (let y = 0; y < height; y++) {
    for (let x = 0, index = (y * width + x) * 4; x < width; x++, index += 4) {
      if (!pixels[index + 3]) continue;
      if (x < left) left = x;
      if (x > right) right = x;
      if (y < top) top = y;
      if (y > bottom) bottom = y;
    }
  }
  if (right < left || bottom < top) return null;
  const croppedWidth = right - left + 1;
  const croppedHeight = bottom - top + 1;
  const data = new Uint8Array(croppedWidth * croppedHeight * 4);
  const rowLength = croppedWidth * 4;
  for (let y = 0; y < croppedHeight; y++) {
    const start = ((top + y) * width + left) * 4;
    data.set(pixels.subarray(start, start + rowLength), y * rowLength);
  }
  return { left, top, right: right + 1, bottom: bottom + 1,
    imageData: { data: straightAlpha(data), width: croppedWidth, height: croppedHeight } };
}

function sourceLayers(info, layerId, excludeSkinBase) {
  validateExportReferences(info.root);
  const available = info.layers;
  if (layerId && !available.some(layer => layer.id === layerId)) throw new Error('该图层不在当前版本中。');
  if (excludeSkinBase && layerId === 'skin-base') throw new Error('不能在单独导出肤色底时隐藏该图层。');
  return (layerId ? available.filter(layer => layer.id === layerId) : available)
    .filter(layer => !(excludeSkinBase && layer.id === 'skin-base'));
}

function renderSource(info, layers, width, height) {
  return layers.length === info.layers.length
    ? sizedSvg(info, width, height)
    : isolatedSvgAtSize(info, layers.map(layer => layer.id), width, height);
}

function createRasterBuffer(source, { layerId, scale = 1, excludeSkinBase = false } = {}) {
  const info = readSvg(source);
  const [width, height] = exportSize(info, scale);
  const layers = sourceLayers(info, layerId, excludeSkinBase);
  if (!layers.length) throw new Error('作品没有可导出的可见图层。');
  return renderPixels(renderSource(info, layers, width, height)).asPng();
}

function createPsdBuffer(source, layerId, { scale = 1, excludeSkinBase = false, onProgress } = {}) {
  const info = readSvg(source);
  const [width, height] = exportSize(info, scale);
  const selected = sourceLayers(info, layerId, excludeSkinBase);
  if (!selected.length) throw new Error('作品没有可导出的可见图层。');
  const { ColorMode, writePsdBuffer } = require('ag-psd');
  let layerPixels = 0;
  const children = [];
  // PSD records are written back to front, exactly like SVG paint order.
  for (const item of selected) {
    onProgress?.({ completed: children.length, total: selected.length });
    const svg = isolatedSvgAtSize(info, [item.id], width, height);
    const cropped = trimPixels(renderPixels(svg));
    if (!cropped) {
      children.push({ name: item.label.slice(0, 255) });
      continue;
    }
    layerPixels += cropped.imageData.width * cropped.imageData.height;
    if (layerPixels > maxLayerPixels) {
      throw new Error('分层图像总尺寸过大。请选择 1×，或使用 Animate 矢量格式导出。');
    }
    children.push({ name: item.label.slice(0, 255), ...cropped });
  }
  if (!layerPixels) throw new Error('作品没有可导出的可见图层。');
  onProgress?.({ completed: selected.length, total: selected.length });
  const composite = renderPixels(renderSource(info, selected, width, height));
  const imageData = { data: straightAlpha(composite.pixels), width, height };
  return writePsdBuffer({ width, height, bitsPerChannel: 8, colorMode: ColorMode.RGB, imageData, children },
    { noBackground: true });
}

module.exports = { createPsdBuffer, createRasterBuffer };
