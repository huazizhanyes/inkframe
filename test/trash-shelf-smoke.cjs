const path = require('node:path');
const fs = require('node:fs/promises');
const assert = require('node:assert/strict');
const { withWorkbench } = require('./drawing-ui-fixture.cjs');

async function prepare(store, resources) {
  await store.create('scene', '保留在工作区');
  const demo = await store.demo();
  await store.moveToTrash(demo.id);
  for (const name of ['角色 10', '角色 2', '场景 1', '场景 2', '这个项目有一个非常长的名字用来检查小窗口下的按钮和文字布局']) {
    const project = await store.create(name.startsWith('角色') ? 'character' : 'scene', name);
    if (name.startsWith('角色')) await store.importReference(project, path.join(resources, 'demo', 'orange-reference.png'));
    await store.moveToTrash(project.id);
  }
  return demo;
}

withWorkbench(prepare, async ({ fixture: demo, store, app, page, button, capture, resize }) => {
  await app.evaluate(({ dialog }) => {
    globalThis.confirmations = [];
    globalThis.response = 1;
    dialog.showMessageBox = async (_, options) => {
      const { message, defaultId, cancelId } = options;
      globalThis.confirmations.push({ message, defaultId, cancelId });
      return { response: globalThis.response };
    };
  });
  await button('素材库').click();
  await button('回收站').click();
  const shelf = page.getByRole('region', { name: '回收站' });
  const rows = shelf.locator('.trash-entry');
  const select = name => shelf.getByRole('checkbox', { name, exact: true });
  const search = shelf.getByRole('searchbox', { name: '搜索已删除项目' });
  const sort = shelf.getByLabel('回收站排序');
  const count = async n => {
    await page.waitForFunction(n => document.querySelectorAll('.trash-entry').length === n &&
      document.querySelector('.trash-shelf [aria-label="刷新回收站"]:enabled'), n);
  };
  await count(6);
  assert.equal(await page.getByRole('dialog').count(), 0);
  await resize(1300, 800);
  for (const name of [demo.name, '角色 2', '角色 10']) {
    await rows.filter({ hasText: name }).locator('img').evaluate(img => img.decode());
  }
  await sort.selectOption('name');
  await select('选择 角色 2').check();
  await select('选择 角色 10').check();
  await shelf.getByText('已选 2 项').waitFor();
  await capture('trash-selected', '.asset-library');
  await resize(980, 680, 'dark');
  const checkLayout = locator => locator.evaluateAll(list => list.every(el => el.scrollWidth <= el.clientWidth + 1));
  assert.ok(await checkLayout(rows));
  assert.ok(await checkLayout(shelf.locator('header, .asset-tools')));
  await capture('trash-small-dark', '.asset-library');
  await search.fill('角色');
  await count(2);
  assert.equal(await button('清空回收站').count(), 0);
  assert.equal(await button('永久删除所选').count(), 0);
  assert.deepEqual(await rows.locator('strong').allTextContents(), ['角色 2', '角色 10']);
  await select('全选').check();
  await button('还原所选').click();
  await count(0);
  await shelf.getByText('没有匹配的项目').waitFor();
  assert.equal((await store.listTrash()).length, 4);
  assert.deepEqual((await store.list()).map(p => p.name).sort(), ['保留在工作区', '角色 10', '角色 2'].sort());
  await search.fill('场景');
  await count(2);
  await select('全选').check();
  await button('永久删除所选').click();
  await page.waitForFunction(() => !document.querySelector('.trash-shelf fieldset').disabled);
  assert.equal((await store.listTrash()).length, 4);
  const confirmations = await app.evaluate(() => globalThis.confirmations);
  assert.equal(confirmations.length, 1);
  assert.equal(confirmations[0].defaultId, 1);
  assert.equal(confirmations[0].cancelId, 1);
  assert.match(confirmations[0].message, /所选的 2 个项目/);
  await app.evaluate(() => { globalThis.response = 0; });
  await button('永久删除所选').click();
  await count(0);
  await search.clear();
  await count(2);
  const remaining = await store.listTrash();
  assert.equal(remaining.length, 2);
  assert.ok(remaining.some(item => item.id === demo.id));
  const corrupt = remaining.find(item => item.id !== demo.id);
  await fs.writeFile(path.join(await store.trashEntry(corrupt.key, corrupt.id), 'project.json'), '{');
  await button('刷新回收站').click();
  await shelf.getByText('项目记录损坏，无法还原。').waitFor();
  assert.ok(await button('还原 未命名项目').isDisabled());
  await select('全选').check();
  assert.ok(await button('还原所选').isDisabled());
  await button('永久删除 未命名项目').click();
  await count(1);
  await button('还原 ' + demo.name).click();
  await shelf.getByText('回收站为空').waitFor();
  assert.equal((await store.listTrash()).length, 0);
  assert.equal((await store.get(demo.id)).versions[0].id, demo.versions[0].id);
  await capture('trash-empty', '.asset-library');
  console.log('Verified inline trash covers, sorting, light and dark layouts, filtered selection, cancellation, bulk actions and damaged records.');
}).catch(error => { console.error(error); process.exitCode = 1; });
