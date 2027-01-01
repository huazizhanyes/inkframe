const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const { createHash } = require('node:crypto');
const os = require('node:os');
const path = require('node:path');
const { Projects } = require('../desktop/projects.cjs');
const { Codex } = require('../desktop/codex.cjs');
const { readSvg, selectLayers, svgExport, animateSvg, checkReferenceRepair, checkSkinBase } = require('../desktop/svg.cjs');
const { openDrawingThread, pendingDrawingTurn } = require('../desktop/drawing-threads.cjs');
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

function texturedArt(width = '12', transform = '') {
  return readSvg('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 80 60"><defs>'
    + '<pattern id="a" patternUnits="userSpaceOnUse" patternTransform="rotate(-12)" width="12" height="6"><path d="M0 2h1v2z"/></pattern>'
    + '<pattern id="b" patternUnits="userSpaceOnUse" width="5" height="5"><circle r="1"/></pattern>'
    + '<pattern id="both" patternUnits="userSpaceOnUse" width="12" height="6" ' + transform + '>'
    + '<rect width="' + width + '" height="6" fill="url(#a)"/><rect width="12" height="6" fill="url(#b)" opacity=".4"/></pattern>'
    + '<rect id="paver" width="42" height="35"/></defs>'
    + '<g id="bridge"><use href="#paver" fill="url(#both)"/><path id="rock" opacity=".6" fill="url(#both)" '
    + 'stroke="#eee" fill-opacity=".7" transform="translate(1 2)" d="M2 2h8v5z"/></g>'
    + '<g id="sky"><path d="M1 2h4v6Z" fill="url(#a)"/></g></svg>');
}

test('Animate splits full nested texture tiles into editable fills without repeating strokes or group opacity', () => {
  const info = texturedArt();
  const standard = svgExport(info, null, true);
  for (const layer of [null, 'bridge']) {
    const output = animateSvg(info, layer, true);
    const { root, layers } = readSvg(output);
    assert.deepEqual(layers.map(l => l.id), layer ? ['bridge'] : ['bridge', 'sky']);
    const group = root.ownerDocument.getElementById('rock');
    assert.equal(group.getAttribute('opacity'), '.6');
    assert.equal(group.getAttribute('transform'), 'translate(1 2)');
    assert.equal(group.getAttribute('stroke'), '#eee');
    const paths = Array.from(group.getElementsByTagName('path'));
    assert.deepEqual(paths.map(p => p.getAttribute('fill')), ['url(#a)', 'url(#b)', 'none']);
    assert.equal(new Set(paths.map(p => p.getAttribute('d'))).size, 1);
    assert.equal(paths[0].parentNode.getAttribute('opacity'), '.7');
    assert.equal(paths[1].getAttribute('opacity'), '.4');
    assert.deepEqual(paths.map(p => p.getAttribute('stroke')), ['none', 'none', null]);
    assert.equal(root.ownerDocument.getElementById('bridge').getElementsByTagName('path').length, 5);
    assert.match(output, /patternTransform="rotate\(-12\)"/);
    assert.doesNotMatch(output, /<use |<image /);
  }
  assert.equal(svgExport(info, null, true), standard);
  assert.match(standard, /<pattern id="both"/);
});

