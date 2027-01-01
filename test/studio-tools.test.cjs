const assert = require('node:assert/strict');
const test = require('node:test');
const { styles, stylePrompt, findStyle, studioPrompt, studioCaption, fiveViewSetting, defaults, expressionPlan, expressionPrompt, restorePrompt } = require('../desktop/studio-templates.cjs');
const { updateLibrary } = require('../desktop/studio-library.cjs');
const { renderOptions, imageOptions } = require('../desktop/image-options.cjs');
const { drawingLimit } = require('../desktop/drawing-features.cjs');

test('default sheet has independent seven-expression rows and one consistent facing direction', () => {
  const choice = defaults();
  assert.equal(drawingLimit, 10);
  assert.equal(expressionPlan(choice).count, 21);
  choice.rows[1].pop();
  const text = expressionPrompt(choice, '蓝色眼睛，4K，高画质');
  assert.match(text, /3行7列，共20组/);
  assert.match(text, /第2行 正侧面.*末尾留空1格/);
  assert.match(text, /第3行 侧面.*难过/);
  assert.equal(text.match(/鼻尖朝画面右侧/g).length, 2);
  assert.match(text, /水平翻转/);
  assert.match(text, /只保留眉毛、眼睛、鼻子、嘴巴/);
  assert.match(text, /不要画头发.*身体/);
  assert.match(text, /4K/);
  assert.doesNotMatch(text, /2K/);
  const left = expressionPrompt({ direction: '左', rows: [[], [], ['害羞']] }, '');
  assert.match(left, /1行1列，共1组/);
  assert.match(left, /第1行 侧面.*朝画面左侧.*害羞/);
  assert.doesNotMatch(left, /鼻尖朝画面右侧/);
  assert.throws(() => expressionPrompt({ rows: [[], [], []] }, ''), /至少/);
});

test('expression identity and editing instructions depend on the submitted images', () => {
  const plain = expressionPrompt(defaults(), '');
  assert.doesNotMatch(plain, /第一张|其余图片/);
  const one = expressionPrompt(defaults(), '青蓝色眼睛', 1);
  assert.match(one, /编辑第一张参考图.*唯一的人物身份依据/);
  assert.match(one, /眼裂长宽比.*瞳色.*眉峰.*鼻口比例/);
  assert.doesNotMatch(one, /其余图片/);
  assert.match(expressionPrompt(defaults(), '', 3), /其余图片仅辅助/);
});

test('styles only describe artwork and keep the user composition and options untouched', () => {
  for (const style of styles) {
    const extra = '清晨空无一人的街角，4K，3:2';
    const selection = { extra, style: style.title };
    assert.equal(findStyle(style.title), style);
    assert.deepEqual(renderOptions({ protocol: 'responses' }, stylePrompt(style)), {});
    const prompt = studioPrompt(selection);
    assert.ok(prompt.startsWith(extra));
    assert.ok(prompt.includes(style.ink));
    assert.doesNotMatch(prompt, /五视角|全身站姿|单幅画面|动作设定表|留白脸|脸部留白|侧踢/);
    assert.equal(studioCaption({ prompt, template: selection }), extra + ' · ' + style.title);
    const expr = studioPrompt({ ...selection, ...defaults() }, 1);
    assert.ok(expr.includes(style.face));
    assert.ok(!expr.includes(style.figure));
    assert.match(expr, /4K，3:2/);
    assert.doesNotMatch(expr, /全身站姿|侧踢|脸部留白|头身|2K/);
    assert.equal(selection.extra, extra);
  }
});

