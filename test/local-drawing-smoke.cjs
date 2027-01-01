const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { createServer } = require('node:http');
const { _electron } = require('playwright');
const { Projects } = require('../desktop/projects.cjs');
const { streamProgress } = require('../desktop/drawing-stream.cjs');
const { digest } = require('../desktop/drawing-review.cjs');

// Use the existing sandboxed Codex double. Never load a real user's credentials or projects.
async function main() {
  const home = await fs.mkdtemp(path.join(os.tmpdir(), 'inkframe-local-drawing-'));
  const resources = path.resolve(__dirname, '../resources');
  const projectsFolder = path.join(home, 'projects');
  const settings = path.join(home, 'settings.json');
  const store = new Projects(projectsFolder, resources);
  const model = 'gpt-6.2-sol';
  const requests = [];
  const relay = createServer((req, res) => {
    requests.push(req.method + ' ' + req.url);
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify(req.url.endsWith('/models') ? { data: [{ id: model }] } : { data: { remaining: 5, unit: 'USD' } }));
  });
  await new Promise(resolve => relay.listen(0, '127.0.0.1', resolve));
  const baseUrl = 'http://127.0.0.1:' + relay.address().port + '/v1';
  const connectionId = 'custom:' + baseUrl;
  const providers = { custom: { kind: 'custom', baseUrl, secret: 'unused', model } };
  let app;
  try {
    await fs.writeFile(settings, JSON.stringify({ projectsFolder, provider: 'local', providers }));
    const p = await store.create('prop', '旧任务切换绘制引擎');
    await store.importReference(p, path.join(resources, 'demo', 'orange-reference.png'));
    const project = await store.get(p.id);
    const work = 'turn-old';
    const dir = path.join(store.workspaceDirectory(p.id), work);
    await fs.mkdir(dir, { recursive: true });
    const svg = await fs.readFile(path.join(resources, 'demo', 'orange.svg'), 'utf8');
    const stream = streamProgress(svg, 'draft', 1);
    await fs.writeFile(path.join(dir, 'stream.json'), JSON.stringify({ svg, stream, operationId: 'old' }));
    await store.saveDrawingRetry(project, {
      id: p.id, work, engine: 'direct', provider: connectionId, operationId: 'old',
      model, effort: 'high', prompt: '', reason: 'interrupted', reference: project.reference,
      requiresContinuation: true, autoResume: false, replacementsOnly: true,
    });
    app = await _electron.launch({ args: [path.join(__dirname, 'layer-editor-smoke.cjs'), '--user-data-dir=' + home],
      env: { ...process.env, INKFRAME_TEST_DIRECT_RELAY: '0' } });
    const page = await app.firstWindow();
    page.setDefaultTimeout(12000);
    const button = name => page.getByRole('button', { name, exact: true });
    await page.getByRole('heading', { name: project.name, exact: true }).waitFor();
    const config = JSON.parse(await fs.readFile(settings, 'utf8'));
    assert.equal(config.provider, 'local');
    assert.deepEqual(config.providers, providers);
    const status = await page.evaluate(() => window.workbench.status());
    assert.equal(status.provider.kind, 'local');
    assert.equal(status.provider.relayEnabled, true);
    assert.deepEqual(status.provider.profiles.custom, { model, baseUrl, hasKey: true });
    await assert.rejects(page.evaluate(id => window.workbench.continue({ id }), p.id), /原来的绘制连接/);
    assert.equal((await store.get(p.id)).drawingRetry.engine, 'direct');
    await assert.rejects(page.evaluate(() => window.workbench['image-select']({ id: 'drawing' })), /生图渠道/);
    await page.evaluate(id => window.workbench.verify(id), model);
    await page.reload();
    await button('连接设置').click();
    const dialog = page.getByRole('dialog');
    await dialog.getByText('Codex 已连接', { exact: true }).waitFor();
    await button('更换配置').waitFor();
    await button('图片生成').click();
    await dialog.getByText('独立生图渠道', { exact: true }).waitFor();
    await dialog.getByRole('heading', { name: '使用绘制中转站' }).waitFor();
    await button('关闭').click();
    const connected = await page.evaluate(args => window.workbench.provider(args),
      { kind: 'relay', baseUrl, model, key: 'test-only-key' });
    assert.equal(connected.provider.id, connectionId);
    assert.equal(connected.cli.file, 'mock-codex');
    assert.equal(connected.state, 'ready', connected.error);
    await page.reload();
    await page.getByRole('heading', { name: project.name, exact: true }).waitFor();
    await app.evaluate(() => { globalThis.inkframeDrawingMock.parallel = true; });
    await page.evaluate(id => {
      window.workbench.events(event => {
        if (event.kind === 'finished' && event.id === id) window.terminal = { status: event.status, message: event.message };
      });
    }, p.id);
    await button('继续').click();
    let resumed;
    for (let n = 0; n < 120; n++) {
      resumed = (await store.get(p.id)).drawingRetry;
      if (resumed?.provider === connectionId && resumed.turn) break;
      await new Promise(resolve => setTimeout(resolve, 50));
    }
    assert.equal(resumed.provider, connectionId);
    assert.ok(resumed.thread);
    assert.ok(resumed.turn);
    assert.equal(resumed.engine, undefined);
    assert.equal(resumed.stream, undefined);
    assert.equal(resumed.model, model);
    const stage = await store.drawingWorkspace(p.id, resumed.work);
    assert.equal(await fs.readFile(path.join(stage, 'candidate.svg'), 'utf8'), svg);
    const render = args => app.evaluate((_, value) => globalThis.inkframeDrawingMock.render(value), args);
    const early = await render({ previewOnly: true, svg });
    assert.ok(early.contentItems[0].text.includes(digest(svg)));
    const views = [{ kind: 'full' }, ...Array.from({ length: 5 }, () => ({ kind: 'layers', layers: ['paper'] }))];
    const final = await render({ baseHash: digest(svg), views, replacements: [
      '<g id="paper" aria-label="new-paper"><rect width="510" height="510" fill="#fff"/></g>',
    ] });
    assert.ok(final.success);
    // Five identical isolated layers share a single image in the model context.
    const images = final.contentItems.filter(item => item.type === 'inputImage');
    assert.equal(images.length, 2);
    assert.equal(new Set(images.map(item => item.imageUrl)).size, 2);
    const repeated = await render({ views });
    assert.equal(repeated.success, true);
    assert.equal(repeated.contentItems.length, 1);
    assert.match(repeated.contentItems[0].text, /本轮同稿已返回/);
    const resent = await render({ views, resend: true });
    assert.deepEqual(resent.contentItems.slice(1), images);
    assert.equal((await render({ svg, resend: true })).success, false);
    const result = await fs.readFile(path.join(stage, 'result.svg'), 'utf8');
    assert.match(result, /new-paper/);
    assert.ok(final.contentItems[0].text.includes(digest(result)));
    assert.match(final.contentItems[0].text, /已写入并读回 result\.svg，内容一致，编码为 UTF-8（无 BOM）/);
    const refused = await render({ previewOnly: true, svg });
    assert.equal(refused.success, false);
    assert.match(JSON.parse(refused.contentItems[0].text.split('\n')[0]).error.message, /已有成稿/);
    assert.equal(await fs.readFile(path.join(stage, 'result.svg'), 'utf8'), result);
    await app.evaluate((_, svgHash) => globalThis.inkframeDrawingMock.finish('completed', false, null, false,
      { status: 'pass', notes: '完成复核', svgHash }), digest(result));
    await page.waitForFunction(() => window.terminal);
    const end = await page.evaluate(() => window.terminal);
    assert.equal(end.status, 'completed', end.message);
    const saved = await store.get(p.id);
    assert.equal(saved.versions.length, 1);
    assert.equal(saved.versions[0].provider, connectionId);
    assert.equal(saved.versions[0].thread, resumed.thread);
    assert.equal(saved.versions[0].svgHash, digest(result));
    assert.equal(saved.drawingRetry, undefined);

    const modes = ['character', 'head', 'expression', 'prop', 'scene', 'faithful'];
    for (const provider of [connectionId, 'local']) {
      if (provider === 'local') await page.evaluate(() => window.workbench.provider({ kind: 'local' }));
      for (const type of modes) {
        const id = await page.evaluate(async ({ type, file, model, provider }) => {
          const api = window.workbench;
          const { id } = await api.create({ type, name: '绘制模式 ' + type });
          await api.reference({ id, file });
          const project = (await api.projects()).find(item => item.id === id);
          await api.run({ id, prompt: '', model, effort: 'high', draft: { file: project.reference.file, target: type, connectionId: provider } });
          return id;
        }, { type, model, provider, file: path.join(resources, 'demo', 'orange-reference.png') });
        let retry;
        for (let n = 0; n < 120; n++) {
          retry = (await store.get(id)).drawingRetry;
          if (retry?.turn) break;
          await new Promise(resolve => setTimeout(resolve, 50));
        }
        assert.equal(retry?.provider, provider);
        assert.ok(retry.thread && !retry.engine);
        assert.ok(retry.turn, type);
        const prompt = await app.evaluate((_, turn) => globalThis.inkframeDrawingMock.turns[turn].items[0].content[0].text, retry.turn);
        assert.ok(prompt.includes('绘制类型固定为 ' + type));
        if ((await store.get(id)).drawingQuality === 'fast') {
          assert.match(prompt, /第一份全图草稿/);
          assert.match(prompt, /分区精修/);
        } else {
          assert.match(prompt, /第1阶段，只提交一份完整全图草稿/);
          assert.match(prompt, /后续精修由软件自动发起/);
        }
        assert.match(prompt, /文件写入和编码由 Inkframe 负责/);
        assert.doesNotMatch(prompt, /跳过 previewOnly/);
        await page.evaluate(id => new Promise((resolve, reject) => {
          const off = window.workbench.events(event => {
            if (event.id === id && event.kind === 'finished') { off(); resolve(); }
          });
          window.workbench.stop({ id }).catch(reject);
        }), id);
      }
    }
    assert.ok(requests.length && requests.every(request => request.startsWith('GET ')));
    console.log('Verified Codex via a relay and local login in six drawing modes, same-provider recovery of a direct draft and batched rendering.');
  } finally {
    await app?.evaluate(({ dialog }) => { dialog.showMessageBoxSync = () => 1; }).catch(() => {});
    await app?.close();
    relay.close();
    relay.closeAllConnections();
    await fs.rm(home, { recursive: true, force: true, maxRetries: 5 });
  }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
