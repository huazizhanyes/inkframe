const { XMLSerializer } = require('@xmldom/xmldom');
const { createHash } = require('node:crypto');
const { renderInProcess } = require('./drawing-render-process.cjs');
const { readSvg } = require('./svg.cjs');

const renderToolName = 'inkframe_render';
const numericArray = (length, description) => ({
  type: 'array', items: { type: 'number' }, minItems: length, maxItems: length, description,
});
const renderTool = {
  type: 'function',
  name: renderToolName,
  description: 'Submit a complete SVG with previewOnly to save a draft without screenshots. The first text line is JSON with svgHash and nextAction. When nextAction is end_turn, stop the current script and end this turn. Otherwise refine with replacements against svgHash, then omit previewOnly on final submission to save result.svg and return PNG screenshots. Omit both svg and replacements to inspect the current result.',
  inputSchema: {
    type: 'object',
    additionalProperties: false,
    properties: {
      svg: { type: 'string', description: 'Optional complete, hand-drawn layered SVG for this active drawing turn.' },
      baseHash: { type: 'string', description: 'Latest svgHash returned by the tool, required with replacements.' },
      replacements: { type: 'array', minItems: 1, maxItems: 8, items: { type: 'string' },
        description: 'Instead of svg, replace existing top-level groups. Each string is one complete g with its unchanged ID.' },
      previewOnly: { type: 'boolean', description: 'Save a draft without views. Use with svg, or replacements when a draft hash was returned. Omit on final submission.' },
      views: {
        type: 'array', minItems: 1, maxItems: 3,
        description: 'Up to 3 screenshots per call. For more, call again with only views, without resending the SVG.',
        items: {
          type: 'object', additionalProperties: false,
          properties: {
            kind: { type: 'string', enum: ['full', 'crop', 'layers', 'pose'] },
            box: numericArray(4, 'SVG coordinates [x, y, width, height]. Required for crop. Optional for layers or pose.'),
            layers: { type: 'array', items: { type: 'string' }, minItems: 1, maxItems: 24, description: 'Visible top-level layer IDs for layers.' },
            rotations: {
              type: 'array', minItems: 1, maxItems: 24, description: 'Parent-to-child order. Repeat an ancestor rotation for each affected layer.',
              items: {
                type: 'object', additionalProperties: false,
                properties: { layer: { type: 'string' }, pivot: numericArray(2, 'Joint [x, y] in SVG coordinates'), degrees: { type: 'number' } },
                required: ['layer', 'pivot', 'degrees'],
              },
            },
          },
          required: ['kind'],
        },
      },
    },
  },
};
// Existing sessions can keep calling the original tool. An optional hint on a
// preview does not require an extra turn or any modification of the SVG.
const focusedRenderTool = {
  ...renderTool, description: renderTool.description.replace('PNG screenshots', 'screenshots')
    + ' Use read="index", "svg" or "layers" for current UTF-8 data without a shell or file path.', inputSchema: {
    ...renderTool.inputSchema,
    properties: {
      ...renderTool.inputSchema.properties,
      read: { type: 'string', enum: ['index', 'svg', 'layers'], description: 'Read only. Omit submission and view fields. Use layerIds with layers.' },
      layerIds: { type: 'array', items: { type: 'string' }, minItems: 1, maxItems: 8 },
      offset: { type: 'integer', minimum: 0, description: 'Continue a long read at the returned nextOffset with baseHash.' },
      resend: { type: 'boolean', description: 'Use with views only if the previous screenshot was not received.' },
      nextLayer: { type: 'string', description: 'Optional on previewOnly: the ID of the existing top-level g you plan to refine next. Omit if uncertain.' },
    },
  },
};
const serializer = new XMLSerializer();

