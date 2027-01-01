const fs = require('node:fs/promises');
const path = require('node:path');
const { XMLSerializer } = require('@xmldom/xmldom');
const { readSvg, generatedSvg, validateExportReferences } = require('./svg.cjs');
const { digest } = require('./drawing-review.cjs');

const serializer = new XMLSerializer();
const groups = root => Array.from(root.childNodes).filter(node => node.localName === 'g');
const ids = info => info.layers.map(layer => layer.id);

// Decode only the string value of a top-level tool argument. The trailing JSON
// escape or XML tag may be split anywhere across network chunks.
function partialArgument(json) {
  const start = /"(svg|remaining)"\s*:\s*"/.exec(json);
  if (!start) return partialReplacements(json);
  const offset = start.index + start[0].length;
  let end = offset;
  for (let i = offset; i < json.length; i++) {
    if (json[i] === '"') break;
    if (json[i] === '\\') i += json[i + 1] === 'u' ? 5 : 1;
    if (i < json.length) end = i + 1;
  }
  try {
    const field = start[1];
    const xml = JSON.parse(json.slice(0, end) + '"}')[field];
    if (typeof xml !== 'string') return;
    const value = closedLayers(xml, field === 'remaining');
    if (value) return { field, value, complete: field === 'svg' && /<\/(?:[\w.-]+:)?svg\s*>\s*$/i.test(xml) };
  } catch { /* A malformed tool call cannot update a checkpoint. */ }
}

