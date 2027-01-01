const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const http = require('node:http');
const os = require('node:os');
const { _electron } = require('playwright');
const { Resvg } = require('@resvg/resvg-js');
const { defaults } = require('../desktop/studio-templates.cjs');
const { nativeImageTool } = require('../desktop/image-agent.cjs');
const root = path.resolve(__dirname, '..');
const reference = path.join(root, 'resources', 'demo', 'orange-reference.png');

async function test() {
  const home = await fs.mkdtemp(path.join(os.tmpdir(), 'inkframe-tools-'));
  const requests = [], errors = [];
  const png = (await fs.readFile(reference)).toString('base64');
  let transparentPng = '', blackPng = '';
  const server = http.createServer(async (req, res) => {
    const buffers = [];
    for await (const chunk of req) buffers.push(chunk);
    const bytes = Buffer.concat(buffers);
    const form = req.url.endsWith('/edits') ? await new Response(bytes, { headers: req.headers }).formData() : null;
    const payload = form ? Object.fromEntries(form) : JSON.parse(bytes);
    requests.push({ url: req.url, payload });
    res.setHeader('content-type', 'application/json');
    if (form && payload.prompt.includes('缺少编辑接口')) {
      res.writeHead(404);
      res.end(JSON.stringify({ error: { message: 'Endpoint unavailable' } }));
      return;
    }
    if (payload.prompt?.includes('拒绝尺寸') && payload.size) {
      res.writeHead(400);
      res.end(JSON.stringify({ error: { message: 'Unsupported size' } }));
      return;
    }
    if (payload.prompt?.includes('放大接口失败')) {
      res.writeHead(503);
      res.end(JSON.stringify({ error: { message: 'upstream unavailable' } }));
      return;
    }
    const result = payload.prompt?.includes('黑底透明测试') ? blackPng : png;
    if (req.url.endsWith('/responses')) res.end(JSON.stringify({ output: [{ type: 'image_generation_call', action: 'edit', result }] }));
    else if (req.url.endsWith(':generateContent')) res.end(JSON.stringify({ candidates: [{ content: { parts: [{ inlineData: { data: result } }] } }] }));
    else res.end(JSON.stringify({ data: [{ b64_json: result }] }));
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const baseUrl = 'http://127.0.0.1:' + server.address().port;
  let app, page;
  const button = name => page.getByRole('button', { name, exact: true });
  const shot = async name => {
    if (process.env.INKFRAME_TOOLS_SCREENSHOTS) await page.screenshot({
      path: path.join(process.env.INKFRAME_TOOLS_SCREENSHOTS, name + '.png'), animations: 'disabled' });
  };
  const config = (protocol, model) => page.evaluate(draft => window.workbench['image-config'](draft),
    { protocol, model, models: [model], name: '本地接口测试', baseUrl, key: 'test-key' });
  const launch = async () => {
    app = await _electron.launch({ args: [root, '--user-data-dir=' + home] });
    page = await app.firstWindow();
    page.setDefaultTimeout(8000);
    page.on('pageerror', e => errors.push(e.message));
    await page.locator('.project').first().waitFor();
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(980, 680));
  };
  try {
    await launch();
    const renderPng = svg => new Resvg(svg).render().asPng().toString('base64');
    transparentPng = renderPng('<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32"><circle cx="16" cy="16" r="8" fill="#e66a24"/></svg>');
    blackPng = renderPng('<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64"><rect width="64" height="64" fill="#000"/><circle cx="32" cy="32" r="16" fill="#e66a24"/></svg>');
    assert.ok(transparentPng.length > 100, 'transparent PNG fixture must be generated');
    assert.ok(blackPng.length > 100, 'black PNG fixture must be generated');
    await config('images', 'gpt-image-2');
    await button('生图').click();
    await page.locator('#image-prompt').fill('测试少年');
    await button('风格模板').click();
    await shot('styles');
    await page.locator('.style-list button').first().click();
    // Templates are chips. The editor keeps the user's own description intact.
    assert.equal(await page.locator('#image-prompt').inputValue(), '测试少年');
    assert.equal(await page.getByLabel('移除风格').count(), 1);
    assert.match(await page.locator('.sheet-chip').first().innerText(), /沙雕动画/);
    await page.getByLabel('移除风格').click();
    assert.equal(await page.locator('#image-prompt').inputValue(), '测试少年');
    await button('风格模板').click();
    await page.locator('.style-list button').first().click();
    await button('设定').click();
    // The built-in five-view reference is shown before user-created settings.
    assert.match(await page.locator('.people-list').innerText(), /默认|五视角/);
    const builtInApply = page.locator('.people-list > div').first().getByRole('button', { name: '应用', exact: true });
    await page.locator('.five-view-setting img').evaluate(img => img.decode());
    await shot('settings');
    await builtInApply.click();
    assert.equal(await page.locator('.chat-attachment img').count(), 0);
    await shot('five-view');
    assert.equal(await page.locator('#image-prompt').inputValue(), '测试少年');
    assert.equal(await page.getByLabel('移除设定').count(), 1);
    await button('设定').click();
    await button('新建设定').click();
    await page.locator('.tool-photo input').setInputFiles(reference);
    await page.locator('.tool-photo img').waitFor();
    await page.getByLabel('设定名称').fill('小八');
    await page.getByLabel('设定描述').fill('蓝色眼睛');
    await button('保存设定').click();
    await page.locator('.people-list > div').last().getByRole('button', { name: '应用', exact: true }).click();
    await page.locator('.chat-attachment img').waitFor();
    assert.equal(await page.locator('#image-prompt').inputValue(), '测试少年');
    assert.equal(await page.getByLabel('移除设定').count(), 1);
    await shot('studio');
    await button('三视角表情').click();
    assert.equal(await page.locator('.expression-chooser input:checked').count(), 21);
    await shot('expression');
    await page.getByLabel('侧面·大笑', { exact: true }).uncheck();
    await button('朝画面左侧').click();
    await button('应用 20 组表情').click();
    await page.locator('.chat-attachment .face-reference').waitFor();
    await button('风格模板').click();
    assert.match(await page.locator('.style-preview').innerText(), /五官画法/);
    await page.keyboard.press('Escape');
    await button('发送').click();
    await button('去绘制').waitFor();
    const edit = requests[0];
    assert.equal(edit.url, '/v1/images/edits');
    assert.match(edit.payload.prompt, /3行7列，共20组/);
    assert.match(edit.payload.prompt, /水平翻转/);
    assert.match(edit.payload.prompt, /鼻尖朝画面左侧/);
    assert.match(edit.payload.prompt, /编辑第一张参考图/);
    assert.match(edit.payload.prompt, /沙雕动画的五官画法/);
    assert.match(edit.payload.prompt, /蓝色眼睛/);
    assert.doesNotMatch(edit.payload.prompt, /脸部留白|侧踢/);
    assert.equal(edit.payload.size, '2048x1152');
    assert.equal(Buffer.from(await edit.payload.image.arrayBuffer()).toString('base64'), png);
    await button('去绘制').click();
    await page.locator('[aria-label="首稿：表情"][aria-pressed=true]').waitFor();
    await button('生图').click();
    await page.locator('.chat-result-tools').getByText('高清放大').click();
    await button('本地放大').click();
    await button('开始放大').click();
    await page.getByText(/1020 × 1020/).first().waitFor();
    assert.equal(requests.length, 1);
    await button('预览原图').last().click();
    await button('对比原图').click();
    await page.locator('.studio-lightbox img').evaluate(el => el.decode());
    assert.equal(await page.locator('.studio-lightbox img').evaluate(el => el.naturalWidth), 510);
    assert.equal(await page.locator('.studio-zoom-controls span').innerText(), '100%');
    await page.locator('.studio-lightbox').dispatchEvent('wheel', { deltaY: -100, clientX: 480, clientY: 320 });
    await page.getByText('115%', { exact: true }).waitFor();
    await button('重置预览缩放').click();
    assert.equal(await page.locator('.studio-zoom-controls span').innerText(), '100%');
    await page.keyboard.press('Escape');
    await page.locator('.chat-result-tools').first().getByText('高清放大').click();
    await button('4K').click();
    await shot('enhance');
    await button('开始重绘').click();
    await page.getByText(/像素数没有增加.*本地放大/).waitFor();
    assert.equal(requests[1].payload.quality, 'high');
    assert.equal(requests[1].payload.size, '2880x2880');
    await button('素材库').click();
    await page.locator('.asset-grid article').nth(4).waitFor();
    await button('新建文件夹').click();
    await page.getByLabel('文件夹名称').fill('表情收藏');
    await button('保存文件夹').click();
    await page.getByRole('heading', { name: '表情收藏' }).waitFor();
    const group = title => page.locator('.asset-library aside > button').filter({ hasText: title }).first();
    await group('全部素材').click();
    await page.getByLabel('全选', { exact: true }).check();
    await page.locator('.asset-tools').getByText('收藏', { exact: true }).click();
    await page.locator('.asset-star[aria-pressed=true]').nth(4).waitFor();
    await page.getByLabel('全选', { exact: true }).check();
    await page.getByLabel('标签', { exact: true }).fill('测试素材 可用');
    await button('添加标签').click();
    await page.locator('.asset-tags').nth(4).waitFor();
    await page.getByLabel('全选', { exact: true }).check();
    await page.getByLabel('移到文件夹').selectOption({ label: '表情收藏' });
    await group('表情收藏').click();
    await page.locator('.asset-grid article').nth(4).waitFor();
    await page.getByLabel('搜索素材').fill('可用');
    await page.locator('.asset-cover img').nth(4).waitFor();
    await shot('library');
    assert.equal(await page.locator('.asset-grid article').count(), 5);
    await group('生图作品').click();
    await page.locator('.asset-open').first().click();
    await page.locator('.studio-lightbox img').waitFor();
    await page.keyboard.press('Escape');
    await button('预览原图').first().click();
    await button('复用提示词').click();
    assert.equal(await page.locator('#image-prompt').inputValue(), '测试少年');
    assert.equal(await page.locator('.sheet-chip').count(), 3);
    await page.locator('.sheet-chip').getByText(/20 组表情 · 朝左/).click();
    assert.equal(await page.locator('.expression-chooser input:checked').count(), 20);
    assert.equal(await page.getByLabel('侧面·大笑', { exact: true }).isChecked(), false);
    await page.keyboard.press('Escape');
    await button('新建对话').click();
    await button('直出').click();
    await page.locator('#image-prompt').fill('拒绝尺寸 4K，高画质');
    await button('风格模板').click();
    await page.locator('.style-list button').first().click();
    await button('设定').click();
    await page.locator('.five-view-setting button').click();
    await button('发送').click();
    await button('仅用提示词重试').waitFor();
    assert.equal(requests.length, 3);
    await button('仅用提示词重试').click();
    await button('预览原图').waitFor();
    const rejected = requests.at(-2).payload;
    assert.match(rejected.prompt, /^拒绝尺寸 4K，高画质\n.*沙雕动画[\s\S]*五视角设定图/);
    assert.equal(rejected.size, '3840x2160');
    assert.deepEqual(requests.at(-1).payload, { prompt: rejected.prompt, model: 'gpt-image-2' });
    await button('编辑提示词').click();
    assert.equal(await page.locator('#image-prompt').inputValue(), '拒绝尺寸 4K，高画质');
    assert.equal(await page.locator('.sheet-chip').count(), 2);
    await config('responses','gpt-5');
    const submit = () => page.evaluate(reference => window.workbench['image-generate']({
      chatId: 'protocols', prompt: '高清修复，高画质，2K，16:9', reference, mode: 'restore',
    }), png);
    const responsesFallback = await submit();
    assert.equal(responsesFallback.status, 'done');
    assert.match(responsesFallback.sizeNotice, /像素数没有增加.*本地放大/);
    assert.equal(responsesFallback.width, 1020);
    assert.equal(responsesFallback.height, 1020);
    assert.equal(responsesFallback.channel, '本地兜底');
    assert.deepEqual(requests.at(-1).payload.tools[0], { type: 'image_generation', action: 'edit', size: '2048x1152', quality: 'high' });
    await config('gemini','gemini-3-pro-image-preview');
    const geminiFallback = await submit();
    assert.equal(geminiFallback.status, 'done');
    assert.match(geminiFallback.sizeNotice, /像素数没有增加.*本地放大/);
    assert.equal(geminiFallback.width, 1020);
    assert.deepEqual(requests.at(-1).payload.generationConfig.imageConfig, { imageSize: '2K', aspectRatio: '16:9' });
    await config('images', 'gpt-image-2');
    const blackFallback = await page.evaluate(reference => window.workbench['image-generate']({
      chatId: 'restore-black', prompt: '黑底透明测试', reference, mode: 'restore',
    }), transparentPng);
    assert.equal(blackFallback.status, 'done');
    assert.match(blackFallback.sizeNotice, /透明区域错误地渲染成了黑底.*本地放大/);
    assert.deepEqual([blackFallback.width, blackFallback.height], [64, 64]);
    assert.equal(blackFallback.channel, '本地兜底');
    const failedFallback = await page.evaluate(reference => window.workbench['image-generate']({
      chatId: 'restore-error', prompt: '放大接口失败', reference, mode: 'restore',
    }), png);
    assert.equal(failedFallback.status, 'done');
    assert.match(failedFallback.sizeNotice, /AI 放大未完成.*本地放大/);
    assert.deepEqual([failedFallback.width, failedFallback.height], [1020, 1020]);
    assert.equal(failedFallback.channel, '本地兜底');
    await app.close();
    await launch();
    await button('素材库').click();
    await group('表情收藏').click();
    await page.locator('.asset-grid article').nth(4).waitFor();
    assert.equal(await page.locator('.asset-star[aria-pressed=true]').count(), 5);
    await page.evaluate(() => document.documentElement.dataset.theme = 'dark');
    await page.getByLabel('全选', { exact: true }).check();
    await page.locator('.asset-grid article img').first().waitFor();
    await shot('library-dark');
    await button('标为待精修').click();
    await group('待精修').click();
    await page.locator('.asset-grid article').nth(4).waitFor();
    await group('表情收藏').click();
    await button('删除文件夹').click();
    await button('确认删除').click();
    await page.getByRole('heading', { name: '全部素材' }).waitFor();
    assert.equal(await page.locator('.asset-grid article').count(), 10);
    await button('生图').click();
    await button('设定').click();
    await page.locator('.people-list > div').filter({ hasText: '小八' }).locator('img').waitFor();
    await page.keyboard.press('Escape');
    await config('responses', 'gpt-5');
    // Combine a saved work with a new upload and change which face comes first.
    await page.locator('.chat-list-item').filter({ hasText: '20 组表情' }).first().locator('.chat-list-open').click();
    await page.locator('.chat-result-tools').last().getByText('引用').click();
    const upload = path.join(root, 'resources', 'branding', 'icon.png');
    const icon = (await fs.readFile(upload)).toString('base64');
    await page.locator('.chat-toolbar input[type=file]').setInputFiles(upload);
    await page.locator('.chat-attachment img').nth(1).waitFor();
    await button('三视角表情').click();
    await button('应用 21 组表情').click();
    await button('将第 2 张设为五官参考').click();
    await button('发送').click();
    await page.locator('.chat-turn').last().locator('.chat-picture img').waitFor();
    const mixed = requests.at(-1).payload;
    assert.equal(mixed.tools[0].action, 'edit');
    assert.equal(mixed.input[0].content[1].detail, 'high');
    const mixedReferences = mixed.input[0].content.slice(1).map(r => Buffer.from(r.image_url.split(',')[1], 'base64'));
    assert.equal(mixedReferences.length, 2);
    assert.equal(mixedReferences[0].toString('base64'), icon);
    assert.equal(mixedReferences[1].subarray(0, 8).toString('hex'), '89504e470d0a1a0a');
    assert.ok(mixedReferences[1].readUInt32BE(16) > 0 && mixedReferences[1].readUInt32BE(20) > 0);
    const last = await page.evaluate(async () => (await window.workbench['image-studio']()).turns[0]);
    assert.deepEqual(last.editSource, { id: last.id, input: true });
    assert.equal(last.source[1].input, false);
    await button('预览原图').last().click();
    await button('复用提示词').click();
    await page.locator('.chat-attachment img').nth(1).waitFor();
    await button('发送').click();
    await page.locator('.chat-turn').last().locator('.chat-picture img').waitFor();
    assert.deepEqual(requests.at(-1).payload.input, mixed.input);

    // Check the actual request bodies after reopening a saved photo preset, switching
    // layouts and then removing just the layout.
    await button('新建对话').click();
    await button('直出').click();
    await button('设定').click();
    await page.locator('.people-list > div').filter({ hasText: '小八' }).getByText('应用').click();
    await page.locator('.chat-attachment img').waitFor();
    await page.locator('.chat-toolbar input[type=file]').setInputFiles(upload);
    await page.locator('.chat-attachment img').nth(1).waitFor();
    await button('移除设定').click();
    assert.equal(await page.locator('.chat-attachment img').count(), 1);
    await button('风格模板').click();
    assert.equal(await button('角色动作表').count(), 0);
    await page.locator('.style-list button').first().click();
    await button('三视角表情').click();
    await button('应用 21 组表情').click();
    await button('设定').click();
    await page.locator('.five-view-setting button').click();
    assert.equal(await page.locator('.sheet-chip').count(), 2);
    assert.equal(await page.locator('#image-prompt').inputValue(), '');
    assert.equal(await button('发送').isEnabled(), true);
    await button('发送').click();
    await button('预览原图').waitFor();
    const layout = requests.at(-1).payload;
    assert.match(layout.input[0].content[0].text, /沙雕动画[\s\S]*五视角设定图/);
    assert.doesNotMatch(layout.input[0].content[0].text, /表情素材表/);
    assert.equal(layout.tools[0].action, 'edit');
    assert.equal(layout.tools[0].size, '2048x1152');
    assert.deepEqual(layout.input[0].content.slice(1).map(part => part.image_url.split(',')[1]), [icon]);
    assert.doesNotMatch(await page.locator('.chat-bubble').innerText(), /排版|勾线/);
    await button('预览原图').click();
    await button('复用提示词').click();
    assert.equal(await page.locator('#image-prompt').inputValue(), '');
    assert.equal(await page.locator('.sheet-chip').count(), 2);
    await button('移除第 1 张参考图').click();
    assert.equal(await button('发送').isDisabled(), true);
    await page.locator('#image-prompt').fill('雨夜的街角');
    await button('移除设定').click();
    await button('发送').click();
    await button('预览原图').nth(1).waitFor();
    const styled = requests.at(-1).payload.input[0].content[0].text;
    assert.match(styled, /^雨夜的街角\n.*沙雕动画/);
    assert.doesNotMatch(styled, /五视角|动作设定表|脸部留白/);

    const submitSheet = reference => page.evaluate(data => window.workbench['image-generate'](data),
      { chatId: 'sheets', mode: 'expression', reference, template: { ...defaults(), extra: '' } });
    assert.equal((await submitSheet()).editSource, undefined);
    assert.equal(requests.at(-1).payload.tools[0].action, undefined);
    await config('gemini','gemini-3-pro-image-preview');
    assert.equal((await submitSheet(icon)).status, 'done');
    assert.equal(requests.at(-1).payload.contents[0].parts[1].inlineData.data, icon);

    const beforeDelete = await page.evaluate(async () => window.workbench['image-studio']());
    await button('新建对话').click();
    await page.locator('#image-prompt').fill('删除对话保留作品测试');
    await button('发送').click();
    await page.locator('.chat-turn').last().locator('.chat-picture img').waitFor();
    const deletedRow = page.locator('.chat-list-item').filter({ hasText: '删除对话保留作品测试' });
    await deletedRow.locator('.chat-delete').click();
    await button('删除对话').last().click();
    await deletedRow.waitFor({ state: 'detached' });
    const afterDelete = await page.evaluate(async () => window.workbench['image-studio']());
    assert.equal(afterDelete.turns.some(turn => turn.chatId === 'delete-chat-smoke'), false);
    assert.equal(afterDelete.works.length, beforeDelete.works.length + 1);

    // The default relay's Responses tool may be generation-only. Check the
    // actual multipart body and the fallback when there is no Images route.
    const count = requests.length;
    const results = await app.evaluate(async ({ app, safeStorage }, params) => {
      const { registerImageStudio } = process.getBuiltinModule('node:module').createRequire(params.module)(params.module);
      const handlers = new Map();
      const profile = { baseUrl: params.baseUrl, model: 'relay-model',
        secret: (await safeStorage.encryptStringAsync('test-key')).toString('base64') };
      registerImageStudio((key, fn) => handlers.set(key, fn), app.getPath('userData') + '/relay', () => null, () => profile);
      const send = extra => handlers.get('image-generate')({ mode: 'expression', reference: params.png,
        template: { ...params.choice, extra }, chatId: 'sheets' });
      return [await send(''), await send('缺少编辑接口'), await send('拒绝尺寸')];
    }, { module: path.join(root, 'desktop', 'image-studio.cjs'), baseUrl, png, choice: defaults() });
    assert.equal(results[0].model, nativeImageTool.model);
    assert.equal(results[1].model, 'relay-model');
    assert.equal(results[2].parameterRejected, true);
    assert.deepEqual(requests.slice(count).map(r => r.url), ['/v1/images/edits', '/v1/images/edits', '/v1/responses', '/v1/images/edits']);
    assert.equal(Buffer.from(await requests[count].payload.image.arrayBuffer()).toString('base64'), png);
    assert.equal(requests[count + 2].payload.tools[0].action, 'edit');
    await page.getByRole('button', { name: '连接设置', exact: true }).click();
    await button('诊断').click();
    await page.getByRole('heading', { name: '本地诊断包' }).waitFor();
    await button('导出诊断包').waitFor();
    const diagnosticZip = path.join(home, 'diagnostics-smoke.zip');
    await app.evaluate(({ dialog }, target) => {
      dialog.showSaveDialog = async () => ({ canceled: false, filePath: target });
    }, diagnosticZip);
    await button('导出诊断包').click();
    await page.getByRole('status').filter({ hasText: '已保存 diagnostics-smoke.zip' }).waitFor();
    assert.ok((await fs.stat(diagnosticZip)).size > 100);
    assert.deepEqual(errors, []);
    console.log('Verified templates, local photo presets, expressions, drawing handoff, enlargement fallback, preview zoom, chat deletion, diagnostic export, three image protocols, batch organization and restart.');
  } catch (error) {
    console.error(errors, await page?.locator('body').innerText().catch(() => ''));
    throw error;
  } finally {
    await app?.close().catch(() => {});
    server.closeAllConnections(); server.close();
    await fs.rm(home, { recursive: true, force: true, maxRetries: 3 });
  }
}

test().catch(error => { console.error(error); process.exitCode = 1; });