function readDrawingSource(svg, args) {
  if (!svg) throw new Error('当前还没有可读取的底稿。');
  const { read, layerIds, baseHash, offset = 0 } = args;
  if (!['index', 'svg', 'layers'].includes(read) || Object.keys(args).some(k => !['read', 'baseHash', 'layerIds', 'offset'].includes(k))
    || !Number.isSafeInteger(offset) || offset < 0 || offset && !baseHash
    || read !== 'layers' && layerIds !== undefined) throw new Error('读稿时仅传 read、可选的 baseHash 和分组 ID 或续读位置。');
  const hash = createHash('sha256').update(svg).digest('hex');
  if (baseHash !== undefined && baseHash !== hash) throw new Error('底稿已更新，请按最新 svgHash 读取。');
  const { root, layers, viewBox } = readSvg(svg);
  if (read === 'index') return { svgHash: hash, viewBox, layerIds: layers.map(layer => layer.id) };
  let source = svg;
  if (read === 'layers') {
    const groups = new Map(Array.from(root.childNodes).filter(node => node.localName === 'g')
      .map(node => [node.getAttribute('id'), node]));
    if (!Array.isArray(layerIds) || !layerIds.length || layerIds.length > 8
      || layerIds.some(id => !groups.has(id)) || new Set(layerIds).size !== layerIds.length) {
      throw new Error('请从 read:"index" 返回的顶层图层中选择 1 到 8 个不同的 layerIds。');
    }
    source = layerIds.map(id => serializer.serializeToString(groups.get(id))).join('\n');
  }
  if (offset >= source.length || /[\uDC00-\uDFFF]/.test(source[offset])) throw new Error('请使用工具返回的 nextOffset 续读。');
  let end = Math.min(source.length, offset + 24000);
  if (/[\uDC00-\uDFFF]/.test(source[end])) end--;
  return { svgHash: hash, source: source.slice(offset, end), ...(end < source.length && { nextOffset: end }) };
}

// Keep a machine-readable receipt on the first line, including when Codex
// exposes dynamic tool output as a string to its code execution environment.
function renderReceipt(svgHash, { file, phase, nextAction, message, images = [], ...details }) {
  return { success: true, contentItems: [{ type: 'inputText',
    text: JSON.stringify({ success: true, svgHash, file, phase, nextAction, ...details })
      + (message ? '\n' + message : '') }, ...images] };
}

function renderFailure(error, { svgHash, phase, ended = false } = {}) {
  const code = ended ? 'turn_ended' : error.duplicateId ? 'duplicate_id'
    : error.reference ? 'missing_reference' : error.canvasMismatch ? 'canvas_mismatch' : 'invalid_submission';
  const message = error.message || '绘制提交失败，上一份有效稿件仍然保留。';
  return { success: false, contentItems: [{ type: 'inputText',
    text: JSON.stringify({ success: false, svgHash, phase,
      nextAction: ended ? 'end_turn' : 'fix_submission', error: { code, message } }) + '\n' + message }] };
}

function renderArguments(args, { draftPatches = false, allowSecondBatch = false } = {}) {
  if (!args || typeof args !== 'object' || Array.isArray(args)
    || Object.keys(args).some(key => !['svg', 'views', 'previewOnly', 'baseHash', 'replacements', 'nextLayer'].includes(key))
    || Object.hasOwn(args, 'svg') && typeof args.svg !== 'string'
    || Object.hasOwn(args, 'previewOnly') && typeof args.previewOnly !== 'boolean'
    || args.previewOnly && (Object.hasOwn(args, 'views')
      || typeof args.svg !== 'string' && !(draftPatches && Array.isArray(args.replacements)))) throw new Error('截图工具参数无效。');
  if (Object.hasOwn(args, 'replacements') || Object.hasOwn(args, 'baseHash')) {
    if (args.svg !== undefined || args.previewOnly && !draftPatches || typeof args.baseHash !== 'string' || !/^[a-f0-9]{64}$/.test(args.baseHash)
      || !Array.isArray(args.replacements) || !args.replacements.length || args.replacements.length > 8
      || args.replacements.some(group => typeof group !== 'string') || args.replacements.join('').length > 8 * 1024 * 1024) {
      throw new Error('局部修订需要当前 svgHash 和 1 到 8 个完整图层，不可同时提交整稿。');
    }
  }
  const { svg, previewOnly = false, views = [{ kind: 'full' }] } = args;
  if (!Array.isArray(views) || !views.length || views.length > (allowSecondBatch ? 6 : 3)
    || views.some(view => !view || typeof view !== 'object' || Array.isArray(view)
      || Object.keys(view).some(key => !['kind', 'box', 'layers', 'rotations'].includes(key)))) {
    throw new Error('每次可请求 1 到 3 张有效截图。');
  }
  const nextLayer = previewOnly && typeof args.nextLayer === 'string' && args.nextLayer.length <= 128 && args.nextLayer.trim();
  return { svg, views, previewOnly, ...(nextLayer && { nextLayer }),
    ...(args.replacements && { replacements: args.replacements, baseHash: args.baseHash }) };
}

