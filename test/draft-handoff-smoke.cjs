// npm run build && node test/draft-handoff-smoke.cjs
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { _electron } = require('playwright');
const { Projects } = require('../desktop/projects.cjs');
const { autoRecognition, imageProjectType } = require('../desktop/drawing-features.cjs');
const handoffLabel = autoRecognition ? '自动识别' : '原图精绘';

const root = path.resolve(__dirname, '..');
const resources = path.join(root, 'resources');

async function main() {
  const folder = await fs.mkdtemp(path.join(os.tmpdir(), 'inkframe-handoff-'));
  const store = new Projects(path.join(folder, 'projects'), resources);
  const gallery = path.join(folder, 'image-studio');
  const source = path.join(resources, 'demo', 'orange-reference.png');
  const prompt = '图库作品，暖色光线，保留轮廓与细节。'.repeat(40) + 'A'.repeat(800);
  const art = { id: randomUUID(), chatId: randomUUID(), prompt, status: 'done',
    ext: 'png', width: 512, height: 512, created: Date.now() };
  let electron, page;
  const errors = [];
  const button = name => page.getByRole('button', { name, exact: true });
  const open = name => page.locator(`.project[title="${name}"]`).click();
  async function launch() {
    electron = await _electron.launch({ args: [root, '--user-data-dir=' + folder] });
    page = await electron.firstWindow();
    page.setDefaultTimeout(15000);
    page.on('pageerror', error => errors.push(error.message));
    page.on('dialog', dialog => { errors.push(dialog.message()); return dialog.dismiss(); });
    await page.locator('.first-draft .project-carousel').waitFor();
  }
  async function checkDraft(type) {
    await page.locator(`.compact [aria-label="首稿：${type}"][aria-pressed=true]`).waitFor();
    assert.equal(await page.locator('.project-row.active small span').first().innerText(), type);
    assert.equal(await page.locator('.first-draft :is(h2, p, .draft-icon)').count(), 0);
    assert.equal(await page.locator('[role=dialog]').count(), 0);
  }
  async function checkHeading(selector, title) {
    const heading = page.locator(selector);
    await heading.waitFor();
    assert.equal(await heading.getAttribute('title'), title);
    assert.ok(await heading.evaluate(el => el.clientWidth > 0 && el.scrollWidth > el.clientWidth
      && getComputedStyle(el).textOverflow === 'ellipsis'));
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  }
  async function checkNewDefault() {
    await button('新建项目').click();
    await page.locator('.new-project-modal [aria-label="人物"][aria-pressed=true]').waitFor();
    await page.locator('.new-project-modal .project-carousel p').waitFor();
    await button('关闭').click();
  }
  try {
    for (const name of ['项目甲', '项目乙']) await store.importReference(await store.create('auto', name), source);
    const before = await store.list();
    await fs.mkdir(gallery);
    await fs.writeFile(path.join(gallery, 'gallery.json'), JSON.stringify([art]));
    await fs.copyFile(source, path.join(gallery, art.id + '.png'));
    await fs.copyFile(source, path.join(gallery, art.id + '.thumb.jpg'));
    await launch();
    if (!autoRecognition) {
      await page.evaluate(id => {
        localStorage.setItem('inkframe.projectType', 'auto');
        localStorage.setItem('inkframe.draftTargets', JSON.stringify({ [id]: 'auto' }));
      }, before[0].id);
      await page.reload();
      await checkDraft('原图精绘');
      assert.equal(await button('首稿：自动识别').count(), 0);
      for (const label of ['头像/部件', '表情', '场景', '道具', '人物', '原图精绘']) {
        await button('首稿：' + label).click();
        await checkDraft(label);
      }
      await assert.rejects(page.evaluate(() => window.workbench['drawing-plan']({})), /No handler registered/);
      await assert.rejects(page.evaluate(id => window.workbench.run({ id, draft: { target: 'auto' } }), before[0].id), /选择首稿类型/);
    }
    await button('新建项目').click();
    if (!autoRecognition) {
      assert.equal(await button('自动识别').count(), 0);
      assert.equal(await button('人物').getAttribute('aria-pressed'), 'true');
    }
    await button('人物').click();
    await button('关闭').click();
    await open('项目甲');
    await button('首稿：道具').click();
    await open('项目乙');
    await button('首稿：场景').click();
    await open('项目甲');
    await checkDraft('道具');
    await open('项目乙');
    await checkDraft('场景');
    for (let i = 0; i < 2; i++) {
      await button('生图').click();
      await checkHeading('.chat-heading h2', prompt);
      assert.equal(await page.locator('.chat-bubble').textContent(), prompt);
      assert.ok(await page.locator('.chat-main').evaluate(el => el.scrollWidth <= el.clientWidth));
      await button('去绘制').click();
      await page.locator('.project-row.active .project[title^="图库作品"]').waitFor();
      await checkHeading('.project-heading h1', prompt.slice(0, 40));
      assert.ok(await page.locator('.project-bar').evaluate(el => el.scrollWidth <= el.clientWidth));
      await checkDraft(handoffLabel);
      const [current, ...others] = await store.list();
      assert.equal(others.length, before.length + i);
      assert.deepEqual(others.slice(i), before);
      assert.equal(current.type, imageProjectType);
      assert.equal(current.versions.length, 0);
      assert.deepEqual(await fs.readFile(store.referencePath(current, current.reference)), await fs.readFile(source));
      if (!i) {
        if (process.env.INKFRAME_DRAFT_SCREENSHOT) await page.locator('.first-draft').screenshot({
          path: process.env.INKFRAME_DRAFT_SCREENSHOT, animations: 'disabled' });
        await button('首稿：表情').click();
      }
      await checkNewDefault();
    }
    await electron.close();
    await launch();
    await checkDraft(handoffLabel);
    await page.locator('.project[title^="图库作品"]').nth(1).click();
    await checkDraft('表情');
    await open('项目乙');
    await checkDraft('场景');
    await open('项目甲');
    await checkDraft('道具');
    await checkNewDefault();
    const saved = await store.list();
    await fs.writeFile(path.join(gallery, art.id + '.png'), 'invalid');
    await button('生图').click();
    await button('去绘制').click();
    await page.locator('.toast.error').waitFor();
    assert.ok(await page.locator('.image-studio').isVisible());
    assert.deepEqual(await store.list(), saved);
    assert.deepEqual(errors, []);
    console.log('PASS: compact draft, independent selections, direct original-image handoff, restart and invalid image');
  } finally {
    await electron?.close();
    await fs.rm(folder, { recursive: true, force: true, maxRetries: 4 });
  }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
