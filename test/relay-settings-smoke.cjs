const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { _electron } = require('playwright');

async function main() {
  const profile = await fs.mkdtemp(path.join(os.tmpdir(), 'inkframe-relay-settings-'));
  const requests = [];
  const turns = [];
  let amount = 0;
  const relay = http.createServer(async (req, res) => {
    requests.push(req.method + ' ' + req.url);
    const key = req.headers.authorization;
    const send = (status, body) => res.writeHead(status, { 'Content-Type': 'application/json' }).end(JSON.stringify(body));
    if (req.method === 'POST') {
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      const body = JSON.parse(Buffer.concat(chunks).toString());
      turns.push({
        stream: body.stream, model: body.model, image: body.input.some(entry =>
          Array.isArray(entry.content) && entry.content.some(part => part.type === 'input_image' && part.image_url?.startsWith('data:image/'))) });
      if (key === 'Bearer verified') {
        const item = { type: 'message', id: 'msg_1', status: 'completed', role: 'assistant',
          content: [{ type: 'output_text', text: '橘子', annotations: [] }] };
        const events = [
          { type: 'response.created', response: { id: 'resp_1', status: 'in_progress', output: [] } },
          { type: 'response.output_item.done', output_index: 0, item },
          { type: 'response.completed', response: { id: 'resp_1', status: 'completed', output: [item] } },
        ];
        res.writeHead(200, { 'Content-Type': 'text/event-stream' });
        for (const event of events) res.write('event: ' + event.type + '\ndata: ' + JSON.stringify(event) + '\n\n');
        return res.end();
      }
    }
    if (key === 'Bearer wrong') return send(401, { error: { code: 'invalid_api_key' } });
    if (key === 'Bearer offline') return send(503, { error: { message: 'invalid api key' } });
    if (req.url === '/v1/models') return send(200, { data: [{ id: 'gpt-6.2-sol' }, { id: 'gpt-6.2-astra' }, { id: 'gpt-6.3-astra' }, { id: 'test' }] });
    if (req.url === '/v1/usage') {
      if (key === 'Bearer unknown') return send(404, {});
      if (key === 'Bearer limited') return send(403, { error: { code: 'insufficient_balance' } });
      return send(200, { data: { remaining: amount, unit: 'USD' } });
    }
    return send(403, { error: { code: 'insufficient_balance' } });
  });
  let app;
  try {
    await new Promise(resolve => relay.listen(0, '127.0.0.1', resolve));
    const site = 'http://127.0.0.1:' + relay.address().port + '/';
    const executablePath = process.env.INKFRAME_TEST_EXE || undefined;
    const local = path.join(profile, 'local-home');
    await fs.mkdir(local);
    const env = { ...process.env, CODEX_HOME: local, INKFRAME_ENABLE_RELAY: '1',
      INKFRAME_TEST_DIRECT_RELAY: '0' };
    if (executablePath) {
      delete env.CODEX_CLI_PATH;
      delete env.CODEX_APP_RUNTIME_CLI_PATH;
      if (process.platform === 'win32') {
        for (const name of Object.keys(env)) if (name.toLowerCase() === 'path') delete env[name];
        env.PATH = path.join(process.env.SystemRoot, 'System32');
      }
    }
    const launch = () => _electron.launch({ executablePath,
      args: [...(executablePath ? [] : [path.resolve(__dirname, '..')]), '--user-data-dir=' + profile],
      env });
    app = await launch();
    const page = await app.firstWindow();
    page.setDefaultTimeout(10000);
    const errors = [];
    page.on('pageerror', err => errors.push(err.message));
    await app.evaluate(({ BrowserWindow, shell, app }) => {
      app.opened = [];
      shell.openExternal = async url => app.opened.push(url);
      const win = BrowserWindow.getAllWindows()[0];
      win.unmaximize();
      win.setSize(980, 680);
    });
    const button = name => page.getByRole('button', { name, exact: true });
    const dialog = page.getByRole('dialog');
    const key = page.getByLabel('API 密钥', { exact: true });
    const shot = async name => {
      assert.ok(await dialog.evaluate(el => el.scrollWidth <= el.clientWidth && el.scrollHeight <= el.clientHeight));
      if (process.env.INKFRAME_RELAY_SHOTS) await dialog.screenshot({ path: path.join(process.env.INKFRAME_RELAY_SHOTS, name + '.png') });
    };
    const check = async value => {
      await page.locator('.relay-account .relay-balance strong').filter({ hasText: value }).waitFor();
      assert.equal(await page.locator('.provider-balance-value span').innerText(), value);
      assert.equal(await page.locator('.relay-trial').count(), value === '0.00' ? 1 : 0);
    };
    async function replace(value) {
      await button('更换配置').click();
      await key.fill(value);
      assert.equal(await page.locator('.relay-balance strong').innerText(), '—');
      assert.equal(await page.locator('.relay-trial').count(), 0);
      await button('保存并启用').click();
    }
    await button('连接设置').click();
    await button('配置中转站').click();
    await shot('relay-setup');
    assert.equal(await page.getByLabel('默认模型 ID').inputValue(), 'gpt-6.3-astra');
    await key.fill('example');
    await button('自定义中转站').click();
    assert.equal(await key.inputValue(), '');
    await page.getByLabel('API 基地址').fill(site + 'v1');
    await key.fill('zero');
    await page.locator('.advanced-connection summary').click();
    assert.equal(await page.getByLabel('默认模型 ID').inputValue(), 'gpt-6.3-astra');
    await button('保存并启用').click();
    await check('0.00');
    await shot('relay-empty');
    assert.deepEqual(requests.slice().sort(), ['GET /v1/models', 'GET /v1/usage']);
    const status = await page.evaluate(() => window.workbench.status());
    assert.equal(status.state, 'ready');
    assert.ok(status.cli?.file);
    if (executablePath) assert.equal(status.cli.bundled, true);
    assert.equal(status.provider.kind, 'custom');
    assert.ok(status.provider.relayEnabled);
    assert.equal(status.verifiedModel, undefined);
    assert.equal(status.configuredModel, 'gpt-6.3-astra');
    await page.locator('.model-trigger-label').filter({ hasText: '6.3 Astra' }).waitFor({ state: 'attached' });
    await button('前往中转站').click();
    assert.deepEqual(await app.evaluate(({ app }) => app.opened), [site]);
    amount = 72.5;
    await page.evaluate(() => window.dispatchEvent(new Event('focus')));
    await check('72.50');
    assert.equal(requests.length, 3);
    await button('模型').click();
    assert.equal(await page.locator('.model-row input:checked').count(), 2);
    for (const name of ['6.2 Astra', '6.3 Astra']) assert.ok(await page.getByLabel('在工具栏显示 ' + name).isChecked());
    assert.equal(await page.getByLabel('在工具栏显示 6.2 Sol').isChecked(), false);
    await button('关闭').click();
    await button('连接设置').click();
    await button('更换配置').click();
    assert.equal(await page.locator('.saved-key').innerText(), '已保存');
    assert.equal(await key.getAttribute('type'), 'password');
    assert.match(await key.getAttribute('placeholder'), /^•+$/);
    assert.ok(!(await key.inputValue()));
    await shot('relay-saved');
    // Blur before the decryption IPC completes. A stale reply must stay hidden.
    await button('显示密钥').evaluate(node => {
      node.click();
      window.dispatchEvent(new Event('blur'));
    });
    await page.evaluate(baseUrl => window.workbench['provider-key']({ baseUrl }).then(() => true), site + 'v1');
    assert.ok(!(await key.inputValue()));
    assert.equal(await key.getAttribute('type'), 'password');
    await button('显示密钥').click();
    await button('隐藏密钥').waitFor();
    assert.ok(await key.inputValue() === 'zero');
    assert.equal(await key.getAttribute('type'), 'text');
    assert.equal(await page.locator('.relay-balance strong').innerText(), '72.50');
    await button('隐藏密钥').click();
    assert.ok(!(await key.inputValue()));
    assert.equal(await key.getAttribute('type'), 'password');
    await key.pressSequentially('replacement');
    assert.ok(await key.inputValue() === 'replacement');
    await key.fill('');
    await button('显示密钥').click();
    await button('隐藏密钥').waitFor();
    await page.getByLabel('API 基地址').fill(site + 'other');
    assert.ok(!(await key.inputValue()));
    assert.equal(await button('显示密钥').isDisabled(), true);
    assert.equal(await button('保存并启用').isDisabled(), true);
    await assert.rejects(page.evaluate(baseUrl => window.workbench['provider-key']({ baseUrl }), site + 'other'), /没有已保存/);
    await page.getByLabel('API 基地址').fill(site + 'v1/');
    await button('显示密钥').click();
    await button('隐藏密钥').waitFor();
    await page.getByRole('button', { name: /HZZY 中转站/ }).click();
    assert.ok(!(await key.inputValue()));
    assert.equal(await button('显示密钥').isDisabled(), true);
    await button('自定义中转站').click();
    assert.equal(await key.getAttribute('type'), 'password');
    assert.ok(await button('显示密钥').isEnabled());
    await button('取消').click();
    assert.equal(requests.length, 3, 'Viewing a saved key must not contact either relay');
    await replace('unknown');
    await check('—');
    await page.evaluate(() => { document.documentElement.dataset.theme = 'dark'; });
    await shot('relay-unknown');
    const config = () => fs.readFile(path.join(profile, 'settings.json'), 'utf8');
    const saved = await config();
    await replace('wrong');
    await dialog.getByRole('alert').filter({ hasText: '未接受此 API 密钥' }).waitFor();
    assert.equal(await config(), saved);
    await button('取消').click();
    await replace('offline');
    await check('—');
    await replace('limited');
    await check('—');
    await dialog.getByText('可用额度不足，请前往中转站查看').waitFor();
    assert.ok(requests.every(item => item.startsWith('GET ')));
    // Verify the process receiving turn/start. HTTP headers vary with the CLI environment.
    await app.evaluate(({ app }) => {
      const load = process.getBuiltinModule('node:module').createRequire(app.getAppPath() + '/package.json');
      const { Codex } = load('./desktop/codex.cjs');
      const send = Codex.prototype.send;
      app.testTurnProcesses = [];
      Codex.prototype.send = function (message) {
        if (message.method === 'turn/start') app.testTurnProcesses.push(this.child.spawnfile);
        return send.call(this, message);
      };
    });
    await page.locator('.advanced-connection summary').click();
    await button('测试绘制能力').click();
    await page.getByText('账户可用额度不足，请前往中转站查看。', { exact: true }).waitFor();
    assert.equal((await page.evaluate(() => window.workbench.status())).state, 'ready');
    assert.deepEqual(requests.filter(item => item.startsWith('POST ')), ['POST /v1/responses']);
    assert.deepEqual(turns, [{ stream: true, model: 'gpt-6.3-astra', image: true }]);
    assert.deepEqual(await app.evaluate(({ app }) => app.testTurnProcesses), [status.cli.file]);
    await replace('verified');
    await check('72.50');
    const verified = await page.evaluate(() => window.workbench.verify('gpt-6.3-astra'));
    assert.equal(verified.verifiedModel, 'gpt-6.3-astra');
    assert.equal(verified.provider.id, 'custom:' + site + 'v1');
    assert.deepEqual(turns[1], turns[0]);
    assert.deepEqual(await app.evaluate(({ app }) => app.testTurnProcesses), [status.cli.file, verified.cli.file]);
    const stored = JSON.parse(await config()).providers.custom.secret;
    assert.ok(stored && stored !== 'verified');
    assert.equal(verified.provider.profiles.custom.secret, undefined);
    await button('切回本机 Codex').click();
    await button('配置中转站').waitFor();
    const localStatus = await page.evaluate(() => window.workbench.status());
    assert.equal(localStatus.provider.kind, 'local');
    assert.equal(localStatus.provider.profiles.custom.hasKey, true);
    const reused = await page.evaluate(baseUrl => window.workbench.provider(
      { kind: 'relay', baseUrl, key: '', model: 'gpt-6.3-astra' }), site + 'v1');
    assert.equal(reused.provider.id, verified.provider.id);
    assert.equal(reused.verifiedModel, verified.verifiedModel);
    assert.equal(reused.cli.file, verified.cli.file);
    assert.equal(turns.length, 2);
    assert.deepEqual(errors, []);
    // Simulate an upgrade with a second, independently encrypted test key.
    // Stay on loopback throughout, including while inspecting HZZY's form.
    const settings = JSON.parse(await config());
    await app.close();
    app = null;
    settings.providers.custom.model = 'gpt-6.2-sol';
    settings.providers.recommended = { kind: 'recommended', baseUrl: status.provider.recommendedUrl,
      model: 'gpt-6.2-sol', secret: JSON.parse(saved).providers.custom.secret };
    await fs.writeFile(path.join(profile, 'settings.json'), JSON.stringify(settings));
    app = await launch();
    const reopened = await app.firstWindow();
    reopened.setDefaultTimeout(10000);
    reopened.on('pageerror', err => errors.push(err.message));
    const click = name => reopened.getByRole('button', { name }).click();
    await reopened.locator('.model-trigger-label').filter({ hasText: '6.3 Astra' }).waitFor();
    await click('连接设置');
    await click('更换配置');
    const reopenedKey = reopened.getByLabel('API 密钥', { exact: true });
    for (const [name, expected] of [['HZZY 中转站', 'unknown'], ['自定义中转站', 'verified']]) {
      await click(name);
      assert.equal(await reopened.locator('.saved-key').innerText(), '已保存');
      assert.equal(await reopenedKey.getAttribute('type'), 'password');
      assert.ok(!(await reopenedKey.inputValue()));
      assert.equal(await reopened.getByLabel('默认模型 ID').inputValue(), 'gpt-6.3-astra');
      await click('显示密钥');
      await reopened.getByRole('button', { name: '隐藏密钥' }).waitFor();
      assert.ok(await reopenedKey.inputValue() === expected);
    }
    await reopened.evaluate(() => window.dispatchEvent(new Event('blur')));
    assert.equal(await reopenedKey.getAttribute('type'), 'password');
    assert.ok(!(await reopenedKey.inputValue()));
    await click('保存并启用');
    await reopened.getByRole('button', { name: '更换配置' }).waitFor();
    assert.ok(JSON.parse(await config()).providers.custom.secret === stored);
    assert.equal(turns.length, 2);
    assert.deepEqual(errors, []);
    console.log('Verified relay setup, Codex image validation, Astra defaults, key masking, reveal, URL isolation and reuse for both sites after restart.');
  } finally {
    await app?.close();
    relay.close();
    relay.closeAllConnections();
    await fs.rm(profile, { recursive: true, force: true });
  }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
