const { createHash } = require('node:crypto');
const { rasterize } = require('./drawing-render.cjs');

function digest(data) {
  return createHash('sha256').update(data).digest('hex');
}

function reviewRequired(stage) {
  return !!stage.image;
}

async function renderComparison(webContents, reference, mime, info, signal) {
  return comparePng(webContents, reference, mime, await rasterize(info, 720, signal));
}

async function comparePng(webContents, reference, mime, png, region) {
  const sources = [
    'data:' + mime + ';base64,' + reference.toString('base64'),
    'data:image/png;base64,' + png.toString('base64'),
  ];
  const result = await webContents.executeJavaScriptInIsolatedWorld(1001, [{ code: `
    (${compareImages})(${JSON.stringify(sources)}, ${JSON.stringify(region)}, ${toneDetail})
  ` }]);
  return { png: Buffer.from(result.png, 'base64'), diagnostics: result.diagnostics };
}

// Compare soft colour changes at the same scale on both sides. Ignore near
// white canvas and hard contours so a flat fill with an outline doesn't count
// as shading. This runs in the isolated renderer, with no Node dependencies.
function toneDetail(left, right, width, height) {
  const stride = width * 4;
  function difference(pixels, i, step) {
    return Math.abs(pixels[i - step] - pixels[i + step])
      + Math.abs(pixels[i + 1 - step] - pixels[i + 1 + step])
      + Math.abs(pixels[i + 2 - step] - pixels[i + 2 + step]);
  }
  function soft(pixels, i) {
    const contrast = Math.max(difference(pixels, i, 8), difference(pixels, i, stride * 2));
    return contrast >= 12 && contrast < 120;
  }
  let samples = 0, reference = 0, drawing = 0;
  for (let y = 2; y < height - 2; y++) {
    for (let x = 2; x < width - 2; x++) {
      const i = y * stride + x * 4;
      if (Math.min(right[i], right[i + 1], right[i + 2]) > 230) continue;
      samples++;
      if (soft(left, i)) reference++;
      if (soft(right, i)) drawing++;
    }
  }
  return { samples, reference, drawing };
}

async function compareImages(sources, region, measure) {
  const images = await Promise.all(sources.map(async src => {
    const image = new Image();
    image.src = src;
    await image.decode();
    return image;
  }));
  const maxSide = 720;
  const reference = region ? images[1] : images[0];
  const width = Math.max(1, Math.round(maxSide * reference.naturalWidth / Math.max(reference.naturalWidth, reference.naturalHeight)));
  const height = Math.max(1, Math.round(maxSide * reference.naturalHeight / Math.max(reference.naturalWidth, reference.naturalHeight)));
  const canvas = document.createElement('canvas');
  const gap = 12;
  const header = 30;
  canvas.width = width * 2 + gap;
  canvas.height = height + header;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.fillStyle = '#222222';
  ctx.font = '14px sans-serif';
  ctx.fillText('Reference', 0, 20);
  ctx.fillText('SVG', width + gap, 20);
  images.forEach((image, index) => {
    if (region && index === 0) {
      const [x, y, w, h] = region;
      ctx.drawImage(image, x * image.naturalWidth, y * image.naturalHeight, w * image.naturalWidth,
        h * image.naturalHeight, 0, header, width, height);
      return;
    }
    const scale = Math.min(width / image.naturalWidth, height / image.naturalHeight);
    const w = image.naturalWidth * scale;
    const h = image.naturalHeight * scale;
    ctx.drawImage(image, index * (width + gap) + (width - w) / 2, header + (height - h) / 2, w, h);
  });
  const left = ctx.getImageData(0, header, width, height).data;
  const right = ctx.getImageData(width + gap, header, width, height).data;
  let delta = 0;
  for (let i = 0; i < left.length; i += 4) {
    delta += Math.abs(left[i] - right[i]) + Math.abs(left[i + 1] - right[i + 1]) + Math.abs(left[i + 2] - right[i + 2]);
  }
  return {
    png: canvas.toDataURL('image/png').split(',')[1],
    diagnostics: { version: 1, meanRgbDelta: delta / (width * height * 3 * 255),
      ...(!region && { toneDetail: measure(left, right, width, height) }) },
  };
}

function readReview(text) {
  const cleaned = text?.trim();
  if (!cleaned || cleaned.length > 4000) return null;
  try {
    const review = JSON.parse(cleaned.match(/^```(?:json)?\s+([\s\S]+?)\s*```$/i)?.[1] ?? cleaned);
    if (!['pass', 'needs_work'].includes(review.status) || typeof review.notes !== 'string'
      || !review.notes.trim() || review.notes.length > 600) return null;
    return { status: review.status, notes: review.notes.trim(),
      ...(/^[a-f0-9]{64}$/.test(review.svgHash) && { svgHash: review.svgHash }) };
  } catch { return null; }
}

function currentInlineReview(svg, comparison, text) {
  const review = readReview(text);
  return comparison && comparison.svg === svg && review?.svgHash === comparison.svgHash && comparison.referenceHash
    ? { ...review, mode: 'inline' } : null;
}

module.exports = { comparePng, digest, reviewRequired, renderComparison, readReview, currentInlineReview, toneDetail };
