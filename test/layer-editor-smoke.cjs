const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');

const root = path.join(__dirname, '..');
const demoSvg = path.join(root, 'resources', 'demo', 'orange.svg');
const demoReference = path.join(root, 'resources', 'demo', 'orange-reference.png');
const { autoRecognition } = require('../desktop/drawing-features.cjs');

if (process.versions.electron) {
  const { EventEmitter } = require('node:events');
  const codex = require('../desktop/codex.cjs');
  const mock = globalThis.inkframeDrawingMock = { next: 0, turns: {}, calls: [], efforts: [] };
  if (process.env.INKFRAME_DRAWING_PROGRESS_ONLY && process.platform === 'win32') {
    const renderProcess = require('../desktop/drawing-render-process.cjs');
    const render = renderProcess.renderInProcess;
    renderProcess.renderInProcess = (request, signal) => {
      if (!mock.crashScreenshot || request.visibilityOnly) return render(request, signal);
      mock.crashScreenshot = false;
      return render({ svg: '<svg xmlns="http://www.w3.org/2000/svg" width="720" height="720" viewBox="64 351 103 103">'
        + '<g stroke-linecap="round" stroke-linejoin="round"><path d="M231 90 C238 91 245 96 249 99" fill="none"'
        + ' stroke="#fff195" stroke-width="2" opacity=".78"/></g></svg>' }, signal);
    };
  }

  codex.locateCli = async () => ({ file: 'mock-codex', version: 'test' });
  codex.Codex = class extends EventEmitter {
    ready = Promise.resolve();
    stop() {}
    async refreshModels() { return [{ id: 'gpt-6.3-astra', image: false }, { id: 'gpt-6.2-astra', image: true }, { id: 'gpt-6.1-sol', image: true }]; }
    async models() { return [{ id: 'gpt-6.2-sol', name: '6.2 Sol', image: true, efforts: ['low', 'medium', 'high', 'xhigh', 'max'] }]; }
    async request(method, params) {
      mock.calls.push([method, params.threadId]);
      switch (method) {
        case 'account/read': return { account: { type: 'chatgpt' } };
        case 'config/read': return { config: { model: 'gpt-6.2-sol' } };
        case 'thread/start':
          if (params.ephemeral) return { thread: { id: 'classification' } };
          if (!mock.parallel) await new Promise(resolve => { mock.connect = resolve; });
          return { thread: { id: 'test-thread-' + ++mock.next } };
        case 'thread/fork':
          return { thread: { id: 'test-fork-' + ++mock.next, turns: [{ id: params.lastTurnId }] } };
        case 'thread/read': {
          const turns = Object.values(mock.turns).filter(turn => turn.thread === params.threadId);
          if (mock.paginatedHistory && params.includeTurns) {
            throw Object.assign(new Error('list_turns is not supported yet'), { rpc: { code: -32601 } });
          }
          return { thread: { status: { type: turns.some(turn => turn.status === 'inProgress') ? 'active' : 'idle' }, turns } };
        }
        case 'thread/turns/list': {
          const turns = Object.values(mock.turns).filter(turn => turn.thread === params.threadId);
          assert.equal(params.itemsView, 'full');
          if (!turns.length) throw new Error('thread is not materialized yet; thread/turns/list is unavailable before first user message');
          const index = Number(params.cursor ?? 0);
          return { data: [turns[index]], nextCursor: index + 1 < turns.length ? String(index + 1) : null };
        }
        case 'thread/name/set': return {};
        case 'thread/resume': return { thread: { id: params.threadId } };
        case 'turn/start': {
          if (params.threadId === 'classification') {
            mock.classifications = (mock.classifications || 0) + 1;
            if (mock.classifications <= mock.failPlans) {
              this.emit('notification', 'turn/completed', { threadId: 'classification', turn: { status: 'failed' } });
              return { turn: { id: 'plan' } };
            }
            const plan = { target: 'prop', scope: 'other', angle: 'other', ambiguous: false, reason: '单个物件',
              pose: '', occlusion: '', headBox: [], leftArm: 'none', rightArm: 'none', ...mock.plan };
            this.emit('notification', 'turn/completed', { threadId: 'classification', turn: { status: 'completed',
              items: [{ type: 'agentMessage', text: JSON.stringify(plan) }] } });
            return { turn: { id: 'plan' } };
          }
          mock.lastModel = params.model;
          mock.efforts.push(params.effort);
          if (mock.dropNextSubmission) {
            mock.dropNextSubmission = false;
            throw new Error('Codex 请求超时 (turn/start)');
          }
          const turnId = 'test-turn-' + ++mock.next;
          const turn = mock.turns[turnId] = {
            id: turnId, thread: params.threadId, status: 'inProgress', cwd: params.cwd, model: params.model, effort: params.effort,
            items: [{ type: 'userMessage', content: params.input }],
          };
          mock.notifyError = (info, willRetry, message) => this.emit('notification', 'error', {
            threadId: params.threadId, turnId, error: { codexErrorInfo: info, message }, willRetry,
          });
          mock.failTurn = (status, silently = false) => {
            turn.status = 'failed';
            turn.error = { codexErrorInfo: status ? { httpConnectionFailed: { httpStatusCode: status } }
              : 'responseStreamDisconnected' };
            if (!silently) this.emit('notification', 'turn/completed', { threadId: params.threadId, turn });
          };
          mock.dropResponse = null;
          const finish = async (status, invalid = false, info, silently = false, review, revision) => {
            if ((status === 'completed' || info) && (!review || revision)) {
              const output = path.join(params.cwd, 'result.svg');
              if (invalid) await fs.writeFile(output, '<svg/>');
              else if (revision) await fs.writeFile(output, revision);
              else await fs.copyFile(demoSvg, output);
            }
            if (status === 'completed' && !invalid && !review && !revision
              && !params.input[0].text.includes('当前是表情素材')) {
              const rendered = await this.callTool({ threadId: params.threadId, turnId, tool: 'inkframe_render', arguments: {} });
              const svgHash = rendered.contentItems[0].text.match(/[a-f0-9]{64}/)[0];
              review = { status: 'pass', notes: '测试稿已完成对照。', svgHash };
            }
            if (review) {
              const item = { type: 'agentMessage', text: JSON.stringify(review) };
              turn.items.push(item);
              if (!silently) this.emit('notification', 'item/completed', { threadId: params.threadId, turnId, item });
            }
            turn.status = status;
            turn.error = info && { codexErrorInfo: info };
            if (!silently) this.emit('notification', 'turn/completed', { threadId: params.threadId, turn });
          };
          mock.finish = finish;
          mock.render = args => this.callTool({ threadId: params.threadId, turnId, tool: 'inkframe_render', arguments: args });
          mock.finishById ??= {};
          mock.finishById[turnId] = finish;
          if (mock.loseNextResponse) {
            mock.loseNextResponse = false;
            await new Promise((_, reject) => {
              mock.dropResponse = () => reject(new Error('Codex 请求超时 (turn/start)'));
            });
          }
          return { turn: { id: turnId, status: 'inProgress' } };
        }
        case 'turn/interrupt':
          if (mock.stallInterrupt) return new Promise(() => {});
          await mock.finishById[params.turnId]('interrupted');
          return {};
        default: throw new Error('Unexpected request: ' + method);
      }
    }
  };
  // Projects also imports providers. Install the Codex double before loading either.
  const { Projects } = require('../desktop/projects.cjs');
  const restartDrawingThread = Projects.prototype.restartDrawingThread;
  Projects.prototype.restartDrawingThread = async function (...args) {
    if (mock.failRestart) {
      mock.failRestart = false;
      throw Object.assign(new Error('测试写入失败'), { code: 'ENOSPC' });
    }
    return restartDrawingThread.apply(this, args);
  };
  const saveArtwork = Projects.prototype.saveArtwork;
  Projects.prototype.saveArtwork = async function (project, svg, details, layer, startedAt, comparison) {
    if (startedAt !== undefined && !mock.parallel) await new Promise(resolve => { mock.validate = resolve; });
    return saveArtwork.call(this, project, svg, details, layer, startedAt, comparison);
  };
  require('../desktop/providers.cjs').validateProvider = async () => {};
  require('../desktop/main.cjs');
} else {
  run().catch(() => { process.exitCode = 1; });
}

