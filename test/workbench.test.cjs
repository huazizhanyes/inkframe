const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const { createHash } = require('node:crypto');
const os = require('node:os');
const path = require('node:path');
const { Projects } = require('../desktop/projects.cjs');
const { Codex } = require('../desktop/codex.cjs');
const { readSvg, selectLayers, svgExport, animateSvg, checkSkinBase } = require('../desktop/svg.cjs');
const { openDrawingThread } = require('../desktop/drawing-threads.cjs');
const { validatePose, poseRoots, framePoses, animatedSvg } = require('../desktop/motion.cjs');
const { createFla, createStaticFla } = require('../desktop/fla.cjs');
const { drawingFailure } = require('../desktop/drawing-retry.cjs');
const { latestRelease, releaseUrl, releaseDownloadsUrl, feishuDownloadUrl } = require('../desktop/updates.cjs');
const { unzipSync, strFromU8 } = require('fflate');

const resources = path.join(__dirname, '..', 'resources');

test('SVG export preserves the layer coordinate system and validates format conversions', () => {
  const info = readSvg('<svg xmlns="http://www.w3.org/2000/svg" width="2in" viewBox="77 10 260 520">'
    + '<defs><linearGradient id="gradient"><stop stop-color="#fff"/></linearGradient>'
    + '<linearGradient id="paint" href="#gradient"/><path id="shape" d="M1 2q3 6 9 3t9 3a5 3 35 1 1 8 4h3v2Z"/></defs>'
    + '<g id="sample" fill="url(#paint)"><use href="#shape" x="80" y="12"/></g>'
    + '<g id="extra"><path d="M0 0L1 1"/></g></svg>');
  const standard = readSvg(svgExport(info, 'sample', true));
  assert.deepEqual(standard.layers.map(layer => layer.id), ['sample']);
  assert.deepEqual(standard.viewBox, info.viewBox);
  assert.equal(standard.root.getAttribute('width'), '192');
  assert.equal(standard.root.getAttribute('height'), '384');
  assert.equal(standard.root.getElementsByTagName('use')[0].getAttribute('xlink:href'), '#shape');
  const compatible = readSvg(animateSvg(info, 'sample', false));
  assert.deepEqual(compatible.viewBox, info.viewBox);
  assert.equal(compatible.root.hasAttribute('width'), false);
  assert.equal(compatible.root.getElementsByTagName('use').length, 0);
  const d = compatible.root.getElementsByTagName('path')[0].getAttribute('d');
  assert.match(d, /^M 1 2 C 3 6 6 7 10 5 C .* 27 12 L 30 12 L 30 14 Z$/);
  assert.ok(d.match(/\bC\b/g).length > 3);
  const invalid = markup => readSvg('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10">'
    + '<g id="sample">' + markup + '</g></svg>');
  assert.throws(() => svgExport(invalid('<path d="M0 0 A"/>'), null, false), /无效路径/);
  assert.throws(() => svgExport(invalid('<use href="#missing"/>'), null, false), /缺少 SVG 引用 #missing/);
  assert.throws(() => animateSvg(invalid('<path d="M0 0 L1e999 0"/>'), null, true), /图层「sample」/);
});

test('static FLA exports local SVG references as editable geometry', () => {
  const contents = markup => strFromU8(unzipSync(createStaticFla(readSvg(
    '<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" viewBox="0 0 80 80">'
    + markup + '</svg>'), '素材', 'test'))['DOMDocument.xml']);
  const reference = contents('<defs><circle id="bead" cx="4" cy="5" r="3" transform="translate(2 3)"/></defs>'
    + '<g id="necklaces" fill="#aa8855"><use href="#bead" x="9" y="12" opacity=".8" transform="scale(2)"/>'
    + '<use xlink:href="#bead" x="40" fill="#ff0000"/></g>');
  const expanded = contents('<g id="necklaces" fill="#aa8855"><g opacity=".8" transform="scale(2) translate(9 12)">'
    + '<circle cx="4" cy="5" r="3" transform="translate(2 3)"/></g>'
    + '<g transform="translate(40 0)" fill="#ff0000"><circle cx="4" cy="5" r="3" transform="translate(2 3)"/></g></g>');
  assert.deepEqual(reference.match(/<DOMShape[\s\S]*?<\/DOMShape>/g), expanded.match(/<DOMShape[\s\S]*?<\/DOMShape>/g));
  assert.match(reference, /<DOMLayer name="necklaces"/);
  assert.throws(() => contents('<defs><use id="loop" href="#loop"/></defs><g id="outer"><use href="#loop"/></g>'), /循环引用/);
});

test('drawing failure classification prioritizes exhausted balance over retryable HTTP errors', () => {
  assert.equal(drawingFailure('HTTP 429 insufficient_quota'), 'quota');
  assert.equal(drawingFailure('usageLimitExceeded'), 'quota');
  assert.equal(drawingFailure('HTTP 402'), 'quota');
  assert.equal(drawingFailure('HTTP 429 rateLimitExceeded'), 'temporary');
  assert.equal(drawingFailure('responseStreamDisconnected'), 'temporary');
  assert.equal(drawingFailure('HTTP 401 unauthorized'), 'credentials');
});

test('update check compares formal release versions and handles unpublished repositories', async () => {
  const release = tag => async url => {
    assert.equal(url, 'https://api.github.com/repos/huazizhanyes/inkframe/releases/latest');
    return Response.json({ tag_name: tag });
  };
  assert.deepEqual(await latestRelease('0.9.9', release('v0.10.0')),
    { state: 'available', current: '0.9.9', tag: 'v0.10.0' });
  assert.equal((await latestRelease('0.10.0', release('v0.10.0'))).state, 'current');
  assert.equal((await latestRelease('0.10.1', release('v0.10.0'))).state, 'current');
  assert.equal((await latestRelease('0.10.1', async () => new Response(null, { status: 404 }))).state, 'unreleased');
  await assert.rejects(latestRelease('0.10.1', async () => new Response(null, { status: 403 })), /HTTP 403/);
  await assert.rejects(latestRelease('0.10.1', release('v0.11.0-beta.1')), /正式版本号/);
  assert.equal(releaseUrl('v0.10.0'), 'https://github.com/huazizhanyes/inkframe/releases/tag/v0.10.0');
  assert.equal(releaseDownloadsUrl, 'https://github.com/huazizhanyes/inkframe/releases/latest');
  assert.equal(feishuDownloadUrl, 'https://my.feishu.cn/wiki/M9g1wuqkTi3VcXkmBgmcQGs8n42?from=from_copylink');
  assert.throws(() => releaseUrl('https://example.invalid'), /正式版本号/);
});

test('motion commits only visible alternate poses and exports a layered graphic symbol', () => {
  const svg = art => '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100">' + art + '</svg>';
  const layer = (id, art) => '<g id="' + id + '">' + art + '</g>';
  const mouth = '<rect x="40" y="60" width="20" height="4" fill="#531959"/>';
  const eye = '<ellipse cx="45" cy="35" rx="8" ry="4"/>';
  const source = readSvg(svg(layer('skin-base', '<rect width="100" height="100" fill="#fee0c5"/>')
    + layer('eye-left', eye) + layer('mouth', mouth)));
  const gradient = '<defs><linearGradient id="ink"><stop stop-color="#793649"/><stop offset="1" stop-color="#231320"/></linearGradient></defs>';
  const alternate = '<ellipse cx="50" cy="62" rx="10" ry="7" fill="url(#ink)"/>';
  const blink = '<rect x="37" y="34" width="16" height="2"/>';
  assert.throws(() => validatePose(source, svg(layer('mouth', mouth)), 'mouth', []), /可见变化太小/);
  assert.throws(() => validatePose(source, svg(gradient + layer('mouth', mouth + '<g display="none">' + alternate + '</g>')), 'mouth', []), /无法直接编辑/);
  assert.throws(() => validatePose(source, svg(layer('mouth', '<rect x="90" y="60" width="20" height="4"/>')), 'mouth', []), /超出定稿画布/);
  assert.throws(() => validatePose(source, svg(gradient + layer('mouth', alternate) + layer('eye-left', blink)), 'mouth', []), /仅交付/);
  const artwork = validatePose(source, svg(gradient + layer('mouth', alternate) + layer('eye-left', blink)), 'mouth', ['eye-left']);
  const draft = { layer: 'mouth', eyes: ['eye-left'], fps: 8, artwork, name: '说话' };
  const poses = poseRoots(source.root, draft);
  assert.deepEqual(framePoses(draft), [0, 0, 0, 1, 2, 1]);
  assert.deepEqual(framePoses({ ...draft, eyes: [] }), [0, 0, 0, 1, 1, 1]);
  assert.ok(poses[0].isSameNode(source.root));
  assert.ok(poses[1].getElementsByTagName('ellipse')[0].isEqualNode(source.root.getElementsByTagName('ellipse')[0]));
  assert.match(animatedSvg(poses, draft), /keyTimes="0;0\.6666666666666666;0\.8333333333333334;1"/);
  const files = unzipSync(createFla(poses, source.viewBox, source.layers, draft, '测试'));
  const main = strFromU8(files['DOMDocument.xml']);
  assert.equal((main.match(/<DOMLayer /g) ?? []).length, 1);
  assert.match(main, /duration="6"[^>]*><elements><DOMSymbolInstance[^>]*symbolType="graphic" loop="loop"/);
  const symbol = strFromU8(files['LIBRARY/Expression.xml']);
  assert.equal((symbol.match(/<DOMLayer /g) ?? []).length, 3);
  assert.match(symbol, /index="4" duration="1"/);
});

test('SVG selection retains the original coordinates and validates native geometry', async () => {
  const source = await fs.readFile(path.join(resources, 'demo', 'orange.svg'), 'utf8');
  const { root, viewBox, layers } = readSvg(source);
  assert.equal(layers.length, 8);
  const part = readSvg(selectLayers(root, new Set(['mouth'])));
  assert.deepEqual(part.layers.map(layer => layer.id), ['mouth']);
  assert.deepEqual(part.viewBox, viewBox);
  for (const payload of ['<image href="https://example.invalid/a.png"/>', '<script/>', '<path fill="url(https://example.invalid/a)"/>']) {
    assert.throws(() => readSvg(source.replace('<title>', payload + '<title>')));
  }
});

test('drawing delivery accepts UTF-8 BOM and sizes viewBox-only previews without rewriting the artwork', async t => {
  const folder = await fs.mkdtemp(path.join(os.tmpdir(), 'inkframe-delivery-'));
  t.after(() => fs.rm(folder, { recursive: true, force: true }));
  const projects = new Projects(folder, resources);
  const project = await projects.create('prop', '道具');
  const svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="-5 2 30 40">'
    + '<g id="body"><rect width="20" height="20"/></g></svg>';
  const file = path.join(folder, 'drawing.svg');
  await fs.writeFile(file, '\uFEFF' + svg.replace('id="body"', 'id="body" opacity="0"'));
  await assert.rejects(projects.snapshot(project, file, {}), /渲染结果为空白/);
  assert.equal((await projects.get(project.id)).versions.length, 0);
  await fs.writeFile(file, '\uFEFF' + svg);
  const next = await projects.snapshot(project, file, {});
  const view = await projects.view(next, next.versions[0].id);
  assert.equal(view.svg, svg);
  assert.match(view.preview, /width="30" height="40"/);
  assert.deepEqual(readSvg(view.preview).viewBox, [-5, 2, 30, 40]);
});

test('projects stage the corresponding Skill and preserve earlier versions', async t => {
  const folder = await fs.mkdtemp(path.join(os.tmpdir(), 'inkframe-test-'));
  t.after(() => fs.rm(folder, { recursive: true, force: true }));
  const projects = new Projects(folder, resources);
  const demo = await projects.demo();
  const base = demo.versions[0];
  const stage = await projects.stage(demo, base.id);
  const source = await fs.readFile(path.join(stage.cwd, 'base.svg'), 'utf8');
  assert.match(await fs.readFile(stage.skillPath, 'utf8'), /name: layered-svg-redraw/);
  await fs.access(stage.reference);
  const result = path.join(stage.cwd, 'result.svg');
  await fs.writeFile(result, 'invalid');
  await assert.rejects(projects.snapshot(demo, result, {}));
  assert.equal((await projects.get(demo.id)).versions.length, 1);
  await fs.writeFile(result, source.replace('id="paper"', 'id="other-paper"'));
  await assert.rejects(projects.snapshot(demo, result, { parent: base.id }, 'mouth'), /保留原有图层/);
  await fs.writeFile(result, source.replace('id="paper"', 'id="paper" opacity=".8"'));
  await assert.rejects(projects.snapshot(demo, result, { parent: base.id }, 'mouth'), /所选图层以外/);
  assert.equal((await projects.get(demo.id)).versions.length, 1);
  await fs.writeFile(result, source.replace('M224 281c18', 'M224 280c18'));
  const updated = await projects.snapshot(demo, result, { label: '修改版', model: 'test-model', parent: base.id }, 'mouth');
  assert.equal((await projects.view(updated, base.id)).svg, source);
  assert.equal(updated.versions[0].number, 2);
  assert.equal(updated.versions[0].model, 'test-model');
  const output = path.join(folder, 'mouth.svg');
  await projects.export(updated, updated.versions[0].id, output, 'mouth');
  assert.deepEqual(readSvg(await fs.readFile(output, 'utf8')).layers.map(layer => layer.id), ['mouth']);
  const scene = await projects.create('scene', '山路');
  assert.match(await fs.readFile((await projects.stage(scene)).skillPath, 'utf8'), /name: layered-svg-scene/);
});

test('character projects stage the V3 drawing workflow and preserve the approved artwork', async t => {
  const folder = await fs.mkdtemp(path.join(os.tmpdir(), 'inkframe-character-'));
  t.after(() => fs.rm(folder, { recursive: true, force: true }));
  const projects = new Projects(folder, resources);
  const character = await projects.create('character', '人物');
  const imported = await projects.importReference(character, path.join(resources, 'demo', 'orange-reference.png'));
  assert.equal(imported.versions.length, 0);

  const stage = await projects.stage(imported);
  assert.equal(stage.name, 'layered-svg-character');
  assert.match(await fs.readFile(stage.skillPath, 'utf8'), /name: layered-svg-character/);
  const skill = path.dirname(stage.skillPath);
  await fs.access(path.join(skill, 'references', 'v3-quality.md'));
  await fs.access(path.join(skill, 'scripts', 'arm-poses.py'));
  const artwork = path.join(skill, 'assets', 'character-v3.svg');
  const approved = await fs.readFile(artwork);
  assert.equal(createHash('sha256').update(approved).digest('hex'),
    'f5bf6f076eb9d5ced3bdb305abf47822910b0a8aae33dba620e11d7c89689247');

  const saved = await projects.snapshot(imported, artwork, { label: 'V3' });
  const version = saved.versions[0].id;
  assert.equal((await projects.view(saved, version)).layers.length, 24);
  const revision = await projects.stage(saved, version);
  assert.deepEqual(await fs.readFile(path.join(revision.cwd, 'base.svg')), approved);
  const exported = path.join(folder, 'character.svg');
  await projects.export(saved, version, exported);
  assert.deepEqual(await fs.readFile(exported), approved);
});

test('model picker reads paginated models and preserves their API identifiers', async () => {
  const calls = [];
  const catalog = await Codex.prototype.models.call({
    async request(method, params) {
      calls.push({ method, cursor: params.cursor });
      return params.cursor
        ? { data: [{ model: 'b', displayName: 'Text', inputModalities: ['text'] }], nextCursor: null }
        : { data: [{ model: 'a', displayName: 'Image', isDefault: true, inputModalities: ['text', 'image'],
          supportedReasoningEfforts: [{ reasoningEffort: 'low' }, { reasoningEffort: 'high' }] },
        { model: 'hidden', hidden: true }], nextCursor: 'next' };
    },
  });
  assert.deepEqual(calls, [{ method: 'model/list', cursor: null }, { method: 'model/list', cursor: 'next' }]);
  assert.deepEqual(catalog, [
    { id: 'a', name: 'Image', default: true, image: true, efforts: ['low', 'high'] },
    { id: 'b', name: 'Text', default: false, image: false },
  ]);
});

test('drawing sessions resume saved drafts and isolate historical branches', async () => {
  const base = { id: 'v1', thread: 'main', turn: 'turn1' };
  const project = { drawingThreads: [{ id: 'main', base: 'v2', branch: false, provider: 'local' }] };
  const calls = [];
  let head = 'turn1';
  const server = { async request(method, params) {
    calls.push([method, params]);
    if (method === 'thread/fork') return { thread: { id: 'fork', turns: [{ id: head }] } };
    if (method === 'thread/start') return { thread: { id: 'fresh' } };
  } };
  const open = (version, branch) => openDrawingThread(server, project, version, 'local', branch, {}, new Set());
  assert.equal((await open({ id: 'v2' }, false)).id, 'main');
  assert.equal((await open(base, true)).id, 'fork');
  assert.equal(calls[0][0], 'thread/resume');
  assert.equal(calls[1][1].lastTurnId, 'turn1');
  head = 'turn2';
  assert.equal((await open(base, true)).id, 'fresh');
  assert.deepEqual(calls.slice(-3).map(([method]) => method), ['thread/fork', 'thread/archive', 'thread/start']);
  project.drawingThreads.push({ id: 'fork', base: 'v1', branch: true, provider: 'local' });
  assert.equal((await open(base, true)).id, 'fork');
  server.request = async () => { throw new Error('thread missing'); };
  await assert.rejects(open(base, true), { code: 'DRAWING_RESUME_FAILED' });
});

test('expression skin fills the viewBox in a single opaque, independently hideable layer', () => {
  const rect = '<rect x="-5" y="12" width="100" height="80" fill="#dfa587"/>';
  const svg = part => readSvg('<svg xmlns="http://www.w3.org/2000/svg" viewBox="-5 12 100 80">'
    + '<g id="skin-base" aria-label="肤色底">' + part + '</g><g id="mouth"><path d="M1 2L4 3"/></g></svg>');
  assert.doesNotThrow(() => checkSkinBase(svg(rect)));
  for (const invalid of [rect.replace('100', '90'), rect.replace('#dfa587', '#dfa58799'),
    rect.replace('/>', ' rx="2"/>'), rect.replace('/>', ' opacity=".5"/>'),
    '<path d="M-5 12h100v80h-100z" fill="#dfa587"/>']) {
    assert.throws(() => checkSkinBase(svg(invalid)), /肤色底/);
  }
});
