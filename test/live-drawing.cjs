// Opt-in real provider test: node test/live-drawing.cjs <settings.json> <reference image> [type]
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { createHash } = require('node:crypto');
const { _electron } = require('playwright');
const { Projects } = require('../desktop/projects.cjs');

const root = path.resolve(__dirname, '..');
const resources = path.join(root, 'resources');
const [sourceSettings, reference, type = 'prop'] = process.argv.slice(2);
const hash = value => createHash('sha256').update(value).digest('hex');
const testResume = process.env.INKFRAME_TEST_RESUME === '1';
const testLostReply = process.env.INKFRAME_TEST_LOST_REPLY === '1';
const testRestart = process.env.INKFRAME_TEST_RESTART === '1';
const retainedFolder = process.env.INKFRAME_TEST_RETAINED_FOLDER;

async function main() {
  assert(sourceSettings && reference, 'Supply an Inkframe settings file and a real reference image.');
  const saved = JSON.parse(await fs.readFile(sourceSettings, 'utf8'));
  const executable = process.env.INKFRAME_TEST_CLI
    ?? path.join(resources, 'codex-cli', 'bin', process.platform === 'win32' ? 'codex.exe' : 'codex');
  const provider = process.env.INKFRAME_TEST_PROVIDER ?? 'recommended';
  const profile = saved.providers?.[provider];
  assert(profile?.secret && profile.model, 'The selected Inkframe provider needs an existing connection.');
  await fs.access(executable);
  const folder = retainedFolder ?? await fs.mkdtemp(path.join(os.tmpdir(), 'inkframe-live-drawing-'));
  const settings = path.join(folder, 'settings.json');
  const projectsFolder = path.join(folder, 'projects');
  const store = new Projects(projectsFolder, resources);
  const project = retainedFolder ? (await store.list())[0] : await store.create(type, '真实绘制验收 ' + type);
  if (!retainedFolder) await store.importReference(project, path.resolve(reference));
  const localState = path.join(folder, 'Local State');
  const originalState = path.join(path.dirname(sourceSettings), 'Local State');
  await fs.copyFile(originalState, localState).catch(error => {
    if (error.code !== 'ENOENT') throw error;
  });
  await fs.writeFile(settings, JSON.stringify({ executable, provider, providers: { [provider]: profile }, projectsFolder }));
  console.log('Retained results:', projectsFolder);
  let electron;
  try {
    electron = await _electron.launch({ args: [root, '--user-data-dir=' + folder], timeout: 30000 });
    const page = await electron.firstWindow();
    page.on('console', message => {
      if (message.type() === 'info' && message.text().startsWith('[live] ')) console.log(message.text());
    });
    const button = name => page.getByRole('button', { name, exact: true });
    await page.getByRole('heading', { name: project.name, exact: true }).waitFor();
    if (retainedFolder) {
      const retry = project.drawingRetry;
      assert(retry?.candidate && retry.turn);
      assert.equal(retry.autoResume, false);
      await button('继续').waitFor();
      await assertResumedReview(page, store, project, retry);
      return;
    }
    if (testLostReply) {
      await electron.evaluate((_, modulePath) => {
        const { createRequire } = process.getBuiltinModule('module');
        const { Codex } = createRequire(modulePath)(modulePath);
        const request = Codex.prototype.request;
        globalThis.liveSubmissions = [];
        Codex.prototype.request = async function (method, params, timeout) {
          const result = await request.call(this, method, params, timeout);
          if (method !== 'turn/start') return result;
          globalThis.liveSubmissions.push({ thread: params.threadId, turn: result.turn.id });
          if (globalThis.liveSubmissions.length === 1) throw new Error('Codex 请求超时 (turn/start)');
          return result;
        };
      }, path.join(root, 'desktop', 'codex.cjs'));
    }
    const selector = button('Codex 模型与推理');
    const start = button(type === 'auto' ? '识别并绘制' : '开始绘制');
    const model = process.env.INKFRAME_TEST_MODEL || profile.model;
    if ((await page.evaluate(() => window.workbench.status())).state !== 'ready') {
      const result = await page.evaluate(id => window.workbench.verify(id), model);
      assert.equal(result.state, 'ready', result.error);
      await page.reload();
    }
    await start.waitFor({ timeout: 90000 });
    await selector.click();
    await page.getByRole('menu', { name: '选择 Codex 模型' })
      .locator('[data-model=' + JSON.stringify(model) + ']').click();
    await page.getByRole('menuitemradio', { name: '高', exact: true }).click();
    assert.equal(await selector.locator('.model-trigger-effort').innerText(), '高');
    const panel = page.locator('.first-draft');
    assert.equal(await panel.locator('select').count(), 0);
    if (process.env.INKFRAME_DRAFT_SCREENSHOT) await panel.screenshot({ path: process.env.INKFRAME_DRAFT_SCREENSHOT, animations:'disabled' });
    if (process.env.INKFRAME_TEST_PLAN_ONLY === '1') {
      for (const label of ['头像/部件', '人物', '表情', '道具', '场景', '原图精绘']) {
        await button('首稿：' + label).click();
        await button('开始绘制').waitFor();
        assert.equal(await button('首稿：' + label).getAttribute('aria-pressed'), 'true');
        if (label === '道具' && process.env.INKFRAME_PROP_SCREENSHOT) {
          await panel.screenshot({ path: process.env.INKFRAME_PROP_SCREENSHOT, animations:'disabled' });
        }
      }
      await button('首稿：自动识别').click();
      await button('识别并绘制').waitFor();
      const before = Date.now();
      const { plan } = await page.evaluate(args => window.workbench['drawing-plan'](args),
        { id: project.id, model, file: project.reference.file, prompt: '' });
      console.log({ model, ms: Date.now() - before, target: plan.target, quality: plan.quality, reason: plan.reason });
      if (process.env.INKFRAME_EXPECT_TARGET) assert.equal(plan.target, process.env.INKFRAME_EXPECT_TARGET);
      assert.ok(['fast', 'standard', 'animation'].includes(plan.quality));
      return;
    }
    await page.evaluate(id => {
      const api = window.workbench;
      window.liveChimes = [];
      const NativeContext = window.AudioContext;
      window.AudioContext = class extends NativeContext {
        constructor() {
          super();
          const states = [this.state];
          window.liveChimes.push(states);
          this.addEventListener('statechange', () => states.push(this.state));
        }
      };
      window.liveDrawingDone = null;
      window.livePreviews = [];
      window.livePhases = [];
      const now = Date.now();
      const unsubscribe = api.events(event => {
        if (event.id !== id) return;
        if (event.kind === 'drawing-preview') {
          const elapsed = Date.now() - now;
          window.livePreviews.push({ elapsed, bytes: event.preview.length });
          console.info('[live] preview ' + window.livePreviews.length + ' at ' + elapsed + 'ms');
        }
        if (event.kind === 'drawing-state' || event.kind === 'drawing-phase') {
          window.livePhases.push(event.phase);
          if (event.retries > 0 && !event.resuming && !event.nextRetryAt) window.liveReattached = true;
          console.info('[live] ' + event.phase + ' ' + (Date.now() - now) + 'ms');
        }
        if (event.kind === 'finished') {
          window.liveDrawingDone = { status: event.status, message: event.message, elapsedMs: event.elapsedMs, retries: event.retries };
          unsubscribe();
        }
      });
    }, project.id);
    const gallery = page.getByRole('region', { name: '成品展示' });
    const toggle = gallery.getByRole('button', { name: '全部作品 0', exact: true });
    assert.equal(await toggle.getAttribute('aria-expanded'), 'false');
    await toggle.click();
    await start.click();
    if (testRestart) {
      const pending = await waitForProject(store, project.id, current => current.drawingRetry?.turn);
      assert.equal(pending.drawingRetry.autoResume, true);
      assert.equal(pending.drawingRetry.uncertain, true);
      const oldTurn = pending.drawingRetry.turn;
      const oldThread = pending.drawingThread.id;
      console.log(JSON.stringify({ beforeRestart: { thread: oldThread, turn: oldTurn } }));
      const child = electron.process();
      const closed = new Promise(resolve => child.once('exit', resolve));
      if (process.platform === 'win32') execFileSync('taskkill.exe', ['/pid', String(child.pid), '/t', '/f']);
      else child.kill('SIGKILL');
      await closed;
      electron = await _electron.launch({ args: [root, '--user-data-dir=' + folder], timeout: 30000 });
      const reopened = await electron.firstWindow();
      await reopened.getByRole('heading', { name: project.name, exact: true }).waitFor();
      await reopened.getByRole('button', { name: '暂停生成', exact: true }).waitFor({ timeout: 90000 });
      const restored = await waitForProject(store, project.id, current => current.drawingRetry?.turn
        && current.drawingRetry.operationId !== pending.drawingRetry.operationId);
      assert.equal(restored.drawingThread.id, oldThread);
      assert.equal(restored.drawingRetry.thread, oldThread);
      assert.equal(restored.drawingRetry.previousTurn, oldTurn);
      await reopened.getByRole('button', { name: '暂停生成', exact: true }).click();
      await reopened.getByRole('button', { name: '继续', exact: true }).waitFor({ timeout: 120000 });
      console.log(JSON.stringify({ restartedInOriginalChat: true, thread: oldThread, previousTurn: oldTurn, turn: restored.drawingRetry.turn }));
      return;
    }
    if (testLostReply) {
      await page.waitForFunction(() => window.liveReattached, null, { timeout: 90000 });
      const history = await electron.evaluate(() => globalThis.liveSubmissions);
      const started = await store.get(project.id);
      assert.equal(history.length, 1);
      assert.equal(history[0].thread, started.drawingThread.id);
      assert.equal(history[0].thread, started.drawingRetry.thread);
      await button('暂停生成').click();
      await button('继续').waitFor({ timeout: 120000 });
      const stopped = await store.get(project.id);
      assert.equal(stopped.drawingRetry.turn, history[0].turn);
      assert.equal(stopped.drawingRetry.autoResume, false);
      console.log(JSON.stringify({ recoveredOriginalTurn: true, ...history[0] }));
      return;
    }
    await page.locator('.canvas-loading').waitFor();
    await page.getByRole('timer', { name: '绘制总耗时' }).waitFor();
    await button('对照').click();
    await page.locator('.artboard').getByAltText('参考图').waitFor();
    await page.locator('.canvas-loading').waitFor();
    const draft = page.getByAltText('绘制草稿', { exact: true });
    await draft.waitFor({ timeout: 240000 });
    await draft.evaluate(img => img.decode());
    await page.getByText('绘制中 · 草稿', { exact: true }).waitFor();
    await page.locator('.drawing-log').getByRole('timer', { name: '绘制总耗时' }).waitFor();
    await button('成品').click();
    await draft.waitFor();
    await button('对照').click();
    await draft.waitFor();
    assert.equal(await page.getByRole('button', { name: '草稿预览', exact: true }).count(), 0);
    assert.equal(await page.locator('.drawing-particles').count(), 0);
    assert.deepEqual(await page.evaluate(() => window.liveChimes), []);
    if (testResume) {
      await page.waitForFunction(() => window.livePhases.includes('reviewing'), null, { timeout: 15 * 60 * 1000 });
      await button('暂停生成').click();
      await button('继续').waitFor({ timeout: 120000 });
      const stopped = await store.get(project.id);
      const retry = stopped.drawingRetry;
      assert.equal(stopped.drawingThread.id, retry.thread);
      assert.equal(retry.autoResume, false);
      assert.equal(retry.phase, retry.review === 'verify' ? 'verifying' : 'reviewing');
      assert(retry.thread && retry.turn && retry.candidate);
      assert.equal(stopped.versions.length, 0);
      const retained = await store.recoveryArtwork(stopped);
      assert(retained?.svg);
      const save = async (current, name, file, expected) => {
        await electron.evaluate(({ dialog }, filePath) => {
          dialog.showSaveDialog = async () => ({ canceled: false, filePath });
        }, file);
        await current.getByRole('button', { name, exact: true }).click();
        await current.getByText('已保存原始 SVG', { exact: true }).waitFor();
        assert.deepEqual(await fs.readFile(file), Buffer.from(expected));
      };
      const group = (await store.drawingHistory(project.id)).find(group => group.id === retry.historyId);
      const first = group.steps[0];
      const original = await store.historyArtwork(project.id, group.id, first.hash);
      const downloadLabel = '下载 V' + group.number + ' ' + first.label + ' SVG';
      await save(page, downloadLabel, path.join(folder, 'before-restart.svg'), original.svg);
      await electron.close();
      electron = await _electron.launch({ args: [root, '--user-data-dir=' + folder], timeout: 30000 });
      const reopened = await electron.firstWindow();
      await reopened.getByAltText('绘制草稿', { exact: true }).evaluate(img => img.decode(), undefined, { timeout: 30000 });
      await save(reopened, downloadLabel, path.join(folder, 'after-restart.svg'), original.svg);
      console.log('[live] saved stopped drawing before and after restart, resuming retained review');
      const svg = await assertResumedReview(reopened, store, project, retry);
      await save(reopened, '另存 v1 原始 SVG', path.join(folder, 'final.svg'), svg);
      return;
    }
    await page.waitForFunction(() => window.liveDrawingDone, null, { timeout: 35 * 60 * 1000, polling: 500 });
    const outcome = await page.evaluate(() => ({ ...window.liveDrawingDone, previews: window.livePreviews, phases: window.livePhases }));
    console.log(JSON.stringify(outcome, null, 2));
    assert.equal(outcome.status, 'completed', outcome.message);
    await page.getByAltText('分层 SVG', { exact: true }).evaluate(img => img.decode());
    await page.getByText('绘制中 · 草稿', { exact: true }).waitFor({ state: 'detached' });
    assert.equal(await button('对照').getAttribute('aria-pressed'), 'true');
    await gallery.getByRole('button', { name: '全部作品 1', exact: true }).waitFor();
    await gallery.locator('.finished-thumb img').evaluate(img => img.decode());
    assert.equal(await gallery.getByRole('button', { name: '查看作品 ' + project.name, exact: true }).getAttribute('aria-pressed'), 'true');
    await page.waitForFunction(() => window.liveChimes.some(states => states.includes('closed')));
    const chimes = await page.evaluate(() => window.liveChimes);
    assert.equal(chimes.length, 1);
    assert(chimes[0].includes('running'));
    assert(outcome.previews.length >= 2, 'The live run did not show both an early preview and an updated draft.');
    assert(outcome.phases.includes('drafting') && outcome.phases.includes('reviewing'), 'The live run did not show drawing and review as separate phases.');
    const finished = await store.get(project.id);
    const version = finished.versions[0];
    assert(version);
    assert.equal(version.model, model);
    assert.equal(!!finished.drawingPlan, type === 'auto');
    assert.equal(version.effort, 'high');
    const view = await store.view(finished, version.id);
    assert.equal(version.review?.svgHash, hash(view.svg));
    console.log(JSON.stringify({
      model: version.model, version: version.id, thread: version.thread, threadTurn: version.turn,
      firstPreviewMs: version.firstPreviewMs, phaseMs: version.phaseMs, renderMs: version.renderMs, review: version.review,
    }, null, 2));
    assert.equal(version.review.mode, 'inline', 'The real provider did not finish visual review in the drawing turn.');
    assert(version.firstPreviewMs >= 0 && version.renderMs > 0);
  } finally {
    await electron?.evaluate(({ dialog }) => { dialog.showMessageBoxSync = () => 1; }).catch(() => {});
    await electron?.close();
    await fs.rm(settings, { force: true });
    await fs.rm(localState, { force: true });
  }
}

