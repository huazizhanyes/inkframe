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

function render({ svg, visibilityOnly, crops, boundsOnly, parts }) {
  if (parts) {
    const { isolatedSvg } = require('./drawing-render.cjs');
    const info = require('./svg.cjs').readSvg(svg);
    // Batch the individual visibility checks in one isolated process.
    return parts.map(({ ids, chain }) => {
      const empty = [], gaps = [];
      let previous;
      for (const id of ids) {
        const image = new Resvg(isolatedSvg(info, [id], 640), withoutSystemFonts).render();
        if (!visible(image)) empty.push(id);
        if (chain && previous && !touching(previous, image)) gaps.push(previous.id + ' / ' + id);
        if (chain) previous = { id, pixels: image.pixels };
      }
      if (empty.length) return { empty, gaps };
      return { empty, gaps, png: render({ svg: isolatedSvg(info, ids, 640) })[0].png };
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
  try { send({ images: render(request) }); }
  catch (error) { send({ error: error.message }); }
}

if (process.parentPort) {
  process.parentPort.once('message', event => handle(event.data, response => process.parentPort.postMessage(response)));
} else {
  process.once('message', request => handle(request, response => process.send(response)));
}