test('Animate leaves partial and transformed tiles alone and removes only unused composites', () => {
  for (const info of [texturedArt('8'), texturedArt('12', 'patternTransform="rotate(30)"')]) {
    const output = animateSvg(info, null, false);
    assert.match(output, /fill="url\(#both\)"/);
    assert.match(output, /<pattern id="both"/);
  }
  const info = texturedArt();
  info.root.ownerDocument.getElementById('bridge').firstChild.removeAttribute('fill');
  info.root.ownerDocument.getElementById('paver').setAttribute('fill', 'url(#both)');
  assert.doesNotMatch(animateSvg(info, null, false), /#both|id="both"/);
  info.root.ownerDocument.getElementById('sky').firstChild.setAttribute('stroke', 'url(#both)');
  assert.match(animateSvg(info, null, false), /<pattern id="both"/);
});

test('SVG exports keep valid path geometry before an incomplete trailing close', () => {
  const info = readSvg('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10">'
    + '<g id="sample"><path d="M0 0Q1 1 2 2 3 3Z"/></g></svg>');
  const compatible = readSvg(animateSvg(info, null, false));
  const data = compatible.root.getElementsByTagName('path')[0].getAttribute('d');
  assert.match(data, /^M 0 0 C .* 2 2$/);
  assert.doesNotMatch(data, /3 3|Z/);
  const standard = readSvg(svgExport(info, null, false));
  assert.equal(standard.root.getElementsByTagName('path')[0].getAttribute('d'), 'M0 0Q1 1 2 2');
  assert.equal(info.root.getElementsByTagName('path')[0].getAttribute('d'), 'M0 0Q1 1 2 2 3 3Z');
});

test('Animate export recovers broken separators and incomplete segments without losing the leg outline', () => {
  const art = d => readSvg('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 80 80">'
    + '<g id="leg" aria-label="右小腿" transform="translate(2 3)"><path fill="#864" d="' + d + '"/></g>'
    + '<g id="other"><path d="M0 0h6v4Z"/></g></svg>');
  const prefix = 'M12 10 C16 13 27 26 23 38 L21 58 Q17 63 12 60';
  const suffix = 'L9 31Z m2 3h4v5z';
  const clean = art(prefix + suffix);
  for (const d of [prefix + '   ,' + suffix, prefix + '  Q3' + suffix, prefix + ' Q3l-3 -29Z m2 3h4v5z',
    prefix + ' L9，，31,Z m2 3h4v5z,', prefix + 'L9 31Z m2 3h4v5z C1 2']) {
    const info = art(d);
    for (const layer of [null, 'leg']) {
      for (const fixed of [false, true]) {
        assert.equal(animateSvg(info, layer, fixed), animateSvg(clean, layer, fixed));
      }
    }
    assert.equal(info.root.getElementsByTagName('path')[0].getAttribute('d'), d);
  }
});

test('Animate path recovery rejects unusable geometry and does not loosen standard SVG validation', () => {
  const art = d => readSvg('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 80 80">'
    + '<g id="leg" aria-label="右小腿"><path d="' + d + '"/></g></svg>');
  for (const d of ['M3 L10 20', 'M0 0 Q1 2Z', 'M0 0 L2 3 Qoops', 'M0 0 L2 3 M5 L10 20',
    'M0 0 L2 3 A6 4 0 7 1 2 3', 'M0 0 L2 3,,1e999 5']) {
    assert.throws(() => animateSvg(art(d), null, false), /图层「右小腿」/);
  }
  assert.throws(() => svgExport(art('M0 0L2 3,L4 5Z'), null, false), /无效路径/);
});

test('project deletion works while a drawing process uses its external workspace', async t => {
  const folder = await fs.mkdtemp(path.join(os.tmpdir(), 'inkframe-workspace-lock-'));
  const projectFolder = path.join(folder, 'projects');
  const projects = new Projects(projectFolder, resources);
  let child;
  let exited;
  t.after(async () => {
    if (child?.pid && child.exitCode === null && child.signalCode === null) {
      child.kill();
    }
    await exited;
    await fs.rm(folder, { recursive: true, force: true });
  });

  const project = await projects.create('prop', '可删除项目');
  const stage = await projects.stage(project, null, { includeReference: false });
  const work = path.basename(stage.cwd);
  const draft = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10">'
    + '<g id="draft"><rect width="10" height="10"/></g></svg>';
  await fs.writeFile(path.join(stage.cwd, 'visible.svg'), draft);
  await projects.saveDrawingRetry(project, { work });
  assert.equal(await projects.drawingWorkspace(project.id, work), stage.cwd);
  child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], {
    cwd: stage.cwd, stdio: 'ignore', windowsHide: true,
  });
  await once(child, 'spawn');
  exited = once(child, 'exit');

  const copyFolder = path.join(folder, 'project-copy');
  await fs.mkdir(copyFolder);
  await projects.copyProjectsTo(copyFolder);
  const copy = new Projects(copyFolder, resources);
  assert.equal(await copy.drawingWorkspace(project.id, work), path.join(copy.directory(project.id), 'work', work));
  assert.equal((await copy.recoveryArtwork(await copy.get(project.id))).svg, draft);

  await projects.moveToTrash(project.id);
  assert.deepEqual(await projects.list(), []);
  const [entry] = await projects.listTrash();
  assert.equal(entry.id, project.id);
  const restored = await projects.restoreTrash(entry.key, project.id);
  assert.equal((await projects.recoveryArtwork(restored)).svg, draft);

  child.kill();
  await exited;
  await projects.moveToTrash(project.id);
  const [removed] = await projects.listTrash();
  await projects.deleteTrash(removed.key, project.id);
  assert.deepEqual(await projects.listTrash(), []);
  assert.equal(await projects.drawingWorkspace(project.id, work), null);
});

