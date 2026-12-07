// Opt-in real provider test: node test/live-drawing.cjs <settings.json> <reference image> [type]
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { _electron } = require('playwright');
const { Projects } = require('../desktop/projects.cjs');

const root = path.resolve(__dirname, '..');
const resources = path.join(root, 'resources');
const [sourceSettings, reference, type = 'prop'] = process.argv.slice(2);
const hash = value => createHash('sha256').update(value).digest('hex');

async function main() {
  assert(sourceSettings && reference, 'Supply an Inkframe settings file and a real reference image.');
  const saved = JSON.parse(await fs.readFile(sourceSettings, 'utf8'));
  const executable = process.env.INKFRAME_TEST_CLI
    ?? path.join(resources, 'codex-cli', 'bin', process.platform === 'win32' ? 'codex.exe' : 'codex');
  const provider = process.env.INKFRAME_TEST_PROVIDER ?? 'recommended';
  const profile = saved.providers?.[provider];
  assert(profile?.secret && profile.model, 'The selected Inkframe provider needs an existing connection.');
  await fs.access(executable);
  const folder = await fs.mkdtemp(path.join(os.tmpdir(), 'inkframe-live-drawing-'));
  const settings = path.join(folder, 'settings.json');
  const projectsFolder = path.join(folder, 'projects');
  const store = new Projects(projectsFolder, resources);
  const project = await store.create(type, '真实绘制验收 ' + type);
  await store.importReference(project, path.resolve(reference));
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
    const selector = button('Codex 模型与推理');
    await selector.click();
    await page.getByRole('menu', { name: '选择 Codex 模型' })
      .locator('[data-model=' + JSON.stringify(profile.model) + ']').click();
    await page.getByRole('menuitemradio', { name: '高', exact: true }).click();
    assert.equal(await selector.locator('.model-trigger-effort').innerText(), '高');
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
    await button('开始绘制').click();
    await page.locator('.canvas-loading').waitFor();
    await page.getByRole('timer', { name: '绘制总耗时' }).waitFor();
    await button('对照').click();
    await page.locator('.artboard').getByAltText('参考图').waitFor();
    await page.locator('.canvas-loading').waitFor();
    const draft = page.getByAltText('绘制草稿', { exact: true });
    await draft.waitFor({ timeout: 240000 });
    await draft.evaluate(img => img.decode());
    await page.getByText('绘制中 · 草稿', { exact: true }).waitFor();
    const connecting = page.locator('.drawing-log li').filter({ hasText: '连接绘制会话' });
    assert.match(await connecting.locator('.drawing-step-time').innerText(), /^(不到 1 秒|[0-9]+:[0-9]{2})$/);
    await button('成品').click();
    await draft.waitFor();
    await button('对照').click();
    await draft.waitFor();
    assert.equal(await page.getByRole('button', { name: '草稿预览', exact: true }).count(), 0);
    assert.equal(await page.locator('.drawing-particles').count(), 0);
    assert.deepEqual(await page.evaluate(() => window.liveChimes), []);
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

main().catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});
