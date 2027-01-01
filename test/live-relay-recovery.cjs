// Opt in with: node test/live-relay-recovery.cjs <settings.json>
// Sends real model requests. Close the first live drawing socket after receiving
// actual upstream headers. Never supply synthetic data or change system networking.
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { _electron } = require('playwright');
const { Projects } = require('../desktop/projects.cjs');
const { readSvg } = require('../desktop/svg.cjs');

async function main() {
  const source = process.argv[2];
  const provider = process.env.INKFRAME_TEST_PROVIDER || 'recommended';
  assert(source, 'Provide Inkframe settings with a saved relay.');
  const profile = JSON.parse(await fs.readFile(source, 'utf8')).providers?.[provider];
  assert(profile?.secret && profile?.model);
  const folder = await fs.mkdtemp(path.join(os.tmpdir(), 'inkframe-live-relay-'));
  const settings = path.join(folder, 'settings.json');
  const state = path.join(folder, 'Local State');
  const projectsFolder = path.join(folder, 'projects');
  const store = new Projects(projectsFolder, path.join(__dirname, '..', 'resources'));
  const project = await store.demo();
  const original = project.versions[0];
  const model = process.env.INKFRAME_TEST_MODEL || profile.model;
  const exhaust = process.env.INKFRAME_TEST_RETRY_LIMIT === '1';
  console.log('Isolated project:', projectsFolder);
  const exe = process.env.INKFRAME_TEST_EXE;
  assert(!exe, 'Relay recovery is only available in isolated source tests.');
  const env = { ...process.env, INKFRAME_TEST_DIRECT_RELAY: '1', CODEX_HOME: path.join(folder, 'codex-home') };
  delete env.CODEX_CLI_PATH;
  delete env.CODEX_APP_RUNTIME_CLI_PATH;
  if (process.platform === 'win32') {
    env.LOCALAPPDATA = folder;
    env.APPDATA = folder;
    for (const name of Object.keys(env)) if (name.toLowerCase() === 'path') env[name] = path.join(env.SystemRoot, 'System32');
  }
  let app;
  try {
    await fs.copyFile(path.join(path.dirname(source), 'Local State'), state).catch(error => {
      if (error.code !== 'ENOENT') throw error;
    });
    await fs.writeFile(settings, JSON.stringify({ projectsFolder, provider: 'local', providers: { [provider]: profile } }));
    app = await _electron.launch({ executablePath: exe, env,
      args: [...(exe ? [] : [path.join(__dirname, '..')]), '--user-data-dir=' + folder] });
    const page = await app.firstWindow();
    await page.getByRole('heading', { name: project.name }).waitFor();
    const initial = await page.evaluate(() => window.workbench.status());
    if (process.platform === 'win32') assert.equal(initial.state, 'missing-cli');
    const button = name => page.getByRole('button', { name, exact: true });
    await button('连接设置').click();
    await button('配置中转站').click();
    if (provider === 'custom') {
      await button('自定义中转站').click();
      await page.locator('.provider-form input[type=url]').fill(profile.baseUrl);
    }
    await page.locator('.advanced-connection summary').click();
    await page.locator('.advanced-connection input').fill(model);
    await button('保存并启用').click();
    await page.locator('.relay-account').waitFor();
    await button('关闭').click();
    const connected = await page.evaluate(() => window.workbench.status());
    assert.equal(connected.cli, null);
    assert.equal(connected.state, 'ready');
    assert.equal(connected.configuredModel, model);
    assert.equal(connected.verifiedModel, undefined);
    await app.evaluate((_, exhaust) => {
      const channel = process.getBuiltinModule('node:diagnostics_channel');
      const sockets = new WeakMap();
      globalThis.testConnections = { responses: 0, cut: 0 };
      channel.subscribe('undici:client:sendHeaders', ({ request, socket }) => {
        if (request.method !== 'POST' || !request.path.endsWith('/responses')) return;
        sockets.set(request, socket);
        // Only the first connection needs a live upstream response. Close the
        // next five connections before sending another paid request body.
        const stats = globalThis.testConnections;
        if (exhaust && stats.cut >= 1 && stats.cut < 6) {
          stats.cut++;
          socket.destroy();
        }
      });
      channel.subscribe('undici:request:headers', ({ request, response }) => {
        const socket = sockets.get(request);
        if (!socket || response.statusCode !== 200) return;
        const stats = globalThis.testConnections;
        stats.responses++;
        if (!stats.cut) {
          stats.cut++;
          socket.destroy();
        }
      });
    }, exhaust);
    await page.evaluate(args => {
      window.timeline = [];
      window.workbench.events(event => {
        if (event.id !== args.id) return;
        if (event.kind === 'drawing-phase') window.timeline.push(event.waitPhase || event.phase);
        if (event.kind === 'finished') window.outcome = { status: event.status, retries: event.retries, message: event.message };
      });
      window.workbench.run(args).catch(error => { window.outcome = { message: error.message }; });
    }, { id: project.id, version: original.id, model, effort: 'high', layer: 'mouth',
      prompt: '只改 mouth 图层中第一条 path 的 d，把嘴微微画宽一点。其余标签、属性、图层和画布均保留原样。' });
    await page.waitForFunction(() => window.outcome, null, { timeout: 10 * 60 * 1000 });
    let stopped;
    if (exhaust) {
      const failure = await page.evaluate(() => ({ ...window.outcome, timeline: window.timeline }));
      console.log('Retry limit reached', failure);
      assert.equal(failure.status, 'failed');
      assert.equal(failure.retries, 5);
      assert.equal(failure.timeline.filter(phase => phase === 'retrying').length, 5);
      stopped = await store.get(project.id);
      assert.equal(stopped.versions.length, 1);
      assert.equal(stopped.drawingRetry.reason, 'temporary');
      assert.equal(stopped.drawingRetry.autoResume, false);
      assert.equal(stopped.drawingRetry.requiresContinuation, true);
      assert.equal(stopped.drawingRetry.layer, 'mouth');
      assert.equal(stopped.drawingRetry.candidate, undefined);
      await page.evaluate(() => { window.outcome = null; window.timeline = []; });
      await button('继续').click();
      await page.waitForFunction(() => window.outcome, null, { timeout: 5 * 60 * 1000 });
    }
    const report = await page.evaluate(() => ({ ...window.outcome, timeline: window.timeline }));
    const connections = await app.evaluate(() => globalThis.testConnections);
    console.log({ ...report, connections });
    assert.equal(report.status, 'completed', report.message);
    assert.equal(connections.cut, exhaust ? 6 : 1);
    assert(connections.responses >= 2);
    if (!exhaust) assert(report.retries >= 1 && report.timeline.includes('retrying'));
    const finished = await store.get(project.id);
    assert.equal(finished.versions.length, 2);
    assert.equal(finished.drawingRetry, undefined);
    assert.equal(finished.drawingThread, undefined);
    const next = finished.versions[0];
    assert.equal(next.model, model);
    assert.equal(next.effort, 'high');
    if (exhaust) assert.equal(next.historyId, stopped.drawingRetry.historyId);
    assert.equal(next.parent, original.id);
    const before = (await store.originalArtwork(finished, original.id)).toString();
    const after = (await store.originalArtwork(finished, next.id)).toString();
    const groups = svg => Array.from(readSvg(svg).root.childNodes).filter(n => n.localName === 'g');
    const untouched = svg => groups(svg).filter(n => n.getAttribute('id') !== 'mouth')
      .map(n => n.toString().replace(/>\s+</g, '><'));
    const mouth = svg => groups(svg).find(n => n.getAttribute('id') === 'mouth').getElementsByTagName('path')[0].getAttribute('d');
    assert.deepEqual(untouched(after), untouched(before));
    assert.notEqual(mouth(after), mouth(before));
    console.log({ onlyMouthChanged: true, model: next.model, effort: next.effort,
      continuedAfterLimit: exhaust, usage: next.usage, reviewed: next.review?.status });
  } finally {
    await app?.close();
    await fs.rm(settings, { force: true });
    await fs.rm(state, { force: true });
  }
}
main().catch(error => { console.error(error.message); process.exitCode = 1; });
