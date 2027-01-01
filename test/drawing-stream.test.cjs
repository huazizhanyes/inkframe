const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { partialPreview, recoverDraftPrefix, continueLayers, streamProgress, validProgress, readStream, continuationArgs,
  continuationHint, continuationTool } = require('../desktop/drawing-stream.cjs');
const { refinementFrame } = require('../desktop/drawing-preview.cjs');
const { renderTool, renderArguments } = require('../desktop/drawing-render.cjs');
const { readSvg, generatedSvg } = require('../desktop/svg.cjs');
const { digest } = require('../desktop/drawing-review.cjs');
const { Projects, writeJson } = require('../desktop/projects.cjs');

const canvas = body => '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64">' + body + '</svg>';
const layer = (id, fill = 'red') => '<g id="' + id + '"><rect width="32" height="32" fill="' + fill + '"/></g>';
const event = (delta, item_id) => ({ type: 'response.function_call_arguments.delta', item_id, delta });
const ids = svg => readSvg(svg).layers.map(item => item.id);
const defs = color => '<defs><linearGradient id="light"><stop stop-color="' + color + '"/></linearGradient></defs>';

test('a corrupt recovery copy and most recent history entry fall back only to an intact step of the same drawing', async t => {
  const folder = await fs.mkdtemp(path.join(os.tmpdir(), 'inkframe-recover-history-'));
  t.after(() => fs.rm(folder, { recursive: true, force: true }));
  const projects = new Projects(folder, path.resolve(__dirname, '..', 'resources'));
  const project = await projects.create('scene', '校验恢复稿');
  const first = canvas(layer('a')), later = canvas(layer('a') + layer('b'));
  const groupId = require('node:crypto').randomUUID();
  let group = await projects.openHistory(project, groupId, undefined, '', 'model');
  group = await projects.saveHistoryStep(project.id, group, first, digest(first));
  group = await projects.saveHistoryStep(project.id, group, later, digest(later));
  const candidate = 'turn-' + digest(later) + '.svg';
  const recovery = path.join(projects.directory(project.id), 'recovery');
  await fs.mkdir(recovery, { recursive: true });
  await fs.writeFile(path.join(recovery, candidate), canvas(layer('unrelated')));
  await projects.saveDrawingRetry(project, { candidate, historyId: group.id, stream: streamProgress(later, 'draft', 2) });
  assert.equal((await projects.recoveryArtwork(project)).stream.completed, 2);
  const current = path.join(projects.historyFolder(project.id, group.id), digest(later) + '.svg');
  await fs.writeFile(current, canvas(layer('wrong')));
  const restored = await projects.recoveryArtwork(project);
  assert.equal(restored.svg, first);
  assert.equal(restored.stream, undefined);
  await fs.rm(path.join(projects.historyFolder(project.id, group.id), digest(first) + '.svg'));
  assert.equal(await projects.recoveryArtwork(project), null);
});

test('only closed top-level layers are recoverable across fragmented JSON escapes, comments, CDATA and nested g', async () => {
  const frames = [];
  const feed = partialPreview((svg, field) => frames.push({ svg, field }));
  const a = '<g id="a" aria-label="窗 > 墙"><desc><![CDATA[</g>]]></desc><!-- </g> -->' + layer('nested') + '</g>';
  const partial = canvas(a + '<g id="b">' + layer('nested2')).replace('</svg>', '');
  const args = JSON.stringify({ views: [{ kind: 'full' }], svg: partial }).slice(0, -2)
    .replaceAll('>', '\\u003e').replaceAll('/', '\\/') + '\\u00';
  for (const c of args) feed(event(c));
  await feed.flush();
  assert.deepEqual(frames, [{ svg: canvas(a), field: 'svg' }]);
  assert.deepEqual(ids(frames[0].svg), ['a']);
});

test('a buffered failed call can recover a validated prefix without retaining later broken or out-of-order layers', () => {
  const prefix = defs('pink') + layer('face', 'url(#light)') + '<g id="hair">' + layer('bangs') + '</g>';
  for (const broken of [layer('hair'), layer('b', 'url(#missing)'), '<g id="oops"><path d="M0 0"/>',
    layer('b').replace('<rect', '<rect onclick="bad"')]) {
    assert.equal(recoverDraftPrefix(canvas(prefix + broken + layer('later'))), canvas(prefix));
  }
  assert.equal(recoverDraftPrefix(canvas('<script/>' + layer('x'))), undefined);
  assert.equal(recoverDraftPrefix(canvas(layer('x', 'url(#missing)'))), undefined);
  assert.equal(recoverDraftPrefix(layer('x')), undefined);
  assert.equal(recoverDraftPrefix('<!-- nothing closed -->'), undefined);
});

