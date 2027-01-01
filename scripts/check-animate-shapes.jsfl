// Run from Commands > Run Command with a static Inkframe FLA open in Animate.
// Inspect only the current timeline. Do not select, edit or save anything.
(function () {
  var doc = fl.getDocumentDOM();
  if (!doc) { alert('请先打开形状 FLA。'); return; }
  var layers = doc.getTimeline().layers;
  var shapes = 0, objects = 0, groups = 0, masks = 0, other = 0, unknown = 0;
  for (var i = 0; i < layers.length; i++) {
    var layer = layers[i];
    if (layer.layerType === 'mask' || layer.layerType === 'masked') masks++;
    var frame = layer.frames[0];
    if (!frame) continue;
    for (var j = 0; j < frame.elements.length; j++) {
      var item = frame.elements[j];
      if (item.elementType !== 'shape') other++;
      else if (item.isDrawingObject) objects++;
      else if (item.isGroup) groups++;
      else if (typeof item.isDrawingObject === 'undefined' || typeof item.isGroup === 'undefined') unknown++;
      else shapes++;
    }
  }
  var report = doc.name + ' 当前时间轴首帧（仅顶层）  图层 ' + layers.length
    + '  形状 ' + shapes + '  绘制对象 ' + objects + '  组 ' + groups
    + '  遮罩及被遮罩层 ' + masks + '  其他元素 ' + other + '  未识别 ' + unknown;
  fl.trace(report);
  alert(report);
})();
