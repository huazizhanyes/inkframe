const test = require('node:test');
const assert = require('node:assert/strict');
const { matchReferenceCanvas, checkCanvas, missingVisualInput } = require('../desktop/drawing-vision.cjs');
const { readSvg } = require('../desktop/svg.cjs');

test('direct character redraws reject square substitutes before preview, preserving proportional SVGs', () => {
  const task = { direct: true, stage: { reference: 'reference.png' }, project: { type: 'character' }, prompt: '' };
  assert.equal(matchReferenceCanvas(task), true);
  for (const change of [{ direct: false }, { stage: { ...task.stage, base: {} } }, { layer: 'face' },
    { project: { type: 'head' } }, { prompt: '请改成 1:1' }, { prompt: '裁剪成半身' }]) {
    assert.equal(matchReferenceCanvas({ ...task, ...change }), false);
  }
  const dimensions = { width: 762, height: 1647 };
  const info = (box, size = '') => readSvg('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ' + box + '" ' +
    size + '><g id="head"><circle r="10"/></g></svg>');
  for (const box of ['762 1647', '381 824', '1524 3294']) checkCanvas(info(box), dimensions);
  assert.throws(() => checkCanvas(info('512 512'), dimensions), { canvasMismatch: true });
  assert.throws(() => checkCanvas(info('762 1647', 'width="512px" height="512px"'), dimensions), /762×1647/);
  checkCanvas(info('512 512'), null);
});

test('missing visual material differs from ordinary needs_work and occlusion notes', () => {
  for (const text of ['本轮未能查看截图内容', '原参考图未出现在可用素材中', '没有收到原图', '我看不到工具返回的截图',
    'INKFRAME_IMAGE_UNAVAILABLE', 'I cannot see the reference image.', 'The screenshot is unavailable.']) {
    assert.equal(missingVisualInput(text), true, text);
  }
  for (const text of ['已完成全图与头部对照，截图中未见明显断缝。', '看不到被遮挡的手', '看不到参考图中的手指',
    '与原图仍有偏差，缺少裙摆细节。', '未完成左臂旋转检查', '已查看截图，原图中看不到鞋底。']) {
    assert.equal(missingVisualInput(text), false, text);
  }
});
