const { readSvg } = require('./svg.cjs');
const { dimensions, checkImageSize } = require('./image-size.cjs');
const { sizedSvg } = require('./drawing-render.cjs');
const { renderInProcess } = require('./drawing-render-process.cjs');

const repairLimit = 2;

// Chromium supports the same WebP decoder and JPEG orientation as the review
// canvas. Resvg's embedded-image decoder cannot display WebP. Normalize these
// references just for the alpha check, never changing the user's original.
async function coverageReference(bytes, mime, webContents) {
  checkImageSize(bytes);
  if (mime === 'image/png') return { bytes, mime };
  if (!['image/jpeg', 'image/webp'].includes(mime)) throw new Error('参考图格式无效。');
  const data = 'data:' + mime + ';base64,' + bytes.toString('base64');
  const png = await webContents.executeJavaScriptInIsolatedWorld(1001, [{ code: `
    (async () => {
      const image = new Image();
      image.src = ${JSON.stringify(data)};
      await image.decode();
      const canvas = document.createElement('canvas');
      const scale = Math.min(1, 2048 / Math.max(image.naturalWidth, image.naturalHeight));
      canvas.width = Math.max(1, Math.round(image.naturalWidth * scale));
      canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
      canvas.getContext('2d').drawImage(image, 0, 0, canvas.width, canvas.height);
      return canvas.toDataURL('image/png').split(',')[1];
    })()
  ` }]);
  return { bytes: Buffer.from(png, 'base64'), mime: 'image/png' };
}

function checkScene(task) {
  if (task.project.type !== 'scene' || !task.stage.image || task.repair || task.layer) return false;
  // Preserve an intentional cutout on later edits as well as its first draft.
  const instructions = [task.prompt];
  let base = task.stage.base;
  for (let i = 0; base && i < 10; i++) {
    instructions.push(base.prompt);
    base = task.project.versions.find(version => version.id === base.parent);
  }
  const intent = instructions.join('\n').replace(/(?:不要|避免|不留|不能|禁止|不允许|修复|补齐|填补|消除|不)有?透明(?:背景|底|区域|缺口|缝隙)?/g, '');
  return !/透明底|透明背景|背景透明|保留透明|镂空|留空|去掉?背景|不要背景|无背景|抠图|仅画线|线稿|线描|transparent (?:canvas|background)|no background|cutout|line[- ]?art/i.test(intent);
}

// Alpha must be measured before compositing the review on white. Compare at
// reference resolution (bounded) with identical projection for both images.
async function sceneCoverage(svg, reference, mime, signal) {
  checkImageSize(reference);
  if (!['image/png', 'image/jpeg', 'image/webp'].includes(mime)) throw new Error('参考图格式无效。');
  const [w, h] = dimensions(reference);
  const info = readSvg(svg);
  const [, , vw, vh] = info.viewBox;
  if (Math.abs(vw / vh / (w / h) - 1) > 0.025) return { coverage: { skipped: 'aspect' }, frames: [] };
  const scale = Math.min(1, 2048 / Math.max(w, h));
  const width = Math.max(1, Math.round(w * scale)), height = Math.max(1, Math.round(h * scale));
  const [result, ...frames] = await renderInProcess({
    svg: sizedSvg(info, width, height, true),
    coverage: { viewBox: info.viewBox, reference, mime },
  }, signal);
  return { coverage: result.coverage, frames };
}

function coverageHint(coverage) {
  if (!coverage?.gapCount) return '';
  const boxes = coverage.regions.map(({ box }) => '[' + box.join(',') + ']').join('、');
  return '检测到参考图不透明但 SVG 漏空的区域共 ' + coverage.gapCount + ' 处，主要缺口的 SVG 坐标 [x,y,宽,高] 为 '
    + boxes + '。局部对照左为参考，右侧品红底显示透明位置。请用 replacements 延展相邻实体的原生轮廓并适当搭接，'
    + '只修缺口，保持透视和层序，禁止添加整幅底色、遮罩或裁切来盖缝。修后重看全图并核对缺口。';
}

function coverageVerdict(review, coverage, repairs) {
  if (!coverage?.gapCount && !coverage?.failed) return { review };
  if (coverage.gapCount && repairs < repairLimit) return { repair: true };
  const notes = coverage.failed ? '未能完成场景透明检查。' : '仍有 ' + coverage.gapCount
    + ' 处疑似透明缺口，最大一处位于画布 [' + coverage.regions[0].box.join(', ') + ']（横坐标、纵坐标、宽、高）。';
  return { review: { ...review, status: 'needs_work', notes: notes + review.notes } };
}

// Find connected empty areas, skipping antialiased edges, isolated specks and
// pixels left transparent in the reference. Keep the largest few boxes only.
function coverageRegions({ width, height, pixels }, reference, viewBox) {
  const size = width * height;
  const empty = new Uint8Array(size);
  let transparentPixels = 0;
  for (let i = 0; i < size; i++) {
    if (reference[i * 4 + 3] >= 250 && pixels[i * 4 + 3] <= 24) {
      empty[i] = 1;
      transparentPixels++;
    }
  }
  const minimum = Math.max(12, Math.ceil(size / 60000));
  const regions = [];
  const queue = new Int32Array(transparentPixels);
  const [x, y, vw, vh] = viewBox;
  let gapCount = 0, gapPixels = 0;
  for (let start = 0; start < size; start++) {
    if (!empty[start]) continue;
    let length = 1, left = width, top = height, right = 0, bottom = 0;
    queue[0] = start;
    empty[start] = 0;
    for (let n = 0; n < length; n++) {
      const i = queue[n], px = i % width, py = Math.floor(i / width);
      left = Math.min(left, px); right = Math.max(right, px);
      top = Math.min(top, py); bottom = Math.max(bottom, py);
      for (let row = Math.max(0, py - 1); row <= Math.min(height - 1, py + 1); row++) {
        for (let col = Math.max(0, px - 1); col <= Math.min(width - 1, px + 1); col++) {
          const next = row * width + col;
          if (!empty[next]) continue;
          empty[next] = 0;
          queue[length++] = next;
        }
      }
    }
    if (length < minimum && Math.max(right - left, bottom - top) < 24) continue;
    gapCount++;
    gapPixels += length;
    if (regions.length === 6 && length <= regions.at(-1).pixels) continue;
    const l = Math.floor(x + left * vw / width), t = Math.floor(y + top * vh / height);
    const box = [l, t, Math.ceil(x + (right + 1) * vw / width) - l, Math.ceil(y + (bottom + 1) * vh / height) - t];
    regions.push({ pixels: length, box, bounds: [left, top, right - left + 1, bottom - top + 1] });
    regions.sort((a, b) => b.pixels - a.pixels);
    if (regions.length > 6) regions.pop();
  }
  return { width, height, transparentPixels, gapCount, gapPixels, regions };
}

module.exports = { checkScene, sceneCoverage, coverageReference, coverageHint, coverageVerdict, coverageRegions, repairLimit };