// A replacement batch is atomic. Show only complete JSON strings against a
// known baseHash. If the hash comes last, wait for the normal submission.
function partialReplacements(json) {
  const start = /"replacements"\s*:\s*\[/.exec(json);
  if (!start) return;
  let end = start.index + start[0].length, closed = 0;
  for (let i = end; i < json.length; i++) {
    if (/\s/.test(json[i])) continue;
    if (json[i] !== '"') break;
    while (++i < json.length && json[i] !== '"') {
      if (json[i] === '\\') i++;
    }
    if (i >= json.length) break;
    if (++closed > 8) return;
    end = i + 1;
    while (/\s/.test(json[i + 1] ?? '')) i++;
    if (json[i + 1] === ']') return;
    if (json[i + 1] !== ',') break;
    i++;
  }
  if (!closed) return;
  try {
    const args = JSON.parse(json.slice(0, end) + ']}');
    if (!/^[a-f0-9]{64}$/.test(args.baseHash) || !Array.isArray(args.replacements)) return;
    return { field: 'replacements', value: args, size: end };
  } catch { /* No valid, complete batch prefix yet. */ }
}

// Track XML depth, including defs, nested groups and quoted '>' characters.
// This finds a boundary only. The resulting document must still pass readSvg.
function closedLayers(xml, fragment, onLayer) {
  const stack = [];
  let end = 0, root;
  const tag = /<(\/?)([\w:.-]+)(?:[^<>"']|"[^"]*"|'[^']*')*>/y;
  const special = /<!--[\s\S]*?-->|<!\[CDATA\[[\s\S]*?\]\]>|<\?[\s\S]*?\?>/y;
  for (let i = xml.indexOf('<'); i >= 0;) {
    special.lastIndex = tag.lastIndex = i;
    if (special.test(xml)) { i = xml.indexOf('<', special.lastIndex); continue; }
    const match = tag.exec(xml);
    if (!match) break;
    const [, close, name] = match;
    if (!fragment && !stack.length) {
      if (root || !/(^|:)svg$/.test(name)) break;
      root = name;
    }
    if (close) {
      if (stack.pop() !== name) break;
    } else if (!match[0].endsWith('/>')) stack.push(name);
    if ((close || match[0].endsWith('/>')) && stack.length === (fragment ? 0 : 1) && /(^|:)g$/.test(name)) {
      end = tag.lastIndex;
      onLayer?.(end, root);
    }
    i = xml.indexOf('<', tag.lastIndex);
  }
  if (end) return xml.slice(0, end) + (fragment ? '' : '</' + root + '>');
}

// A buffering relay may return one entire invalid call, with no deltas to
// checkpoint. Always validate from the root so we never skip a bad layer.
function recoverDraftPrefix(xml) {
  if (typeof xml !== 'string' || Buffer.byteLength(xml) > 8 * 1024 * 1024) return;
  const ends = [];
  let tag;
  closedLayers(xml, false, (end, root) => {
    tag = root;
    ends.push(end);
  });
  function prefix(end) {
    try {
      const svg = generatedSvg(xml.slice(0, end) + '</' + tag + '>');
      validateExportReferences(readSvg(svg).root);
      return svg;
    } catch { /* A prior, independently valid boundary may still exist. */ }
  }
  // Check the tail in order first. A late definition can resolve a forward
  // reference even though the preceding boundary was not valid on its own.
  for (let i = 0; i < 8 && ends.length; i++) {
    const candidate = prefix(ends.pop());
    if (candidate) return candidate;
  }
  // Bisect longer broken tails instead of reparsing every layer. An earlier
  // forward reference can shorten the salvage, but never skip a broken part.
  let low = 0, high = ends.length, saved;
  while (low < high) {
    const mid = Math.floor((low + high) / 2);
    const candidate = prefix(ends[mid]);
    if (candidate) {
      saved = candidate;
      low = mid + 1;
    } else high = mid;
  }
  return saved;
}

// One response may contain several calls. Never concatenate different items.
// Serialize the writes and drain the most recent prefix even on abort/error.
function partialPreview(publish, interval = 1000) {
  const items = new Map();
  const stats = { deltaEvents: 0, argumentChars: 0, attempts: 0, saved: 0, skipped: 0, rejected: 0 };
  let timer, writing, stopped = false, bytes = 0, last = 0;
  const schedule = () => {
    if (stopped || writing || timer || ![...items.values()].some(item => item.dirty)) return;
    const wait = last + interval - Date.now();
    if (wait > 0) {
      timer = setTimeout(() => { timer = null; schedule(); }, wait);
      timer.unref?.();
    } else {
      last = Date.now();
      writing = drain().finally(() => { writing = null; schedule(); });
    }
  };
  async function drain() {
    for (const item of items.values()) {
      if (!item.dirty) continue;
      item.dirty = false;
      const part = partialArgument(item.json);
      if (!part || (part.size ?? part.value.length) <= item.examined) continue;
      // A nested </g> can expose the same invalid prefix many times. The
      // prefix is immutable within an argument, so wait for another layer.
      item.examined = part.size ?? part.value.length;
      stats.attempts++;
      try {
        if (await publish(part.value, part.field, part.complete) === false) {
          stats.skipped++;
          continue;
        }
        if (part.field === 'replacements') stats.previewed = (stats.previewed ?? 0) + 1;
        else stats.saved++;
      } catch (error) {
        stats.rejected++;
        // Invalid provisional XML must not prevent a valid full submission.
        if (error.code) console.warn('drawing-stream-save', error.code);
      }
    }
  }
  function feed(event) {
    if (stopped || event.type !== 'response.function_call_arguments.delta' || typeof event.delta !== 'string') return;
    stats.deltaEvents++;
    bytes += event.delta.length;
    stats.argumentChars += event.delta.length;
    if (bytes > 16 * 1024 * 1024) return;
    const key = event.item_id ?? event.output_index ?? 0;
    if (!items.has(key)) {
      if (items.size >= 16) return;
      items.set(key, { json: '', examined: 0 });
    }
    const item = items.get(key);
    const boundary = item.json.slice(-15) + event.delta;
    item.json += event.delta;
    if (/(?:\/|\\u002f)(?:[\w.-]+:)?g\s*(?:>|\\u003e)/i.test(boundary)
      || /"\s*,/.test(boundary) && item.json.includes('"replacements"')) { item.dirty = true; schedule(); }
  }
  feed.flush = async () => {
    stopped = true;
    clearTimeout(timer);
    await writing;
    for (const item of items.values()) item.dirty = true;
    await drain();
  };
  feed.stats = stats;
  return feed;
}

function streamProgress(svg, stage, completed, cursor = completed) {
  const info = readSvg(svg);
  validateExportReferences(info.root);
  // New checkpoints name the exact layers in the merged canvas. Only old
  // checkpoints have to infer a contiguous prefix from a numeric cursor.
  let completedIds;
  if (Array.isArray(completed)) {
    const supplied = new Set(completed);
    const ordered = ids(info);
    completedIds = ordered.filter(id => supplied.has(id));
    if (completedIds.length !== completed.length) throw new Error('续画图层 ID 重复或不存在。');
    completed = completedIds.length;
    cursor = 0;
    while (cursor < ordered.length && supplied.has(ordered[cursor])) cursor++;
  }
  if (!['draft', 'refinement', 'revision'].includes(stage) || !Number.isInteger(completed)
    || completed < 1 || completed > info.layers.length || !Number.isInteger(cursor) || cursor < 0
    || cursor > completed || stage === 'draft' && cursor !== completed) {
    throw new Error('图层续画位置无效。');
  }
  return { stage, completed, cursor, ...(completedIds && { completedIds }), total: info.layers.length, svgHash: digest(svg) };
}

function validProgress(svg, progress) {
  if (!progress) return false;
  try {
    if (progress.completedIds !== undefined && !Array.isArray(progress.completedIds)) return false;
    const cursor = progress.cursor ?? progress.completed;
    const checked = streamProgress(svg, progress.stage, progress.completedIds ?? progress.completed, cursor);
    return checked.svgHash === progress.svgHash && checked.total === progress.total
      && checked.completed === progress.completed && checked.cursor === cursor;
  } catch { return false; }
}

// A single atomically replaced JSON file binds the XML to its exact cursor.
// Ignore stale snapshots if the full submission was saved before a crash.
async function readStream(cwd, operationId) {
  if (!cwd || !operationId) return null;
  try {
    const file = path.join(cwd, 'stream.json');
    const stat = await fs.lstat(file);
    if (!stat.isFile() || stat.size > 18 * 1024 * 1024) return null;
    const snapshot = JSON.parse(await fs.readFile(file, 'utf8'));
    if (snapshot.operationId !== operationId || !validProgress(snapshot.svg, snapshot.stream)) return null;
    for (const name of ['result.svg', 'progress.svg', 'candidate.svg', 'base.svg']) {
      const source = path.join(cwd, name);
      const info = await fs.lstat(source).catch(error => { if (error.code !== 'ENOENT') throw error; });
      if (!info) continue;
      if (!info.isFile() || info.size > 8 * 1024 * 1024 || digest(await fs.readFile(source)) !== snapshot.baseHash) return null;
      return snapshot;
    }
    return snapshot.baseHash ? null : snapshot;
  } catch { return null; }
}

function savedIds(layers, progress) {
  return new Set(progress.completedIds ?? layers.slice(0, progress.cursor ?? progress.completed));
}

// Keep the saved groups in place, even if updates skipped a draft layer.
// Repeated interruptions must preserve every layer already received.
function continueLayers(svg, progress, remaining, partial = false) {
  if (!validProgress(svg, progress) || typeof remaining !== 'string') throw new Error('找不到对应的续画进度。');
  const original = readSvg(svg);
  const { root } = original;
  const saved = savedIds(ids(original), progress);
  const byId = new Map(groups(root).map(group => [group.getAttribute('id'), group]));
  const pending = [...byId.keys()].filter(id => !saved.has(id));
  let consumed = 0;
  if (remaining.trim()) {
    // Retain the canvas namespace declarations when parsing the fragment.
    const wrapper = root.cloneNode(false);
    wrapper.appendChild(root.ownerDocument.createTextNode(' '));
    const closing = '</' + root.nodeName + '>';
    const source = serializer.serializeToString(wrapper);
    const update = readSvg(source.slice(0, -closing.length) + remaining + closing);
    let previous;
    for (const node of Array.from(update.root.childNodes)) {
      if (node.nodeType !== 1) continue;
      const group = root.ownerDocument.importNode(node, true);
      if (node.localName === 'defs') {
        root.insertBefore(group, root.firstChild);
        continue;
      }
      if (node.localName !== 'g') throw new Error('续画只接受顶层 g 和新增 defs。');
      const id = group.getAttribute('id');
      if (saved.has(id)) throw new Error('已保存图层 ' + id + '，请勿重复提交。');
      if (byId.has(id)) {
        if (pending[consumed++] !== id) throw new Error('请按底稿顺序续画，保留待完善的图层 ID。');
        root.replaceChild(group, byId.get(id));
      } else {
        const before = previous ? previous.nextSibling : byId.get(pending[consumed]);
        root.insertBefore(group, before ?? null);
      }
      saved.add(id);
      previous = group;
    }
  }
  if (!partial && consumed < pending.length) throw new Error('仍缺少待完善图层 ' + pending.slice(consumed).join('、'));
  const result = remaining.trim() ? generatedSvg(serializer.serializeToString(root)) : svg;
  return { svg: result, stream: streamProgress(result, progress.stage, [...saved]) };
}

function continuationHint(svg, progress, detailed = false) {
  const layers = ids(readSvg(svg));
  const cursor = progress.cursor ?? progress.completed;
  const saved = savedIds(layers, progress);
  const pending = layers.filter(id => !saved.has(id));
  const draft = progress.stage === 'draft';
  return [
    '上一轮在' + (draft ? '初稿' : progress.stage === 'refinement' ? '完善草稿' : '修订') + '过程中中断。已收到 ' + progress.completed
      + ' 层更新，其中前 ' + cursor + ' 层已按原顺序保存。'
      + (saved.size ? '软件保留的所有图层 ID 为 ' + [...saved].join('、') + '。' : '')
      + '禁止重画或重复提交已完成的部分。',
    '下次调用 inkframe_render 用 remaining 字符串传入连续的完整顶层 g，可带新增 defs，无 svg 外壳。软件按 ID 合并图层。',
    draft && detailed ? '按参考图的细节和明暗补齐剩余图层，只传 remaining 和 views，不要重传整稿或设置 previewOnly。若已齐可传空字符串。合并后直接检查全图与姿态，之后仅用 baseHash 和 replacements 局部修正。'
      : draft ? '初稿只需定位构图与主色，剩余层每层先用一两块简略色面，略去纹理、渐变、装饰、细线与重复细节。'
      + '只补齐初稿缺少的主体，带 previewOnly:true。若初稿已齐可传空字符串。收到初稿保存成功后再对完整初稿正常精修，最后用 svg 整稿截图。'
      : (pending.length ? '按顺序完善并提交这些剩余图层，保留原 ID 和坐标。' + pending.join('、') : '若已画完最后一层，传空字符串。')
        + '本次直接截图检查，不再提交预览草稿。之后只允许用 baseHash 和 replacements 局部修正，禁止整稿覆盖。',
  ].join('\n');
}

function continuationTool(tool) {
  return { ...tool, inputSchema: { ...tool.inputSchema, properties: {
    remaining: { type: 'string', description: 'Resume once with only the remaining top-level g elements in order. No svg wrapper, no other source or baseHash. Use previewOnly only for the initial draft.' },
    ...tool.inputSchema.properties,
  } } };
}

function continuationArgs(args, continuation, replacementsOnly = false) {
  if (replacementsOnly && args?.svg !== undefined) {
    throw new Error('已保留续画图层，不能整稿覆盖。请用当前 svgHash 作为 baseHash，通过 replacements 局部修正。');
  }
  if (!continuation) return args;
  const { remaining, ...options } = args;
  if (typeof remaining !== 'string' || options.svg !== undefined || options.replacements || options.baseHash
    || (continuation.stream.stage !== 'draft' && options.previewOnly)) {
    throw new Error('续画请只用 remaining 提交尚未完成的顶层 g，保留已保存的图层，省略 svg 和 baseHash。');
  }
  const { svg } = continueLayers(continuation.svg, continuation.stream, remaining);
  return { ...options, svg, previewOnly: continuation.stream.stage === 'draft' && !continuation.detailed };
}

module.exports = { partialPreview, recoverDraftPrefix, streamProgress, validProgress, readStream, continueLayers, continuationHint, continuationTool, continuationArgs };
