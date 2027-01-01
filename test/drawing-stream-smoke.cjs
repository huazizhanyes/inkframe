// Run after npm run build. Only the loopback server receives tool requests.
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { _electron } = require('playwright');
const { Projects } = require('../desktop/projects.cjs');
const { digest } = require('../desktop/drawing-review.cjs');
const { readSvg, validateExportReferences } = require('../desktop/svg.cjs');
const { replaceGroups } = require('../desktop/drawing-render.cjs');

const root = path.resolve(__dirname, '..');
const shape = (id, x, color) => '<g id="' + id + '"><rect x="' + x + '" y="20" width="28" height="32" fill="' + color + '"/></g>';
const begin = '<svg xmlns="http://www.w3.org/2000/svg" width="100" height="100" viewBox="0 0 100 100">'
  + '<defs><linearGradient id="grad-t"><stop stop-color="pink"/><stop offset="1" stop-color="red"/></linearGradient></defs>';
const body = shape('torso', 20, 'url(#grad-t)');
const head = shape('head', 42, 'blue');
const tail = shape('hair', 54, 'gold');
const expected = begin + body + head + tail + '</svg>';
const changes = [shape('head', 42, 'green'), shape('hair', 54, 'purple')];
const action = args => ({ type: 'function_call', name: 'inkframe_render', arguments: JSON.stringify(args) });
const verdict = svg => ({ type: 'message', role: 'assistant', content: [{ type: 'output_text',
  text: JSON.stringify({ status: 'needs_work', notes: '离线检查', svgHash: digest(svg) }) }] });

