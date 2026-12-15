import React, { useEffect, useState } from 'react';
import { Lightbulb } from 'lucide-react';

const tips = [
  '复杂画面试试 Astra，简单画面用 Sol。',
  '参考图越清晰，细节越容易还原。',
  '绘制中看到的是草稿，细节还会变化。',
  '人物被遮挡？在要求里写清哪只手在前。',
  '画侧身人物时，说明脸朝画面哪一侧。',
  '只要完整头部？选「头像/部件」。',
  '只想提取五官？试试「表情」。',
  '单独画一件物品，可以选「道具」。',
  '需要人物和背景一起保留？选「原图精绘」。',
  '画可动角色时，选「人物」拆分身体部件。',
  '首稿开始前，可以切换绘制类型。',
  '人物拆件完成后，可以独显左右手臂检查遮挡。',
  '多人合照只画一位？写清位置和衣服颜色。',
  '先裁掉无关的边框，让主体更突出。',
  '头发和背景太接近？换张轮廓清楚的图。',
  '尽量用原图，反复转发可能压缩细节。',
  '想保留招牌文字？在要求中写出原文。',
  '指定颜色时，可直接写十六进制色值。',
  '局部修改时，也写清哪些地方不要变。',
  '一次只改一个重点，更方便比较版本。',
  '选中图层后，可以只修改这个部分。',
  '用「独显图层」检查被遮住的轮廓。',
  '用「拾取图层」直接点选画面中的部件。',
  '放大画布，检查眼睛和发丝的边缘。',
  '切换到「对照」，并排查看参考图和作品。',
  '滚动鼠标滚轮，可以缩放画布。',
  '点「重置画布」可以快速回到初始视图。',
  '展开版本记录，可以查看中间草稿。',
  '版本记录里能查到每一版用的绘制模型。',
  '喜欢旧版本？可以从那一版继续修改。',
  '在绘制记录中可以查看各阶段的进度。',
  '选中一个图层，也可以单独导出。',
  '手动编辑图层后，记得保存更改。',
  '按 Ctrl + Enter 可以发送修改指令。',
  '在设置的模型页，可以隐藏不常用的模型。',
  '新模型上线后，试试「刷新模型」。',
  '可以一边等待，一边打开其他项目。',
  '项目太多？用主体和角度给项目命名。',
  '误移除项目后，先去回收站看看。',
  '从剪贴板粘贴图片，也能导入参考图。',
];

function shuffle(last) {
  const list = [...tips];
  for (let i = list.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [list[i], list[j]] = [list[j], list[i]];
  }
  if (list[0] === last) list.push(list.shift());
  return list;
}

export function DrawingTips() {
  const [queue, setQueue] = useState(() => shuffle());
  useEffect(() => {
    const timer = setInterval(() => setQueue(list => list.length === 2
      ? [list[1], ...shuffle(list[1])] : list.slice(1)), 6500);
    return () => clearInterval(timer);
  }, []);
  return <aside className="drawing-tips" aria-label="绘制小提示">
    <div key={queue[0]} className="tip-reel">{queue.slice(0, 2).map((text, i) =>
      <div key={text} aria-hidden={i === 1}><span><b><Lightbulb size={12}/>Tips</b>{text}</span></div>)}</div>
  </aside>;
}
