// Only full-canvas redraws have a predictable aspect ratio. Intentional crops,
// custom canvases and edits of existing versions must keep their own geometry.
function matchReferenceCanvas(task) {
  if (!task.direct || !task.stage.reference || task.stage.base || task.layer || task.repair
    || task.project.type !== 'character' || task.stage.plan?.scope === 'part') return false;
  return !/裁切|裁剪|截取|扩图|扩画|半身|头像|特写|横版|竖版|方形|正方|宽高比|长宽比|画幅|画布|尺寸|比例改|\d+\s*[:：x×]\s*\d+|\b(?:crop|portrait|close-up|square|landscape|resize|canvas|aspect ratio)\b/i.test(task.prompt);
}

function checkCanvas(info, reference) {
  if (!reference) return;
  const { width, height } = reference;
  const [, , w, h] = info.viewBox;
  const dimension = name => Number(info.root.getAttribute(name)?.trim().replace(/px$/i, ''));
  const mismatch = (a, b) => a > 0 && b > 0 && Math.max(a * height, b * width) > 1.1 * Math.min(a * height, b * width);
  if (mismatch(w, h) || mismatch(dimension('width'), dimension('height'))) {
    const error = new Error('SVG 画布与原参考图比例不符。请按原图 ' + width + '×' + height +
      ' 的画幅和人物重新绘制，保持主体位置和外观，不要仅拉伸错稿。');
    error.canvasMismatch = true;
    throw error;
  }
}

// A missing crop, occluded hand or imperfect likeness is ordinary review
// feedback. Only act on explicit failures to receive or view the images.
function missingVisualInput(text) {
  if (!text || text.length > 8000) return false;
  if (/\bINKFRAME_IMAGE_UNAVAILABLE\b/.test(text)) return true;
  const image = '(?:原参考图|参考图(?:片|像)?|原图|对照图|截图|图片|图像|附图)';
  const missing = '(?:无法|不能|没能|未能|没有|并未|未)(?:实际|直接|成功|正常|正确)?(?:看到|看见|查看|读取|访问|打开|加载|获得|获取|收到|接收|显示|提供|传入|传递|附上|出现|返回|识别)|看不到|看不见|未见到|不可见|不可用|缺少';
  const gap = '[^，。；！？,;\\n]{0,12}';
  return new RegExp('(?:' + missing + ')' + gap + image + '(?!中|里|上|的细节)|' + image +
    '(?:内容|数据|文件|本身)?(?:在本轮|在当前|在本次|均|仍然|仍|也|并|都|暂时|实际|本轮|当前|未在[^，。]{0,12}中)?(?:' + missing + '|缺失|未附|不存在)').test(text)
    || /(?:can(?:not|'t)|unable to|could(?:n't| not)|did not|haven't)\s+(?:actually\s+)?(?:see|view|access|load|receive|open)\s+(?:the |any |a )?(?:reference |original |provided |attached |tool )?(?:image|screenshot|comparison|reference)\b|(?:image|screenshot|reference)\s+(?:(?:is |was |were )?(?:not (?:provided|available|visible|attached)|missing|unavailable))/i.test(text);
}

module.exports = { matchReferenceCanvas, checkCanvas, missingVisualInput };