async function waitForProject(store, id, predicate) {
  const until = Date.now() + 90000;
  while (Date.now() < until) {
    const project = await store.get(id);
    if (predicate(project)) return project;
    await new Promise(resolve => setTimeout(resolve, 250));
  }
  assert.fail('The expected project checkpoint was not saved.');
}

async function assertResumedReview(page, store, project, retry) {
  await page.evaluate(id => {
    window.resumedPhases = [];
    window.workbench.events(event => {
      if (event.id !== id) return;
      if (event.kind === 'drawing-phase') window.resumedPhases.push(event.phase);
      if (event.kind === 'finished') window.resumedEnd = { status: event.status, message: event.message };
    });
    window.continuationCalls = Promise.all([window.workbench.continue({ id }), window.workbench.continue({ id })]);
  }, project.id);
  await page.evaluate(() => window.continuationCalls);
  await page.waitForFunction(() => window.resumedEnd, null, { timeout: 20 * 60 * 1000 });
  const result = await page.evaluate(() => ({ ...window.resumedEnd, phases: window.resumedPhases }));
  console.log(JSON.stringify(result));
  assert.equal(result.status, 'completed', result.message);
  assert.equal(result.phases[0], retry.review === 'verify' ? 'verifying' : 'reviewing');
  assert(!result.phases.some(phase => ['connecting', 'drawing', 'drafting'].includes(phase)));
  const finished = await store.get(project.id);
  const version = finished.versions[0];
  assert.equal(version.thread, retry.thread);
  assert.equal(finished.drawingThread.id, retry.thread);
  assert.equal(finished.drawingRetry, undefined);
  assert.equal(finished.versions.length, project.versions.length + 1);
  const svg = await fs.readFile(store.versionPath(finished, version), 'utf8');
  assert.equal(version.review.svgHash, hash(svg));
  if (retry.review === 'verify') {
    assert.equal(hash(svg), retry.candidate.slice(5, -4));
    assert(!result.phases.includes('reviewing'));
  }
  console.log(JSON.stringify({ model: version.model, thread: version.thread, stoppedTurn: retry.turn,
    finishedTurn: version.turn, savedBytes: Buffer.byteLength(svg), review: version.review.status }));
  return svg;
}

main().catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});
