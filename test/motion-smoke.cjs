const { _electron } = require('playwright');
const assert = require('node:assert/strict');
const { mkdtemp, mkdir, readFile, readdir, rm } = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { unzipSync, strFromU8 } = require('fflate');

async function check() {
  const profile = await mkdtemp(path.join(os.tmpdir(), 'inkframe-motion-'));
  const output = process.env.INKFRAME_MOTION_OUTPUT ?? profile;
  await mkdir(output, { recursive: true });
  let electron;
  let page;
  const errors = [];
  async function launch() {
    electron = await _electron.launch({ args: ['.', '--user-data-dir=' + profile], timeout: 25000 });
    page = await electron.firstWindow();
    page.on('pageerror', error => errors.push(error.message));
    await page.getByText('8 个对象图层').waitFor();
    await electron.evaluate(({ ipcMain }, { root, profile }) => {
      const { createRequire } = process.getBuiltinModule('node:module');
      const require = createRequire(root + '/package.json');
      const { Projects } = require('./desktop/projects.cjs');
      const { MotionProjects } = require('./desktop/motion-projects.cjs');
      const path = require('node:path');
      const projects = new Projects(path.join(profile, 'projects'), path.join(root, 'resources'));
      const motions = new MotionProjects(projects);
      function replace(name, handler) {
        ipcMain.removeHandler('workbench:' + name);
        ipcMain.handle('workbench:' + name, handler);
      }
      const model = 'gpt-6.2-sol';
      replace('status', () => ({ authenticated: true, state: 'ready' }));
      replace('models', () => [{ id: model, image: true }]);
      replace('motion-generate', async (event, request) => {
        const assert = require('node:assert/strict');
        assert.equal(request.model, model);
        assert.equal(request.layer, 'mouth');
        assert.equal(request.prompt, request.blink ? '保留嘴角和原有颜色' : '');
        const prepared = await motions.prepare(request.id, request);
        const eyes = request.blink
          ? '<g id="eye-left"><path d="M183 255q14 10 28 0" fill="none" stroke="#4a2d24" stroke-width="4"/></g>'
            + '<g id="eye-right"><path d="M298 250q14 10 28 0" fill="none" stroke="#4a2d24" stroke-width="4"/></g>'
          : '';
        const artwork = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="' + prepared.source.viewBox.join(' ') + '">'
          + '<g id="mouth"><path d="M224 281q31 18 62-4q-31 22-62 4Z" fill="#64352c" stroke="#64352c" stroke-width="4"/></g>'
          + eyes + '</svg>';
        const draft = await motions.commit(request.id, prepared, artwork, { model });
        event.sender.send('workbench:event', { kind: 'motion-finished', id: request.id, status: 'completed', draft });
      });
    }, { root: path.join(__dirname, '..'), profile });
    await page.reload();
    await page.getByText('8 个对象图层').waitFor();
    await page.waitForFunction(() => document.querySelector('[aria-label="Codex 模型"]')?.value === 'gpt-6.2-sol');
  }
  const button = name => page.getByRole('button', { name, exact: true });
  const dialog = () => page.getByRole('dialog', { name: '动态表情' });
  const activeImage = () => dialog().locator('img.visible-pose');
  async function waitForSuccess(message) {
    const success = dialog().getByText(message, { exact: true });
    const failure = dialog().getByRole('alert');
    await success.or(failure).first().waitFor({ timeout: 15000 });
    assert.equal(await failure.count(), 0, (await failure.allTextContents()).join('\n'));
  }
  async function exportAs(format) {
    const target = path.join(output, '橘子动态.' + format);
    await electron.evaluate(({ dialog }, output) => { dialog.showSaveDialog = async () => ({ canceled: false, filePath: output }); }, target);
    await dialog().getByRole('combobox', { name: '导出格式' }).selectOption(format);
    await dialog().getByRole('button', { name: '导出', exact: true }).click();
    await waitForSuccess('已导出 ' + format.toUpperCase());
    return readFile(target);
  }
  try {
    await launch();
    assert.equal(await button('制作动态表情').count(), 0);
    const projectFolder = path.join(profile, 'projects', (await readdir(path.join(profile, 'projects')))[0]);
    const versions = path.join(projectFolder, 'versions');
    const snapshot = path.join(versions, (await readdir(versions))[0], 'result.svg');
    const original = await readFile(snapshot, 'utf8');
    await button('设为定稿').click();
    await button('制作动态表情').click();
    await dialog().getByRole('heading', { name: '动态表情' }).waitFor();
    assert.equal(await dialog().getByRole('combobox', { name: '嘴型图层' }).inputValue(), 'mouth');
    const blink = () => dialog().getByRole('checkbox', { name: '同时眨眼' });
    assert.equal(await blink().isChecked(), false);
    await button('生成动态').click();
    await waitForSuccess('已生成并保存');
    await button('第 1 帧，关键帧').click();
    const first = await activeImage().getAttribute('src');
    await button('第 4 帧，关键帧').click();
    const second = await activeImage().getAttribute('src');
    assert.notEqual(first, second);
    for (const name of ['第 5 帧', '第 6 帧']) {
      await button(name).click();
      assert.equal(await activeImage().getAttribute('src'), second);
    }
    await button('第 2 帧').click();
    assert.equal(await activeImage().getAttribute('src'), first);
    await button('播放预览').click();
    await page.waitForFunction(() => document.querySelector('.motion-timeline .motion-key[aria-current="step"]') !== null);
    await button('暂停预览').click();
    await dialog().getByRole('textbox', { name: '动态稿名称' }).fill('说话测试');
    await button('新建动态稿').click();
    await blink().check();
    await dialog().getByRole('textbox', { name: '动作要求（选填）' }).fill('保留嘴角和原有颜色');
    await button('生成动态').click();
    await waitForSuccess('已生成并保存');
    await button('第 5 帧，关键帧').click();
    const blinkPose = await activeImage().getAttribute('src');
    await button('第 6 帧，关键帧').click();
    assert.notEqual(blinkPose, second);
    assert.equal(await activeImage().getAttribute('src'), second);
    if (process.env.INKFRAME_MOTION_OUTPUT) await page.screenshot({ path: path.join(output, '动态编辑器.png') });
    const fla = unzipSync(await exportAs('fla'));
    assert.equal(strFromU8(fla['橘子动态.xfl']), 'PROXY-CS5');
    const xfl = strFromU8(fla['DOMDocument.xml']);
    assert.match(xfl, /frameRate="8"/);
    assert.equal((xfl.match(/<DOMLayer /g) ?? []).length, 1);
    assert.match(xfl, /<DOMFrame index="0" duration="6"[^>]*><elements><DOMSymbolInstance[^>]*symbolType="graphic" loop="loop"/);
    const symbol = strFromU8(fla['LIBRARY/Expression.xml']);
    assert.equal((symbol.match(/<DOMLayer /g) ?? []).length, 8);
    assert.equal((symbol.match(/<DOMFrame index="4" duration="1"/g) ?? []).length, 2);
    assert.equal((symbol.match(/<DOMFrame index="5" duration="1"/g) ?? []).length, 2);
    assert.match(symbol, /<LinearGradient /);
    assert.match(symbol, /<SolidStroke /);
    const svg = (await exportAs('svg')).toString('utf8');
    assert.equal((svg.match(/<animate /g) ?? []).length, 6);
    assert.match(svg, /dur="0.75000000s"/);
    const gif = await exportAs('gif');
    assert.equal(gif.subarray(0, 6).toString(), 'GIF89a');
    assert.deepEqual([gif.readUInt16LE(6), gif.readUInt16LE(8)], [512, 512]);
    const select = dialog().getByRole('combobox', { name: '动态稿' });
    await select.selectOption({ label: '说话测试 · v1' });
    await page.waitForFunction(() => document.querySelector('input[aria-label="动态稿名称"]')?.value === '说话测试');
    assert.equal(await blink().isChecked(), false);
    await button('关闭动态表情').click();
    await dialog().waitFor({ state: 'detached' });
    await electron.close();
    electron = null;
    await launch();
    await button('制作动态表情').click();
    await dialog().getByRole('combobox', { name: '动态稿' }).getByRole('option', { name: '说话测试 · v1' }).waitFor({ state: 'attached' });
    await dialog().getByRole('combobox', { name: '动态稿' }).selectOption({ label: '说话测试 · v1' });
    await page.waitForFunction(() => document.querySelector('input[aria-label="动态稿名称"]')?.value === '说话测试');
    assert.equal(await blink().isChecked(), false);
    assert.equal(await readFile(snapshot, 'utf8'), original);
    assert.deepEqual(errors, []);
    console.log('Motion UI verified: finalized source, two poses, six frames, local FLA/SVG/GIF export, multiple drafts, restart and original preservation');
  } finally {
    await electron?.close();
    await rm(profile, { recursive: true, force: true, maxRetries: 4 });
  }
}

check().catch(error => { console.error(error); process.exitCode = 1; });