async function run() {
  const { _electron } = require('playwright');
  const folder = await fs.mkdtemp(path.join(os.tmpdir(), 'inkframe-layer-editor-'));
  const errors = [];
  let electron;
  let page;
  const launch = async () => {
    electron = await _electron.launch({ args: [__filename, '--user-data-dir=' + folder], timeout: 25000 });
    page = await electron.firstWindow();
    page.setDefaultTimeout(7500);
    page.on('pageerror', error => errors.push(error.message));
    page.on('dialog', () => {});
  };
  const button = name => page.getByRole('button', { name, exact: true });
  const heading = name => page.getByRole('heading', { name, exact: true });
  const result = () => page.getByAltText('分层 SVG', { exact: true });
  const order = () => page.locator('.layer-row:has(.layer-grip) .layer-name').allTextContents();
  const source = async () => decodeURIComponent((await result().getAttribute('src')).split(',')[1]);
  const pixel = (x, y) => result().evaluate(async (img, [x, y]) => {
    await img.decode();
    const canvas = document.createElement('canvas');
    canvas.width = img.naturalWidth;
    canvas.height = img.naturalHeight;
    const context = canvas.getContext('2d');
    context.drawImage(img, 0, 0);
    return [...context.getImageData(x, y, 1, 1).data];
  }, [x, y]);
  const phase = label => page.locator('.drawing-log [aria-current="step"]').filter({ hasText: label }).waitFor();
  const savedVersion = n => button('另存 v' + n + ' 原始 SVG').waitFor();
  const openFirstVersion = async () => {
    const group = page.locator('.history-group').last();
    const toggle = group.locator('.history-heading');
    if (await toggle.getAttribute('aria-expanded') === 'false') await toggle.click();
    await group.getByRole('button', { name: '成品', exact: true }).click();
  };
  const mock = async (action, args = []) => {
    for (let attempt = 0; attempt < 60; attempt++) {
      if (await electron.evaluate(async (_, { action, args }) => {
        const handler = globalThis.inkframeDrawingMock[action];
        if (!handler) return false;
        delete globalThis.inkframeDrawingMock[action];
        await handler(...args);
        return true;
      }, { action, args })) return;
      await new Promise(resolve => setTimeout(resolve, 50));
    }
    throw new Error('Mock did not reach ' + action);
  };

  try {
    await launch();
    await heading('橘子微笑').waitFor();
    await page.evaluate(() => window.workbench.verify('gpt-6.2-sol'));
    await page.reload();
    await heading('橘子微笑').waitFor();
    if (process.env.INKFRAME_TEST_MODEL_LOCK) {
      await electron.evaluate(() => { globalThis.inkframeDrawingMock.parallel = true; });
      const ids = await page.evaluate(async file => {
        const api = window.workbench;
        const ids = [];
        for (const name of ['模型甲', '模型乙']) {
          const { id } = await api.create({ name, type: 'prop' });
          await api.reference({ id, file });
          ids.push(id);
        }
        return ids;
      }, demoReference);
      await page.reload();
      await button('连接设置').click();
      await button('模型').click();
      await button('刷新模型').click();
      await page.getByLabel('在工具栏显示 6.3 Astra').waitFor();
      assert.equal(await page.getByLabel('在工具栏显示 6.2 Sol').isChecked(), false);
      await page.getByLabel('在工具栏显示 6.2 Sol').check();
      await button('关闭').click();
      const select = i => page.locator('.project[title="' + ['模型甲', '模型乙'][i] + '"]').click();
      const menu = button('Codex 模型与推理');
      const models = ['gpt-6.2-sol', 'gpt-6.3-astra'];
      const efforts = ['medium', 'high'];
      const inspect = i => page.evaluate(async id => (await window.workbench.projects()).find(item => item.id === id), ids[i]);
      // A drawing phase can precede the turn/start acknowledgement. Read one
      // durable checkpoint per attempt and verify it against the live mock.
      async function waitForTurn(i, previous) {
        for (let attempt = 0; attempt < 150; attempt++) {
          const retry = (await inspect(i)).drawingRetry;
          if (retry?.reason === 'pending' && retry.turn && retry.turn !== previous && retry.previousTurn === previous) {
            const turn = await electron.evaluate((_, id) => globalThis.inkframeDrawingMock.turns[id], retry.turn);
            assert.equal(turn?.status, 'inProgress');
            assert.equal(turn.thread, retry.thread);
            assert.deepEqual([turn.model, turn.effort], [models[i], efforts[i]]);
            return turn;
          }
          await page.waitForTimeout(40);
        }
        assert.fail('Timed out waiting for a new turn on project ' + i);
      }
      await assert.rejects(page.evaluate(id => window.workbench.run({ id, model: 'invalid name', prompt: '' }), ids[0]), /模型 ID/);
      assert.equal((await inspect(0)).modelBinding, undefined);
      for (const i of [0, 1]) {
        await select(i);
        await menu.click();
        await page.locator('[data-model="' + models[i] + '"]').click();
        await page.getByRole('menuitemradio', { name: i ? '高' : '中', exact: true }).click();
      }
      for (const i of [0, 1]) {
        await select(i);
        assert.match(await menu.getAttribute('title'), i ? /6.3 Astra · 高/ : /6.2 Sol · 中/);
        await button('开始绘制').click();
        await page.waitForFunction(async id => (await window.workbench.tasks()).some(t => t.id === id && t.phase === 'drawing'), ids[i]);
        await waitForTurn(i);
      }
      for (let round = 0; round < 3; round++) {
        for (const i of [1, 0]) {
          await select(i);
          await button('暂停生成').click();
          await button('继续').waitFor();
          assert.ok(await menu.isDisabled());
          assert.equal((await inspect(i)).drawingRetry.model, models[i]);
        }
        if (round === 1) await page.reload();
        for (const i of [0, 1]) {
          await select(i);
          assert.match(await menu.getAttribute('title'), i ? /6.3 Astra.*锁定/ : /6.2 Sol.*锁定/);
          const previous = (await inspect(i)).drawingRetry.turn;
          if (round === 2) await page.evaluate(([id,model]) => window.workbench.continue({ id, model, effort: 'low' }), [ids[i], models[1 - i]]);
          else await button('继续').click();
          await page.waitForFunction(async id => (await window.workbench.tasks()).some(t => t.id === id && t.phase === 'drawing'), ids[i]);
          const last = await waitForTurn(i, previous);
          console.log('resume', round, i, last.id, last.model, last.effort);
        }
      }
      for (const i of [0, 1]) {
        await select(i);
        const { drawingRetry } = await inspect(i);
        await electron.evaluate(async (_, turn) => globalThis.inkframeDrawingMock.finishById[turn]('completed'), drawingRetry.turn);
        await savedVersion(1);
        const project = await inspect(i);
        assert.equal(project.versions[0].model, models[i]);
        assert.equal(project.modelBinding.model, models[i]);
        await assert.rejects(page.evaluate(([id, version, model]) => window.workbench.run({ id, version, model, prompt: '修改' }),
          [ids[i], project.versions[0].id, models[1 - i]]), /已绑定模型/);
      }
      await select(0);
      await menu.click();
      await page.getByText('模型已锁定 · 推理程度', { exact: true }).waitFor();
      assert.equal(await page.locator('.model-menu [data-model]').count(), 0);
      await page.getByRole('menuitemradio', { name: '高', exact: true }).click();
      await page.waitForFunction(id => window.workbench.projects().then(items =>
        items.find(item => item.id === id).modelBinding.effort === 'high'), ids[0]);
      await page.reload();
      await select(0);
      assert.match(await menu.getAttribute('title'), /6.2 Sol · 高.*锁定/);
      assert.equal((await inspect(0)).modelBinding.model, models[0]);
      assert.equal((await inspect(1)).modelBinding.model, models[1]);
      await assert.rejects(page.evaluate(([id, model]) => window.workbench['project-effort']({ id, model, effort: 'high' }),
        [ids[0], models[1]]), /已绑定模型/);
      console.log('Verified two model selections, six pause/resume cycles, reload, stale UI arguments, effort-only changes and backend enforcement.');
      return;
    }
    if (process.env.INKFRAME_TEST_QUEUE) {
      await electron.evaluate(({ dialog }, file) => {
        dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [file] });
        dialog.showMessageBox = async () => ({ response: 0 });
        Object.assign(globalThis.inkframeDrawingMock, { parallel: true, plan: { ambiguous: true } });
      }, demoReference);
      const ids = await page.evaluate(async file => {
        const api = window.workbench;
        const ids = [];
        for (let n = 1; n <= 13; n++) {
          const { id } = await api.create({ type: n === 8 ? 'auto' : 'prop', name: '排队项目 ' + n });
          ids.push(id);
          await api.reference({ id, file });
          if (n <= 5 || n > 8) await api.run({ id, prompt: '', model: 'gpt-6.2-sol' });
        }
        return ids;
      }, demoReference);
      const card = n => page.locator(`.project[title="排队项目 ${n}"]`);
      const tasks = () => page.evaluate(() => window.workbench.tasks());
      const checkQueue = async (...expected) => {
        const list = await tasks();
        assert.equal(list.filter(item => item.phase !== 'queued').length, 10);
        assert.deepEqual(list.filter(item => item.phase === 'queued').map(item => item.id), expected.map(n => ids[n - 1]));
      };
      const submit = async n => {
        await card(n).click();
        await page.getByLabel('首稿要求').fill('保留轮廓 ' + n);
        await button(autoRecognition && n === 8 ? '识别并绘制' : '开始绘制').click();
        await button('取消排队').waitFor();
      };
      await page.reload();
      await page.getByText('绘制 10/10', { exact: true }).waitFor().catch(async error => {
        console.log(await page.evaluate(async () => (await window.workbench.projects()).map(p => [p.name, p.drawingRetry?.message])));
        throw error;
      });
      await card(6).click();
      await page.getByLabel('首稿要求').fill('尚未提交');
      await card(7).click();
      assert.equal(await page.getByLabel('首稿要求').inputValue(), '');
      await page.reload();
      await card(6).click();
      assert.equal(await page.getByLabel('首稿要求').inputValue(), '尚未提交');
      for (const n of [6, 7, 8]) await submit(n);
      await checkQueue(6, 7, 8);
      await button('任务中心').click();
      const row = n => page.locator('.state-1').filter({ hasText: `排队项目 ${n}` });
      await row(8).getByLabel('置顶').click();
      await row(8).getByText('排队 1').waitFor();
      await checkQueue(8, 6, 7);
      if (process.env.INKFRAME_CENTER_SCREENSHOT) await page.screenshot({ path: process.env.INKFRAME_CENTER_SCREENSHOT, animations: 'disabled' });
      await row(8).locator('.queue-grip').dragTo(row(7));
      await row(8).getByText('排队 3').waitFor();
      await checkQueue(6, 7, 8);
      await page.locator('.task-center').getByLabel('关闭').click();
      await page.locator('.queue-detail').getByText(/当前第 3 位/).waitFor();
      assert.equal(await electron.evaluate(() => globalThis.inkframeDrawingMock.classifications ?? 0), 0);
      await assert.rejects(page.evaluate(id => window.workbench.run({ id, prompt: '', model: 'gpt-6.2-sol' }), ids[5]), /请等待/);
      await card(7).click();
      await button('取消排队').click();
      await button('开始绘制').waitFor();
      assert.equal(await page.getByLabel('首稿要求').inputValue(), '保留轮廓 7');
      await checkQueue(6, 8);
      await submit(7);
      await page.reload();
      await page.locator('.queue-summary').getByText('排队 3').waitFor();
      await card(8).click();
      await page.locator('.queue-detail').getByText(/当前第 2 位/).waitFor();
      await checkQueue(6, 8, 7);
      if (process.env.INKFRAME_QUEUE_SCREENSHOT) await page.screenshot({ path: process.env.INKFRAME_QUEUE_SCREENSHOT, animations: 'disabled' });
      const queuedRunId = (await tasks()).find(task => task.id === ids[5]).runId;
      await page.evaluate(id => window.workbench.stop({ id }), ids[0]);
      await page.locator('.queue-detail').getByText(/当前第 1 位/).waitFor();
      await checkQueue(8, 7);
      await page.evaluate(args => window.workbench.stop(args), { id: ids[5], queuedRunId });
      await card(6).click();
      const finishDrawing = (n, failed = false) => electron.evaluate(async (_, { id, failed }) => {
        const m = globalThis.inkframeDrawingMock;
        const turn = Object.values(m.turns).find(t => t.cwd.includes(id) && t.status === 'inProgress');
        if (failed) await m.finishById[turn.id]('failed', false, 'usageLimitExceeded');
        else await m.finishById[turn.id]('completed');
      }, { id: ids[n - 1], failed });
      await finishDrawing(2);
      if (autoRecognition) {
        await card(8).getByText('待确认').waitFor({ timeout: 20000 });
        await card(8).click();
        await button('按道具绘制').waitFor();
        assert.equal(await page.getByLabel('首稿要求').inputValue(), '保留轮廓 8');
        await button('导入').click();
        await button('选择文件').click();
        await button('识别并绘制').waitFor();
        assert.doesNotMatch(await card(8).innerText(), /待确认/);
      } else {
        await card(8).getByText('绘制中').waitFor({ timeout: 20000 });
        await checkQueue(7);
        await page.evaluate(id => window.workbench.stop({ id }), ids[7]);
      }
      await card(7).getByText('绘制中').waitFor();
      await checkQueue();
      assert.equal(await electron.evaluate(() => globalThis.inkframeDrawingMock.classifications ?? 0), autoRecognition ? 1 : 0);
      await card(1).click();
      await button('继续').click();
      await button('取消排队').waitFor();
      await card(2).click();
      await page.getByLabel('绘制指令').fill('加粗轮廓');
      await card(4).click();
      await card(2).click();
      assert.equal(await page.getByLabel('绘制指令').inputValue(), '加粗轮廓');
      await button('发送修改').click();
      await page.locator('.queue-detail').getByText('加粗轮廓').waitFor();
      await checkQueue(1, 2);
      await finishDrawing(3, true);
      await page.locator('.queue-detail').getByText(/当前第 1 位/).waitFor();
      await checkQueue(2);
      await finishDrawing(4, true);
      await page.locator('.queue-detail').waitFor({ state: 'detached' });
      await page.waitForFunction(async ids => {
        const tasks = await window.workbench.tasks();
        return ids.every(id => tasks.some(task => task.id === id && task.phase === 'drawing'));
      }, ids.slice(0, 2));
      await checkQueue();
      const threads = await electron.evaluate((_, id) => Object.values(globalThis.inkframeDrawingMock.turns)
        .filter(t => t.cwd.includes(id)).map(t => t.thread), ids[0]);
      assert.equal(threads.length, 2);
      assert.equal(threads[0], threads[1]);
      for (const id of ids.slice(2, 4)) await page.evaluate(id => window.workbench.continue({ id, model: 'gpt-6.2-sol' }), id);
      await checkQueue(3, 4);
      await button('任务中心').click();
      await row(4).getByLabel('置顶').click();
      await row(4).getByText('排队 1').waitFor();
      const before = (await tasks()).filter(t => t.phase === 'queued').map(t => t.runId);
      await electron.close();
      await launch();
      await page.locator('.queue-summary').getByText('排队 2').waitFor();
      await checkQueue(4, 3);
      assert.deepEqual((await tasks()).filter(t => t.phase === 'queued').map(t => t.runId), before);
      assert.deepEqual(errors, []);
      console.log('Verified 10 active + 3 queued, FIFO, cancel/resubmit, reload, pause, completion, failure, resume and revision.');
      return;
    }
    if (process.env.INKFRAME_TEST_CLASSIFICATION) {
      if (!autoRecognition) {
        console.log('Skipped: automatic recognition is disabled.');
        return;
      }
      await electron.evaluate(({ dialog }, file) => {
        dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [file] });
        const mock = globalThis.inkframeDrawingMock;
        mock.parallel = true;
        mock.failPlans = 2;
        mock.plan = { target: 'character', ambiguous: true, scope: 'half', angle: 'profile', leftArm: 'hand', rightArm: 'hand', lowerBodyGarment: 'dress',
          headBox: [0.1, 0.1, 0.7, 0.7], reason: '侧身人物' };
      }, demoReference);
      await button('新建项目').click();
      assert.equal(await button('自动识别').getAttribute('aria-pressed'), 'true');
      await button('道具').click();
      await page.getByRole('textbox', { name: '项目名称' }).fill('冲突校验');
      await button('创建项目').click();
      await heading('冲突校验').waitFor();
      await button('导入').click();
      await button('选择文件').click();
      await page.getByLabel('首稿要求').fill('保留交叉手臂');
      await button('开始绘制').waitFor();
      await button('首稿：自动识别').click();
      await button('识别并绘制').click();
      await button('正在识别主体与遮挡…').waitFor();
      assert.doesNotMatch(await page.locator('.draft-options').innerText(), /重试|识别未完成/);
      await button('按人物绘制').waitFor();
      assert.equal(await electron.evaluate(() => globalThis.inkframeDrawingMock.classifications), 3);
      assert.equal((await page.evaluate(() => window.workbench.tasks())).length, 0);
      await button('按人物绘制').click();
      const submittedInput = async index => {
        for (let i = 0; i < 150; i++) {
          const input = await electron.evaluate((_, n) => Object.values(globalThis.inkframeDrawingMock.turns)[n]?.items[0].content, index);
          if (input) return input;
          await new Promise(resolve => setTimeout(resolve, 50));
        }
        assert.fail('No drawing request');
      };
      const input = await submittedInput(0);
      assert.match(input[0].text, /保留交叉手臂/);
      assert.match(input[0].text, /upper-arm-left/);
      assert.equal(path.basename(input[1].path), 'reference.png');
      assert.equal(path.basename(input[2].path), 'construction.png');
      assert.equal(path.basename(input[3].path), 'skirt-front.png');
      assert.equal(path.basename(input[4].path), 'skirt-profile.png');
      const svg = await fs.readFile(demoSvg, 'utf8');
      const reply = await electron.evaluate(async (_, svg) => {
        const { success, contentItems } = await globalThis.inkframeDrawingMock.render({svg});
        return { success, count: contentItems.length, text: contentItems[0].text };
      }, svg);
      assert.equal(reply.success, true, reply.text);
      assert.match(reply.text, /头部对照/);
      assert.match(reply.text, /缺少独立层/);
      assert.equal(reply.count, 3);
      await mock('finish', ['completed']);
      await page.getByText('已保存待精修稿', { exact: true }).waitFor();
      const saved = await page.evaluate(async () => (await window.workbench.projects()).find(p => p.name === '冲突校验'));
      assert.equal(saved.type, 'character');
      assert.equal(saved.versions[0].review.status, 'needs_work');
      assert.deepEqual(saved.versions[0].review.checks.done, ['头部对照']);
      assert.deepEqual(errors, []);
      await electron.evaluate(() => {
        globalThis.inkframeDrawingMock.plan = { target: 'character', scope: 'head', angle: 'front',
          headBox: [0.1, 0.1, 0.7, 0.7], reason: '头像' };
      });
      await button('新建项目').click();
      assert.equal(await button('道具').getAttribute('aria-pressed'), 'true');
      await button('自动识别').click();
      await page.getByRole('textbox', { name: '项目名称' }).fill('自动头像');
      await button('创建项目').click();
      await heading('自动头像').waitFor();
      await button('导入').click();
      await button('选择文件').click();
      await button('识别并绘制').click();
      await phase('绘制初稿');
      const headInput = await submittedInput(1);
      assert.equal(headInput.length, 2);
      assert.match(headInput[0].text, /头像与局部/);
      await mock('finish', ['completed']);
      await page.getByText('已保存新版本', { exact: true }).waitFor();
      const portrait = await page.evaluate(async () => (await window.workbench.projects()).find(p => p.name === '自动头像'));
      assert.equal(portrait.type, 'head');
      assert.equal(portrait.versions[0].review.status, 'pass');
      assert.deepEqual(portrait.versions[0].review.checks.done, ['头部对照']);
      assert.deepEqual(errors, []);
      console.log('Verified classification conflict, reference order, paired head review, missing arm gate and automatic portrait.');
      return;
    }
    if (process.env.INKFRAME_TEST_HISTORY) {
      assert.equal(await page.evaluate(() => Object.keys(window.workbench).some(k => k === 'finalize' || k.startsWith('motion-'))), false);
      await button('连接设置').click();
      await page.getByRole('button', { name: /更换配置|配置中转站/ }).waitFor();
      await button('图片生成').click();
      await button('添加渠道').click();
      const key = page.getByLabel('API 密钥', { exact: true });
      await key.fill('dummy');
      assert.equal(await key.getAttribute('type'), 'password');
      await button('显示密钥').click();
      assert.equal(await key.getAttribute('type'), 'text');
      await button('隐藏密钥').click();
      assert.equal(await key.getAttribute('type'), 'password');
      await button('显示密钥').click();
      assert.equal(await key.getAttribute('type'), 'text');
      await key.fill('');
      assert.equal(await key.getAttribute('type'), 'password');
      await button('模型').click();
      await button('刷新模型').click();
      const astra = page.getByLabel('在工具栏显示 6.3 Astra');
      await astra.waitFor();
      assert.equal(await page.locator('.model-row input:checked').count(), 2);
      const sol = page.getByLabel('在工具栏显示 6.2 Sol');
      assert.equal(await sol.isChecked(), false);
      assert.equal(await page.getByLabel('在工具栏显示 6.2 Astra').isChecked(), true);
      assert.equal(await button('Codex 模型与推理').getAttribute('title'), '6.3 Astra · 高');
      assert.ok(await astra.isEnabled());
      await page.getByText('gpt-6.3-astra', { exact: true }).waitFor();
      const extra = page.getByLabel('在工具栏显示 6.1 Sol');
      assert.equal(await extra.isChecked(), false);
      await extra.check();
      await button('恢复默认').click();
      assert.equal(await extra.isChecked(), false);
      assert.equal(await astra.isChecked(), true);
      await astra.uncheck();
      await button('刷新模型').click();
      await button('刷新模型').waitFor();
      assert.equal(await astra.isChecked(), false);
      await astra.check();
      await sol.check();
      await button('关闭').click();
      await button('Codex 模型与推理').click();
      assert.deepEqual(await page.locator('[data-model]').evaluateAll(rows => rows.map(row => row.dataset.model)), ['gpt-6.2-astra', 'gpt-6.3-astra', 'gpt-6.2-sol']);
      await page.locator('[data-model="gpt-6.3-astra"]').click();
      await page.getByRole('menuitemradio', { name: '高', exact: true }).click();
      assert.equal(await button('Codex 模型与推理').getAttribute('title'), '6.3 Astra · 高');
      await button('Codex 模型与推理').click();
      await page.locator('[data-model="gpt-6.2-sol"]').click();
      await page.getByRole('menuitemradio', { name: '高', exact: true }).click();
      await electron.evaluate(() => { globalThis.inkframeDrawingMock.parallel = true; });
      await button('新建项目').click();
      await button('道具').click();
      await page.getByRole('textbox', { name: '项目名称' }).fill('版本留稿');
      await button('创建项目').click();
      await electron.evaluate(({ dialog }, file) => {
        dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [file] });
      }, demoReference);
      await button('导入').click();
      await button('选择文件').click();
      await button('开始绘制').click();
      await page.waitForFunction(async () => (await window.workbench.tasks())[0]?.phase === 'drawing');
      const ready = async () => {
        for (let n = 0; n < 100; n++) {
          if (await electron.evaluate(() => typeof globalThis.inkframeDrawingMock.render === 'function')) return;
          await new Promise(resolve => setTimeout(resolve, 30));
        }
        assert.fail('Drawing tool unavailable');
      };
      await ready();
      const footer = page.locator('.drawing-connection');
      await footer.getByText('绘制中', { exact: true }).waitFor();
      await footer.locator('.drawing-spinner').waitFor();
      await phase('绘制初稿');
      assert.equal(await page.locator('.drawing-log .log-entry.pending').count(), 3);
      const render = args => electron.evaluate((_, params) => globalThis.inkframeDrawingMock.render(params), args);
      const final = await fs.readFile(demoSvg, 'utf8');
      const first = final.replace('</svg>', '<!-- original -->\n</svg>');
      const second = final.replace('</svg>', '<!-- refined -->\n</svg>');
      await render({ svg: first, previewOnly: true });
      await page.locator('.artboard .drawing-tips').waitFor();
      assert.ok(await page.locator('.drawing-tips').evaluate(node => {
        const canvas = node.closest('.artboard').getBoundingClientRect();
        const rect = node.getBoundingClientRect();
        return rect.left >= canvas.left && rect.right <= canvas.right && Math.abs(canvas.bottom - rect.bottom) < 15;
      }));
      const tips = page.locator('.tip-reel > div');
      const pair = await tips.allTextContents();
      assert.equal(pair.length, 2);
      assert.notEqual(pair[0], pair[1]);
      await page.waitForFunction(next => document.querySelector('.tip-reel > div')?.textContent === next, pair[1], { timeout: 9000 });
      await page.locator('.live-draft .drawing-spinner').waitFor();
      await button('初稿').click();
      await page.locator('.live-draft').waitFor({ state: 'hidden' });
      const preview = page.getByAltText('绘制草稿', { exact: true });
      await preview.waitFor();
      const originalPreview = await preview.getAttribute('src');
      await render({ svg: second, previewOnly: true });
      await render({ svg: second });
      await render({ svg: second });
      assert.equal(await preview.getAttribute('src'), originalPreview);
      assert.equal(await page.locator('.history-step').count(), 2);
      await page.locator('.drawing-log summary').getByText('对照记录 · 2 轮').waitFor();
      assert.ok(await button('Codex 模型与推理').isDisabled());
      await electron.evaluate(() => globalThis.inkframeDrawingMock.notifyError('responseStreamDisconnected', true));
      await page.locator('.drawing-connection').getByText(/正在重连/).waitFor();
      assert.ok(await button('Codex 模型与推理').isDisabled());
      assert.match(await button('Codex 模型与推理').getAttribute('title'), /6.2 Sol.*锁定/);
      assert.equal(await electron.evaluate(() => globalThis.inkframeDrawingMock.lastModel), 'gpt-6.2-sol');
      assert.doesNotMatch(await page.locator('.drawing-log').innerText(), /重连|重试/);
      await electron.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1000, 690));
      await page.waitForFunction(() => {
        const footer = document.querySelector('.drawing-connection').getBoundingClientRect();
        const log = document.querySelector('.drawing-log').getBoundingClientRect();
        return footer.bottom <= window.innerHeight + 1 && footer.top >= log.bottom - 1;
      });
      await button('回到实时画布').click();
      await button('初稿').click();
      await button('暂停生成').click();
      await button('回到当前画布').waitFor({ state: 'hidden' });
      await button('继续').waitFor();
      await footer.getByText('已暂停', { exact: true }).waitFor();
      await page.locator('.panel-tabs button[aria-pressed=true]').filter({ hasText: '图层' }).waitFor();
      await page.getByText('暂无成品图层').waitFor();
      assert.equal(await footer.locator('.draft-error').count(), 0);
      const turns = await electron.evaluate(() => globalThis.inkframeDrawingMock.turns);
      await electron.close();
      await launch();
      await button('继续').waitFor();
      await page.locator('.drawing-connection.paused').waitFor();
      await electron.evaluate((_, turns) => Object.assign(globalThis.inkframeDrawingMock, { turns, parallel: true }), turns);
      const save = async (label, expected) => {
        const target = path.join(folder, label + '.svg');
        await electron.evaluate(({ dialog }, filePath) => { dialog.showSaveDialog = async () => ({ canceled: false, filePath }); }, target);
        await button(label).click();
        await page.waitForFunction(async () => !document.querySelector('.history-step button:disabled'));
        assert.deepEqual(await fs.readFile(target), Buffer.from(expected));
      };
      await save('下载 V1 初稿 SVG', first);
      await save('下载 V1 完善草稿 SVG', second);
      assert.ok(await button('Codex 模型与推理').isDisabled());
      await button('继续').click();
      await page.waitForFunction(async () => (await window.workbench.tasks())[0]?.waitPhase === undefined && (await window.workbench.tasks())[0]?.phase === 'reviewing');
      await mock('finish', ['completed', false, null, false, { status: 'pass', notes: '草稿已核对。' }]);
      await button('另存 v1 原始 SVG').waitFor();
      await save('另存 v1 原始 SVG', second);
      await page.locator('.panel-tabs button[aria-pressed=true]').filter({ hasText: '图层' }).waitFor();
      assert.equal(await page.locator('.drawing-tips').count(), 0);
      await button('连接设置').click();
      await button('模型').click();
      await button('刷新模型').click();
      await page.getByLabel('在工具栏显示 6.3 Astra').waitFor();
      await button('关闭').click();
      await button('Codex 模型与推理').click();
      assert.equal(await page.locator('[data-model]').count(), 0);
      await page.getByRole('menuitemradio', { name: '低', exact: true }).click();
      await page.locator('.model-trigger-effort').filter({ hasText: '低' }).waitFor();
      assert.equal(await page.locator('.history-group').count(), 1);
      assert.equal(await page.locator('.history-step').count(), 2);
      await page.getByRole('textbox', { name: '绘制指令' }).fill('调整配色');
      await button('发送修改').click();
      await page.waitForFunction(async () => (await window.workbench.tasks())[0]?.phase === 'drawing');
      await mock('finish', ['completed']);
      await button('另存 v2 原始 SVG').waitFor();
      assert.equal(await electron.evaluate(() => globalThis.inkframeDrawingMock.lastModel), 'gpt-6.2-sol');
      assert.deepEqual(await page.locator('.history-model').allTextContents(), ['6.2 Sol', '6.2 Sol']);
      await button('绘制记录').click();
      assert.match(await page.locator('.timeline-model').innerText(), /gpt-6.2-sol/);
      assert.equal(await page.locator('.history-group').count(), 2);
      assert.match(await page.locator('.history-caption').first().innerText(), /V1/);
      const older = page.locator('.history-group').last();
      if (await older.locator('.history-heading').getAttribute('aria-expanded') === 'false') await older.locator('.history-heading').click();
      await older.getByRole('button', { name: '成品', exact: true }).click();
      await button('从 v1 继续').click();
      await page.getByRole('textbox', { name: '绘制指令' }).fill('从初版调整线条');
      await button('发送修改').click();
      await page.waitForFunction(async () => (await window.workbench.tasks())[0]?.phase === 'drawing');
      await mock('finish', ['completed']);
      await button('另存 v3 原始 SVG').waitFor();
      assert.match(await page.locator('.history-caption').first().innerText(), /V1/);
      await page.locator('.drawing-connection.finished').waitFor();
      await page.getByRole('textbox', { name: '绘制指令' }).fill('调整阴影');
      await button('发送修改').click();
      await phase('绘制修改稿');
      await mock('finish', ['failed', false, 'usageLimitExceeded']);
      await page.locator('.drawing-connection.error').getByText('已暂停', { exact: true }).waitFor();
      await page.locator('.panel-tabs button[aria-pressed=true]').filter({ hasText: '图层' }).waitFor();
      assert.match(await page.locator('.drawing-connection.error').innerText(), /额度或余额不足/);
      await page.reload();
      await page.locator('.drawing-connection.error').getByText(/额度或余额不足/).waitFor();
      assert.ok(await button('Codex 模型与推理').isDisabled());
      await button('继续').click();
      await page.locator('.timeline-model').filter({ hasText: '绘制模型：gpt-6.2-sol' }).waitFor();
      await page.locator('.history-group.live .history-model').filter({ hasText: '6.2 Sol' }).waitFor();
      await ready();
      await mock('finish', ['completed', false, null, false, { status: 'pass', notes: '核对完成。' }]);
      await button('另存 v4 原始 SVG').waitFor();
      assert.equal(await electron.evaluate(() => globalThis.inkframeDrawingMock.lastModel), 'gpt-6.2-sol');
      assert.equal(await electron.evaluate(() => globalThis.inkframeDrawingMock.efforts.at(-1)), 'low');
      const saved = await page.evaluate(async () => (await window.workbench.projects()).find(item => item.name === '版本留稿'));
      assert.equal(saved.versions[0].model, 'gpt-6.2-sol');
      assert.equal(saved.versions[1].model, 'gpt-6.2-sol');
      const record = await page.evaluate(async id => (await window.workbench['drawing-history']({ id })).find(g => g.number === 4), saved.id);
      assert.equal(record.model, 'gpt-6.2-sol');
      assert.equal(record.steps[0].model, 'gpt-6.2-sol');
      assert.ok(await page.locator('.history-tree').evaluate(el => el.scrollWidth <= el.clientWidth));
      if (process.env.INKFRAME_HISTORY_SCREENSHOT) {
        await page.evaluate(() => { document.documentElement.dataset.palette = 'berry'; });
        await page.locator('.history-group').last().locator('.history-heading').click();
        const bounds = await page.locator('.history-title').boundingBox();
        const bottom = await page.locator('.history-group').last().boundingBox();
        await page.screenshot({ path: process.env.INKFRAME_HISTORY_SCREENSHOT,
          clip: { ...bounds, height: bottom.y + bottom.height + 5 - bounds.y } });
      }
      assert.deepEqual(errors, []);
      await button('历史草稿空间').click();
      const storage = page.locator('.draft-storage');
      await storage.locator('.storage-versions input').first().check();
      await storage.getByText(/清理所选/).click();
      if (process.env.INKFRAME_STORAGE_SCREENSHOT) await page.screenshot({ path: process.env.INKFRAME_STORAGE_SCREENSHOT });
      await storage.getByText('确认永久清理').click();
      await storage.waitFor({ state: 'detached' });
      assert.ok(await page.evaluate(async ([id, version]) => !!(await window.workbench.view({ id, version })).svg, [saved.id, saved.versions[0].id]));
      assert.deepEqual(errors, []);
      console.log('Verified grouped drafts, exact SVG downloads, pinned preview, repeated comparisons, reconnection, pause, restart, resume, cleanup and V2.');
      return;
    }
    if (process.env.INKFRAME_TEST_GAP_LIMIT) {
      // Deterministic failure case for the safety net: keep returning "pass"
      // without ever repairing the visible seam. Use real renderer and disk.
      const { digest } = require('../desktop/drawing-review.cjs');
      const webp = path.join(folder, 'seam.webp');
      const encoded = await page.evaluate(() => {
        const canvas = document.createElement('canvas');
        canvas.width = canvas.height = 510;
        const ctx = canvas.getContext('2d');
        ctx.fillStyle = 'orange';
        ctx.fillRect(0, 0, 510, 510);
        ctx.clearRect(245, 0, 15, 100);
        return canvas.toDataURL('image/webp').split(',')[1];
      });
      await fs.writeFile(webp, Buffer.from(encoded, 'base64'));
      await electron.evaluate(({ dialog }, file) => {
        globalThis.inkframeDrawingMock.parallel = true;
        dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [file] });
      }, webp);
      await button('新建项目').click();
      await button('场景').click();
      const name = '补绘上限校验';
      await page.getByRole('textbox', { name: '项目名称' }).fill(name);
      await button('创建项目').click();
      await heading(name).waitFor();
      await button('导入').click();
      await button('选择文件').click();
      await button('开始绘制').click();
      const current = () => page.evaluate(async name => (await window.workbench.projects()).find(p => p.name === name), name);
      const nextTurn = async previous => {
        for (let n = 0; n < 180; n++) {
          const next = await electron.evaluate(() => Object.values(globalThis.inkframeDrawingMock.turns).at(-1));
          if (next && next.id !== previous) return next;
          await new Promise(resolve => setTimeout(resolve, 40));
        }
        assert.fail('Expected another drawing turn');
      };
      let turn = await nextTurn();
      const svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 510 510">'
        + '<g id="left"><rect width="245" height="510" fill="orange"/></g>'
        + '<g id="right"><rect x="260" width="250" height="510" fill="blue"/></g></svg>';
      const rendered = await electron.evaluate((_, svg) => globalThis.inkframeDrawingMock.render({ svg }), svg);
      assert.match(rendered.contentItems[0].text, /缺口的 SVG 坐标/);
      const pass = () => mock('finish', ['completed', false, null, false,
        { status: 'pass', notes: '模型未发现缺口。', svgHash: digest(svg) }]);
      for (const round of [1, 2]) {
        await pass();
        turn = await nextTurn(turn.id);
        const input = turn.items[0].content;
        assert(input[0].text.includes('第 ' + round + '/2 轮透明缺口补绘'));
        assert(input.some(item => item.path?.endsWith('gap-0.png')));
        assert.equal((await current()).drawingRetry.coverageRepairs, round);
        assert.equal((await current()).versions.length, 0);
        if (round === 1) {
          await button('暂停生成').click();
          await button('继续').waitFor();
          const paused = await current();
          assert.equal(paused.drawingRetry.coverageRepairs, 1);
          assert.equal(paused.drawingRetry.review, 'inspect');
          // Damaged recovery copy must be reconstructed from the saved step.
          await fs.writeFile(path.join(folder, 'projects', paused.id, 'recovery', paused.drawingRetry.candidate), '<svg/>');
          await button('继续').click();
          turn = await nextTurn(turn.id);
          assert.equal(await fs.readFile(path.join(turn.cwd, 'candidate.svg'), 'utf8'), svg);
          assert(turn.items[0].content[0].text.includes('第 1/2 轮透明缺口补绘'));
        }
      }
      await pass();
      await button('继续精修').waitFor();
      await page.locator('.drawing-connection.attention').getByText(/透明缺口/).waitFor();
      const final = await current();
      assert.equal(final.drawingRetry, undefined);
      assert.equal(final.versions.length, 1);
      assert.equal(final.versions[0].coverageRepairs, 2);
      assert.equal(final.versions[0].review.status, 'needs_work');
      assert.equal(final.versions[0].review.svgHash, digest(svg));
      assert.equal(final.versions[0].review.diagnostics.coverage.gapCount, 1);
      assert.equal(final.versions[0].review.diagnostics.coverage.gapPixels, 15 * 410);
      assert.equal((await page.evaluate(() => window.workbench.tasks())).length, 0);
      await button('任务中心').click();
      const center = page.getByRole('dialog', { name: '任务中心' });
      await center.locator('.task-state').filter({ hasText: '待精修' }).waitFor();
      assert.deepEqual(errors, []);
      console.log('Verified two repair rounds, interrupted inspection, restored candidate, final needs-work status and no outstanding requests.');
      return;
    }
    if (process.env.INKFRAME_TEST_RECOVERY_ONLY) {
      await electron.evaluate(() => { globalThis.inkframeDrawingMock.parallel = true; });
      const id = await page.evaluate(async file => {
        const api = window.workbench;
        const project = await api.create({ type: 'prop', name: '断线续画校验' });
        await api.reference({ id: project.id, file });
        await api.run({ id: project.id, model: 'gpt-6.2-sol', prompt: '' });
        return project.id;
      }, demoReference);
      const project = () => page.evaluate(async id => (await window.workbench.projects()).find(p => p.id === id), id);
      const turns = () => electron.evaluate(() => Object.values(globalThis.inkframeDrawingMock.turns));
      const fail = () => electron.evaluate(() => globalThis.inkframeDrawingMock.finish('failed', true, 'responseStreamDisconnected'));
      const proceed = () => page.evaluate(id => window.workbench.continue({ id }), id);
      const idle = async () => {
        for (let attempt = 0; attempt < 100; attempt++) {
          if (!(await page.evaluate(() => window.workbench.tasks())).length) return;
          await new Promise(resolve => setTimeout(resolve, 50));
        }
        assert.fail('Drawing did not finish');
      };
      await fail();
      await idle();
      const empty = (await project()).drawingRetry;
      assert.equal(empty.requiresContinuation, true);
      assert.equal(empty.autoResume, false);
      assert.equal((await turns()).length, 1);
      await proceed();
      const second = (await turns()).at(-1);
      assert.equal(second.thread, empty.thread);
      const svg = await fs.readFile(demoSvg, 'utf8');
      await electron.evaluate((_, svg) => globalThis.inkframeDrawingMock.render({ svg, previewOnly: true }), svg);
      await fail();
      await page.waitForFunction(async () => (await window.workbench.tasks())[0]?.waitPhase === 'retrying');
      await assert.rejects(page.evaluate(id => window.workbench['project-effort']({
        id, model: 'gpt-6.3-astra', effort: 'high',
      }), id), /等待/);
      await page.evaluate(id => window.workbench.continue({ id, model: 'gpt-6.3-astra', effort: 'low' }), id);
      for (let attempt = 0; attempt < 100 && (await turns()).length < 3; attempt++) {
        await new Promise(resolve => setTimeout(resolve, 50));
      }
      const resumed = (await turns()).at(-1);
      assert.equal(await electron.evaluate(() => globalThis.inkframeDrawingMock.lastModel), 'gpt-6.2-sol');
      assert.equal(resumed.thread, second.thread);
      assert.notEqual(resumed.id, second.id);
      assert.match(resumed.items[0].content[0].text, /candidate\.svg/);
      assert.doesNotMatch(resumed.items[0].content[0].text, /从附图新绘制|本轮 Skill 正文/);
      assert.equal(await fs.readFile(path.join(resumed.cwd, 'candidate.svg'), 'utf8'), svg);
      await electron.evaluate(() => globalThis.inkframeDrawingMock.finish('completed'));
      await idle();
      assert.equal((await project()).versions.length, 1);
      assert.equal((await project()).versions[0].model, 'gpt-6.2-sol');
      console.log('Verified recovery from a disconnect with and without a draft.');
      return;
    }
    if (!process.env.INKFRAME_DRAWING_PROGRESS_ONLY) {
      await button('项目操作 橘子微笑').click();
      await button('重命名 橘子微笑').click();
      const name = page.getByRole('textbox', { name: '项目名称' });
      await name.fill('放弃改名');
      await name.press('Escape');
      await heading('橘子微笑').waitFor();
      await button('项目操作 橘子微笑').click();
      await button('重命名 橘子微笑').click();
      await name.fill('  橘子校验项目  ');
      await name.press('Enter');
      await heading('橘子校验项目').waitFor();
      await page.getByText('8 个对象图层').waitFor();

      await button('对照').click();
      const reference = page.getByAltText('参考图', { exact: true });
      const referenceSrc = await reference.getAttribute('src');
      const original = await source();
      const originalPixel = await pixel(245, 334);
      await button('橘子轮廓').click();
      assert.match(await source(), /<g id="fruit"[^>]+filter="url\(#inkframe-selection\)"/);
      assert.notDeepEqual(await pixel(245, 334), originalPixel);
      assert.equal(await reference.getAttribute('src'), referenceSrc);
      await button('展开 橘子轮廓').click();
      await button('展开 分组 1').click();
      const before = await pixel(381, 342);
      await button('圆形 6').click();
      assert.match(await source(), /<circle cx="381"[^>]+filter="url\(#inkframe-selection\)"/);
      assert.notDeepEqual(await pixel(381, 342), before);

      const grip = button('拖动 果梗与叶子');
      const target = page.locator('.layer-row').filter({ has: button('右眼') });
      const bounds = await target.boundingBox();
      const adjacent = page.locator('.layer-row').filter({ has: button('左眼') });
      const adjacentBounds = await adjacent.boundingBox();
      const noOp = page.waitForFunction(() => document.querySelectorAll('.drop-below').length === 0);
      await grip.dragTo(adjacent, { targetPosition: { x: 65, y: adjacentBounds.height - 4 } });
      await noOp;
      await grip.waitFor();
      const draft = page.getByText('图层更改未保存');
      assert.equal(await draft.count(), 0);
      await grip.dragTo(target, { targetPosition: { x: 65, y: Math.min(5, bounds.height / 4) } });
      await draft.waitFor();
      assert.ok((await order()).indexOf('果梗与叶子') < (await order()).indexOf('右眼'));
      await button('删除 圆形 6').click();
      await button('圆形 6').waitFor({ state: 'detached' });
      assert.doesNotMatch(await source(), /cx="381"/);
      await button('撤销图层编辑').click();
      await button('圆形 6').waitFor();
      await button('删除 腮红').click();
      await button('腮红').waitFor({ state: 'detached' });
      assert.ok(await button('导出作品').isDisabled());
      await electron.evaluate(({ BrowserWindow, dialog }) => {
        globalThis.inkframeUnloadCount = 0;
        dialog.showMessageBoxSync = () => { globalThis.inkframeUnloadCount++; return 0; };
        BrowserWindow.getAllWindows()[0].webContents.reload();
      });
      for (let attempt = 0; attempt < 30; attempt++) {
        if (await electron.evaluate(() => globalThis.inkframeUnloadCount)) break;
        await new Promise(resolve => setTimeout(resolve, 50));
      }
      assert.equal(await electron.evaluate(() => globalThis.inkframeUnloadCount), 1);
      await draft.waitFor();
      await button('连接设置').click();
      await button('存储').click();
      assert.ok(await button('选择文件夹').isDisabled());
      await button('关闭').click();
      await button('放弃图层更改').click();
      await draft.waitFor({ state: 'detached' });
      assert.equal(await source(), original);

      await button('拖动 果梗与叶子').press('ArrowUp');
      await draft.waitFor();
      await button('删除 腮红').click();
      await button('腮红').waitFor({ state: 'detached' });
      const pending = await source();
      await button('保存').click();
      await button('另存 v2 原始 SVG').waitFor();
      await page.getByText('7 个对象图层').waitFor();
      assert.equal(await source(), pending);
      const sample = page.locator('.history-group').filter({ hasText: '内置示例' });
      if (await sample.locator('.history-heading').getAttribute('aria-expanded') === 'false') await sample.locator('.history-heading').click();
      await sample.getByRole('button', { name: '成品', exact: true }).click();
      await page.getByText('8 个对象图层').waitFor();
      assert.equal(await source(), original);
      await page.locator('.history-group').filter({ hasText: '图层编辑' }).getByRole('button', { name: '成品', exact: true }).click();
      await page.getByText('7 个对象图层').waitFor();

      const output = path.join(folder, 'edited.svg');
      await electron.evaluate(({ dialog }, filePath) => {
        dialog.showSaveDialog = async () => ({ canceled: false, filePath });
      }, output);
      await button('橘子轮廓').click();
      await button('导出作品').click();
      await page.getByRole('dialog', { name: '导出作品' }).getByRole('radio', { name: 'SVG 1.1' }).check();
      await page.getByRole('dialog', { name: '导出作品' }).getByRole('button', { name: '导出 SVG 1.1', exact: true }).click();
      await page.getByText('SVG 已导出').waitFor();
      const { readSvg } = require('../desktop/svg.cjs');
      const exported = readSvg(await fs.readFile(output, 'utf8'));
      assert.deepEqual(exported.layers, readSvg(pending).layers);
      assert.equal(exported.root.getAttribute('version'), '1.1');
      assert.equal(exported.root.hasAttribute('width'), false);
      assert.equal(exported.root.hasAttribute('height'), false);
      await electron.close();
      await launch();
      await heading('橘子校验项目').waitFor();
      await page.getByText('7 个对象图层').waitFor();
      assert.equal(await source(), pending);
      console.log('Verified rename, visual highlighting, drag, keyboard reorder, delete, undo, discard, version history, reopen and SVG export.');
    }

    await button('新建项目').click();
    await button('道具').click();
    await page.getByRole('textbox', { name: '项目名称' }).fill('绘制进度校验');
    await button('创建项目').click();
    await heading('绘制进度校验').waitFor();
    await electron.evaluate(({ dialog }, file) => {
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [file] });
    }, demoReference);
    await button('导入').click();
    await button('选择文件').click();
    await button('开始绘制').click();
    await phase('连接绘制会话');
    await electron.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1000, 690));
    await page.waitForFunction(() => {
      const node = document.querySelector('.drawing-log');
      if (!node) return false;
      const bounds = node.getBoundingClientRect();
      const panel = node.closest('.inspector').getBoundingClientRect();
      return bounds.left >= panel.left - 1 && bounds.right <= panel.right + 1 && bounds.bottom <= panel.bottom + 1;
    });
    const waiting = page.locator('.canvas-loading');
    await waiting.waitFor();
    await button('对照').click();
    await page.locator('.artboard').getByAltText('参考图').evaluate(img => img.decode());
    await waiting.waitFor();
    await mock('connect');
    await phase('绘制主要轮廓');
    let draftPreview = page.getByAltText('绘制草稿');
    await waiting.waitFor();
    const latestTurn = () => electron.evaluate(() => {
      const { id, cwd } = Object.values(globalThis.inkframeDrawingMock.turns).at(-1);
      return { id, cwd };
    });
    const firstTurn = await latestTurn();
    let stage = firstTurn.cwd;
    let draftFile = path.join(stage, 'progress.svg');
    await fs.writeFile(draftFile, '<svg/>');
    await waiting.waitFor();
    const first = await fs.readFile(demoSvg, 'utf8');
    const render = args => electron.evaluate((_, params) => globalThis.inkframeDrawingMock.render(params), args);
    const firstPreview = await render({ svg: first, previewOnly: true });
    assert.equal(firstPreview.success, true);
    await draftPreview.waitFor();
    await draftPreview.evaluate(img => img.decode());
    await phase('完善草稿');
    await button('初稿').waitFor();
    assert.equal(await button('另存 v1 原始 SVG').count(), 0);
    await assert.rejects(fs.access(path.join(stage, 'result.svg')), { code: 'ENOENT' });
    const draftHash = firstPreview.contentItems[0].text.match(/[a-f0-9]{64}/)[0];
    assert.equal(JSON.parse(firstPreview.contentItems[0].text.split('\n')[0]).nextAction, 'end_turn');
    await mock('finish', ['completed', false, null, false, { stage: 'draft', svgHash: draftHash }]);
    for (let i = 0; i < 120; i++) {
      const current = await latestTurn();
      if (current.id !== firstTurn.id) { stage = current.cwd; break; }
      await page.waitForTimeout(50);
    }
    assert.notEqual(stage, firstTurn.cwd);
    draftFile = path.join(stage, 'progress.svg');
    assert.equal(await fs.readFile(path.join(stage, 'candidate.svg'), 'utf8'), first);
    const rejectedRender = async (args, pattern) => {
      const response = await render(args);
      assert.equal(response.success, false);
      assert.match(response.contentItems[0].text, pattern);
    };
    const patch = { baseHash: draftHash, previewOnly: true, replacements: [
      '<g id="paper" aria-label="paper-update"><rect width="510" height="510" fill="#fff"/></g>',
    ] };
    const more = await render(patch);
    const latest = more.contentItems[0].text.match(/[a-f0-9]{64}/)[0];
    assert.notEqual(latest, draftHash);
    await page.waitForFunction(() => document.querySelector('img[alt="绘制草稿"]')?.src.includes('paper-update'));
    const savedProgress = await fs.readFile(draftFile, 'utf8');
    assert.equal(require('../desktop/drawing-review.cjs').digest(savedProgress), latest);
    await rejectedRender(patch, /底稿已更新/);
    await rejectedRender({ ...patch, baseHash: latest,
      replacements: ['<g id="paper"><rect width="10" height="10" fill="url(#missing)"/></g>'] }, /缺少 SVG 引用/);
    assert.equal(await fs.readFile(draftFile, 'utf8'), savedProgress);
    await assert.rejects(fs.access(path.join(stage, 'result.svg')), { code: 'ENOENT' });
    const revisedDraft = first.replace('</svg>', '<g id="progress-test"><rect width="5" height="5"/></g></svg>');
    assert.equal((await render({ svg: revisedDraft, previewOnly: true })).success, true);
    await page.waitForFunction(() => document.querySelector('img[alt="绘制草稿"]')?.src.includes('progress-test'));
    assert.ok(await button('导出作品').isDisabled());
    if (process.env.INKFRAME_DRAWING_PROGRESS_ONLY && process.platform === 'win32') {
      await electron.evaluate(() => { globalThis.inkframeDrawingMock.crashScreenshot = true; });
      await rejectedRender({ svg: revisedDraft }, /进程异常退出/);
      assert.equal(await fs.readFile(path.join(stage, 'result.svg'), 'utf8'), revisedDraft);
      assert.equal((await render({})).success, true);
    }
    await button('参考图').click();
    await draftPreview.waitFor({ state: 'detached' });
    await button('成品').click();
    await draftPreview.waitFor();
    await button('暂停生成').click();
    await page.locator('.drawing-connection.paused').waitFor();
    const paused = page.getByRole('region', { name: '绘制进度' });
    await paused.getByText('已暂停', { exact: true }).waitFor();
    assert.equal(await paused.getAttribute('data-active'), 'false');
    assert.equal(await page.locator('.drawing-pen,.resting-pen').count(), 0);
    await result().waitFor();
    assert.equal(await button('导出作品').isEnabled(), true);
    assert.ok((await source()).includes('progress-test'));
    assert.equal(await button('草稿预览').count(), 0);
    // Pausing always resumes the same work. Even an invalid submission must
    // leave the previous valid candidate available on the next Continue.
    const continueDraft = async () => {
      const previous = await electron.evaluate(() => Object.keys(globalThis.inkframeDrawingMock.turns).at(-1));
      await button('继续').click();
      await draftPreview.waitFor();
      for (let n = 0; n < 120; n++) {
        const turn = await electron.evaluate(() => Object.values(globalThis.inkframeDrawingMock.turns).at(-1));
        if (turn.id !== previous) {
          assert.equal(await fs.readFile(path.join(turn.cwd, 'candidate.svg'), 'utf8'), revisedDraft);
          return;
        }
        await new Promise(resolve => setTimeout(resolve, 50));
      }
      assert.fail('Continue did not open a new turn');
    };
    await continueDraft();
    await mock('finish', ['completed', true]);
    await page.locator('.draft-error').waitFor();
    await page.locator('.drawing-log').waitFor({ state: 'detached' });
    await waiting.waitFor({ state: 'detached' });
    {
      const projects = await page.evaluate(() => window.workbench.projects());
      const retained = projects.find(project => project.name === '绘制进度校验');
      assert.equal(retained.versions.length, 0);
      assert.ok(retained.drawingRetry.candidate);
      assert.equal(await fs.readFile(path.join(folder, 'projects', retained.id, 'recovery', retained.drawingRetry.candidate), 'utf8'), revisedDraft);
    }
    await continueDraft();
    await page.waitForFunction(() => {
      const node = document.querySelector('.drawing-log');
      if (!node) return false;
      const region = node.closest('.inspector').getBoundingClientRect();
      const bounds = node.getBoundingClientRect();
      return bounds.left >= region.left - 1 && bounds.right <= region.right + 1 && bounds.bottom <= region.bottom + 1;
    });
    await mock('finish', ['completed']);
    await phase('校验并保存');
    await mock('validate');
    await savedVersion(1);
    if (process.env.INKFRAME_DRAWING_PROGRESS_ONLY) {
      const selector = button('Codex 模型与推理');
      assert.match(await selector.getAttribute('title'), /6.2 Sol · 高.*锁定/);
      await selector.press('ArrowDown');
      assert.equal(await page.locator('[data-model]').count(), 0);
      const options = page.getByRole('menuitemradio');
      assert.deepEqual(await options.allTextContents(), ['低', '中', '高', '极高']);
      assert.equal(await options.nth(2).getAttribute('aria-checked'), 'true');
      assert.ok(await options.nth(2).evaluate(option => document.activeElement === option));
      await page.keyboard.press('Escape');
      assert.equal(await selector.getAttribute('aria-expanded'), 'false');
      assert.equal(await selector.evaluate(trigger => document.activeElement === trigger), true);
      await selector.click();
      await page.locator('.project-heading').click();
      assert.equal(await selector.getAttribute('aria-expanded'), 'false');
      await selector.click();
      await page.getByRole('menuitemradio', { name: '低', exact: true }).click();
      await page.locator('.model-trigger-effort').filter({ hasText: '低' }).waitFor();
      assert.match(await selector.getAttribute('title'), /6.2 Sol · 低.*锁定/);
      await page.getByRole('textbox', { name: '绘制指令' }).fill('验收成品栏的版本切换');
      await button('发送修改').click();
      await phase('绘制修改稿');
      await mock('finish', ['completed']);
      await phase('校验并保存');
      await mock('validate');
      await savedVersion(2);
      assert.equal(await page.locator('.history-group').count(), 2);
      await openFirstVersion();
      await page.locator('.version-tag').getByText('v1', { exact: true }).waitFor();
      const efforts = await electron.evaluate(() => globalThis.inkframeDrawingMock.efforts);
      assert.equal(efforts[0], 'high');
      assert.equal(efforts.at(-1), 'low');
      await page.reload();
      await page.locator('.model-trigger[title^="6.2 Sol · 低"][title*="锁定"]').waitFor();
      assert.deepEqual(errors, []);
      console.log('Verified staged previews, persistent draft recovery after cancellation, failure, and browsing two saved versions at narrow width.');
      return;
    }

    await page.getByText('8 个对象图层').waitFor();
    await button('展开 橘子轮廓').click();
    await button('展开 分组 1').click();
    await button('圆形 6').click();
    await page.getByRole('textbox', { name: '绘制指令' }).fill('验证子路径选中时仍可进行绘制');
    await button('发送修改').click();
    await phase('绘制修改稿');
    await mock('finish', ['completed']);
    await phase('校验并保存');
    await mock('validate');
    await savedVersion(2);
    console.log('Verified drawing progress at normal and narrow widths, cancellation, invalid-file handling, saving, and redraw with a child path selected.');

    await electron.evaluate(() => { globalThis.inkframeDrawingMock.parallel = true; });
    const state = () => electron.evaluate(() => {
      const { turns, calls } = globalThis.inkframeDrawingMock;
      return { turns: Object.values(turns).map(({ id, thread, status, cwd }) => ({ id, thread, status, cwd })), calls };
    });
    const createProject = async (name, type = '道具') => {
      await button('新建项目').click();
      await button(type).click();
      await page.getByRole('textbox', { name: '项目名称' }).fill(name);
      await button('创建项目').click();
      await heading(name).waitFor();
      const id = await page.evaluate(async name => (await window.workbench.projects()).find(item => item.name === name).id, name);
      await page.evaluate(({ id, file }) => window.workbench.reference({ id, file }), { id, file: demoReference });
      return id;
    };
    const projectState = id => page.evaluate(async id => (await window.workbench.projects()).find(item => item.id === id), id);
    const waitPhase = async (id, expected) => {
      for (let i = 0; i < 150; i++) {
        const task = await page.evaluate(async id => (await window.workbench.tasks()).find(task => task.id === id), id);
        if ((task?.waitPhase || task?.phase) === expected) return task;
        await new Promise(resolve => setTimeout(resolve, 40));
      }
      assert.fail('Drawing phase not reached: ' + expected);
    };
    const batch = [];
    for (let index = 0; index < 11; index++) {
      const id = await createProject('并行项目 ' + index);
      batch.push(id);
      if (index < 10) await page.evaluate(id => window.workbench.run({ id, prompt: '', model: 'gpt-6.2-sol' }), id);
    }
    await page.getByText('绘制 10/10', { exact: true }).waitFor();
    await page.evaluate(id => window.workbench.run({ id, prompt: '', model: 'gpt-6.2-sol' }), batch[10]);
    await page.locator('.queue-detail').getByText(/当前第 1 位/).waitFor();
    await button('取消排队').click();
    const pendingTurns = (await state()).turns.filter(turn => turn.status === 'inProgress');
    assert.equal(pendingTurns.length, 10);
    assert.equal(new Set(pendingTurns.map(turn => turn.thread)).size, 10);
    const finishTurn = (turn, ...args) => electron.evaluate((_, { id, args }) =>
      globalThis.inkframeDrawingMock.finishById[id](...args), { id: turn.id, args });
    const finishTwoStages = async turn => {
      await finishTurn(turn, 'completed');
      for (let i = 0; i < 120; i++) {
        const next = (await state()).turns.find(item => item.thread === turn.thread && item.status === 'inProgress' && item.id !== turn.id);
        if (next) {
          assert.equal(await fs.readFile(path.join(next.cwd, 'candidate.svg'), 'utf8'), first);
          await finishTurn(next, 'completed');
          return;
        }
        await page.waitForTimeout(50);
      }
      assert.fail('Missing refinement turn for ' + turn.thread);
    };
    const turnFor = id => pendingTurns.find(turn => turn.cwd.includes(id));
    await fs.copyFile(demoSvg, path.join(turnFor(batch[0]).cwd, 'result.svg'));
    await page.getByRole('button', { name: /^并行项目 0/ }).click();
    await draftPreview.waitFor();
    await page.getByRole('button', { name: /^并行项目 1(?!0)/ }).click();
    await waiting.waitFor();
    await draftPreview.waitFor({ state: 'detached' });
    await page.getByRole('button', { name: /^并行项目 10/ }).click();
    for (const id of batch.slice(5, 10)) await page.evaluate(id => window.workbench.stop({ id }), id);
    await page.evaluate(id => window.workbench.stop({ id }), batch[1]);
    await finishTwoStages(turnFor(batch[4]));
    await page.getByText('绘制 3/10', { exact: true }).waitFor();
    await heading('并行项目 10').waitFor();
    assert.equal((await projectState(batch[1])).drawingRetry.reason, 'interrupted');
    assert.equal((await projectState(batch[4])).versions[0].thread, turnFor(batch[4]).thread);

    await finishTurn(turnFor(batch[2]), 'failed', false, 'usageLimitExceeded');
    await page.getByText('绘制 2/10', { exact: true }).waitFor();
    assert.equal((await projectState(batch[2])).drawingRetry.reason, 'quota');
    const quotaThread = turnFor(batch[2]).thread;
    await finishTwoStages(turnFor(batch[3]));
    await finishTurn(turnFor(batch[0]), 'failed', false, 'responseStreamDisconnected');
    await waitPhase(batch[0], 'retrying');
    const originalTemporary = turnFor(batch[0]).thread;
    let retried;
    for (let index = 0; index < 60 && !retried; index++) {
      retried = (await state()).turns.find(turn => turn.thread === originalTemporary && turn.status === 'inProgress');
      if (!retried) await new Promise(resolve => setTimeout(resolve, 50));
    }
    assert.ok(retried);
    assert.notEqual(retried.id, turnFor(batch[0]).id);
    assert.equal(await fs.readFile(path.join(retried.cwd, 'candidate.svg'), 'utf8'), await fs.readFile(demoSvg, 'utf8'));
    await electron.evaluate(() => globalThis.inkframeDrawingMock.notifyError('responseStreamDisconnected', true));
    await waitPhase(batch[0], 'reconnecting');
    assert.equal((await state()).turns.filter(turn => turn.thread === originalTemporary).length, 2);
    await finishTurn(retried, 'completed', false, null, false, { status: 'pass', notes: '测试稿已完成对照。' });
    await page.locator('.project-drawing-count').waitFor({ state: 'detached' });
    assert.equal((await state()).turns.filter(turn => turn.thread === quotaThread).length, 1);
    assert.equal((await projectState(batch[2])).versions.length, 0);

    // A real Codex thread persists its completed turns across app restarts.
    // Keep this thread's history available to the reconciliation code.
    const persisted = await electron.evaluate((_, thread) => {
      const { turns, next } = globalThis.inkframeDrawingMock;
      return { turns: Object.fromEntries(Object.entries(turns).filter(([, turn]) => turn.thread === thread)), next };
    }, quotaThread);
    await electron.close();
    await launch();
    draftPreview = page.getByAltText('绘制草稿');
    await electron.evaluate((_, persisted) => Object.assign(globalThis.inkframeDrawingMock, persisted, { parallel: true }), persisted);
    await page.getByRole('button', { name: /^并行项目 2/ }).click();
    await heading('并行项目 2').waitFor();
    await button('继续').click();
    await phase('对照与修订');
    await page.waitForFunction(() => document.querySelector('[aria-label="暂停生成"]')?.disabled === false);
    for (let index = 0; index < 100 && (await state()).turns.length < 2; index++) {
      await new Promise(resolve => setTimeout(resolve, 50));
    }
    let current = (await state()).turns.at(-1);
    assert.equal(current.thread, quotaThread);
    assert.ok((await state()).calls.some(([method, thread]) => method === 'thread/resume' && thread === quotaThread));
    assert.ok(!(await state()).calls.some(([method]) => method === 'thread/start'));
    await finishTurn(current, 'completed', false, null, false, { status: 'pass', notes: '测试稿已完成对照。' });
    await savedVersion(1);
    assert.equal((await projectState(batch[2])).drawingRetry, undefined);

    await electron.evaluate(() => { globalThis.inkframeDrawingMock.loseNextResponse = true; });
    await page.getByRole('textbox', { name: '绘制指令' }).fill('模拟 Codex 已收单但响应丢失');
    await button('发送修改').click();
    await phase('绘制修改稿');
    for (let index = 0; index < 50 && (await state()).turns.length < 3; index++) {
      await new Promise(resolve => setTimeout(resolve, 25));
    }
    current = (await state()).turns.at(-1);
    await finishTurn(current, 'completed', false, null, true);
    await mock('dropResponse');
    await savedVersion(2);
    assert.equal((await state()).turns.length, 3);
    assert.equal((await projectState(batch[2])).versions[0].turn, current.id);

    await openFirstVersion();
    await button('从 v1 继续').click();
    await page.getByRole('textbox', { name: '绘制指令' }).fill('从旧版分支');
    await button('发送修改').click();
    await phase('绘制修改稿');
    for (let i = 0; i < 100 && (await state()).turns.length < 4; i++) await new Promise(resolve => setTimeout(resolve, 25));
    current = (await state()).turns.at(-1);
    assert.equal(current.thread, quotaThread);
    assert.equal(await fs.readFile(path.join(current.cwd, 'base.svg'), 'utf8'), await fs.readFile(demoSvg, 'utf8'));
    await finishTurn(current, 'completed');
    await savedVersion(3);
    const savedBranch = await page.waitForFunction(async id => {
      const project = (await window.workbench.projects()).find(item => item.id === id);
      return project?.versions[0]?.number === 3 && project;
    }, batch[2]);
    const branch = await savedBranch.jsonValue();
    assert.equal(branch.versions.length, 3);
    assert.equal(branch.versions[0].parent, branch.versions[2].id);
    assert.equal(branch.versions[1].thread, quotaThread);

    const exhausted = await createProject('重试次数校验');
    const startDraw = id => page.evaluate(id => window.workbench.run({ id, prompt: '', model: 'gpt-6.2-sol' }), id);
    await startDraw(exhausted);
    const retryThread = (await state()).turns.at(-1).thread;
    // The local connection waits for explicit continuation when the failed
    // turn produced no valid SVG. With a draft it can reconnect automatically.
    await finishTurn((await state()).turns.at(-1), 'failed', true, 'serverOverloaded');
    await page.locator('.draft-error').waitFor();
    assert.equal((await state()).turns.filter(turn => turn.thread === retryThread).length, 1);
    assert.equal((await projectState(exhausted)).drawingRetry.reason, 'temporary');
    assert.equal((await projectState(exhausted)).drawingRetry.requiresContinuation, true);
    await page.evaluate(id => window.workbench.continue({ id }), exhausted);
    await finishTurn((await state()).turns.at(-1), 'failed', false, 'responseStreamDisconnected');
    const stoppedWhileWaiting = await page.evaluate(async id => {
      for (let i = 0; i < 100; i++) {
        const task = (await window.workbench.tasks()).find(item => item.id === id);
        if (task?.waitPhase === 'retrying') {
          await window.workbench.stop({ id });
          return true;
        }
        await new Promise(resolve => setTimeout(resolve, 25));
      }
      return false;
    }, exhausted);
    assert(stoppedWhileWaiting);
    await page.locator('.drawing-connection.paused').waitFor();
    assert.equal((await state()).turns.filter(turn => turn.thread === retryThread).length, 2);

    const portrait = await createProject('视觉复核与续接', '表情');
    await electron.evaluate(() => {
      globalThis.inkframeDrawingMock.paginatedHistory = true;
      globalThis.inkframeDrawingMock.dropNextSubmission = true;
    });
    await startDraw(portrait);
    await waitPhase(portrait, 'retrying');
    await waitPhase(portrait, 'drawing');
    await button('成品').click();
    const initial = (await state()).turns.at(-1);
    assert.ok(initial.cwd.includes(portrait));
    const request = id => electron.evaluate((_, id) => globalThis.inkframeDrawingMock.turns[id].items[0].content, id);
    assert.ok(!(await request(initial.id))[0].text.includes('无需运行命令'));
    const artwork = (await fs.readFile(demoSvg, 'utf8'))
      .replace('id="paper"', 'id="skin-base"').replace('inkscape:label="背景纸"', 'inkscape:label="肤色底"');
    await finishTurn(initial, 'completed', false, null, false, null, artwork);
    const waitForNext = async after => {
      // Include time for reconnecting after a lost response.
      for (let attempt = 0; attempt < 400; attempt++) {
        const latest = (await state()).turns.at(-1);
        if (latest.id !== after && latest.thread === initial.thread) return latest;
        await new Promise(resolve => setTimeout(resolve, 50));
      }
      throw new Error('Codex did not receive the turn after ' + after);
    };
    const refined = await waitForNext(initial.id);
    assert.equal(await fs.readFile(path.join(refined.cwd, 'candidate.svg'), 'utf8'), artwork);
    await finishTurn(refined, 'completed', false, null, false, null, artwork);
    await phase('对照与修订');
    await draftPreview.waitFor();
    assert.equal(decodeURIComponent((await draftPreview.getAttribute('src')).split(',')[1]), artwork);
    let inspect = await waitForNext(refined.id);
    assert.equal((await projectState(portrait)).versions.length, 0);
    const comparison = (await request(inspect.id)).find(item => item.type === 'localImage');
    assert.equal(path.basename(comparison.path), 'comparison.png');
    const preview = await fs.readFile(comparison.path);
    assert.equal(preview.subarray(0, 8).toString('hex'), '89504e470d0a1a0a');

    await electron.evaluate(() => {
      const { notifyError } = globalThis.inkframeDrawingMock;
      notifyError('other', false, 'stream disconnected before completion: Upstream service temporarily unavailable');
      notifyError('other', false);
    });
    await finishTurn(inspect, 'failed', false, 'other');
    const firstInspect = inspect;
    inspect = await waitForNext(firstInspect.id);
    assert.match((await request(inspect.id))[0].text, /并排渲染图/);
    assert.equal((await projectState(portrait)).versions.length, 0);
    const revised = artwork.replace(/fill="#[0-9a-f]{6}"/gi, 'fill="#222222"');
    assert.notEqual(revised, artwork);
    await electron.evaluate(() => { globalThis.inkframeDrawingMock.loseNextResponse = true; });
    await finishTurn(inspect, 'completed', false, null, false, { status: 'needs_work', notes: '先修正填色。' }, revised);
    const verify = await waitForNext(inspect.id);
    await waitPhase(portrait, 'verifying');
    assert.equal(decodeURIComponent((await draftPreview.getAttribute('src')).split(',')[1]), revised);
    await phase('对照与修订');
    assert.match((await request(verify.id))[0].text, /复验/);
    assert.notDeepEqual(await fs.readFile(path.join(verify.cwd, 'comparison.png')), preview);
    assert.equal((await projectState(portrait)).versions.length, 0);
    await finishTurn(verify, 'completed', false, null, true, { status: 'pass', notes: '眉眼与嘴部轮廓已对照。' });
    await mock('dropResponse');
    await waitPhase(portrait, 'retrying');
    assert.equal((await projectState(portrait)).drawingRetry.review, 'verify');
    await button('另存 v1 原始 SVG').waitFor({ timeout: 45000 });
    const delivered = (await projectState(portrait)).versions[0];
    assert.equal(delivered.turn, verify.id);
    const portraitTurns = (await state()).turns.filter(turn => turn.cwd.includes(portrait));
    assert.equal(portraitTurns.length, 5);
    assert.ok(portraitTurns.every(turn => turn.thread === initial.thread));
    assert.ok((await state()).calls.some(([method, thread]) => method === 'thread/turns/list' && thread === initial.thread));
    assert.equal(delivered.review.status, 'pass');
    assert.equal(delivered.review.svgHash, require('node:crypto').createHash('sha256').update(revised).digest('hex'));
    await button('绘制记录').click();
    await page.getByText('Codex 已复核', { exact: true }).waitFor();
    await page.getByAltText('最终稿与参考图对照').evaluate(img => img.decode());

    const layout = await page.evaluate(() => {
      document.documentElement.dataset.platform = 'darwin';
      const brand = document.querySelector('.brand').getBoundingClientRect();
      const actions = document.querySelector('.title-actions').getBoundingClientRect();
      return { left: brand.left, brandEnd: brand.right, actionsStart: actions.left };
    });
    assert.ok(layout.left >= 96 && layout.brandEnd < layout.actionsStart);
    console.log('Verified ten project slots, concurrent create and navigation, isolated stop and completion, same-turn reconnect, paused retry, restart and quota continuation, paginated history recovery, review and revision comparison, historical branches, and macOS CSS spacing.');

    await electron.close();
    electron = undefined;
    const { Projects } = require('../desktop/projects.cjs');
    const resources = path.join(root, 'resources');
    const store = new Projects(path.join(folder, 'projects'), resources);
    const character = await store.create('character', '人物 V3 校验');
    await store.importReference(character, demoReference);
    await store.snapshot(character, path.join(resources, 'skills', 'layered-svg-character', 'assets', 'character-v3.svg'),
      { label: 'V3' });
    await launch();
    await heading('人物 V3 校验').waitFor();
    await page.getByText('24 个对象图层').waitFor();
    await button('对照').click();
    const sleeve = await pixel(405, 510);
    const hand = await pixel(392, 710);
    await button('画面右 · 上臂袖管').click();
    assert.notDeepEqual(await pixel(405, 510), sleeve);
    assert.deepEqual(await pixel(392, 710), hand);
    assert.deepEqual(errors, []);
    console.log('Verified the V3 right upper sleeve highlights independently of the right hand.');
  } catch (error) {
    console.error(error);
    if (process.env.INKFRAME_TEST_CLASSIFICATION || process.env.INKFRAME_TEST_QUEUE) console.error(await page.locator('body').innerText());
    throw error;
  } finally {
    if (electron) {
      await electron.evaluate(({ dialog }) => { dialog.showMessageBoxSync = () => 1; }).catch(() => {});
      await electron.close();
    }
    await fs.rm(folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
}