function replaceGroups(source, { baseHash, replacements }) {
  if (createHash('sha256').update(source).digest('hex') !== baseHash) throw new Error('底稿已更新，请按最新 svgHash 修订。');
  const { root } = readSvg(source);
  const available = new Map(Array.from(root.childNodes).filter(node => node.localName === 'g').map(node => [node.getAttribute('id'), node]));
  for (const [index, xml] of replacements.entries()) {
    let wrapper;
    try {
      wrapper = readSvg('<svg xmlns="http://www.w3.org/2000/svg" xmlns:inkscape="http://www.inkscape.org/namespaces/inkscape" '
        + 'xmlns:xlink="http://www.w3.org/1999/xlink" viewBox="0 0 1 1">' + xml + '</svg>').root;
    } catch (error) {
      const id = /^\s*<g\b[^>]*?\s+id=["']([\w:.-]{1,128})["']/.exec(xml)?.[1];
      const hint = /tag mismatch|unclosed/i.test(error.message) ? '请核对每个标签的闭合与嵌套。' : '';
      error.message = 'replacements[' + index + ']' + (id ? ' 图层 ' + id : '') + ' 无效，整批未写入。' + hint + error.message;
      throw error;
    }
    const children = Array.from(wrapper.childNodes).filter(node => node.nodeType === 1);
    const id = children[0]?.getAttribute('id');
    if (children.length !== 1 || children[0].localName !== 'g' || !available.has(id)) throw new Error('只能替换现有顶层 g，每个 ID 限一次。');
    root.replaceChild(root.ownerDocument.importNode(children[0], true), available.get(id));
    available.delete(id);
  }
  const svg = serializer.serializeToString(root);
  readSvg(svg);
  return svg;
}

function canvasBox(box, source) {
  if (box === undefined) return source;
  if (!Array.isArray(box) || box.length !== 4 || !box.every(Number.isFinite)
    || box[2] < source[2] / 1000 || box[3] < source[3] / 1000
    || box[2] > source[2] * 4 || box[3] > source[3] * 4
    || Math.abs(box[0] - source[0]) > source[2] * 4 || Math.abs(box[1] - source[1]) > source[3] * 4) {
    throw new Error('裁切范围无效，请使用 SVG 的 viewBox 坐标。');
  }
  return box;
}

function prepareView(info, view, layerLimit = 24) {
  const root = info.root.cloneNode(true);
  const groups = new Map(Array.from(root.childNodes).filter(node => node.nodeType === 1 && node.localName === 'g')
    .map(node => [node.getAttribute('id'), node]));
  const box = canvasBox(view.box, info.viewBox);
  if (view.kind === 'layers') {
    if (!Array.isArray(view.layers) || !view.layers.length || view.layers.length > layerLimit || view.layers.some(id => !groups.has(id))) {
      throw new Error('请提供存在于 result.svg 的顶层图层 ID。');
    }
    for (const [id, group] of groups) {
      if (!view.layers.includes(id)) {
        // Keep definitions and local references available to visible layers.
        let defs = Array.from(root.childNodes).find(node => node.localName === 'defs');
        if (!defs) {
          defs = root.ownerDocument.createElementNS(root.namespaceURI, 'defs');
          root.insertBefore(defs, root.firstChild);
        }
        defs.appendChild(group);
      }
    }
  } else if (view.kind === 'pose') {
    if (!Array.isArray(view.rotations) || !view.rotations.length || view.rotations.length > 24) throw new Error('请提供指定关节的图层、转轴和角度。');
    const transforms = new Map();
    for (const rotation of view.rotations) {
      if (!rotation || !groups.has(rotation.layer) || !Array.isArray(rotation.pivot) || rotation.pivot.length !== 2
        || !rotation.pivot.every(Number.isFinite) || !Number.isFinite(rotation.degrees) || Math.abs(rotation.degrees) > 360) {
        throw new Error('姿态参数无效，请指定现有图层、有限的转轴坐标和 ±360° 内的角度。');
      }
      const list = transforms.get(rotation.layer) ?? [];
      list.push('rotate(' + [rotation.degrees, ...rotation.pivot].join(' ') + ')');
      transforms.set(rotation.layer, list);
    }
    for (const [id, rotations] of transforms) {
      const group = groups.get(id);
      group.setAttribute('transform', [...rotations, group.getAttribute('transform')].filter(Boolean).join(' '));
    }
  } else if (view.kind === 'crop') {
    if (!view.box) throw new Error('局部截图需要 box。');
  } else if (view.kind !== 'full' || view.box !== undefined) throw new Error('截图视图无效。');
  return { root, viewBox: info.viewBox, box };
}

function sizeFor(viewBox, maxSide) {
  const longest = Math.max(viewBox[2], viewBox[3]);
  return [Math.max(1, Math.round(viewBox[2] / longest * maxSide)), Math.max(1, Math.round(viewBox[3] / longest * maxSide))];
}

function sizedSvg({ root, viewBox }, width, height, cropSource = false) {
  const copy = root.cloneNode(true);
  copy.setAttribute('viewBox', viewBox.join(' '));
  copy.setAttribute('width', width);
  copy.setAttribute('height', height);
  if (cropSource) copy.setAttribute('preserveAspectRatio', 'none');
  return serializer.serializeToString(copy);
}

async function isDrawable(info, maxSide, signal) {
  const [image] = await renderInProcess({
    svg: sizedSvg(info, ...sizeFor(info.viewBox, maxSide)), visibilityOnly: true,
  }, signal);
  return image.visible;
}

function visiblePng(image) {
  if (!image.visible) throw new Error('SVG 渲染结果为空白。');
  return image.png;
}

async function rasterize(info, maxSide = 960, signal) {
  const [image] = await renderInProcess({ svg: sizedSvg(info, ...sizeFor(info.viewBox, maxSide)) }, signal);
  return visiblePng(image);
}

async function rasterizeCrops(info, boxes, signal) {
  const { viewBox } = info;
  const maxSide = Math.max(...viewBox.slice(2));
  const scale = Math.max(1, ...boxes.map(box => maxSide / Math.max(...box.slice(2))));
  const [width, height] = sizeFor(viewBox, Math.min(2560, 720 * scale));
  const crops = boxes.map(box => {
    const [cropWidth, cropHeight] = sizeFor(box, 720);
    return { width: cropWidth, height: cropHeight, box: [
      (box[0] - viewBox[0]) / viewBox[2] * width, (box[1] - viewBox[1]) / viewBox[3] * height,
      box[2] / viewBox[2] * width, box[3] / viewBox[3] * height,
    ] };
  });
  return renderInProcess({ svg: sizedSvg(info, width, height, true), crops }, signal);
}

// Keep the original frame for normal poses. Use transformed geometry (in a
// disposable renderer) for limbs extending beyond it, before raster cropping.
async function fitPose(view, signal) {
  const [x, y, w, h] = view.viewBox;
  const [{ bounds }] = await renderInProcess({ svg: sizedSvg(view, ...sizeFor(view.viewBox, 720)), boundsOnly: true }, signal);
  if (!bounds?.every(Number.isFinite)) return view;
  const [l, t, bw, bh] = bounds;
  if (l >= x && t >= y && l + bw <= x + w && t + bh <= y + h) return view;
  const limit = Math.max(w, h) * 4;
  const pad = limit / 500;
  const left = Math.max(x - limit, Math.min(x, l - pad));
  const top = Math.max(y - limit, Math.min(y, t - pad));
  const right = Math.min(x + w + limit, Math.max(x + w, l + bw + pad));
  const bottom = Math.min(y + h + limit, Math.max(y + h, t + bh + pad));
  const viewBox = [left, top, right - left, bottom - top];
  return { ...view, viewBox, box: view.box === view.viewBox ? viewBox : view.box };
}

// Local Codex may attach extra inspection views to an expensive SVG submission.
// Keep the validated artwork and process at most two batches under one deadline.
async function renderBatches(svg, views, fullComparison, signal, cropComparison) {
  if (views.length <= 3) return renderViews(svg, { views }, fullComparison, signal, cropComparison);
  if (views.length > 6) throw new Error('请把截图请求分开提交，每次最多 3 张。');
  const frames = [], errors = [];
  for (let index = 0; index < views.length; index += 3) {
    const batch = views.slice(index, index + 3);
    try {
      const result = await renderViews(svg, { views: batch }, fullComparison, signal, cropComparison);
      frames.push(...result.frames);
      errors.push(...result.errors.map(error => ({ ...error, index: index + error.index })));
    } catch (error) {
      signal?.throwIfAborted();
      errors.push({ index, kind: batch[0].kind, message: '这批截图失败，' + error.message });
    }
  }
  if (!frames.length) throw new Error(errors.map(error => error.message).join('；'));
  return { svgHash: createHash('sha256').update(svg).digest('hex'), frames, errors };
}

async function renderViews(svg, args, fullComparison, signal = AbortSignal.timeout(15000), cropComparison) {
  const { views } = renderArguments(args);
  const info = readSvg(svg);
  const svgHash = createHash('sha256').update(svg).digest('hex');
  const prepared = views.map(view => prepareView(info, view));
  const cropBoxes = views.filter(view => view.kind === 'crop').map(view => view.box);
  const cropImages = cropBoxes.length && rasterizeCrops(info, cropBoxes, signal);
  let cropIndex = 0;
  const results = await Promise.allSettled(views.map(async ({ kind }, index) => {
    if (kind === 'crop') {
      const current = cropIndex++;
      const png = visiblePng((await cropImages)[current]);
      const [x, y, w, h] = info.viewBox;
      const [l, t, bw, bh] = cropBoxes[current];
      const region = [(l-x)/w, (t-y)/h, bw/w, bh/h];
      const pair = cropComparison && await cropComparison(png, region, signal);
      return { kind, png: pair?.png ?? png, comparison: null, region, paired: !!pair };
    }
    const view = kind === 'pose' ? await fitPose(prepared[index], signal) : prepared[index];
    const comparison = kind === 'full' && fullComparison ? await fullComparison(view, signal) : null;
    const png = comparison?.png ?? (view.box === view.viewBox
      ? await rasterize(view, kind === 'full' ? 800 : 720, signal)
      : visiblePng((await rasterizeCrops(view, [view.box], signal))[0]));
    return { kind, png, comparison };
  }));
  signal.throwIfAborted();
  const frames = [];
  const errors = [];
  for (const [index, result] of results.entries()) {
    if (result.status === 'fulfilled') frames.push({ ...result.value, view: views[index] });
    else errors.push({ index, kind: views[index].kind, message: result.reason.message });
  }
  if (!frames.length) throw new Error(errors.map(error => error.message).join('；'));
  return { svgHash, frames, errors };
}

function inspectParts(svg, parts, signal) {
  return renderInProcess({ svg, parts }, signal);
}

function isolatedSvg(info, ids, size) {
  const view = prepareView(info, { kind: 'layers', layers: ids });
  return sizedSvg(view, ...sizeFor(info.viewBox, size));
}

function isolatedSvgAtSize(info, ids, width, height) {
  // Artwork exports can contain more layers than a drawing tool screenshot.
  const view = prepareView(info, { kind: 'layers', layers: ids }, info.layers.length);
  return sizedSvg(view, width, height);
}

module.exports = { readDrawingSource, replaceGroups, inspectParts, isolatedSvg, isolatedSvgAtSize, sizedSvg, renderToolName, renderTool, focusedRenderTool, renderReceipt, renderFailure, renderArguments, renderBatches, renderViews, rasterize, isDrawable };
