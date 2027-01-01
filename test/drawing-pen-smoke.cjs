const path = require('node:path');
const fs = require('node:fs/promises');
const assert = require('node:assert/strict');
const { withWorkbench } = require('./drawing-ui-fixture.cjs');
const { digest } = require('../desktop/drawing-review.cjs');

const draft = `<svg xmlns="http://www.w3.org/2000/svg" width="510" height="510" viewBox="10 20 510 510">
  <g id="ground"><rect width="510" height="510" x="10" y="20" fill="#faf7fe"/></g>
  <g id="head"><rect x="159" y="75" width="212" height="128" rx="48" fill="#625596"/>
    <circle cx="226" cy="139" r="15" fill="white"/><circle cx="304" cy="139" r="15" fill="white"/></g>
  <g id="body"><rect x="176" y="215" width="178" height="130" rx="26" fill="#a98bdc"/></g>
  <g id="shin-right" aria-label="右小腿"><rect x="183" y="356" width="62" height="105" rx="16" fill="#625596"/></g>
  <g id="shin-left" aria-label="左小腿" transform="translate(280 350)">
    <g transform="scale(2)"><path d="M4 4H34V56H4Z" fill="#625596"/></g>
  </g>
</svg>`;
const second = draft.replace('<circle cx="226"', '\n   <circle cx="226"')
  .replace('M4 4H34V56H4Z', 'M4 4H34V48Q34 56 26 56H12Q4 56 4 48Z');
const third = second.replace('x="183"', 'x="180"');
async function prepare(store, resources) {
  const project = await store.create('character', '关节与画笔定位');
  await store.importReference(project, path.join(resources, 'demo', 'orange-reference.png'));
  return project;
}