test('single-layer export follows cross-layer references and repairs preserve unrelated content', () => {
  const svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 30 30">'
    + '<g id="piece"><use href="#shape"/></g>'
    + '<g id="source"><circle id="shape" cx="10" cy="10" r="8" fill="url(#paint)"/></g>'
    + '<g id="palette"><defs><linearGradient id="paint"><stop stop-color="#fff"/></linearGradient></defs></g></svg>';
  for (const exportSvg of [svgExport, animateSvg]) {
    const result = readSvg(exportSvg(readSvg(svg), 'piece', false));
    assert.deepEqual(result.layers.map(layer => layer.id), ['piece']);
    assert.equal(result.root.getElementsByTagName('linearGradient').length, 1);
  }
  const broken = svg.replace('href="#shape"', 'href="#missing"');
  assert.throws(() => svgExport(readSvg(broken), 'piece', false), { reference: 'missing' });
  checkReferenceRepair(readSvg(broken), readSvg(svg), 'missing');
  const patched = broken.replace('<g id="piece">', '<defs><use id="missing" href="#shape"/></defs><g id="piece">');
  checkReferenceRepair(readSvg(broken), readSvg(patched), 'missing');
  assert.doesNotThrow(() => animateSvg(readSvg(patched), 'piece', true));
  assert.throws(() => checkReferenceRepair(readSvg(broken), readSvg(svg.replace('r="8"', 'r="7"')), 'missing'), /无关内容/);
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

test('character projects isolate legacy examples and preserve approved artwork', async t => {
  const folder = await fs.mkdtemp(path.join(os.tmpdir(), 'inkframe-character-'));
  t.after(() => fs.rm(folder, { recursive: true, force: true }));
  const projects = new Projects(folder, resources);
  const character = await projects.create('character', '人物');
  const imported = await projects.importReference(character, path.join(resources, 'demo', 'orange-reference.png'));
  assert.equal(imported.versions.length, 0);

  const stage = await projects.stage(imported);
  assert.equal(stage.name, 'layered-svg-character');
  assert.match(await fs.readFile(stage.skillPath, 'utf8'), /name: layered-svg-character/);
  assert.deepEqual(await fs.readdir(path.dirname(stage.skillPath)), ['SKILL.md']);
  const skill = path.join(resources, 'skills', stage.name);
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

test('a project resumes its bound conversation through migration, historical edits, and failures', async () => {
  const project = {
    drawingThreads: [{ id: 'main', branch: false, provider: 'local' }, { id: 'old-branch', branch: true, provider: 'local' }],
    drawingRetry: { thread: 'old-branch', provider: 'local' },
  };
  const calls = [];
  const server = { async request(method, params) {
    calls.push([method, params]);
    if (method === 'thread/resume') return { thread: { id: params.threadId } };
    if (method === 'thread/start') return { thread: { id: 'fresh' } };
  } };
  const open = (item = project, provider = 'local', choose) =>
    openDrawingThread(server, item, provider, {}, new Set(), null, choose);
  const { created, ...binding } = await open();
  assert.equal(created, false);
  assert.equal(binding.id, 'old-branch');
  project.drawingThread = binding;
  delete project.drawingRetry;
  assert.equal((await open()).id, binding.id);
  await assert.rejects(open(project, 'relay'), { code: 'DRAWING_RESUME_FAILED' });
  const ambiguous = { versions: [{ thread: 'a' }, { thread: 'b' }] };
  await assert.rejects(open(ambiguous), { code: 'DRAWING_RESUME_FAILED' });
  assert.equal((await open(ambiguous, 'local', candidates => candidates[1])).id, 'b');
  assert.equal((await open({})).id, 'fresh');
  assert.deepEqual(calls.map(([method, params]) => [method, params.threadId]), [
    ['thread/resume', 'old-branch'], ['thread/resume', 'old-branch'], ['thread/resume', 'b'], ['thread/start', undefined],
  ]);
  server.request = async method => {
    assert.equal(method, 'thread/resume');
    throw new Error('thread missing');
  };
  await assert.rejects(open(), { code: 'DRAWING_RESUME_FAILED' });
});

test('continuation reconciles the exact turn or submission marker before sending again', () => {
  const retry = { operationId: 'submission' };
  const turn = { id: 'turn-1', status: 'inProgress', items: [{ type: 'userMessage', clientId: 'submission' }] };
  const history = (type, turns = [turn]) => ({ status: { type }, turns });
  assert.deepEqual(pendingDrawingTurn(history('active'), retry), { state: 'live', turn });
  assert.equal(pendingDrawingTurn(history('idle'), retry).state, 'unknown');
  assert.equal(pendingDrawingTurn(history('notLoaded'), retry).state, 'unknown');
  assert.equal(pendingDrawingTurn(history('idle', []), { ...retry, turn: turn.id }).state, 'unknown');
  assert.equal(pendingDrawingTurn(history('idle', []), retry).state, 'absent');
  const ended = { ...turn, status: 'completed' };
  assert.deepEqual(pendingDrawingTurn(history('idle', [ended]), { turn: turn.id }), { state: 'ended', turn: ended });
  assert.equal(pendingDrawingTurn(history('active', [ended]), retry).state, 'unknown');
  assert.equal(pendingDrawingTurn(history('systemError', [ended]), retry).state, 'ended');
  assert.equal(pendingDrawingTurn(history('systemError', []), retry).state, 'unknown');
  assert.equal(pendingDrawingTurn(history('idle', [{ status: 'completed' }]), retry).state, 'unknown');
  assert.equal(drawingFailure('HTTP 400 invalid_request_error: Upstream service temporarily unavailable'), 'temporary');
  assert.equal(drawingFailure('HTTP 400 invalid_request_error: invalid model parameter'), 'other');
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