async function main() {
  const home = await fs.mkdtemp(path.join(os.tmpdir(), 'inkframe-render-check-'));
  const repo = new Projects(path.join(home, 'projects'), path.join(root, 'resources'));
  const data = await fs.readFile(path.join(root, 'resources', 'demo', 'orange-reference.png'));
  const project = await repo.create('character', '离线续画', { data, name: 'ref.png' });
  await repo.save({ ...project, drawingQuality: 'animation' });
  await fs.writeFile(path.join(home, 'settings.json'), JSON.stringify({ projectsFolder: repo.folder }));
  let app, page, problem, round = 0;
  const first = digest(expected);
  const revised = replaceGroups(expected, { baseHash: first, replacements: changes });
  const final = replaceGroups(revised, { baseHash: digest(revised), replacements: [head] });
  const server = http.createServer(async (req, res) => {
    try {
      function send(value) {
        res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(value));
      }
      if (req.url === '/v1/models') return send({ data: [{ id: 'gpt-6.2-sol' }, { id: 'mock-drawing' }] });
      if (req.url === '/v1/usage') return send({ data: { remaining: 10, unit: 'USD' } });
      assert.equal(req.url, '/v1/responses');
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      const request = JSON.parse(Buffer.concat(chunks));
      const n = ++round;
      assert.equal(request.model, 'mock-drawing');
      assert.equal(request.reasoning.effort, 'high');
      const instructions = request.input[0].content.filter(i => i.type === 'input_text').map(i => i.text).join('\n');
      const tool = request.tools[0].parameters.properties;
      const feedback = request.input.at(-1).output?.[0]?.text;
      const output = item => send({ output: [item.type === 'function_call' ? { ...item, call_id: 'call-' + n } : item] });
      if (n === 1) {
        assert.match(instructions, /首轮直接按成稿精度/);
        assert.doesNotMatch(instructions, /暂缓小笔触/);
        assert.equal(tool.remaining, undefined);
        // No streaming deltas. Do not skip over the invalid middle layer.
        return output(action({ svg: begin + body + shape('bad', 30, 'url(#absent)') + tail + '</svg>' }));
      }
      if (n === 2) {
        assert.match(feedback, /缺少 SVG 引用/);
        assert.match(feedback, /已收到 1 层/);
        assert.match(feedback, /remaining/);
        assert.equal(tool.remaining.type, 'string');
        // A second attempt to replace the complete drawing must not overwrite the first layer.
        return output(action({ svg: begin + shape('torso', 20, 'white') + '</svg>' }));
      }
      if (n === 3) {
        assert.match(feedback, /整稿覆盖/);
        return output(action({ remaining: head + tail }));
      }
      if (n === 4) {
        assert.ok(feedback.includes(first), feedback);
        assert.ok(request.input.at(-1).output.some(i => i.type === 'input_image'));
        const item = { ...action({ baseHash: first, replacements: changes }), id: 'p', call_id: 'call-4' };
        const boundary = item.arguments.indexOf('","<g') + 2;
        assert.ok(boundary > 1);
        res.writeHead(200, { 'Content-Type': 'text/event-stream' });
        const emit = value => res.write('data: ' + JSON.stringify(value) + '\n\n');
        const delta = part => emit({ type: 'response.function_call_arguments.delta', item_id: item.id, delta: part });
        delta(item.arguments.slice(0, boundary));
        await page.waitForFunction(() => window.framesSeen.some(e => e.count === 1), null, { polling: 50, timeout: 8000 });
        const pending = await repo.get(project.id);
        const folder = await repo.drawingWorkspace(project.id, pending.drawingRetry.work);
        assert.equal(await fs.readFile(path.join(folder, 'result.svg'), 'utf8'), expected);
        assert.ok(!(await fs.readdir(folder)).includes('stream.json'));
        delta(item.arguments.slice(boundary));
        emit({ type: 'response.output_item.done', output_index: 0, item });
        emit({ type: 'response.completed', response: { status: 'completed', output: [item] } });
        res.end();
        return;
      }
      if (n === 5) {
        assert.ok(feedback.includes(digest(revised)), feedback);
        return output(verdict(revised));
      }
      if (n === 6) {
        assert.match(instructions, /本次只提供可修改图层/);
        assert.ok(instructions.includes(digest(revised)));
        assert.ok(instructions.includes(changes[0]));
        assert.doesNotMatch(instructions, /<g id="(?:torso|hair)"|首轮直接按成稿精度/);
        return output(action({ baseHash: digest(revised), replacements: [head] }));
      }
      assert.equal(n, 7);
      assert.ok(feedback.includes(digest(final)), feedback);
      return output(verdict(final));
    } catch (error) {
      problem ??= error;
      if (!res.headersSent) res.writeHead(400);
      res.end();
    }
  });
  try {
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    app = await _electron.launch({ args: [root, '--user-data-dir=' + home, '--disable-background-timer-throttling'],
      env: { ...process.env, INKFRAME_TEST_DIRECT_RELAY: '1', CODEX_HOME: path.join(home, 'runtime-test') } });
    page = await app.firstWindow();
    page.setDefaultTimeout(15000);
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].hide());
    page.on('pageerror', error => { problem ??= error; });
    await page.getByRole('heading', { name: project.name, exact: true }).waitFor();
    await page.evaluate(baseUrl => window.workbench.provider({ kind: 'relay', baseUrl, key: 'local-test', model: 'mock-drawing' }),
      'http://127.0.0.1:' + server.address().port);
    await page.reload();
    await page.locator('.model-trigger-label').filter({ hasText: 'mock-drawing' }).waitFor();
    await page.evaluate(id => {
      window.framesSeen = [];
      window.finished = [];
      window.workbench.events(e => {
        if (e.id !== id) return;
        if (e.kind === 'finished') window.finished.push(e.status);
        if (e.kind === 'drawing-patch' || e.kind === 'drawing-preview') window.framesSeen.push({
          count: e.count, part: e.stream?.completed, replay: !!e.replay || /<set\s/.test(e.preview || e.frame || ''),
        });
      });
    }, project.id);
    const wait = async n => {
      await page.waitForFunction(n => window.finished.length >= n, n, { polling: 100, timeout: 30000 });
      if (problem) throw problem;
      const result = await repo.get(project.id);
      assert.equal(await page.evaluate(() => window.finished.at(-1)), 'completed', result.drawingRetry?.message);
      assert.equal(result.versions.length, n);
      return result;
    };
    await page.getByRole('button', { name: '开始绘制', exact: true }).evaluate(button => button.click());
    const firstResult = await wait(1);
    const v1 = firstResult.versions[0];
    assert.equal(v1.svgHash, digest(revised));
    assert.equal(v1.model, 'mock-drawing');
    assert.equal(v1.relayStats.streamDeltas, 2);
    assert.equal(v1.relayStats.patchPreviews, 1);
    assert.equal(v1.relayStats.streamSaved, 0);
    assert.equal(v1.relayStats.streamRejected, 0);
    assert.equal(v1.relayStats.recoveredLayers, 1);
    await page.getByRole('button', { name: '绘制记录', exact: true }).evaluate(button => button.click());
    await page.locator('.timeline-model').filter({ hasText: '提交异常后保留 1 层' })
      .filter({ hasText: '临时修订预览 1 次' }).waitFor({ state: 'attached' });
    const frames = await page.evaluate(() => window.framesSeen);
    assert.ok(frames.some(e => e.part === 1));
    assert.ok(frames.some(e => e.count === 1));
    assert.ok(!frames.some(e => e.replay));
    await page.evaluate(args => window.workbench.run(args), {
      id: project.id, version: v1.id, layer: 'head', prompt: '改头部颜色', model: v1.model, effort: 'high',
    });
    const result = await wait(2);
    const v2 = result.versions[0];
    assert.equal(v2.parent, v1.id);
    assert.equal(await fs.readFile(repo.versionPath(result, v1), 'utf8'), revised);
    assert.equal(await fs.readFile(repo.versionPath(result, v2), 'utf8'), final);
    validateExportReferences(readSvg(final).root);
    assert.equal(round, 7);
    console.log('Verified buffered invalid SVG, continuation, atomic patch preview, custom default model and a single-layer edit.');
  } finally {
    await app?.close();
    server.closeAllConnections();
    server.close();
    await fs.rm(home, { recursive: true, force: true, maxRetries: 3 });
  }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
