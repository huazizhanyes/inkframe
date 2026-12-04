const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { unzipSync, strFromU8 } = require('fflate');
const { Projects } = require('../desktop/projects.cjs');
const { editLayers, readSvg } = require('../desktop/svg.cjs');

const resources = path.join(__dirname, '..', 'resources');
const artwork = content => '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100">' + content + '</svg>';
const fixture = artwork(
  '<g id="body"><g id="clothes"><path id="fold-one" d="M1 1L4 1L4 4Z"/><path id="fold-two" d="M8 8L12 8L12 12Z"/></g></g>'
  + '<g id="arm"><rect width="30" height="30" fill="#eeaa44"/></g>'
  + '<g id="hand"><circle cx="20" cy="20" r="8" fill="#884422"/></g>',
);
const ids = svg => readSvg(svg).layers.map(layer => layer.id);
const move = (id, target, above) => ({ type: 'move', id, target, above });
const remove = key => ({ type: 'delete', key });

test('layer moves match visual stacking and indexed deletes replay in order', () => {
  assert.equal(editLayers(fixture, [move('arm', 'body', true)]), fixture);
  assert.equal(editLayers(fixture, [move('body', 'hand', true), move('body', 'arm', false)]), fixture);
  const edits = [move('body', 'hand', true), move('hand', 'arm', false), remove('body/0/0'), remove('body/0/0')];
  const edited = editLayers(fixture, edits);
  assert.deepEqual(ids(edited), ['hand', 'arm', 'body']);
  assert.doesNotMatch(edited, /fold-one|fold-two/);
  assert.throws(() => editLayers(fixture, [...edits, remove('body/0/0')]), /已不存在/);
});

test('deletion preserves SVG references and the expression skin layer', () => {
  const shared = artwork('<g id="a"><rect id="original" width="30" height="30"/></g><g id="b"><use href="#original"/></g>');
  assert.throws(() => editLayers(shared, [remove('a/0')]), /仍引用/);
  assert.throws(() => editLayers(shared, [remove('a')]), /仍引用/);
  assert.deepEqual(ids(editLayers(shared, [remove('b')])), ['a']);
  const face = artwork('<g id="skin-base"><rect width="100" height="100"/></g><g id="eyes"><rect width="10" height="10"/></g>');
  assert.throws(() => editLayers(face, [move('eyes', 'skin-base', false)], true), /最底层/);
  assert.throws(() => editLayers(face, [move('skin-base', 'eyes', true)], true), /最底层/);
  assert.throws(() => editLayers(face, [remove('skin-base/0')], true), /保留/);
  assert.doesNotThrow(() => editLayers(face, [remove('skin-base')], false));
});

test('renaming preserves project ID and history, and saved edits export in the new order', async t => {
  const folder = await fs.mkdtemp(path.join(os.tmpdir(), 'inkframe-layer-test-'));
  t.after(() => fs.rm(folder, { recursive: true, force: true }));
  const projects = new Projects(folder, resources);
  const project = await projects.create('character', '初始项目');
  const source = path.join(folder, 'source.svg');
  await fs.writeFile(source, fixture);
  await projects.snapshot(project, source, { label: '初稿' });
  const base = project.versions[0].id;
  await projects.setFinal(project, base);
  await assert.rejects(projects.rename(project, '  '), /请输入项目名称/);
  const renamed = await projects.rename(project, '  新名称  ');
  assert.equal(renamed.id, project.id);
  assert.equal(renamed.name, '新名称');
  assert.equal(renamed.finalVersion, base);
  assert.deepEqual(renamed.versions, project.versions);
  assert.deepEqual(await projects.get(project.id), renamed);

  const edits = [move('body', 'hand', true), remove('hand'), remove('body/0/0')];
  const preview = await projects.editArtwork(renamed, base, edits, false);
  assert.deepEqual(preview.layers.map(layer => layer.id), ['arm', 'body']);
  assert.equal(preview.layers[1].children[0].children[0].label, 'fold-two');
  assert.deepEqual(await projects.get(project.id), renamed);
  const unchanged = await projects.editArtwork(renamed, base, [move('arm', 'body', true)], true);
  assert.equal(unchanged.versions.length, 1);
  const saved = await projects.editArtwork(renamed, base, edits, true);
  const [version] = saved.versions;
  assert.equal(version.parent, base);
  assert.equal(saved.versions.length, 2);
  assert.equal(saved.finalVersion, base);
  assert.equal((await projects.view(saved, base)).svg, fixture);
  assert.equal((await projects.view(saved, version.id)).svg, preview.svg);
  await assert.rejects(projects.editArtwork(await projects.get(project.id), base, edits, true), /已有新版本/);
  const svg = path.join(folder, 'edited.svg');
  const fla = path.join(folder, 'edited.fla');
  await projects.export(saved, version.id, svg);
  await projects.export(saved, version.id, fla, undefined, 'fla');
  assert.equal(await fs.readFile(svg, 'utf8'), preview.svg);
  const timeline = strFromU8(unzipSync(await fs.readFile(fla))['DOMDocument.xml']);
  assert.deepEqual([...timeline.matchAll(/<DOMLayer name="([^"]+)"/g)].map(match => match[1]), ['body', 'arm']);
});

test('deleting the last visible shape cannot preview or save blank artwork', async t => {
  const folder = await fs.mkdtemp(path.join(os.tmpdir(), 'inkframe-blank-layer-'));
  t.after(() => fs.rm(folder, { recursive: true, force: true }));
  const projects = new Projects(folder, resources);
  const project = await projects.create('prop', '道具');
  const source = path.join(folder, 'source.svg');
  await fs.writeFile(source, artwork('<g id="hidden" opacity="0"><rect width="20" height="20"/></g><g id="visible"><rect width="10" height="10"/></g>'));
  await projects.snapshot(project, source, { label: '初稿' });
  for (const save of [false, true]) {
    await assert.rejects(projects.editArtwork(project, project.versions[0].id, [remove('visible')], save), /渲染结果为空白/);
  }
  assert.equal((await projects.get(project.id)).versions.length, 1);
});