test('a buffered failure early in a long character drawing keeps the valid layers before it', () => {
  const layers = Array.from({ length: 28 }, (_, i) => layer('part-' + i));
  for (const at of [0, 1, 5, 13, 19, 26]) {
    const prefix = layers.slice(0, at).join('');
    const source = canvas(prefix + layer('broken', 'url(#missing)') + layers.slice(at).join(''));
    assert.equal(recoverDraftPrefix(source), at ? canvas(prefix) : undefined);
  }
});

test('a late paint definition can repair a valid prefix before a broken final layer', () => {
  const prefix = layer('face', 'url(#light)') + layer('eyes') + defs('gold') + layer('hair');
  assert.equal(recoverDraftPrefix(canvas(prefix + layer('bad', 'url(#missing)'))), canvas(prefix));
});

test('a throttled in-flight write finishes before the newest prefix, without interleaving calls or overwriting on late data', async () => {
  const frames = [];
  let released;
  const pending = new Promise(resolve => { released = resolve; });
  const feed = partialPreview(async (value, field) => {
    if (!frames.length) await pending;
    frames.push([field, value]);
  }, 60000);
  const args = JSON.stringify({ svg: canvas(layer('a') + layer('b')) });
  const split = args.indexOf('</g>') + 4;
  feed(event(args.slice(0, split), 'one'));
  feed(event(JSON.stringify({ remaining: layer('c') }), 'two'));
  feed(event(args.slice(split), 'one'));
  const flushed = feed.flush();
  assert.equal(frames.length, 0);
  released();
  await flushed;
  feed(event(JSON.stringify({ svg: canvas(layer('late')) }), 'three'));
  assert.deepEqual(frames.filter(([field]) => field === 'svg').map(([, xml]) => ids(xml)), [['a'], ['a', 'b']]);
  assert.deepEqual(frames.filter(([field]) => field === 'remaining'), [['remaining', layer('c')]]);
});

test('preview distinguishes a whole SVG delta from a closed layer and a remaining fragment', async () => {
  const frames = [];
  const feed = partialPreview((svg, field, complete) => frames.push([field, complete]));
  feed(event(JSON.stringify({ svg: canvas(layer('a')).replace('</svg>', '') }), 'partial'));
  feed(event(JSON.stringify({ svg: canvas(layer('b')) + '\n' }), 'full'));
  feed(event(JSON.stringify({ remaining: layer('c') }), 'resume'));
  await feed.flush();
  assert.deepEqual(frames, [['svg', false], ['svg', true], ['remaining', false]]);
});

test('partial replacements require a preceding hash and only expose completed, escaped JSON members', async () => {
  const { replaceGroups } = require('../desktop/drawing-render.cjs');
  const source = canvas(layer('a') + layer('b'));
  const baseHash = digest(source);
  const first = '<g id="a" aria-label="a, b">' + layer('detail', 'blue') + '</g>';
  const second = layer('b', 'yellow');
  const json = JSON.stringify({ baseHash, replacements: [first, second] });
  const frames = [];
  const feed = partialPreview((args, field) => {
    assert.equal(field, 'replacements');
    frames.push(replaceGroups(source, renderArguments(args)));
  }, 0);
  const end = json.indexOf('","', json.indexOf('replacements')) + 2;
  feed(event(json.slice(0, end)));
  feed(event(json.slice(end)));
  feed(event(JSON.stringify({ replacements: [first, second], baseHash }), 'hash-last'));
  feed(event(JSON.stringify({ baseHash, replacements: [first] }), 'single'));
  feed(event(JSON.stringify({ baseHash: 'bad', replacements: [first, second] }).slice(0, -8), 'bad'));
  await feed.flush();
  assert.equal(feed.stats.previewed, 1);
  assert.equal(feed.stats.saved, 0);
  assert.equal(feed.stats.rejected, 0);
  assert.equal(frames.length, 1);
  assert.match(frames[0], /blue.*red/);
  assert.doesNotMatch(frames[0], /yellow/);
  assert.equal(digest(source), baseHash);
  assert.match(replaceGroups(source, JSON.parse(json)), /blue.*yellow/);
});

