const { Resvg } = require('@resvg/resvg-js');

const withoutSystemFonts = { font: { loadSystemFonts: false } };

function visible(image) {
  const pixels = image.pixels;
  for (let i = 3; i < pixels.length; i += 4) {
    if (pixels[i]) return true;
  }
  return false;
}

// Only adjacent pieces of the same arm are tested. Forearm includes the cuff.
// Compare isolated alpha, not composited visibility (far limbs may be hidden).
function touching(previous, image) {
  const a = previous.pixels, b = image.pixels;
  const row = image.width * 4;
  for (let i = 3; i < a.length; i += 4) {
    if (a[i] < 16) continue;
    if (b[i] >= 16 || b[i-row] >= 16 || b[i+row] >= 16
      || i % row > 3 && b[i-4] >= 16 || i % row < row-1 && b[i+4] >= 16) return true;
  }
  return false;
}

function coverageFrames(image, { reference, mime, viewBox }) {
  const { coverageRegions } = require('./drawing-coverage.cjs');
  const { width, height } = image;
  const renderRaster = (w, h, body) => new Resvg('<svg xmlns="http://www.w3.org/2000/svg" width="' + w
    + '" height="' + h + '">' + body + '</svg>', withoutSystemFonts).render();
  const source = (format, bytes) => '<image width="' + width + '" height="' + height
    + '" preserveAspectRatio="none" href="data:' + format + ';base64,' + Buffer.from(bytes).toString('base64') + '"/>';
  const original = renderRaster(width, height, source(mime, reference));
  if (!visible(original)) throw new Error('无法检查参考图的透明区域。');
  const coverage = coverageRegions(image, original.pixels, viewBox);
  const frames = [{ coverage }];
  if (!coverage.gapCount) return frames;
  const left = source('image/png', original.asPng()), right = source('image/png', image.asPng());
  for (const { bounds: [x, y, w, h] } of coverage.regions.slice(0, 2)) {
    const side = Math.min(Math.min(width, height), Math.max(100, Math.ceil(Math.max(w, h) * 1.4)));
    const l = Math.min(width - side, Math.max(0, Math.round(x + (w - side) / 2)));
    const t = Math.min(height - side, Math.max(0, Math.round(y + (h - side) / 2)));
    const panel = (offset, color, data) => '<svg x="' + offset + '" width="320" height="320" viewBox="'
      + [l, t, side, side].join(' ') + '" overflow="hidden"><rect width="' + width + '" height="'
      + height + '" fill="' + color + '"/>' + data + '</svg>';
    const pair = renderRaster(648, 320, panel(0, 'white', left) + panel(328, '#ff00a8', right));
    frames.push({ label: '透明缺口对照 ' + frames.length, kind: 'crop', png: pair.asPng() });
  }
  return frames;
}

function render(request, onProgress) {
  if (request.psd) {
    const { createPsdBuffer } = require('./psd.cjs');
    const { svg: artwork, layer, scale, excludeSkinBase } = request.psd;
    return [{ psd: createPsdBuffer(artwork, layer, { scale, excludeSkinBase, onProgress }) }];
  }
  if (request.raster) {
    const { createRasterBuffer } = require('./psd.cjs');
    const { svg: artwork, layer, scale, excludeSkinBase } = request.raster;
    return [{ png: createRasterBuffer(artwork, { layerId: layer, scale, excludeSkinBase }) }];
  }
  const { svg, visibilityOnly, crops, boundsOnly, parts, coverage } = request;
  if (parts) {
    const { isolatedSvg } = require('./drawing-render.cjs');
    const info = require('./svg.cjs').readSvg(svg);
    // Batch the individual visibility checks in one isolated process.
    return parts.map(({ ids, chain, locate }) => {
      const empty = [], gaps = [];
      let previous, bounds;
      for (const id of ids) {
        const renderer = new Resvg(isolatedSvg(info, [id], 640), withoutSystemFonts);
        const image = renderer.render();
        if (locate && ids.length === 1) {
          const box = renderer.getBBox();
          if (box) bounds = [box.x, box.y, box.width, box.height];
        }
        if (!visible(image)) empty.push(id);
        if (chain && previous && !touching(previous, image)) gaps.push(previous.id + ' / ' + id);
        if (chain) previous = { id, pixels: image.pixels };
      }
      if (empty.length) return { empty, gaps };
      return { empty, gaps, ...(bounds && { bounds }), png: render({ svg: isolatedSvg(info, ids, 640) })[0].png };
    });
  }
  const hasText = /<(?:[^\s:<>]+:)?(?:text|tspan)(?=[\s/>])/.test(svg);
  const renderer = new Resvg(svg, hasText ? undefined : withoutSystemFonts);
  if (boundsOnly) {
    const b = renderer.getBBox();
    return [{ bounds: b && [b.x, b.y, b.width, b.height] }];
  }
  const image = renderer.render();
  if (visibilityOnly) return [{ visible: visible(image) }];
  if (coverage) return coverageFrames(image, coverage);
  const png = image.asPng();
  if (!crops) return [{ visible: visible(image), png }];
  const source = '<image width="' + image.width + '" height="' + image.height
    + '" href="data:image/png;base64,' + png.toString('base64') + '"/>';
  return crops.map(({ box, width, height }) => {
    // Render only the raster image into the crop viewport. Out-of-view vector paths
    // never reach resvg at the enlarged crop scale.
    const crop = new Resvg('<svg xmlns="http://www.w3.org/2000/svg" width="' + width + '" height="' + height
      + '" viewBox="' + box.join(' ') + '" preserveAspectRatio="none">' + source + '</svg>', withoutSystemFonts).render();
    return { visible: visible(crop), png: crop.asPng() };
  });
}

function handle(request, send) {
  try {
    const images = render(request, progress => send({ progress }));
    if (request.exportFile && (request.psd || request.raster)) {
      // The main process supplies its own unique temporary path. Large encoded
      // images need not be copied across Electron IPC before the atomic rename.
      const bytes = images[0].psd ?? images[0].png;
      if (!bytes?.length) throw new Error('未生成图像文件。');
      require('node:fs').writeFileSync(request.exportFile, bytes, { flag: 'wx' });
      return send({ images: [{ written: bytes.length }] });
    }
    send({ images });
  } catch (error) { send({ error: error.message, reference: error.reference }); }
}

if (process.parentPort) {
  process.parentPort.once('message', event => handle(event.data, response => process.parentPort.postMessage(response)));
} else {
  process.once('message', request => handle(request, response => process.send(response)));
}
