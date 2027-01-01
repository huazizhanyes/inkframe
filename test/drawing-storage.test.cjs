const test = require('node:test');
const assert = require('node:assert/strict');
const { createHash, randomUUID } = require('node:crypto');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { DrawingQueue } = require('../desktop/drawing-queue.cjs');
const { Projects, writeJson } = require('../desktop/projects.cjs');
const { checkImageSize } = require('../desktop/image-size.cjs');

const resources = path.join(__dirname, '..', 'resources');
const hash = data => createHash('sha256').update(data).digest('hex');
async function temporary(t) {
  const folder = await fs.mkdtemp(path.join(os.tmpdir(), 'inkframe-storage-'));
  t.after(() => fs.rm(folder, { recursive: true, force: true, maxRetries: 4 }));
  return folder;
}

test('a transient lock retries only the project metadata rename, preserving the original on failure', async t => {
  const folder = await temporary(t);
  const file = path.join(folder, 'project.json');
  await writeJson(file, { step: 1 });
  const rename = fs.rename;
  let attempts = 0;
  const stub = t.mock.method(fs, 'rename', async (src, target) => {
    assert.equal(JSON.parse(await fs.readFile(target, 'utf8')).step, 1);
    if (++attempts <= 2) throw Object.assign(new Error('locked'), { code: 'EPERM' });
    return rename(src, target);
  });
  await writeJson(file, { step: 2 });
  assert.equal(attempts, 3);
  stub.mock.mockImplementation(async () => { throw Object.assign(new Error('disk full'), { code: 'ENOSPC' }); });
  await assert.rejects(writeJson(file, { step: 3 }), /disk full/);
  assert.equal(JSON.parse(await fs.readFile(file, 'utf8')).step, 2);
  assert.deepEqual(await fs.readdir(folder), ['project.json']);
});

test('pending submissions survive reopening, retain only drawing inputs and respect project location', async t => {
  const file = path.join(await temporary(t), 'queue.sqlite');
  const tasks = [1, 2, 3].map(order => {
    const id = randomUUID();
    return { id, runId: randomUUID(), order, continuing: false,
      args: { id, prompt: `prompt ${order}`, model: 'model', draft: { target: 'scene' }, secret: 'never store' } };
  });
  const queue = new DrawingQueue(file);
  for (const task of tasks) queue.add('library', task, 'local');
  queue.reorder('library', tasks.toReversed(), [1, 2, 3]);
  queue.remove('library', tasks[1]);
  queue.remove('library', { ...tasks[0], runId: randomUUID() });
  queue.db.close();
  const next = new DrawingQueue(file);
  try {
    assert.deepEqual(next.list('other'), []);
    const rows = next.list('library');
    assert.deepEqual(rows.map(row => row.args.prompt), ['prompt 3', 'prompt 1']);
    assert.equal(rows[0].args.draft.target, 'scene');
    assert.equal(rows[0].args.secret, undefined);
  } finally { next.db.close(); }
});

test('PNG, JPEG and WebP pixel limits are enforced before decoding', async () => {
  const png = Buffer.from('89504e470d0a1a0a0000000d494844520000200000001000', 'hex');
  checkImageSize(png);
  png.writeUInt32BE(4097, 20);
  const projects = new Projects('', resources, () => assert.fail('decoded oversized input'));
  await assert.rejects(projects.importReferenceData({}, png, 'input.png'), /尺寸过大/);
  const jpeg = Buffer.from('ffd8ffe000040000ffc20008082000200003', 'hex');
  assert.throws(() => checkImageSize(jpeg), /尺寸过大/);
  jpeg.writeUInt16BE(512, 15);
  checkImageSize(jpeg);
  for (const format of ['VP8 ', 'VP8X', 'VP8L']) {
    const webp = Buffer.alloc(30);
    webp.write('RIFF'); webp.write('WEBP' + format, 8);
    if (format === 'VP8 ') {
      webp.writeUIntLE(0x2a019d, 23, 3);
      webp.writeUInt16LE(8192, 26); webp.writeUInt16LE(8192, 28);
    } else if (format === 'VP8X') {
      webp.writeUIntLE(20000, 24, 3);
    } else {
      webp[20] = 0x2f; webp.writeUInt32LE(8191 | (8191 << 14), 21);
    }
    assert.throws(() => checkImageSize(webp), /尺寸过大/);
  }
  assert.throws(() => checkImageSize(jpeg.subarray(0, 9)), /解码/);
});

