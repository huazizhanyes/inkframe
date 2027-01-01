const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs/promises');
const { withWorkbench } = require('./drawing-ui-fixture.cjs');

async function prepare(store, resources) {
  await store.demo();
  const projects = [];
  for (const name of ['前台绘制', '后台绘制', '最小化绘制', '通知不可用', '通知失败', '保存失败']) {
    // The orange fixture has no skin-base, so it must fail the expression gate.
    const project = await store.create(name === '保存失败' ? 'expression' : 'prop', name);
    await store.importReference(project, path.join(resources, 'demo', 'orange-reference.png'));
    projects.push(project);
  }
  return { projects, svg: await fs.readFile(path.join(resources, 'demo', 'orange.svg'), 'utf8') };
}

withWorkbench(prepare, async ({ fixture, app, page, button, store, capture, resize, finishDraft }) => {
  const model = 'gpt-6.2-sol';
  await page.evaluate(model => window.workbench.verify(model), model);
  await page.reload();
  await resize(1260, 820);
  await button('打开示例').click();
  const progress = page.locator('.drawing-progress[data-state="completed"]');
  await progress.getByText('绘制完成').waitFor();
  await progress.getByText('100%').waitFor();
  assert.equal(await progress.locator('.progress-track').evaluate(node => getComputedStyle(node).height), '2px');
  assert.equal(await progress.locator('.progress-symbol').evaluate(node => getComputedStyle(node).backgroundColor), 'rgba(0, 0, 0, 0)');
  const color = () => progress.locator('.progress-track i').evaluate(node => getComputedStyle(node).backgroundColor);
  const light = await color();
  await resize(980, 680, 'dark');
  assert.notEqual(await color(), light);
  await capture('pen-done-dark', '.drawing-progress');
  await resize(1260, 820);
  await page.evaluate(() => { document.documentElement.dataset.palette = 'ocean'; });
  assert.notEqual(await color(), light);
  await capture('pen-done', '.drawing-progress');

  // Intercept native delivery only. Saving and the notification click route
  // go through the real main process, preload, and workbench.
  await app.evaluate(({ Notification }) => {
    const mock = globalThis.inkframeDrawingMock;
    mock.toasts = [];
    Notification.isSupported = () => !mock.unsupported;
    Notification.prototype.show = function () {
      if (mock.fail) { mock.failed = true; throw new Error('OS notification unavailable'); }
      mock.toasts.push(this);
    };
  });
  const count = () => app.evaluate(() => globalThis.inkframeDrawingMock.toasts.length);
  const heading = name => page.getByRole('heading', { name, exact: true });
  await page.evaluate(() => {
    window.completedDrawings = {};
    window.workbench.events(event => {
      if (event.kind === 'finished') window.completedDrawings[event.id] = { status: event.status, message: event.message };
    });
  });
  for (const [index, project] of fixture.projects.entries()) {
    await app.evaluate(({ BrowserWindow }, index) => {
      const win = BrowserWindow.getAllWindows()[0];
      const mock = globalThis.inkframeDrawingMock;
      mock.unsupported = index === 3;
      mock.fail = index === 4;
      mock.finish = null;
      if (index === 2) win.minimize();
      else if (index) win.hide();
    }, index);
    if (index === 2) {
      await page.waitForTimeout(300);
      assert.equal(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].isMinimized()), true);
    }
    await page.evaluate(args => window.workbench.run(args), { id: project.id, model, prompt: '' });
    await page.waitForFunction(async id => !!(await window.workbench.projects())
      .find(item => item.id === id)?.drawingRetry?.turn, project.id, { polling: 50 });
    if ((await store.get(project.id)).drawingRetry.draftOnly) {
      const prior = await count();
      const receipt = await app.evaluate((_, svg) => globalThis.inkframeDrawingMock.render({ svg, previewOnly: true }), fixture.svg);
      if (project.name === '保存失败') assert.equal(receipt.success, false);
      else {
        assert.equal(receipt.success, true, project.name + ' ' + receipt.contentItems[0].text);
        await finishDraft(project.id);
      }
      assert.equal(await count(), prior);
    }
    await app.evaluate((_, failed) => globalThis.inkframeDrawingMock.finish('completed', failed), project.name === '保存失败');
    await page.waitForFunction(id => window.completedDrawings[id], project.id, { polling: 50 });
    const result = await page.evaluate(id => window.completedDrawings[id], project.id);
    if (project.name === '保存失败') {
      assert.equal(result.status, 'failed');
      assert.equal(await count(), 2);
      continue;
    }
    assert.equal(result.status, 'completed', result.message);
    const saved = await store.get(project.id);
    assert.equal(saved.versions.length, 1, project.name + ' ' + saved.drawingRetry?.message);
    assert.equal(await count(), Math.min(2, index));
    if (index !== 1 && index !== 2) continue;
    const toast = await app.evaluate(() => {
      const item = globalThis.inkframeDrawingMock.toasts.at(-1);
      item.emit('click');
      return { title: item.title, body: item.body };
    });
    const attention = saved.versions[0].review?.status === 'needs_work';
    assert.equal(toast.title, attention ? '绘制稿已保存，待精修' : '绘制已完成');
    assert.ok(toast.body.includes(project.name));
    await heading(project.name).waitFor();
    await page.locator('.drawing-progress').getByText('100%').waitFor();
    assert.equal(await app.evaluate(({ BrowserWindow }) => {
      const win = BrowserWindow.getAllWindows()[0];
      return win.isVisible() && !win.isMinimized();
    }), true);
    if (index === 1) {
      if (!attention) await capture('pen-done', '.drawing-progress');
      await button('素材库').click();
    }
  }
  assert.equal(await app.evaluate(() => globalThis.inkframeDrawingMock.failed), true);
  console.log('Verified theme completion styles, quiet foreground, hidden and minimized notifications, click routing and unsupported or failing notification services.');
}).catch(error => { console.error(error); process.exitCode = 1; });
