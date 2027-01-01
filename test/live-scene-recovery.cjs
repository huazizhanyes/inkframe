// Opt-in, paid relay E2E. Use a real scene project as a read-only source.
// node test/live-scene-recovery.cjs <settings.json> <scene folder> [layers|repair|refine|restart|resume|restore|drop|repause]
const assert = require('node:assert/strict');
const path = require('node:path');
const os = require('node:os');
const fs = require('node:fs/promises');
const { _electron } = require('playwright');
const { Projects } = require('../desktop/projects.cjs');
const { digest } = require('../desktop/drawing-review.cjs');
const { readSvg } = require('../desktop/svg.cjs');
const { sceneCoverage, coverageReference } = require('../desktop/drawing-coverage.cjs');

const root = path.join(__dirname, '..');
const [settingsPath, source, mode = 'layers'] = process.argv.slice(2);
const timeout = 20 * 60 * 1000;
const groups = svg => Array.from(readSvg(svg).root.childNodes).filter(node => node.localName === 'g')
  .map(node => digest(node.toString().replace(/>\s+</g, '><')));

async function main() {
  assert(settingsPath && source && ['layers', 'repair', 'refine', 'restart', 'resume', 'restore', 'drop', 'repause'].includes(mode));
  const settings = JSON.parse(await fs.readFile(settingsPath, 'utf8'));
  const provider = process.env.INKFRAME_TEST_PROVIDER || 'recommended';
  const profile = settings.providers?.[provider];
  assert(profile?.secret && profile.model);
  const original = JSON.parse(await fs.readFile(path.join(source, 'project.json'), 'utf8'));
  const last = original.versions[0];
  assert.equal(original.type, 'scene');
  const model = process.env.INKFRAME_TEST_MODEL || last?.model || original.drawingRetry?.model || profile.model;
  const folder = await fs.mkdtemp(path.join(os.tmpdir(), 'inkframe-scene-' + mode + '-'));
  const localState = path.join(folder, 'Local State');
  const config = path.join(folder, 'settings.json');
  const projectsFolder = path.join(folder, 'projects');
  const store = new Projects(projectsFolder, path.join(root, 'resources'));
  const fromCheckpoint = ['resume', 'restore', 'drop', 'repause'].includes(mode);
  const refining = mode === 'repair' || mode === 'refine';
  const ref = (fromCheckpoint && original.drawingRetry?.reference) || last?.reference || original.reference;
  const reference = path.join(source, 'references', ref.file);
  const referenceBytes = await fs.readFile(reference);
  let project, before;
  if (fromCheckpoint || refining) {
    if (refining) {
      assert.equal(last?.review?.status, 'needs_work');
      assert(!original.drawingRetry);
      before = await fs.readFile(path.join(source, 'versions', last.id, 'result.svg'), 'utf8');
    } else assert.equal(original.drawingRetry?.autoResume, mode === 'restore');
    await fs.cp(source, store.directory(original.id), { recursive: true });
    project = await store.get(original.id);
    if (mode === 'restore') {
      const saved = new Projects(path.dirname(source), path.join(root, 'resources'));
      const work = await saved.drawingWorkspace(original.id, original.drawingRetry.work);
      assert(work);
      await fs.cp(work, path.join(store.workspaceDirectory(project.id), path.basename(work)), { recursive: true });
    }
  } else {
    project = await store.create('scene', '走廊续画验收 ' + mode);
    await store.importReference(project, reference);
    project.drawingQuality = 'standard';
    await store.save(project);
  }
  const report = data => console.log(new Date().toISOString(), JSON.stringify(data));
  report({ mode, projectsFolder, model });
  let app, page;
  const button = name => page.getByRole('button', { name, exact: true });
  const current = () => store.get(project.id);
  const launch = async () => {
    const executablePath = process.env.INKFRAME_TEST_EXE;
    assert(!executablePath, 'Relay recovery is only available in isolated source tests.');
    app = await _electron.launch({ args: [root, '--user-data-dir=' + folder], timeout: 30000,
      env: { ...process.env, INKFRAME_TEST_DIRECT_RELAY: '1' } });
    page = await app.firstWindow();
    page.setDefaultTimeout(30000);
    page.on('console', message => { if (message.text().startsWith('[scene]')) console.log(message.text()); });
    await page.getByRole('heading', { name: project.name, exact: true }).waitFor();
    if (!(await page.evaluate(async () => (await window.workbench.tasks()).length))
      && (await page.evaluate(() => window.workbench.status())).state !== 'ready') {
      const result = await page.evaluate(id => window.workbench.verify(id), model);
      assert.equal(result.state, 'ready', result.error);
      await page.reload();
      await page.getByRole('heading', { name: project.name, exact: true }).waitFor();
    }
    await page.evaluate(id => {
      window.scene = { phases: [], frames: [] };
      window.workbench.events(e => {
        if (e.id !== id) return;
        const state = window.scene;
        if (e.kind === 'drawing-phase') {
          state.phases.push(e.waitPhase || e.phase);
          console.info('[scene] ' + (e.waitPhase || e.phase) + ' ' + (e.retries || 0));
        }
        if (e.kind === 'drawing-preview') {
          state.frames.push({ ...e.stream, partial: !!e.partial, bytes: e.preview.length });
          console.info('[scene] ' + JSON.stringify(state.frames.at(-1)));
        }
        if (e.kind === 'finished') {
          state.end = { status: e.status, retries: e.retries, message: e.message };
          console.info('[scene] ' + JSON.stringify(state.end));
        }
      });
    }, project.id);
  };
  const waitEnd = async status => {
    await page.waitForFunction(() => window.scene.end, null, { timeout });
    const end = await page.evaluate(() => window.scene.end);
    assert.equal(end.status, status, end.message);
    return end;
  };
  const waitLayers = async (stage, minimum) => {
    await page.waitForFunction(({ stage, minimum }) => window.scene.end || window.scene.frames.some(frame =>
      frame.stage === stage && frame.completed >= (minimum ?? (stage === 'draft' ? 4 : Math.ceil(frame.total * .55)))),
    { stage, minimum }, { timeout });
    const now = await page.evaluate(() => ({ ...window.scene.frames.at(-1), end: window.scene.end }));
    assert(!now.end, JSON.stringify(now.end));
    assert.equal(now.stage, stage);
    return now;
  };
  const checkVisible = async artwork => {
    const img = page.getByAltText('绘制草稿', { exact: true });
    await img.waitFor({ timeout: 15000 });
    await img.evaluate(image => image.decode());
    const svg = decodeURIComponent((await img.getAttribute('src')).split(',')[1]);
    assert.equal(digest(svg), digest(artwork.preview));
  };
  const pause = async (stage, minimum) => {
    const visible = await waitLayers(stage, minimum);
    await button('暂停生成').click();
    await waitEnd('interrupted');
    await button('继续').waitFor();
    const paused = await current();
    const artwork = await store.recoveryArtwork(paused);
    assert(artwork?.stream?.completed >= visible.completed);
    assert.equal(artwork.stream.stage, stage);
    assert.equal(paused.drawingRetry.candidate, 'turn-' + digest(artwork.svg) + '.svg');
    assert.equal(paused.drawingRetry.autoResume, false);
    assert.equal(paused.versions.length, 0);
    await checkVisible(artwork);
    await page.locator('.paused-progress').getByText('已保存前 ' + artwork.stream.completed + ' 层。', { exact: false }).waitFor();
    if (stage === 'refinement') await page.locator('.drawing-connection').getByText(
      '精修已保存 ' + artwork.stream.completed + ' / ' + artwork.stream.total + ' 层').waitFor();
    report({ paused: artwork.stream, steps: (await store.drawingHistory(project.id))[0]?.steps.length });
    await page.screenshot({ path: path.join(folder, stage + '.png') });
    return { artwork, retry: paused.drawingRetry };
  };
  const resume = async () => {
    await page.evaluate(() => { window.scene = { frames: [], phases: [] }; });
    await button('继续').click();
    await page.waitForFunction(() => window.scene.phases.length || window.scene.end, null, { timeout: 30000 });
  };
  const cutNext = async (midStream = false) => {
    // Only the test instance's own socket is closed. The upstream returns real
    // headers. No response or tool output is synthesized.
    await app.evaluate((_, midStream) => {
      const channel = process.getBuiltinModule('node:diagnostics_channel');
      const sockets = new WeakMap();
      globalThis.sceneNetwork = { cuts: 0, responses: 0 };
      channel.subscribe('undici:client:sendHeaders', ({ request, socket }) => {
        if (request.method === 'POST' && request.path.endsWith('/responses')) sockets.set(request, socket);
      });
      channel.subscribe('undici:request:headers', ({ request, response }) => {
        const socket = sockets.get(request);
        if (!socket || response.statusCode !== 200) return;
        const stats = globalThis.sceneNetwork;
        stats.responses++;
        if (midStream) globalThis.cutResponse = () => { stats.cuts++; socket.destroy(); };
        else if (!stats.cuts) { stats.cuts++; socket.destroy(); }
      });
    }, midStream);
  };
  try {
    await fs.copyFile(path.join(path.dirname(settingsPath), 'Local State'), localState).catch(error => {
      if (error.code !== 'ENOENT') throw error;
    });
    await fs.writeFile(config, JSON.stringify({ provider, providers: { [provider]: profile }, projectsFolder }));
    let savedDraft, savedRefinement;
    if (fromCheckpoint) {
      savedRefinement = { artwork: await store.recoveryArtwork(project), retry: project.drawingRetry };
      assert.equal(savedRefinement.artwork?.stream?.stage, 'refinement');
      report({ restartAt: savedRefinement.artwork.stream });
    }
    await launch();
    if (refining) {
      await button('继续精修').waitFor();
      await page.getByLabel('绘制指令', { exact: true }).fill('未发送的修改，精修后仍应保留');
      await page.screenshot({ path: path.join(folder, 'needs-work.png') });
      if (mode === 'repair') await cutNext();
      await button('继续精修').click();
    } else if (!savedRefinement) {
      await page.evaluate(args => { window.workbench.run(args).catch(e => { window.scene.end = { message: e.message }; }); },
        { id: project.id, model, effort: 'high', prompt: '', draft: { target: 'scene', file: project.reference.file } });
      if (mode === 'layers') {
        savedDraft = await pause('draft');
        await resume();
        savedRefinement = await pause('refinement');
        assert.equal(savedDraft.retry.historyId, savedRefinement.retry.historyId);
      } else {
        await waitLayers('refinement');
        // Kill only the disposable Electron main process. No pause handler
        // gets a chance to copy the latest stream into a recovery candidate.
        // The Playwright process handle may be a Windows launcher.
        const pid = await app.evaluate(() => process.pid);
        const exited = app.waitForEvent('close', { timeout: 15000 });
        process.kill(pid, 'SIGKILL');
        await exited;
        app = null;
        const pending = await current();
        savedRefinement = { artwork: await store.recoveryArtwork(pending), retry: pending.drawingRetry };
        assert(savedRefinement.artwork.stream);
        assert.equal(pending.drawingRetry.autoResume, true);
        report({ restartAt: savedRefinement.artwork.stream });
      }
      await app?.close();
      await launch();
    }
    if (mode === 'repause') {
      const start = savedRefinement.artwork;
      await checkVisible(start);
      await resume();
      const next = await pause('refinement', start.stream.completed + 1);
      assert.equal(next.retry.historyId, savedRefinement.retry.historyId);
      assert.deepEqual(groups(next.artwork.svg).slice(0, start.stream.completed), groups(start.svg).slice(0, start.stream.completed));
      await page.reload();
      await button('继续').waitFor();
      await checkVisible(next.artwork);
      await page.locator('.paused-progress').getByText('已保存前 ' + next.artwork.stream.completed + ' 层。').waitFor();
      report({ verified: mode, sameSvg: start.stream.svgHash === next.artwork.stream.svgHash });
      return;
    }
    if (mode === 'drop') {
      await checkVisible(savedRefinement.artwork);
      await cutNext(true);
      await resume();
      await page.waitForFunction(n => window.scene.end || window.scene.frames.some(f =>
        f.stage === 'refinement' && f.completed >= n), savedRefinement.artwork.stream.completed + 2, { timeout });
      const inFlight = await current();
      const artwork = await store.recoveryArtwork(inFlight);
      assert(artwork.stream?.completed > savedRefinement.artwork.stream.completed && artwork.stream.completed < artwork.stream.total);
      await app.evaluate(() => globalThis.cutResponse());
      savedRefinement = { artwork, retry: inFlight.drawingRetry };
      report({ droppedAt: artwork.stream });
    } else if (mode === 'layers' || mode === 'resume') {
      await checkVisible(savedRefinement.artwork);
      await resume();
      await page.waitForFunction(() => window.scene.end || window.scene.frames.some(f =>
        f.stage === 'refinement' && f.completed > 0.65 * f.total), null, { timeout });
      await cutNext();
    }
    const end = await waitEnd('completed');
    const final = await current();
    assert.equal(final.drawingRetry, undefined);
    assert.equal(final.versions.length, project.versions.length + 1);
    const version = final.versions[0];
    const svg = (await store.originalArtwork(final, version.id)).toString('utf8');
    const normalized = await coverageReference(referenceBytes, ref.mime, {
      executeJavaScriptInIsolatedWorld: (world, scripts) => app.evaluate(({ BrowserWindow }, { world, scripts }) =>
        BrowserWindow.getAllWindows()[0].webContents.executeJavaScriptInIsolatedWorld(world, scripts), { world, scripts }),
    });
    const { coverage } = await sceneCoverage(svg, normalized.bytes, normalized.mime);
    const history = (await store.drawingHistory(project.id)).find(h => h.id === version.historyId);
    const network = await app.evaluate(() => globalThis.sceneNetwork);
    const steps = await Promise.all(history.steps.map(async step => (await store.historyArtwork(project.id, history.id, step.hash)).svg));
    report({ status: version.review.status, notes: version.review.notes, layers: groups(svg).length, network, usage: version.usage,
      coverage, steps: steps.map(s => Buffer.byteLength(s)), repairs: version.coverageRepairs, elapsedMs: version.elapsedMs });
    assert.equal(version.model, model);
    assert.equal(version.effort, 'high');
    assert.equal(version.review.svgHash, digest(svg));
    assert.equal(version.review.diagnostics.coverage.gapCount, coverage.gapCount);
    if (coverage.gapCount) assert.equal(version.review.status, 'needs_work');
    assert((version.coverageRepairs || 0) <= 2);
    if (!['restart', 'restore', 'refine'].includes(mode)) {
      assert.equal(network.cuts, 1);
      assert(end.retries >= 1);
    }
    if (refining) {
      assert.equal(await page.getByLabel('绘制指令', { exact: true }).inputValue(), '未发送的修改，精修后仍应保留');
      assert.equal(version.parent, last.id);
      assert.equal(version.review.referenceHash, digest(referenceBytes));
      assert.deepEqual(final.versions.slice(1).map(v => v.id), original.versions.map(v => v.id));
      assert.equal(digest(await store.originalArtwork(final, project.versions[0].id)), digest(before));
      assert.equal(digest(await fs.readFile(path.join(source, 'versions', last.id, 'result.svg'))), digest(before));
      if (mode === 'repair') assert.notEqual(version.svgHash, digest(before));
      assert.equal(coverage.gapCount, 0);
    } else {
      if (savedDraft) assert.deepEqual(groups(steps[0]).slice(0, savedDraft.artwork.stream.completed), groups(savedDraft.artwork.svg));
      const { artwork, retry } = savedRefinement;
      assert.equal(version.historyId, retry.historyId);
      const count = artwork.stream.completed;
      assert.deepEqual(groups(steps[1]).slice(0, count), groups(artwork.svg).slice(0, count));
      assert.equal(groups(steps[1]).length >= artwork.stream.total, true);
    }
    await page.screenshot({ path: path.join(folder, 'saved.png') });
    report({ verified: mode });
  } finally {
    await app?.close().catch(() => {});
    await fs.rm(config, { force: true });
    await fs.rm(localState, { force: true });
  }
}

main().catch(error => { console.error(error.stack); process.exitCode = 1; });