test('refinement preserves dependent definitions, accepts safe root paint changes and merges reordered layers', () => {
  const prior = canvas(defs('pink') + layer('a') + layer('b', 'url(#light)') + layer('c'));
  const update = canvas(defs('blue') + layer('a', 'url(#light)'));
  const merged = refinementFrame(prior, update);
  assert.deepEqual(ids(merged), ['a', 'b', 'c']);
  assert.match(merged, /id="draft-light"/);
  assert.match(merged, /fill="url\(#draft-light\)"/);
  assert.match(merged, /stop-color="pink"/);
  assert.match(merged, /stop-color="blue"/);
  const styledPrior = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64" stroke="#302432" stroke-width="2">'
    + layer('a') + layer('b') + '</svg>';
  const styledUpdate = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64" stroke="#2d2430" stroke-width="1.8">'
    + layer('a', 'blue') + '</svg>';
  const styled = refinementFrame(styledPrior, styledUpdate);
  assert.match(styled, /stroke="#2d2430"/);
  assert.match(styled, /stroke-width="1\.8"/);
  assert.deepEqual(ids(styled), ['a', 'b']);
  assert.equal(refinementFrame(prior, update.replace('viewBox=', 'transform="translate(1 1)" viewBox=')), null);
  const reordered = refinementFrame(prior, canvas(layer('a', 'blue') + layer('c', 'green')));
  assert.deepEqual(ids(reordered), ['a', 'b', 'c']);
  assert.match(reordered, /id="a"><rect[^>]*fill="blue"/);
  assert.match(reordered, /id="b"><rect[^>]*fill="url\(#light\)"/);
  assert.match(reordered, /id="c"><rect[^>]*fill="green"/);
  assert.equal(refinementFrame(prior, canvas(layer('desk'))), null);
  assert.throws(() => streamProgress(canvas(layer('a', 'url(#missing)')), 'draft', 1), /缺少 SVG 引用/);
});

test('root fill changes stream without recoloring untouched layers or contaminating the next submission', async () => {
  const shape = id => '<g id="' + id + '"><rect width="30" height="30"/></g>';
  const prior = canvas(shape('back') + shape('front') + layer('eyes', 'green'))
    .replace('viewBox=', 'fill="#fffdfb" stroke-width="2" viewBox=');
  const update = canvas(shape('back') + shape('front') + layer('eyes', 'blue'))
    .replace('viewBox=', 'fill="#fffdfc" stroke-width="1.8" viewBox=');
  const frames = [];
  const feed = partialPreview((svg, field) => {
    assert.equal(field, 'svg');
    const merged = refinementFrame(prior, svg);
    assert(merged);
    assert(validProgress(merged, streamProgress(merged, 'refinement', ids(svg))));
    frames.push(readSvg(merged).root);
  }, 0);
  const args = JSON.stringify({ svg: update });
  const split = args.indexOf('</g>') + 4;
  feed(event(args.slice(0, split)));
  feed(event(args.slice(split)));
  await feed.flush();
  assert.equal(feed.stats.saved, 2);
  assert.equal(feed.stats.rejected, 0);
  const first = frames[0], final = frames[1];
  const group = (root, id) => root.ownerDocument.getElementById(id);
  assert.equal(first.getAttribute('fill'), '#fffdfc');
  assert(!group(first, 'back').hasAttribute('fill'));
  assert.equal(group(first, 'front').getAttribute('fill'), '#fffdfb');
  assert.equal(group(first, 'front').getAttribute('stroke-width'), '2');
  assert.equal(group(first, 'eyes').firstChild.getAttribute('fill'), 'green');
  assert(!group(final, 'front').hasAttribute('fill'));
  assert(!group(final, 'front').hasAttribute('stroke-width'));
  assert.equal(group(final, 'eyes').firstChild.getAttribute('fill'), 'blue');
});

