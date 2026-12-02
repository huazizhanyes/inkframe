const fs = require('node:fs/promises');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { XMLSerializer } = require('@xmldom/xmldom');
const { Resvg, renderAsync } = require('@resvg/resvg-js');
const { GIFEncoder, quantize, applyPalette } = require('gifenc');
const { readSvg } = require('./svg.cjs');
const { writeJson } = require('./projects.cjs');
const { frameCount, fps, eyeLayers, validatePose, poseRoots, framePoses, animatedSvg } = require('./motion.cjs');
const { createFla } = require('./fla.cjs');

const serializer = new XMLSerializer();
const draftId = /^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/;
const formats = {
  svg: { label: '动态 SVG', extension: 'svg' },
  fla: { label: 'Adobe Animate FLA', extension: 'fla' },
  gif: { label: '循环 GIF', extension: 'gif' },
};

function createGif(roots, draft, viewBox) {
  const gif = GIFEncoder();
  const fps = draft.fps;
  const width = Math.max(1, Math.round(viewBox[2] * 512 / Math.max(viewBox[2], viewBox[3])));
  const height = Math.max(1, Math.round(viewBox[3] * 512 / Math.max(viewBox[2], viewBox[3])));
  const rendered = roots.map(root => {
    const copy = root.cloneNode(true);
    copy.setAttribute('width', width);
    copy.setAttribute('height', height);
    const render = new Resvg(serializer.serializeToString(copy), { font: { loadSystemFonts: false } }).render();
    const pixels = Uint8Array.from(render.pixels);
    const palette = quantize(pixels, 255, { format: 'rgba4444', oneBitAlpha: true });
    const transparentIndex = palette.length;
    const bitmap = applyPalette(pixels, palette, 'rgba4444');
    let transparent = false;
    for (let i = 0; i < bitmap.length; i++) {
      if (pixels[i * 4 + 3] < 128) {
        bitmap[i] = transparentIndex;
        transparent = true;
      }
    }
    if (transparent) palette.push([0, 0, 0]);
    return { bitmap, width: render.width, height: render.height, palette, transparent, transparentIndex };
  });
  const poses = framePoses(draft);
  for (let start = 0; start < poses.length;) {
    let end = start + 1;
    while (poses[end] === poses[start]) end++;
    const { bitmap, width, height, palette, transparent, transparentIndex } = rendered[poses[start]];
    gif.writeFrame(bitmap, width, height, { palette, repeat: 0,
      delay: (Math.round(end * 100 / fps) - Math.round(start * 100 / fps)) * 10,
      transparent, transparentIndex, dispose: 2 });
    start = end;
  }
  gif.finish();
  return gif.bytes();
}

class MotionProjects {
  constructor(projects) { this.projects = projects; }

  folder(id) { return path.join(this.projects.directory(id), 'motions'); }

  file(id, draft) {
    if (!draftId.test(draft ?? '')) throw new Error('动态稿 ID 无效。');
    return path.join(this.folder(id), draft + '.json');
  }

  async source(id, version) {
    const project = await this.projects.get(id);
    const base = project.versions.find(item => item.id === version);
    if (project.type !== 'expression' || !base) throw new Error('找不到动态稿对应的表情版本。');
    const svg = await fs.readFile(this.projects.versionPath(project, base), 'utf8');
    return { ...readSvg(svg), svg, project, base };
  }

  async list(id) {
    let entries;
    try { entries = await fs.readdir(this.folder(id)); }
    catch (error) { if (error.code === 'ENOENT') return []; throw error; }
    const drafts = await Promise.all(entries.filter(file => file.endsWith('.json') && draftId.test(file.slice(0, -5)))
      .map(file => fs.readFile(path.join(this.folder(id), file), 'utf8').then(JSON.parse)));
    return drafts.sort((a, b) => b.created.localeCompare(a.created));
  }

