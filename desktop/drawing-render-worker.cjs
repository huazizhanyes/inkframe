const { Resvg } = require('@resvg/resvg-js');

function visible(image) {
  const pixels = image.pixels;
  for (let i = 3; i < pixels.length; i += 4) {
    if (pixels[i]) return true;
  }
  return false;
}

function render({ svg, visibilityOnly, crops }) {
  const image = new Resvg(svg).render();
  if (visibilityOnly) return [{ visible: visible(image) }];
  const png = image.asPng();
  if (!crops) return [{ visible: visible(image), png }];
  const source = '<image width="' + image.width + '" height="' + image.height
    + '" href="data:image/png;base64,' + png.toString('base64') + '"/>';
  return crops.map(({ box, width, height }) => {
    // Render only the raster image into the crop viewport. Out-of-view vector paths
    // never reach resvg at the enlarged crop scale.
    const crop = new Resvg('<svg xmlns="http://www.w3.org/2000/svg" width="' + width + '" height="' + height
      + '" viewBox="' + box.join(' ') + '" preserveAspectRatio="none">' + source + '</svg>').render();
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
