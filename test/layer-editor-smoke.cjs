const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');

const root = path.join(__dirname, '..');
const demoSvg = path.join(root, 'resources', 'demo', 'orange.svg');
const demoReference = path.join(root, 'resources', 'demo', 'orange-reference.png');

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
  const { Projects } = require('../desktop/projects.cjs');
  const saveArtwork = Projects.prototype.saveArtwork;

  codex.locateCli = async () => ({ file: 'mock-codex', version: 'test' });
  codex.Codex = class extends EventEmitter {
    ready = Promise.resolve();
    stop() {}
    async models() { return [{ id: 'gpt-6.2-sol', name: '6.2 Sol', image: true, efforts: ['low', 'medium', 'high', 'xhigh', 'max'] }]; }
    async request(method, params) {
      mock.calls.push([method, params.threadId]);
      switch (method) {
        case 'account/read': return { account: { type: 'chatgpt' } };
        case 'config/read': return { config: { model: 'gpt-6.2-sol' } };
        case 'thread/start':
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
          mock.efforts.push(params.effort);
          if (mock.dropNextSubmission) {
            mock.dropNextSubmission = false;
            throw new Error('Codex 请求超时 (turn/start)');
          }
          const turnId = 'test-turn-' + ++mock.next;
          const turn = mock.turns[turnId] = {
            id: turnId, thread: params.threadId, status: 'inProgress', cwd: params.cwd,
            items: [{ type: 'userMessage', content: params.input }],
          };
          mock.notifyError = (info, willRetry, message) => this.emit('notification', 'error', {
            threadId: params.threadId, turnId, error: { codexErrorInfo: info, message }, willRetry,
          });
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
        case 'turn/interrupt': await mock.finishById[params.turnId]('interrupted'); return {};
        default: throw new Error('Unexpected request: ' + method);
      }
    }
  };
  Projects.prototype.saveArtwork = async function (project, svg, details, layer, startedAt, comparison) {
    if (startedAt !== undefined && !mock.parallel) await new Promise(resolve => { mock.validate = resolve; });
    return saveArtwork.call(this, project, svg, details, layer, startedAt, comparison);
  };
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
    if (process.env.INKFRAME_TEST_HISTORY) {
      await electron.evaluate(() => { globalThis.inkframeDrawingMock.parallel = true; });
      await button('新建项目').click();
      await button('道具').click();
      await page.getByRole('textbox', { name: '项目名称' }).fill('版本留稿');
      await button('创建项目').click();
      await electron.evaluate(({ dialog }, file) => {
        dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [file] });
      }, demoReference);
      await button('导入').click();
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
      await button('初稿').click();
      const preview = page.getByAltText('绘制草稿', { exact: true });
      await preview.waitFor();
      const originalPreview = await preview.getAttribute('src');
      await render({ svg: second, previewOnly: true });
      await render({ svg: second });
      await render({ svg: second });
      assert.equal(await preview.getAttribute('src'), originalPreview);
      assert.equal(await page.locator('.history-step').count(), 2);
      await page.locator('.drawing-log summary').getByText('对照记录 · 2 轮').waitFor();
      await electron.evaluate(() => globalThis.inkframeDrawingMock.notifyError('responseStreamDisconnected', true));
      await page.locator('.drawing-connection').getByText(/正在重连/).waitFor();
      assert.doesNotMatch(await page.locator('.drawing-log').innerText(), /重连|重试/);
      await electron.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1000, 690));
      await page.waitForFunction(() => {
        const footer = document.querySelector('.drawing-connection').getBoundingClientRect();
        const log = document.querySelector('.drawing-log').getBoundingClientRect();
        return footer.bottom <= window.innerHeight + 1 && footer.top >= log.bottom - 1;
      });
      await button('回到实时画布').click();
      await button('暂停生成').click();
      await button('继续').waitFor();
      await footer.getByText('已暂停', { exact: true }).waitFor();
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
      await button('继续').click();
      await page.waitForFunction(async () => (await window.workbench.tasks())[0]?.waitPhase === undefined && (await window.workbench.tasks())[0]?.phase === 'reviewing');
      await mock('finish', ['completed', false, null, false, { status: 'pass', notes: '草稿已核对。' }]);
      await button('另存 v1 原始 SVG').waitFor();
      await save('另存 v1 原始 SVG', second);
      assert.equal(await page.locator('.history-group').count(), 1);
      assert.equal(await page.locator('.history-step').count(), 2);
      await page.getByRole('textbox', { name: '绘制指令' }).fill('调整配色');
      await button('发送修改').click();
      await page.waitForFunction(async () => (await window.workbench.tasks())[0]?.phase === 'drawing');
      await mock('finish', ['completed']);
      await button('另存 v2 原始 SVG').waitFor();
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
      assert.match(await page.locator('.drawing-connection.error').innerText(), /额度或余额不足/);
      await page.reload();
      await page.locator('.drawing-connection.error').getByText(/额度或余额不足/).waitFor();
      assert.deepEqual(errors, []);
      console.log('Verified grouped drafts, exact SVG downloads, pinned preview, repeated comparisons, reconnection, pause, restart, resume and V2.');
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
      for (let attempt = 0; attempt < 100 && (await turns()).length < 3; attempt++) {
        await new Promise(resolve => setTimeout(resolve, 50));
      }
      const resumed = (await turns()).at(-1);
      assert.equal(resumed.thread, second.thread);
      assert.notEqual(resumed.id, second.id);
      assert.match(resumed.items[0].content[0].text, /candidate\.svg/);
      assert.doesNotMatch(resumed.items[0].content[0].text, /从附图新绘制|本轮 Skill 正文/);
      assert.equal(await fs.readFile(path.join(resumed.cwd, 'candidate.svg'), 'utf8'), svg);
      await electron.evaluate(() => globalThis.inkframeDrawingMock.finish('completed'));
      await idle();
      assert.equal((await project()).versions.length, 1);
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
      assert.ok(await button('导出 SVG').isDisabled());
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
      await button('Codex 设置').click();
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
      await page.getByText('v2 · 图层编辑').waitFor();
      await page.getByText('7 个对象图层').waitFor();
      assert.equal(await source(), pending);
      await page.getByRole('button', { name: /v1 · 内置示例/ }).click();
      await page.getByText('8 个对象图层').waitFor();
      assert.equal(await source(), original);
      await page.getByRole('button', { name: /v2 · 图层编辑/ }).click();
      await page.getByText('7 个对象图层').waitFor();

      const output = path.join(folder, 'edited.svg');
      await electron.evaluate(({ dialog }, filePath) => {
        dialog.showSaveDialog = async () => ({ canceled: false, filePath });
      }, output);
      await button('橘子轮廓').click();
      await button('导出 SVG').click();
      await page.getByRole('dialog', { name: '导出 SVG' }).getByRole('button', { name: '导出', exact: true }).click();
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
    const stage = await electron.evaluate(() => Object.values(globalThis.inkframeDrawingMock.turns).at(-1).cwd);
    const draftFile = path.join(stage, 'progress.svg');
    await fs.writeFile(draftFile, '<svg/>');
    await waiting.waitFor();
    const first = await fs.readFile(demoSvg, 'utf8');
    const render = args => electron.evaluate((_, params) => globalThis.inkframeDrawingMock.render(params), args);
    assert.equal((await render({ svg: first, previewOnly: true })).success, true);
    await draftPreview.waitFor();
    await draftPreview.evaluate(img => img.decode());
    await phase('完善草稿');
    await page.getByText('暂无版本').waitFor();
    await assert.rejects(fs.access(path.join(stage, 'result.svg')), { code: 'ENOENT' });
    const revisedDraft = first.replace('</svg>', '<g id="progress-test"><rect width="5" height="5"/></g></svg>');
    assert.equal((await render({ svg: revisedDraft, previewOnly: true })).success, true);
    await page.waitForFunction(() => document.querySelector('img[alt="绘制草稿"]')?.src.includes('progress-test'));
    assert.ok(await button('导出 SVG').isDisabled());
    if (process.env.INKFRAME_DRAWING_PROGRESS_ONLY && process.platform === 'win32') {
      await electron.evaluate(() => { globalThis.inkframeDrawingMock.crashScreenshot = true; });
      await assert.rejects(render({ svg: revisedDraft }), /进程异常退出/);
      assert.equal(await fs.readFile(path.join(stage, 'result.svg'), 'utf8'), revisedDraft);
      assert.equal((await render({})).success, true);
    }
    await button('参考图').click();
    await draftPreview.waitFor({ state: 'detached' });
    await button('成品').click();
    await draftPreview.waitFor();
    await button('停止生成').click();
    await page.locator('.first-draft').getByText('任务已停止', { exact: true }).waitFor();
    await page.getByRole('region', { name: '绘制进度' }).waitFor({ state: 'detached' });
    await draftPreview.waitFor();
    assert.equal(await button('草稿预览').count(), 0);
    if (process.env.INKFRAME_DRAWING_PROGRESS_ONLY) {
      const projects = await page.evaluate(() => window.workbench.projects());
      const retained = projects.find(project => project.name === '绘制进度校验');
      assert.equal(retained.versions.length, 0);
      assert.ok(retained.drawingRetry.candidate);
      assert.equal(await fs.readFile(path.join(folder, 'projects', retained.id, 'recovery', retained.drawingRetry.candidate), 'utf8'), revisedDraft);
      await button('重新绘制').click();
      await phase('绘制主要轮廓');
      await mock('finish', ['completed', true]);
      await page.locator('.draft-error').waitFor();
      await page.getByRole('region', { name: '绘制进度' }).waitFor({ state: 'detached' });
      await waiting.waitFor({ state: 'detached' });
      const gallery = page.getByRole('region', { name: '成品展示' });
      assert.equal(await gallery.getByRole('button', { name: '查看作品 绘制进度校验' }).count(), 0);
      await button('重新绘制').click();
      await phase('绘制主要轮廓');
      await mock('finish', ['completed']);
      await phase('校验并保存');
      await mock('validate');
      await page.getByText('v1 · 初稿').waitFor();
      const selector = button('Codex 模型与推理');
      assert.equal(await selector.getAttribute('title'), '6.2 Sol · 高');
      await selector.press('ArrowDown');
      const modelMenu = page.getByRole('menu', { name: '选择 Codex 模型' });
      const modelOption = modelMenu.getByRole('menuitem', { name: /^6\.2 Sol/ });
      await modelOption.press('ArrowRight');
      const options = page.getByRole('menuitemradio');
      assert.deepEqual(await options.allTextContents(), ['低', '中', '高', '极高']);
      assert.equal(await options.nth(2).getAttribute('aria-checked'), 'true');
      await page.keyboard.press('ArrowLeft');
      assert.equal(await modelOption.evaluate(option => document.activeElement === option), true);
      await modelOption.press('ArrowRight');
      await page.keyboard.press('Escape');
      assert.equal(await selector.getAttribute('aria-expanded'), 'false');
      assert.equal(await selector.evaluate(trigger => document.activeElement === trigger), true);
      await selector.click();
      await page.locator('.project-heading').click();
      assert.equal(await selector.getAttribute('aria-expanded'), 'false');
      await selector.click();
      await modelOption.click();
      await page.getByRole('menuitemradio', { name: '低', exact: true }).click();
      assert.equal(await selector.getAttribute('title'), '6.2 Sol · 低');
      await page.getByRole('textbox', { name: '绘制指令' }).fill('验收成品栏的版本切换');
      await button('发送修改').click();
      await phase('绘制主要轮廓');
      await mock('finish', ['completed']);
      await phase('校验并保存');
      await mock('validate');
      const toggle = gallery.getByRole('button', { name: /^全部作品 \d+$/ });
      await toggle.click();
      const work = gallery.getByRole('button', { name: '查看作品 绘制进度校验', exact: true });
      await work.locator('img').evaluate(img => img.decode());
      assert.match(await work.locator('.finished-caption').innerText(), /绘制进度校验\s+2 个版本/);
      await page.locator('.versions').getByRole('button', { name: /v1 · 初稿/ }).click();
      await page.locator('.version-tag').getByText('v1', { exact: true }).waitFor();
      const efforts = await electron.evaluate(() => globalThis.inkframeDrawingMock.efforts);
      assert.equal(efforts[0], 'high');
      assert.equal(efforts.at(-1), 'low');
      await toggle.click();
      assert.equal(await toggle.getAttribute('aria-expanded'), 'false');
      await page.reload();
      await page.locator('.model-trigger[title="6.2 Sol · 低"]').waitFor();
      assert.deepEqual(errors, []);
      console.log('Verified staged previews, persistent draft recovery after cancellation, failure, and browsing two saved versions at narrow width.');
      return;
    }

    await button('重新绘制').click();
    await phase('绘制主要轮廓');
    await mock('finish', ['completed', true]);
    await page.locator('.draft-error').waitFor();
    await page.getByText('暂无版本').waitFor();

    await electron.evaluate(({ BrowserWindow }) => {
      BrowserWindow.getAllWindows()[0].setContentSize(1000, 690);
    });
    await button('重新绘制').click();
    await phase('绘制主要轮廓');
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
    await page.getByText('v1 · 初稿').waitFor();
    await page.getByText('8 个对象图层').waitFor();
    await button('展开 橘子轮廓').click();
    await button('展开 分组 1').click();
    await button('圆形 6').click();
    await page.getByRole('textbox', { name: '绘制指令' }).fill('验证子路径选中时仍可进行绘制');
    await button('发送修改').click();
    await phase('绘制主要轮廓');
    await mock('finish', ['completed']);
    await phase('校验并保存');
    await mock('validate');
    await page.getByText('v2 · 修改版').waitFor();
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
    const batch = [];
    for (let index = 0; index < 6; index++) {
      const id = await createProject('并行项目 ' + index);
      batch.push(id);
      if (index < 5) await page.evaluate(id => window.workbench.run({ id, prompt: '', model: 'gpt-6.2-sol' }), id);
    }
    await page.getByText('绘制 5/5', { exact: true }).waitFor();
    assert.ok(await button('开始绘制').count() === 0 || await button('开始绘制').isDisabled());
    await assert.rejects(page.evaluate(id => window.workbench.run({ id, prompt: '', model: 'gpt-6.2-sol' }), batch[5]), /已有 5 个/);
    const pendingTurns = (await state()).turns.filter(turn => turn.status === 'inProgress');
    assert.equal(pendingTurns.length, 5);
    assert.equal(new Set(pendingTurns.map(turn => turn.thread)).size, 5);
    const finishTurn = (turn, ...args) => electron.evaluate((_, { id, args }) =>
      globalThis.inkframeDrawingMock.finishById[id](...args), { id: turn.id, args });
    const turnFor = id => pendingTurns.find(turn => turn.cwd.includes(id));
    await fs.copyFile(demoSvg, path.join(turnFor(batch[0]).cwd, 'result.svg'));
    await page.getByRole('button', { name: /^并行项目 0/ }).click();
    await draftPreview.waitFor();
    await page.getByRole('button', { name: /^并行项目 1/ }).click();
    await waiting.waitFor();
    await draftPreview.waitFor({ state: 'detached' });
    await page.getByRole('button', { name: /^并行项目 5/ }).click();
    await page.evaluate(id => window.workbench.stop({ id }), batch[1]);
    await finishTurn(turnFor(batch[4]), 'completed');
    await page.getByText('绘制 3/5', { exact: true }).waitFor();
    await heading('并行项目 5').waitFor();
    assert.equal((await projectState(batch[1])).drawingRetry.reason, 'interrupted');
    assert.equal((await projectState(batch[4])).versions[0].thread, turnFor(batch[4]).thread);

    await finishTurn(turnFor(batch[2]), 'failed', false, 'usageLimitExceeded');
    await page.getByText('绘制 2/5', { exact: true }).waitFor();
    assert.equal((await projectState(batch[2])).drawingRetry.reason, 'quota');
    const quotaThread = turnFor(batch[2]).thread;
    await finishTurn(turnFor(batch[3]), 'completed');
    await finishTurn(turnFor(batch[0]), 'failed', false, 'responseStreamDisconnected');
    await page.getByText('等待自动重试', { exact: true }).waitFor();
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
    await page.getByText('正在重新连接', { exact: true }).waitFor();
    assert.equal((await state()).turns.filter(turn => turn.thread === originalTemporary).length, 2);
    await finishTurn(retried, 'completed', false, null, false, { status: 'pass', notes: '测试稿已完成对照。' });
    await page.locator('.project-drawing-count').waitFor({ state: 'detached' });
    assert.equal((await state()).turns.filter(turn => turn.thread === quotaThread).length, 1);
    assert.equal((await projectState(batch[2])).versions.length, 0);

    await electron.close();
    await launch();
    draftPreview = page.getByAltText('绘制草稿');
    await electron.evaluate(() => { globalThis.inkframeDrawingMock.parallel = true; });
    await page.getByRole('button', { name: /^并行项目 2/ }).click();
    await heading('并行项目 2').waitFor();
    await button('继续').click();
    await phase('对照复核');
    await page.waitForFunction(() => document.querySelector('[aria-label="停止生成"]')?.disabled === false);
    for (let index = 0; index < 100 && !(await state()).turns.length; index++) {
      await new Promise(resolve => setTimeout(resolve, 50));
    }
    let current = (await state()).turns.at(-1);
    assert.equal(current.thread, quotaThread);
    assert.ok((await state()).calls.some(([method, thread]) => method === 'thread/resume' && thread === quotaThread));
    assert.ok(!(await state()).calls.some(([method]) => method === 'thread/start'));
    await finishTurn(current, 'completed', false, null, false, { status: 'pass', notes: '测试稿已完成对照。' });
    await page.getByText('v1 · 初稿').waitFor();
    assert.equal((await projectState(batch[2])).drawingRetry, undefined);

    await electron.evaluate(() => { globalThis.inkframeDrawingMock.loseNextResponse = true; });
    await page.getByRole('textbox', { name: '绘制指令' }).fill('模拟 Codex 已收单但响应丢失');
    await button('发送修改').click();
    await phase('绘制主要轮廓');
    for (let index = 0; index < 50 && (await state()).turns.length < 2; index++) {
      await new Promise(resolve => setTimeout(resolve, 25));
    }
    current = (await state()).turns.at(-1);
    await finishTurn(current, 'completed', false, null, true);
    await mock('dropResponse');
    await page.getByText('v2 · 修改版').waitFor();
    assert.equal((await state()).turns.length, 2);
    assert.equal((await projectState(batch[2])).versions[0].turn, current.id);

    await page.getByRole('button', { name: /^v1 · 初稿/ }).click();
    await button('从 v1 继续').click();
    await page.getByRole('textbox', { name: '绘制指令' }).fill('从旧版分支');
    await button('发送修改').click();
    await phase('绘制主要轮廓');
    current = (await state()).turns.at(-1);
    assert.match(current.thread, /^test-fork-/);
    await finishTurn(current, 'completed');
    await page.getByText('v3 · 修改版').waitFor();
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
    for (let attempt = 0; attempt < 3; attempt++) {
      await finishTurn((await state()).turns.at(-1), 'failed', true, 'serverOverloaded');
      if (attempt < 2) {
        await phase('等待自动重试');
        await phase('绘制主要轮廓');
      }
    }
    await page.locator('.draft-error').waitFor();
    assert.equal((await state()).turns.filter(turn => turn.thread === retryThread).length, 3);
    assert.equal((await projectState(exhausted)).drawingRetry.reason, 'temporary');
    await startDraw(exhausted);
    await finishTurn((await state()).turns.at(-1), 'failed', true, 'responseStreamDisconnected');
    await phase('等待自动重试');
    await button('停止生成').click();
    await page.locator('.first-draft').getByText('任务已停止', { exact: true }).waitFor();
    assert.equal((await state()).turns.filter(turn => turn.thread === retryThread).length, 4);

    const portrait = await createProject('视觉复核与续接', '表情');
    await electron.evaluate(() => {
      globalThis.inkframeDrawingMock.paginatedHistory = true;
      globalThis.inkframeDrawingMock.dropNextSubmission = true;
    });
    await startDraw(portrait);
    await phase('等待自动重试');
    await phase('绘制主要轮廓');
    await button('成品').click();
    const initial = (await state()).turns.at(-1);
    assert.ok(initial.cwd.includes(portrait));
    const request = id => electron.evaluate((_, id) => globalThis.inkframeDrawingMock.turns[id].items[0].content, id);
    assert.ok(!(await request(initial.id))[0].text.includes('无需运行命令'));
    const artwork = (await fs.readFile(demoSvg, 'utf8'))
      .replace('id="paper"', 'id="skin-base"').replace('inkscape:label="背景纸"', 'inkscape:label="肤色底"');
    await finishTurn(initial, 'completed', false, null, false, null, artwork);
    await phase('对照复核');
    await draftPreview.waitFor();
    assert.equal(decodeURIComponent((await draftPreview.getAttribute('src')).split(',')[1]), artwork);
    const waitForReview = async after => {
      for (let attempt = 0; attempt < 120; attempt++) {
        const latest = (await state()).turns.at(-1);
        if (latest.id !== after && latest.thread === initial.thread) return latest;
        await new Promise(resolve => setTimeout(resolve, 50));
      }
      throw new Error('Codex did not receive a review turn');
    };
    let inspect = await waitForReview(initial.id);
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
    inspect = await waitForReview(firstInspect.id);
    assert.match((await request(inspect.id))[0].text, /并排渲染图/);
    assert.equal((await projectState(portrait)).versions.length, 0);
    const revised = artwork.replace(/fill="#[0-9a-f]{6}"/gi, 'fill="#222222"');
    assert.notEqual(revised, artwork);
    await electron.evaluate(() => { globalThis.inkframeDrawingMock.loseNextResponse = true; });
    await finishTurn(inspect, 'completed', false, null, false, { status: 'needs_work', notes: '先修正填色。' }, revised);
    const verify = await waitForReview(inspect.id);
    await phase('修订稿复验');
    assert.equal(decodeURIComponent((await draftPreview.getAttribute('src')).split(',')[1]), revised);
    await phase('修订稿复验');
    assert.match((await request(verify.id))[0].text, /复验/);
    assert.notDeepEqual(await fs.readFile(path.join(verify.cwd, 'comparison.png')), preview);
    assert.equal((await projectState(portrait)).versions.length, 0);
    await finishTurn(verify, 'completed', false, null, true, { status: 'pass', notes: '眉眼与嘴部轮廓已对照。' });
    await mock('dropResponse');
    await page.locator('.draft-error').waitFor();
    assert.equal((await projectState(portrait)).drawingRetry.review, 'verify');
    await button('继续').click();
    await page.getByText('v1 · 初稿').waitFor();
    const delivered = (await projectState(portrait)).versions[0];
    assert.equal(delivered.turn, verify.id);
    const portraitTurns = (await state()).turns.filter(turn => turn.cwd.includes(portrait));
    assert.equal(portraitTurns.length, 4);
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
    console.log('Verified five project slots, concurrent create and navigation, isolated stop and completion, same-turn reconnect, bounded retry, restart and quota continuation, paginated history recovery, review and revision comparison, historical branches, and macOS CSS spacing.');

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
    throw error;
  } finally {
    if (electron) {
      await electron.evaluate(({ dialog }) => { dialog.showMessageBoxSync = () => 1; }).catch(() => {});
      await electron.close();
    }
    await fs.rm(folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
}