  async prepare(id, { version, draftId, layer, blink, prompt }) {
    const existing = draftId ? await this.get(id, draftId) : null;
    const source = await this.source(id, existing?.version ?? version);
    if (source.project.finalVersion !== version) throw new Error('先将表情设为定稿。');
    if (existing && existing.version !== version) throw new Error('请选择当前定稿的动态稿。');
    if (typeof blink !== 'boolean' || typeof prompt !== 'string' || prompt.length > 2000) throw new Error('生成参数无效。');
    if (!source.layers.some(item => item.id === layer)) throw new Error('请选择嘴型图层。');
    const possibleEyes = eyeLayers(source.layers);
    if (possibleEyes.includes(layer) || layer === 'skin-base') throw new Error('请选择正确的嘴型图层。');
    const eyes = blink ? possibleEyes : [];
    if (blink && !eyes.length) throw new Error('定稿中没有可识别的眼睛图层。');
    const used = new Set((await this.list(id)).filter(item => item.version === version).map(item => item.name));
    let name = '说话';
    for (let number = 2; used.has(name); number++) name = '说话 ' + number;
    const draft = { id: existing?.id ?? randomUUID(), version, name: existing?.name ?? name,
      created: existing?.created ?? new Date().toISOString(), layer, eyes, fps };
    return { source, existing, draft, prompt: prompt.trim() };
  }

  async get(id, draft) {
    return fs.readFile(this.file(id, draft), 'utf8').then(JSON.parse);
  }

  async stagePreview(source, cwd) {
    const copy = source.root.cloneNode(true);
    copy.setAttribute('width', source.viewBox[2]);
    copy.setAttribute('height', source.viewBox[3]);
    const preview = await renderAsync(serializer.serializeToString(copy), {
      fitTo: { mode: source.viewBox[2] >= source.viewBox[3] ? 'width' : 'height', value: 640 },
      font: { loadSystemFonts: false },
    });
    const file = path.join(cwd, 'final-preview.png');
    await fs.writeFile(file, preview.asPng());
    return file;
  }

  async commit(id, { source, draft }, artwork, details) {
    const completed = { ...draft, artwork: validatePose(source, artwork, draft.layer, draft.eyes), ...details };
    await fs.mkdir(this.folder(id), { recursive: true });
    await writeJson(this.file(id, draft.id), completed);
    return completed;
  }

  async preview(id, key) {
    const draft = await this.get(id, key);
    const source = await this.source(id, draft.version);
    const poses = draft.artwork ? poseRoots(source.root, draft) : [source.root];
    return { poses: poses.map(root => serializer.serializeToString(root)),
      frames: draft.artwork ? framePoses(draft) : [] };
  }

  async save(id, key, name) {
    const draft = await this.get(id, key);
    if (typeof name !== 'string' || !name.trim() || name.length > 40) throw new Error('请输入有效的动态稿名称。');
    draft.name = name.trim();
    await writeJson(this.file(id, key), draft);
    return draft;
  }

  async remove(id, draft) {
    await fs.unlink(this.file(id, draft));
  }

  async prepareExport(id, key, format) {
    if (!Object.hasOwn(formats, format)) throw new Error('导出格式无效。');
    const draft = await this.get(id, key);
    if (!draft.artwork) throw new Error('请先用 Codex 重新生成此动态稿。');
    const source = await this.source(id, draft.version);
    const poses = poseRoots(source.root, draft);
    const filename = (source.project.name + '-v' + source.base.number + '-' + draft.name).replace(/[<>:"/\\|?*\x00-\x1f]/g, '_');
    return {
      filename, ...formats[format],
      data: format === 'svg' ? animatedSvg(poses, draft)
        : format === 'gif' ? createGif(poses, draft, source.viewBox) : null,
      fla: filename => createFla(poses, source.viewBox, source.layers, draft, filename),
    };
  }
}

module.exports = { MotionProjects, formats, frameCount };
