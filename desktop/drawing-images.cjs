const fs = require('node:fs/promises');
const path = require('node:path');
const { createHash } = require('node:crypto');

// Limits apply to encoded files before Base64, never the project's originals.
function imageBudget(review, compact) {
  return 1024 * (compact ? review ? 112 : 144 : review ? 288 : 448);
}

// Runs in the same isolated Chromium world as the side-by-side comparison.
async function encodeForModel(source, limit, longest) {
  const image = new Image();
  image.src = source;
  await image.decode();
  const canvas = document.createElement('canvas');
  const ctx = canvas.getContext('2d', { alpha: false });
  const scale = Math.min(1, longest / Math.max(image.naturalWidth, image.naturalHeight));
  for (let size = scale; size > 0; size *= 0.76) {
    canvas.width = Math.max(1, Math.round(image.naturalWidth * size));
    canvas.height = Math.max(1, Math.round(image.naturalHeight * size));
    // A white matte erases white clothing on a transparent reference.
    ctx.fillStyle = '#c8c8c8';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
    for (const quality of [0.94, 0.86, 0.76]) {
      const data = canvas.toDataURL('image/jpeg', quality).split(',')[1];
      if (data && data.length <= 4 * Math.floor(limit / 3)) return data;
    }
    if (Math.max(canvas.width, canvas.height) <= 96) break;
  }
  throw new Error('无法在体积限制内生成绘制检查图。');
}

async function packImages(webContents, entries, { review = false, compact = false } = {}) {
  if (!entries.length) return [];
  const budget = imageBudget(review, compact);
  const weights = entries.map(({ priority }, i) => priority ?? (i === 0 ? review ? 3 : 8 : 1));
  const total = weights.reduce((sum, weight) => sum + weight, 0);
  const packed = [];
  // Decode one image at a time to bound memory on large references.
  for (const [i, entry] of entries.entries()) {
    const { bytes, mime } = entry;
    const limit = Math.floor(budget * weights[i] / total);
    if (bytes.length <= limit) {
      packed.push(entry);
      continue;
    }
    const source = 'data:' + mime + ';base64,' + bytes.toString('base64');
    const longest = compact ? 1280 : review ? 1600 : 2048;
    const result = await webContents.executeJavaScriptInIsolatedWorld(1001, [{
      code: '(' + encodeForModel + ')(' + JSON.stringify(source) + ',' + limit + ',' + longest + ')',
    }]);
    const data = Buffer.from(result, 'base64');
    if (!data.length || data.length > limit) throw new Error('绘制检查图压缩失败。');
    packed.push({ ...entry, mime: 'image/jpeg', bytes: data });
  }
  return packed;
}

function imageSize(entries) {
  return entries.reduce((sum, { bytes }) => sum + 4 * Math.ceil(bytes.length / 3), 0);
}

async function packDrawingInput(webContents, task, input) {
  const review = !!task.retry?.review;
  const original = input.filter(part => part.type === 'localImage');
  if (!original.length) return { input, count: 0, size: 0 };
  const reference = task.stage.reference && task.stage.image?.file;
  const reuse = task.hasCandidate && reference && task.referenceSent === reference && !task.compactNext;
  const entries = [];
  for (const item of original) {
    const main = item.path === task.stage.reference;
    if (reuse && !review) {
      task.reusedReference = true;
      continue;
    }
    const mime = main ? task.stage.image.mime : /\.jpe?g$/i.test(item.path) ? 'image/jpeg' : 'image/png';
    entries.push({ item, bytes: await fs.readFile(item.path), mime });
  }
  const packed = await packImages(webContents, entries, { review, compact: task.compact });
  const next = input.filter(part => part.type !== 'localImage');
  if (task.reusedReference) next[0].text += '\n沿用同一会话首轮的原始参考图与拆件参考，本轮未重复附图。';
  for (const [i, entry] of packed.entries()) {
    if (entry === entries[i]) next.push(entry.item);
    else {
      const file = path.join(task.stage.cwd, 'model-view-' + i + '.jpg');
      await fs.writeFile(file, entry.bytes);
      next.push({ type: 'localImage', path: file });
    }
  }
  task.inputCanShrink = packed.reduce((sum, { bytes }) => sum + bytes.length, 0) > imageBudget(review, true);
  return { input: next, count: packed.length, size: imageSize(packed) };
}

async function packDrawingFrames(webContents, frames, compact, sent, resend = false) {
  const seen = new Set();
  const entries = [];
  const reused = [];
  for (const frame of frames) {
    const hash = createHash('sha256').update(frame.png).digest('hex');
    if (seen.has(hash)) continue;
    seen.add(hash);
    if (!resend && sent?.has(hash)) {
      reused.push(frame.label || frame.kind);
      continue;
    }
    entries.push({ frame, bytes: frame.png, mime: 'image/png',
      priority: frame.comparison || frame.paired ? 4 : 1 });
  }
  const packed = await packImages(webContents, entries, { review: true, compact });
  for (const hash of seen) sent?.add(hash);
  return { images: packed.map(({ mime, bytes }) => ({
    type: 'inputImage', imageUrl: 'data:' + mime + ';base64,' + bytes.toString('base64'),
  })), frames: packed.map(entry => entry.frame), size: imageSize(packed), reused };
}

module.exports = { packDrawingInput, packDrawingFrames, imageBudget };