test('a draft tail retains default black or its original inherited gradient when the new root changes paint', () => {
  const tail = '<g id="b"><rect width="8" height="8"/></g>';
  const prior = canvas(layer('a') + tail);
  const next = canvas(layer('a', 'blue')).replace('viewBox=', 'fill="none" viewBox=');
  assert.match(refinementFrame(prior, next), /id="b" fill="black"/);
  const tinted = color => canvas(defs(color) + layer('a') + (color === 'pink' ? tail : ''))
    .replace('viewBox=', 'fill="url(#light)" viewBox=');
  const merged = refinementFrame(tinted('pink'), tinted('blue'));
  assert.match(merged, /id="b" fill="url\(#draft-light\)"/);
  assert.match(merged, /stop-color="pink"/);
  assert.match(merged, /stop-color="blue"/);
  assert.deepEqual(ids(merged), ['a', 'b']);
});

test('only generated layer/gradient collisions are repaired and all references keep their intended target', () => {
  const raw = canvas(defs('pink') + '<defs><radialGradient id="other" href="#light"/></defs>'
    + layer('paint-light') + layer('light', 'url(#light)') + '<g id="copy" stroke="url(#light)"><use href="#light"/></g>');
  assert.throws(() => readSvg(raw), /重复/);
  const fixed = generatedSvg(raw);
  assert.equal(generatedSvg(fixed), fixed);
  assert.deepEqual(ids(fixed), ['paint-light', 'light', 'copy']);
  assert.match(fixed, /linearGradient id="p-paint-light"/);
  assert.match(fixed, /id="other" href="#p-paint-light"/);
  assert.match(fixed, /fill="url\(#p-paint-light\)"/);
  assert.match(fixed, /stroke="url\(#p-paint-light\)"/);
  assert.match(fixed, /use href="#light"/);
  assert.throws(() => generatedSvg(canvas(layer('a') + layer('a'))), /重复/);
  assert.throws(() => generatedSvg(canvas(defs('pink') + defs('blue') + layer('light'))), /重复/);
  assert.throws(() => generatedSvg(raw.replace('<use ', '<use onload="bad" ')), /不支持/);
  assert.throws(() => generatedSvg(raw.replace('#light"', 'https:\/\/example.invalid"')), /不支持/);
  assert.throws(() => generatedSvg('<?forbidden test?>' + raw), /处理指令/);
});

test('a detailed draft resumes straight to inspection and does not allow a simplified overwrite', () => {
  const svg = canvas(defs('pink') + layer('head', 'url(#light)'));
  const stream = streamProgress(svg, 'draft', ['head']);
  const saved = { svg, stream, detailed: true };
  const hint = continuationHint(svg, stream, true);
  assert.match(hint, /不.*重传整稿/);
  assert.match(hint, /head/);
  assert.throws(() => continuationArgs({ svg: canvas(layer('tiny')) }, saved, true), /整稿覆盖/);
  const args = renderArguments(continuationArgs({ remaining: layer('light'), views: [{ kind: 'full' }] }, saved, true));
  assert.equal(args.previewOnly, false);
  assert.deepEqual(ids(args.svg), ['head', 'light']);
  assert.match(args.svg, /fill="url\(#paint-light\)"/);
  assert.equal(continuationArgs({ remaining: '' }, saved, true).svg, svg);
  assert.throws(() => continuationArgs({ remaining: layer('head') }, saved, true), /已保存/);
});

test('reordered refinement progress keeps a separate resumable prefix and accepts older cursors', () => {
  const prior = canvas(layer('a', 'red') + layer('b', 'red') + layer('c', 'red'));
  const reordered = canvas(layer('a', 'blue') + layer('c', 'green'));
  const merged = refinementFrame(prior, reordered);
  const progress = streamProgress(merged, 'refinement', 2, 1);
  assert.deepEqual(ids(merged), ['a', 'b', 'c']);
  assert.equal(progress.completed, 2);
  assert.equal(progress.cursor, 1);
  assert(validProgress(merged, { ...progress, cursor: undefined }));
  assert.match(continuationHint(merged, progress), /已收到 2 层更新，其中前 1 层已按原顺序保存/);
  const resumed = continueLayers(merged, progress, layer('b', 'yellow') + layer('c', 'green'));
  assert.deepEqual(ids(resumed.svg), ['a', 'b', 'c']);
  assert.equal(resumed.stream.cursor, 3);
  assert.equal(resumed.stream.completed, 3);
  const incompleteDraft = canvas(layer('a', 'blue') + layer('b', 'red'));
  const draftProgress = streamProgress(incompleteDraft, 'draft', 1, 1);
  const resumedDraft = continueLayers(incompleteDraft, draftProgress, layer('b', 'green'), true);
  assert.equal(resumedDraft.stream.completed, 2);
  assert.deepEqual(ids(resumedDraft.svg), ['a', 'b']);
});