test('only the built-in setting requests five aligned views and uses a wide default aspect', () => {
  for (const extra of ['快递员', '客厅场景', '道具茶壶']) {
    const selection = { extra, setting: fiveViewSetting, style: styles[0].title };
    const prompt = studioPrompt(selection);
    assert.ok(prompt.includes(extra));
    assert.match(prompt, /正面（0°）.*正侧面（45°）.*侧面（90°）.*背侧面（135°）.*背面（180°）/);
    assert.match(prompt, /默认脸部留白/);
    assert.doesNotMatch(prompt, /第一张参考图|黄色背包|蓝色衬衫/);
    assert.deepEqual(renderOptions({ protocol: 'responses' }, prompt), { size: '2048x1152' });
    const custom = studioPrompt({ ...selection, extra: extra + ' 4K 21:9' }, 1);
    assert.match(custom, /第一张参考图/);
    assert.doesNotMatch(custom, /2K|16:9/);
    assert.doesNotMatch(studioPrompt({ ...selection, ...defaults() }), /五视角|脸部留白/);
  }
  const setting = { id: 'local', name: '古镇', description: '两座石桥，一棵榕树' };
  const prompt = studioPrompt({ setting, extra: '黄昏' });
  assert.match(prompt, /古镇.*两座石桥/);
  assert.doesNotMatch(prompt, /五视角|人物|五官/);
  assert.equal(studioCaption({ prompt: '旧记录' }), '旧记录');
});

test('folder removal, batch tags and flags leave original works alone', () => {
  const keys = ['project:one', 'image:two'];
  const state = { folders: [], marks: {} };
  const change = (op, value, folder) => updateLibrary(state, { op, value, folder, keys });
  change('folder-save', '秋天');
  assert.throws(() => change('folder-save', ' 秋天 '), /已存在/);
  const folder = state.folders[0].id;
  change('move', '', folder);
  change('favorite', true);
  change('refine', false);
  change('tags', '红色 红色，落叶');
  change('untag', '红色');
  change('folder-save', '场景', folder);
  assert.equal(state.marks[keys[0]].folder, folder);
  change('folder-delete', '', folder);
  for (const key of keys) assert.deepEqual(state.marks[key], { favorite: true, tags: ['落叶'], refine: false });
  assert.throws(() => change('move', '', folder), /找不到/);
  assert.throws(() => updateLibrary(state, { op: 'tags', value: 'a', keys: ['__proto__'] }), /有效/);
});

test('request parameters respect model, aspect, output pixel limit and ordinary text', () => {
  const images = { protocol: 'images', model: 'gpt-image-2' };
  const responses = { protocol: 'responses', model: 'gpt-5' };
  const gemini = { protocol: 'gemini', model: 'gemini-3-pro-image-preview' };
  const prompt = restorePrompt('4K', '保留衣服颜色');
  for (const profile of [images, responses, gemini]) {
    assert.deepEqual(renderOptions(profile, '今天画什么'), {});
    assert.deepEqual(renderOptions(profile, '改成红色', 16 / 9), {});
  }
  for (const profile of [images, responses]) assert.deepEqual(renderOptions(profile, prompt, 16 / 9), { size: '3840x2160', quality: 'high' });
  assert.deepEqual(renderOptions(images, '9:16 2K 标准画质'), { size: '1152x2048', quality: 'medium' });
  assert.deepEqual(renderOptions(gemini, prompt, 3/4), { imageSize: '4K', aspectRatio: '3:4' });
  assert.deepEqual(renderOptions({ ...gemini, model: 'gemini-2.5-flash-image' }, '4K，16:9'), { aspectRatio: '16:9' });
  assert.deepEqual(renderOptions({ ...images, model: 'custom' }, prompt), {});
  assert.deepEqual(renderOptions({ ...images, model: 'gpt-image-1.5' }, '4K，3:2'), { size: '1536x1024' });
  for (const ratio of imageOptions.ratio) for (const res of imageOptions.resolution) {
    const [w, h] = renderOptions(images, ratio + ' ' + res).size.split('x').map(Number);
    assert.ok(!(w % 16 || h % 16) && w * h >= 655360 && w * h <= 8294400 && Math.max(w, h) <= 3840);
  }
});
