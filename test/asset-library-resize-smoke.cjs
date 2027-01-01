const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { _electron } = require('playwright');
const { Projects } = require('../desktop/projects.cjs');

const root = path.join(__dirname, '..');

async function test() {
  const home = await fs.mkdtemp(path.join(os.tmpdir(), 'inkframe-library-'));
  let app;
  try {
    const resources = path.join(root, 'resources');
    const store = new Projects(path.join(home, 'projects'), resources);
    const reference = { name: 'orange.png', data: await fs.readFile(path.join(resources, 'demo', 'orange-reference.png')) };
    for (let i = 0; i < 101; i++) await store.create('scene', '场景 ' + i, reference);
    app = await _electron.launch({ args: [root, '--user-data-dir=' + home] });
    const page = await app.firstWindow();
    page.setDefaultTimeout(10000);
    await page.locator('.project').first().waitFor();
    await page.getByRole('button', { name: '素材库', exact: true }).click();
    const grid = page.locator('.asset-grid');
    const cards = grid.locator('article');
    await cards.first().locator('img').waitFor();
    assert.equal(await cards.count(), 101);
    for (const size of [null, [980, 680], [1440, 900], null, [980, 680]]) {
      if (size?.[0] === 1440) {
        await cards.first().getByRole('checkbox').check();
        await page.getByLabel('标签', { exact: true }).fill('背景 白天 城市场景 道具 近景 全景 远景');
        await page.getByRole('button', { name: '添加标签' }).click();
        await cards.first().locator('.asset-tags').waitFor();
      }
      const [width, height] = await app.evaluate(({ BrowserWindow }, size) => {
        const win = BrowserWindow.getAllWindows()[0];
        if (size) {
          if (win.isMaximized()) win.unmaximize();
          win.setSize(...size);
        } else win.maximize();
        return win.getContentSize();
      }, size);
      await page.waitForFunction(([w, h]) => Math.abs(innerWidth - w) <= 1 && Math.abs(innerHeight - h) <= 1, [width, height]);
      const layout = await grid.evaluate(el => ({
        width: innerWidth, height: innerHeight, viewport: el.clientHeight, content: el.scrollHeight,
        card: el.firstElementChild.offsetHeight, cover: el.querySelector('.asset-cover').offsetHeight,
        clipped: [...el.children].filter(card => card.scrollHeight > card.clientHeight + 1).length,
      }));
      const details = JSON.stringify(layout);
      assert.equal(layout.clipped, 0, details);
      assert(layout.card > layout.cover && layout.cover >= 128, details);
      assert(layout.viewport > layout.card, details);
      if (size) assert(layout.content > layout.viewport, details);
      await grid.evaluate(el => el.scrollTop = el.scrollHeight);
      await cards.last().locator('img').waitFor();
      assert(await grid.evaluate(el => el.lastElementChild.getBoundingClientRect().bottom <= el.getBoundingClientRect().bottom));
      await grid.evaluate(el => el.scrollTop = 0);
    }
    console.log('Verified 101 asset cards, tags and scrolling across repeated maximize and resize cycles.');
  } finally {
    await app?.close().catch(() => {});
    await fs.rm(home, { recursive: true, force: true, maxRetries: 3 });
  }
}

test().catch(error => { console.error(error); process.exitCode = 1; });