test('trash is emptied from a stable snapshot without deleting active work', async t => {
  const folder = await temporary(t);
  const projects = new Projects(folder, resources);
  const first = await projects.create('prop', '回收一');
  const second = await projects.create('prop', '回收二');
  await projects.moveToTrash(first.id);
  await projects.moveToTrash(second.id);
  await fs.mkdir(projects.directory(second.id), { recursive: true });
  await fs.writeFile(path.join(projects.directory(second.id), 'project.json'), JSON.stringify({ id: second.id, versions: [] }));
  await fs.mkdir(projects.workspaceDirectory(second.id), { recursive: true });
  const snapshot = await projects.listTrash();
  const later = await projects.create('prop', '确认后新增');
  await projects.moveToTrash(later.id);
  const result = await projects.clearTrash(snapshot);
  assert.equal(result.deleted.length, 2);
  assert.deepEqual(result.forgetIds, [first.id]);
  assert.deepEqual((await projects.listTrash()).map(item => item.id), [later.id]);
  assert.equal((await fs.lstat(projects.workspaceDirectory(second.id))).isDirectory(), true);
  const [old] = result.remaining;
  const corrupt = await projects.create('prop', '损坏记录');
  await projects.moveToTrash(corrupt.id);
  const more = await projects.listTrash();
  const bad = more.find(item => item.id === corrupt.id);
  await fs.writeFile(path.join(await projects.trashEntry(bad.key, bad.id), 'project.json'), '{');
  assert.equal((await projects.listTrash()).find(entry => entry.id === corrupt.id).canRestore, false);
  const partial = await projects.clearTrash([{ id: old.id, key: '../' + old.key }, bad]);
  assert.deepEqual(partial.remaining.map(item => item.id), [old.id]);
  assert.deepEqual(partial.deleted, [{ id: bad.id, key: bad.key }]);
  assert.equal(partial.failed.length, 1);
  assert.equal((await projects.clearTrash()).deleted.length, 1);
  assert.deepEqual(await projects.clearTrash(), { deleted: [], failed: [], forgetIds: [], remaining: [] });
});

test('trash covers are read-only and selected operations survive stale or duplicate entries', async t => {
  const store = new Projects(await temporary(t), resources);
  const demo = await store.demo();
  const reference = await store.create('head', '仅参考图');
  await store.importReference(reference, path.join(resources, 'demo', 'orange-reference.png'));
  const spare = await store.create('prop', '未选中');
  for (const item of [demo, reference, spare]) await store.moveToTrash(item.id);
  const items = await store.listTrash();
  const entry = project => items.find(item => item.id === project.id);
  const cover = (project, make) => store.trashThumbnail(entry(project).key, project.id, make);
  const folder = await store.trashEntry(entry(demo).key, demo.id);
  const files = await fs.readdir(folder, { recursive: true });
  assert.match(await cover(demo), /^data:image\/png;base64,iVBOR/);
  assert.deepEqual(await fs.readdir(folder, { recursive: true }), files);
  assert.equal(await cover(spare), null);
  assert.equal(await cover(reference, async file => (await fs.stat(file)).isFile()), true);
  await assert.rejects(store.trashThumbnail(entry(demo).key, reference.id), /无效/);
  await assert.rejects(store.selectedTrash([]), /请选择|请先选择/);
  await assert.rejects(store.selectedTrash([entry(demo).key, 'missing']), /已变化/);
  const selection = await store.selectedTrash([entry(demo).key, entry(reference).key, entry(reference).key]);
  assert.equal(selection.length, 2);
  await fs.mkdir(store.directory(reference.id));
  const { restored, failed, remaining } = await store.restoreSelected(selection);
  assert.deepEqual(restored.map(item => item.id), [demo.id]);
  assert.deepEqual(failed.map(item => item.id), [reference.id]);
  assert.equal(remaining.length, 2);
  await assert.rejects(cover(demo), { code: 'ENOENT' });
  await assert.rejects(fs.stat(folder), { code: 'ENOENT' });
  const partial = await store.clearTrash(await store.selectedTrash([entry(reference).key]));
  assert.deepEqual(partial.remaining.map(item => item.id), [spare.id]);
  assert.deepEqual(partial.forgetIds, []);
  assert.equal((await store.get(demo.id)).versions[0].id, demo.versions[0].id);
});