withWorkbench(prepare, async ({ fixture, store, app, page, button, capture, resize, waitForRenderTool, finishDraft }) => {
  const label = page.getByRole('heading', { name: fixture.name, exact: true });
  const progress = page.getByRole('region', { name: '绘制进度' });
  const pen = page.locator('.drawing-pen:not([hidden])');
  const penTip = pen.locator('i');
  const render = args => app.evaluate((_, args) => globalThis.inkframeDrawingMock.render(args), args);
  const settings = async () => { await button('外观与主题').click(); };
  const switcher = page.getByRole('switch', { name: '显示绘制画笔' });
  const visible = async (layer, source) => {
    await page.waitForFunction(([layer, source]) => {
      const node = document.querySelector('.drawing-pen:not([hidden])');
      return node?.dataset.layer === layer && node.dataset.source === source;
    }, [layer, source]);
  };
  const onLeg = async side => {
    const bounds = await pen.evaluate(node => {
      const img = node.closest('.paper').querySelector('img').getBoundingClientRect();
      const tip = node.getBoundingClientRect();
      return { x: (tip.left - img.left) / img.width * 510 + 10, y: (tip.top - img.top) / img.height * 510 + 20,
        width: node.querySelector('i').getBoundingClientRect().width, pointerEvents: getComputedStyle(node).pointerEvents };
    });
    assert.equal(bounds.pointerEvents, 'none');
    assert.ok(Math.abs(bounds.width - 6) < 0.3, JSON.stringify(bounds));
    const [left, right] = side === 'left' ? [288, 348] : [180, 242];
    assert.ok(bounds.x >= left - 2 && bounds.x <= right + 2 && bounds.y >= 354 && bounds.y <= 464, JSON.stringify(bounds));
    return bounds;
  };
  await label.waitFor();
  await page.evaluate(() => window.workbench.verify('gpt-6.2-sol'));
  await page.reload();
  await label.waitFor();
  await resize(1260, 820);
  await settings();
  await page.getByRole('radio', { name: '海盐' }).click();
  assert.equal(await switcher.isChecked(), true);
  const brush = page.getByRole('radiogroup', { name: '画笔款式' });
  assert.equal(await brush.getByRole('radio').count(), 4);
  const silver = brush.getByRole('radio', { name: '钛银数位笔' });
  assert.equal(await silver.getAttribute('aria-checked'), 'true');
  await silver.press('ArrowRight');
  assert.equal(await brush.getByRole('radio', { name: '曜黑金尖笔' }).getAttribute('aria-checked'), 'true');
  await brush.getByRole('radio', { name: /青玉毛笔/ }).click();
  assert.equal(await brush.locator('.drawing-stylus').count(), 4);
  await capture('pen-settings', '.appearance-popover');
  await switcher.click();
  await page.keyboard.press('Escape');
  assert.equal(await button('外观与主题').evaluate(node => document.activeElement === node), true);
  await page.reload();
  await label.waitFor();
  await settings();
  assert.equal(await switcher.isChecked(), false);
  assert.equal(await brush.getByRole('radio', { name: '青玉毛笔' }).getAttribute('aria-checked'), 'true');
  await switcher.click();
  await page.keyboard.press('Escape');
  await button('开始绘制').click();
  await page.waitForFunction(async () => (await window.workbench.tasks())[0]?.phase === 'drawing');
  await page.locator('.resting-pen svg').waitFor();
  await progress.getByText('正在绘制初稿').waitFor();
  await waitForRenderTool();
  await render({ svg: draft, previewOnly: true, nextLayer: 'shin-left' });
  await visible('shin-left', 'planned');
  assert.equal(await pen.getAttribute('data-pen'), 'jade');
  assert.equal(await page.locator('.drawing-highlight').count(), 0, 'Do not highlight a planned change');
  await page.evaluate(() => { window.__realNow = Date.now; Date.now = () => window.__realNow() + 20000; });
  await page.waitForTimeout(180);
  assert.equal(await penTip.isVisible(), true);
  await page.evaluate(() => { Date.now = window.__realNow; delete window.__realNow; });
  await progress.getByText('下一处 · 左小腿').waitFor();
  const first = await onLeg('left');
  await page.waitForTimeout(330);
  const moved = await onLeg('left');
  assert.ok(Math.hypot(first.x - moved.x, first.y - moved.y) > 0.1);
  await capture('pen-leg', '.main-area');
  await settings();
  for (const [name, variant] of [['曜黑金尖笔', 'onyx'], ['冰透玻璃笔', 'glass'], ['钛银数位笔', 'titanium'], ['青玉毛笔', 'jade']]) {
    await brush.getByRole('radio', { name }).click();
    assert.equal(await pen.getAttribute('data-pen'), variant);
    await onLeg('left');
  }
  await page.keyboard.press('Escape');
  await button('放大').click();
  await page.waitForTimeout(110);
  await onLeg('left');
  await button('对照').click();
  assert.equal(await page.locator('.canvas-pane:first-child .drawing-pen').count(), 0);
  await visible('shin-left', 'planned');
  await page.waitForTimeout(120);
  await onLeg('left');
  const image = page.getByAltText('绘制草稿', { exact: true });
  const rect = await image.boundingBox();
  await page.mouse.move(rect.x + rect.width / 2, rect.y + rect.height / 2);
  await page.mouse.down();
  await page.mouse.move(rect.x + rect.width / 2 + 20, rect.y + rect.height / 2 - 16);
  await page.locator('.artboard.panning').waitFor();
  assert.equal(await penTip.isVisible(), false);
  await page.mouse.up();
  await page.locator('.artboard.panning').waitFor({ state: 'detached' });
  await onLeg('left');
  await button('参考图').click();
  assert.equal(await page.locator('.drawing-pen').count(), 0);
  await finishDraft(fixture.id);
  await render({ svg: second, previewOnly: true, nextLayer: 'unrecognized-layer' });
  await page.waitForFunction(async () => (await window.workbench.tasks())[0]?.preview?.includes('Q34 56'));
  await button('成品').click();
  await visible('shin-left', 'preview');
  await progress.getByText('刚更新 · 左小腿').waitFor();
  await onLeg('left');
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await pen.waitFor({ state: 'detached' });
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await visible('shin-left', 'preview');
  await resize(980, 680, 'dark');
  await button('重置画布').click();
  await render({ svg: third, previewOnly: true });
  await visible('shin-right', 'preview');
  await page.locator('.drawing-highlight polyline').first().waitFor();
  assert.equal(await page.locator('.drawing-highlight polyline').count(), 1);
  await page.waitForTimeout(540);
  await onLeg('right');
  await capture('pen-small-dark', '.main-area');
  await page.locator('.drawing-highlight').waitFor({ state: 'detached' });
  await settings();
  await page.getByRole('radio', { name: '雾紫' }).click();
  await button('深色').click();
  await capture('pen-settings-dark', '.appearance-popover');
  assert.ok(await page.locator('.appearance-popover').evaluate(el => el.scrollWidth <= el.clientWidth && el.scrollHeight <= el.clientHeight));
  await page.keyboard.press('Escape');
  assert.equal(await progress.evaluate(el => el.scrollWidth > el.clientWidth + 1), false);
  const final = await render({ svg: third });
  assert.equal(final.success, true);
  assert.equal(await page.locator('.drawing-pen,.resting-pen').count(), 0);
  await app.evaluate((_, svgHash) => globalThis.inkframeDrawingMock.finish('completed', false, null, false,
    { status: 'pass', notes: '完成复核', svgHash }), digest(third));
  // The synthetic figure has no arms. An incomplete check must trigger only one repair.
  const waitForStore = async condition => {
    let p;
    for (let i = 0; i < 180; i++) {
      p = await store.get(fixture.id);
      if (condition(p)) return p;
      await page.waitForTimeout(40);
    }
    const { phase, reason, review, qualityRepairs, turn, message } = p.drawingRetry || {};
    assert.fail(JSON.stringify({ phase, reason, review, qualityRepairs, turn, message,
      versions: p.versions.length, progress: await progress.innerText() }));
  };
  const repair = await waitForStore(({ drawingRetry: r }) =>
    r?.qualityRepairs === 1 && r.review === 'inspect' && r.turn && r.reason === 'pending');
  await app.evaluate((_, { turn, svgHash }) => globalThis.inkframeDrawingMock.finishById[turn]('completed', false, null, false,
    { status: 'needs_work', notes: '缺少双臂', svgHash }), { turn: repair.drawingRetry.turn, svgHash: digest(third) });
  const saved = await waitForStore(p => p.versions.length === 1 && !p.drawingRetry);
  await progress.getByText('100%').waitFor();
  await progress.getByText('5 个对象图层').waitFor();
  assert.equal(await progress.evaluate(el => el.scrollWidth > el.clientWidth + 1), false);
  await capture('pen-saved-dark', '.main-area');
  assert.equal(saved.versions[0].qualityRepairs, 1);
  assert.equal(saved.versions[0].review.status, 'needs_work');
  assert.equal(await fs.readFile(store.versionPath(saved, saved.versions[0]), 'utf8'), third);
  assert.equal(await page.locator('.drawing-pen,.resting-pen').count(), 0);
  console.log('Verified continuous drawing, planned and changed legs, highlight, four brush styles, scaling, panning, compare, reduced motion and untouched SVG.');
}).catch(error => { console.error(error); process.exitCode = 1; });
