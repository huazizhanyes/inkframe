const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const assert = require('node:assert/strict');
const { _electron } = require('playwright');
const { Projects } = require('../desktop/projects.cjs');

const resources = path.resolve(__dirname, '..', 'resources');

// Isolate both the library and Codex connection from the desktop user's data.
async function withWorkbench(prepare, test) {
  const folder = await fs.mkdtemp(path.join(os.tmpdir(), 'inkframe-workbench-check-'));
  const projectsFolder = path.join(folder, 'projects');
  const store = new Projects(projectsFolder, resources);
  const errors = [];
  let app;
  try {
    const fixture = await prepare(store, resources);
    await fs.writeFile(path.join(folder, 'settings.json'), JSON.stringify({ projectsFolder, provider: 'local' }));
    app = await _electron.launch({ args: [path.join(__dirname, 'layer-editor-smoke.cjs'), '--user-data-dir=' + folder],
      env: { ...process.env, INKFRAME_TEST_DIRECT_RELAY: '0' } });
    const page = await app.firstWindow();
    page.setDefaultTimeout(11000);
    page.on('pageerror', error => errors.push(error.message));
    const button = name => page.getByRole('button', { name, exact: true });
    await button('素材库').waitFor();
    await app.evaluate(({ BrowserWindow }) => {
      const win = BrowserWindow.getAllWindows()[0];
      win.webContents.setBackgroundThrottling(false);
      win.setIgnoreMouseEvents(true);
      win.setFocusable(false);
      win.setOpacity(0);
      globalThis.inkframeDrawingMock.parallel = true;
    });
    const resize = async (width, height, theme = 'light') => {
      const size = await app.evaluate(({ BrowserWindow }, dims) => {
        const win = BrowserWindow.getAllWindows()[0];
        if (win.isMaximized()) win.unmaximize();
        win.setSize(...dims);
        return win.getContentSize();
      }, [width, height]);
      await page.waitForFunction(([w, h]) => Math.abs(innerWidth - w) <= 1 && Math.abs(innerHeight - h) <= 1, size);
      await page.evaluate(theme => {
        document.documentElement.dataset.theme = theme;
        document.documentElement.dataset.palette = 'lilac';
      }, theme);
    };
    const capture = async (name, selector) => {
      const directory = process.env.INKFRAME_TEST_CAPTURE;
      if (!directory) return;
      await fs.mkdir(directory, { recursive: true });
      await page.waitForTimeout(220);
      const bounds = await page.locator(selector).boundingBox();
      const rect = Object.fromEntries(Object.entries(bounds).map(([key, n]) => [key, Math.round(n)]));
      const bytes = await app.evaluate(async ({ BrowserWindow }, rect) => {
        const image = await BrowserWindow.getAllWindows()[0].webContents.capturePage(rect, { stayHidden: true, stayAwake: true });
        return image.toPNG().toString('base64');
      }, rect);
      assert.ok(bytes);
      await fs.writeFile(path.join(directory, name + '.png'), Buffer.from(bytes, 'base64'));
    };
    const waitForRenderTool = async () => {
      for (let attempt = 0; attempt < 150; attempt++) {
        if (await app.evaluate(() => typeof globalThis.inkframeDrawingMock.render === 'function')) return;
        await page.waitForTimeout(40);
      }
      assert.fail('Drawing phase started without a render tool');
    };
    const finishDraft = async id => {
      const first = (await store.get(id)).drawingRetry;
      if (!first?.draftOnly) return;
      await app.evaluate((_, turn) => globalThis.inkframeDrawingMock.finishById[turn]('completed', false,
        null, false, { stage: 'draft' }), first.turn);
      for (let n = 0; n < 150; n++) {
        const retry = (await store.get(id)).drawingRetry;
        if (retry?.turn && retry.turn !== first.turn && retry.reason === 'pending') {
          assert.equal(retry.thread, first.thread);
          assert.equal(retry.draftReady, true);
          return;
        }
        await page.waitForTimeout(40);
      }
      const { name, drawingRetry: retry } = await store.get(id);
      assert.fail(name + ' did not reach refinement: ' + [retry?.phase, retry?.reason, retry?.message].join(' '));
    };
    await test({ fixture, store, app, page, button, capture, resize, waitForRenderTool, finishDraft });
    assert.deepEqual(errors, []);
  } finally {
    await app?.evaluate(({ dialog }) => { dialog.showMessageBoxSync = () => 1; }).catch(() => {});
    await app?.close();
    await fs.rm(folder, { recursive: true, force: true, maxRetries: 5 });
  }
}

module.exports = { withWorkbench };