test('thumbnail reads coalesce, persist and rebuild on corruption or changed SVG', async t => {
  const folder = await temporary(t);
  const projects = new Projects(folder, resources);
  const project = await projects.demo();
  const version = project.versions[0];
  const source = projects.versionPath(project, version);
  const cache = path.join(path.dirname(source), 'thumbnail-128-v1.json');
  let reads = 0;
  const read = async function (...args) { reads++; return Projects.prototype.readArtwork.apply(this, args); };
  projects.readArtwork = read;
  const [first, second] = await Promise.all([projects.thumbnail(project, version.id), projects.thumbnail(project, version.id)]);
  assert.match(first, /^data:image\/png;base64,iVBOR/);
  assert.equal(first, second);
  const next = new Projects(folder, resources);
  next.readArtwork = read;
  assert.equal(await next.thumbnail(project, version.id), first);
  assert.equal(reads, 1);
  await fs.writeFile(cache, 'broken');
  assert.equal(await next.thumbnail(project, version.id), first);
  await fs.appendFile(source, '\n');
  assert.equal(await next.thumbnail(project, version.id), first);
  assert.equal(reads, 3);
});

test('cleanup preflights completed versions and preserves unrelated drafts, recovery and originals', async t => {
  const projects = new Projects(await temporary(t), resources);
  const project = await projects.demo();
  const id = project.id;
  const ref = projects.referencePath(project, project.reference);
  const original = await fs.readFile(ref);
  const svg = await fs.readFile(projects.versionPath(project, project.versions[0]), 'utf8');
  const draft = svg + '\n';
  async function addGroup(finish) {
    const group = await projects.openHistory(project, randomUUID(), null, 'test', 'model');
    const saved = await projects.saveHistoryStep(id, group, draft, hash(draft));
    if (finish) {
      await projects.saveHistoryStep(id, saved, svg, hash(svg));
      await projects.saveArtwork(project, svg, { historyId: group.id, number: group.number });
    }
    return group.id;
  }
  const first = await addGroup(true);
  const other = await addGroup(true);
  const incomplete = await addGroup(false);
  project.drawingRetry = { historyId: other };
  const info = await projects.historyStorage(project);
  assert.deepEqual(info.groups.map(g => g.id), [first]);
  assert.equal(info.total, 3 * Buffer.byteLength(draft) + 2 * Buffer.byteLength(svg));
  await assert.rejects(projects.historyStorage(project, new Set([first, other])), /变化/);
  const final = projects.versionPath(project, project.versions[1]);
  await fs.appendFile(final, '\n');
  await assert.rejects(projects.historyStorage(project, new Set([first])), /成品内容/);
  assert.equal((await projects.historyArtwork(id, first, hash(draft))).svg, draft);
  await fs.writeFile(final, svg);
  const result = await projects.historyStorage(project, new Set([first]));
  assert.equal(result.freed, info.groups[0].bytes);
  assert.equal((await projects.historyStorage(project)).groups.length, 0);
  for (const group of [incomplete, other]) assert.equal((await projects.historyArtwork(id, group, hash(draft))).svg, draft);
  assert.deepEqual(await fs.readFile(ref), original);
  assert.equal((await projects.view(project, project.versions[1].id)).svg, svg);
});