test('checkpoint IDs preserve non-contiguous finished layers across a second interruption', () => {
  const prior = canvas(['a', 'b', 'c', 'd', 'e'].map(id => layer(id)).join(''));
  const update = canvas(layer('a', 'blue') + layer('e', 'green') + layer('c', 'purple'));
  const svg = refinementFrame(prior, update);
  const progress = streamProgress(svg, 'refinement', ids(update));
  assert.equal(progress.completed, 3);
  assert.equal(progress.cursor, 1);
  assert.deepEqual(progress.completedIds, ['a', 'c', 'e']);
  assert.match(continuationHint(svg, progress), /保留原 ID 和坐标。b、d/);
  assert.throws(() => continueLayers(svg, progress, layer('b') + layer('c') + layer('d')), /已保存图层 c/);
  const mid = continueLayers(svg, progress, layer('b', 'gold'), true);
  assert.deepEqual(mid.stream.completedIds, ['a', 'b', 'c', 'e']);
  assert.equal(mid.stream.cursor, 3);
  assert.equal(mid.stream.completed, 4);
  const resumed = continuationArgs({ remaining: layer('d', 'pink') }, JSON.parse(JSON.stringify(mid)));
  assert.deepEqual(ids(resumed.svg), ids(prior));
  assert.match(resumed.svg, /blue.*gold.*purple.*pink.*green/);
  assert(!validProgress(svg, { ...progress, completedIds: ['a', 'c', 'c'] }));
  assert(!validProgress(svg, { ...progress, completedIds: ['a', 'c', 'unknown'] }));
  assert(!validProgress(svg, { ...progress, completedIds: 'a' }));
  assert(!validProgress(svg, { ...progress, completed: 1 }));
  assert(!validProgress(svg, { ...progress, cursor: 3 }));
});

