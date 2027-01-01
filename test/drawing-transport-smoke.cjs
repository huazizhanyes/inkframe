// Real Electron and bundled CLI, loopback only. Exercise HTTP errors as received by Codex.
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');
const { _electron } = require('playwright');
const { Projects } = require('../desktop/projects.cjs');
const { digest } = require('../desktop/drawing-review.cjs');
const { imageBudget } = require('../desktop/drawing-images.cjs');

async function main() {
  const root = path.resolve(__dirname, '..');
  const home = await fs.mkdtemp(path.join(os.tmpdir(), 'inkframe-transport-'));
  const projectsFolder = path.join(home, 'projects');
  const store = new Projects(projectsFolder, path.join(root, 'resources'));
  const model = 'gpt-6.3-astra';
  const requests = [];
  let code, app;
  const relay = http.createServer(async (req, res) => {
    function send(status, body) {
      res.writeHead(status, { 'Content-Type': 'application/json' }).end(JSON.stringify(body));
    }
    if (req.url === '/v1/models') return send(200, { data: [{ id: model }] });
    if (req.url === '/v1/usage') return send(200, { data: { remaining: 10, unit: 'USD' } });
    if (req.url !== '/v1/responses' || req.method !== 'POST') return send(404, {});
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const data = Buffer.concat(chunks);
    const body = JSON.parse(data);
    const images = body.input.flatMap(entry => Array.isArray(entry.content)
      ? entry.content.filter(part => part.type === 'input_image') : []);
    requests.push({ bytes: data.length, codex: /codex/i.test(req.headers['user-agent']), model: body.model,
      images: images.map(part => Buffer.from(part.image_url.split(',')[1], 'base64').length) });
    if (code === 413 && requests.length > 1) {
      return res.writeHead(413, { 'Content-Type': 'text/html' }).end('<html>413 Request Entity Too Large</html>');
    }
    send(code, { error: { message: 'Rejected', type: 'invalid_request_error' } });
  });
  try {
    await new Promise(resolve => relay.listen(0, '127.0.0.1', resolve));
    const baseUrl = 'http://127.0.0.1:' + relay.address().port + '/v1';
    const file = path.join(home, 'large.png');
    await store.create('prop', '请求大小验收');
    await fs.writeFile(path.join(home, 'settings.json'), JSON.stringify({ projectsFolder }));
    app = await _electron.launch({ args: [root, '--user-data-dir=' + home], env: { ...process.env,
      CODEX_HOME: path.join(home, 'local-home'), INKFRAME_TEST_DIRECT_RELAY: '0' } });
    const page = await app.firstWindow();
    await page.getByRole('heading', { name: '请求大小验收', exact: true }).waitFor();
    await app.evaluate(({ BrowserWindow }) => {
      const win = BrowserWindow.getAllWindows()[0];
      win.setBackgroundThrottling(false);
      win.setIgnoreMouseEvents(true);
      win.setFocusable(false);
      win.setOpacity(0);
    });
    const connected = await page.evaluate(args => window.workbench.provider(args),
      { kind: 'relay', baseUrl, model, key: 'test-only-loopback' });
    assert.equal(connected.cli.bundled, true);
    assert.equal(connected.state, 'ready');
    const noise = await page.evaluate(() => {
      const canvas = document.createElement('canvas');
      canvas.width = 1270;
      canvas.height = 1450;
      const ctx = canvas.getContext('2d');
      const src = ctx.createImageData(canvas.width, canvas.height);
      let seed = 42;
      for (let i = 0; i < src.data.length; i++) {
        seed = Math.imul(1664525, seed) + 1013904223 | 0;
        src.data[i] = i % 4 === 3 ? 255 : seed >>> 24;
      }
      ctx.putImageData(src, 0, 0);
      return canvas.toDataURL().split(',')[1];
    });
    await fs.writeFile(file, Buffer.from(noise, 'base64'));
    const modulePath = require.resolve('../desktop/drawing-images.cjs');
    const frames = await app.evaluate(async ({ BrowserWindow }, { file, modulePath }) => {
      const load = process.getBuiltinModule('module').createRequire(modulePath);
      const { packDrawingFrames } = load(modulePath);
      const wc = BrowserWindow.getAllWindows()[0].webContents;
      const png = await load('node:fs/promises').readFile(file);
      const data = await wc.executeJavaScript('(' + (async src => {
        const image = new Image();
        image.src = src;
        await image.decode();
        const canvas = document.createElement('canvas');
        canvas.width = canvas.height = 800;
        const ctx = canvas.getContext('2d');
        const results = [];
        for (let i = 0; i < 6; i++) {
          ctx.clearRect(0, 0, 800, 800);
          ctx.drawImage(image, i * 20, 0, 800, 400, 0, 400, 800, 400);
          ctx.fillStyle = 'white';
          ctx.fillRect(320, 30, 160, 300);
          results.push(canvas.toDataURL().split(',')[1]);
        }
        return results;
      }) + ')("data:image/png;base64,' + png.toString('base64') + '")');
      const batch = [{ png, comparison: {} }, ...data.map(base64 => ({ png: Buffer.from(base64, 'base64') })), { png }];
      const results = [];
      for (const compact of [false, true]) {
        const packed = await packDrawingFrames(wc, batch, compact);
        const urls = packed.images.map(im => im.imageUrl);
        const stats = await wc.executeJavaScript('(' + (async urls => {
          const pixels = [];
          for (const src of urls) {
            const image = new Image();
            image.src = src;
            await image.decode();
            const canvas = document.createElement('canvas');
            canvas.width = canvas.height = 100;
            const ctx = canvas.getContext('2d');
            ctx.drawImage(image, 0, 0, 100, 100);
            pixels.push([5, 50].map(x => ctx.getImageData(x, 20, 1, 1).data[0]));
          }
          return pixels;
        }) + ')(' + JSON.stringify(urls.slice(1)) + ')');
        results.push({ compact, stats, count: packed.frames.length,
          bytes: urls.reduce((n, url) => n + Buffer.from(url.split(',')[1], 'base64').length, 0) });
      }
      return results;
    }, { file, modulePath });
    for (const { compact, stats, count, bytes } of frames) {
      assert.equal(count, 7);
      assert.equal(stats.length, 6);
      assert.ok(bytes <= imageBudget(true, compact));
      assert.ok(stats.every(([matte, white]) => white > 235 && white - matte > 35));
      console.log('Review images', { compact, count, bytes });
    }
    async function reject(status, source) {
      requests.length = 0;
      code = status;
      const id = await page.evaluate(async ({ model, file, connectionId, status }) => {
        const api = window.workbench;
        const { id } = await api.create({ type: 'prop', name: 'HTTP ' + status });
        await api.reference({ id, file });
        const p = (await api.projects()).find(p => p.id === id);
        await api.run({ id, model, prompt: '', effort: 'high',
          draft: { file: p.reference.file, target: 'prop', connectionId } });
        return id;
      }, { model, file: source, connectionId: connected.provider.id, status });
      const until = Date.now() + 35000;
      while (await page.evaluate(id => window.workbench.tasks().then(list => list.some(t => t.id === id)), id)) {
        if (Date.now() > until) assert.fail('Unbounded wait on HTTP ' + status);
        await delay(100);
      }
      const p = await store.get(id);
      const retry = p.drawingRetry;
      console.log(status, retry?.reason, retry?.retries, requests.map(({ bytes, images }) => ({ bytes, images })));
      assert.equal(retry?.autoResume, false, retry?.message);
      assert.equal(digest(await fs.readFile(source)), digest(await fs.readFile(store.referencePath(p, p.reference))));
      for (const request of requests) {
        assert.equal(request.model, model);
        assert.equal(request.codex, true);
        assert.equal(request.images.length, 1);
      }
      if (retry.compact) assert.ok(p.drawingThreads.some(t => t.superseded && t.id !== retry.thread));
      return retry;
    }
    assert.equal((await reject(413, file)).reason, 'oversize');
    assert.equal(requests.length, 2);
    assert.ok(requests[1].bytes < requests[0].bytes);
    assert.ok(requests[0].images[0] <= imageBudget(false, false));
    assert.ok(requests[1].images[0] <= imageBudget(false, true));
    const small = path.join(root, 'resources', 'demo', 'orange-reference.png');
    for (const [status, reason] of [[413, 'oversize'], [400, 'other'], [401, 'credentials'], [402, 'quota'], [422, 'other']]) {
      assert.equal((await reject(status, small)).reason, reason);
      assert.equal(requests.length, 1);
    }
    console.log('Verified HTTP body sizes, no CLI retry loops and intact originals.');
  } finally {
    await app?.evaluate(({ dialog }) => { dialog.showMessageBoxSync = () => 1; }).catch(() => {});
    await app?.close();
    relay.close();
    relay.closeAllConnections();
    await fs.rm(home, { recursive: true, force: true, maxRetries: 5 });
  }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