test('resumed revision keeps inserted groups and local definitions in the correct positions', () => {
  const prior = canvas(['a', 'b', 'c', 'd'].map(id => layer(id)).join(''));
  const update = canvas(layer('a') + layer('x', 'yellow') + layer('b') + layer('c', 'blue'));
  const svg = refinementFrame(prior, update);
  const progress = streamProgress(svg, 'revision', ids(update));
  assert.equal(progress.cursor, 4);
  assert.deepEqual(progress.completedIds, ['a', 'x', 'b', 'c']);
  const final = continueLayers(svg, progress, defs('green') + layer('d', 'url(#light)') + layer('z'));
  assert.match(final.svg, /stop-color="green"/);
  assert.match(final.svg, /yellow.*blue.*url\(#light\)/);
  assert.deepEqual(ids(final.svg), ['a', 'x', 'b', 'c', 'd', 'z']);
  assert.deepEqual(final.stream.completedIds, ids(final.svg));
  assert.equal(continueLayers(final.svg, final.stream, '').svg, final.svg);
  assert.throws(() => continueLayers(svg, progress, layer('x') + layer('d')), /已保存图层 x/);
});

test('after resumed refinements only targeted edits and screenshots are accepted', () => {
  const svg = canvas(layer('a') + layer('b'));
  const stream = streamProgress(svg, 'refinement', ['a']);
  const resumed = continuationArgs({ remaining: layer('b', 'blue') }, { svg, stream }, true);
  assert.match(resumed.svg, /blue/);
  assert.throws(() => continuationArgs({ svg }, null, true), /整稿覆盖/);
  assert.throws(() => continuationArgs({ svg, previewOnly: true }, null, true), /整稿覆盖/);
  const edit = { baseHash: digest(resumed.svg), replacements: [layer('b', 'green')] };
  assert.deepEqual(renderArguments(continuationArgs(edit, null, true)).replacements, edit.replacements);
  assert.deepEqual(renderArguments(continuationArgs({}, null, true)).views, [{ kind: 'full' }]);
  assert.equal(continuationArgs({ svg }, null, false).svg, svg);
});

test('resume appends only unsubmitted draft layers and can be interrupted again during refinement', () => {
  const draft = canvas(layer('a'));
  const cursor = streamProgress(draft, 'draft', 1);
  assert.match(continuationHint(draft, cursor), /简略色面/);
  const detailed = continuationHint(draft, cursor, true);
  assert.match(detailed, /按参考图的细节和明暗/);
  assert.doesNotMatch(detailed, /简略色面|略去纹理/);
  const args = continuationArgs({ remaining: layer('b') + layer('c') }, { svg: draft, stream: cursor });
  assert.equal(renderArguments(args).previewOnly, true);
  assert.deepEqual(ids(args.svg), ['a', 'b', 'c']);
  const early = refinementFrame(args.svg, canvas(layer('a', 'blue')));
  const refined = streamProgress(early, 'refinement', 1);
  assert.match(continuationHint(early, refined), /b、c/);
  const mid = continueLayers(early, refined, layer('b', 'green'), true);
  assert.deepEqual(ids(mid.svg), ['a', 'b', 'c']);
  assert.equal(mid.stream.completed, 2);
  const final = continuationArgs({ remaining: layer('c', 'purple') }, mid);
  assert.equal(renderArguments(final).previewOnly, false);
  assert.match(final.svg, /blue.*green.*purple/);
  assert.deepEqual(ids(final.svg), ['a', 'b', 'c']);
  assert(!renderTool.inputSchema.properties.remaining);
  assert(continuationTool(renderTool).inputSchema.properties.remaining);
  assert.throws(() => continuationArgs({ svg: final.svg }, mid));
  assert.throws(() => continueLayers(early, refined, layer('a')));
  assert.throws(() => continueLayers(early, refined, layer('c') + layer('b')));
  assert.throws(() => continueLayers(early, refined, layer('b')), /仍缺少/);
  assert.throws(() => continueLayers(early, refined, '<script/>'));
  assert.throws(() => continueLayers(early, refined, '<g id="b"><rect width="1" height="1" onclick="go()"/></g>'));
  assert(!validProgress(draft, { ...cursor, completed: 2 }));
  assert(!validProgress(draft, { ...cursor, stage: 'complete' }));
  assert(!validProgress(draft.replace('red', 'blue'), cursor));
  assert(!validProgress(early, { ...refined, total: 200 }));
});

test('restart selects a matching atomic stream snapshot and ignores corrupt, superseded or unrelated snapshots', async t => {
  const folder = await fs.mkdtemp(path.join(os.tmpdir(), 'inkframe-cursor-'));
  t.after(() => fs.rm(folder, { recursive: true, force: true }));
  const projects = new Projects(folder, path.resolve(__dirname, '..', 'resources'));
  const project = await projects.create('scene', '续画测试');
  const { cwd } = await projects.stage(project, null, { includeReference: false });
  const previous = canvas(layer('sky') + layer('wall') + layer('door'));
  const svg = canvas(layer('sky', 'blue') + layer('wall') + layer('door', 'green'));
  const stream = streamProgress(svg, 'refinement', ['sky', 'door']);
  const file = path.join(cwd, 'stream.json');
  const snapshot = { operationId: 'operation', baseHash: digest(previous), svg, stream };
  await fs.writeFile(path.join(cwd, 'progress.svg'), previous);
  await fs.writeFile(path.join(cwd, 'visible.svg'), previous);
  await projects.saveDrawingRetry(project, { engine: 'direct', work: path.basename(cwd), operationId: snapshot.operationId });
  await writeJson(file, snapshot);
  assert.equal(await readStream(cwd, 'other'), null);
  const restored = await projects.recoveryArtwork(await projects.get(project.id));
  assert.equal(restored.svg, svg);
  assert.deepEqual(restored.stream, stream);
  assert.match(continuationArgs({ remaining: layer('wall', 'yellow') }, restored).svg, /blue.*yellow.*green/);
  await writeJson(file, { ...snapshot, svg: previous });
  assert.equal((await projects.recoveryArtwork(project)).svg, previous);
  await fs.writeFile(file, '{"broken":');
  assert.equal((await projects.recoveryArtwork(project)).svg, previous);
  await writeJson(file, snapshot);
  const final = svg.replace('red', 'green');
  await fs.writeFile(path.join(cwd, 'result.svg'), final);
  assert.equal((await projects.recoveryArtwork(project)).svg, final);
  assert.equal(await readStream(cwd, snapshot.operationId), null);
});
