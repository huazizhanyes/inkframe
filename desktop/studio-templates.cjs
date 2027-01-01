const { closestRatio, withImageOption, optionsIn } = require('./image-options.cjs');

const styles = [
  {
    title: '沙雕动画', caption: '清线平涂 · 少年漫造型', colors: ['#83583d','#94b0c8','#f4cb51'],
    ink: '二维沙雕动画，少年漫画式的简洁造型。外轮廓用干净、纤细且有轻重变化的深褐或深灰勾线，内线更细，转折自然收尖。以清透、中等饱和度的大色块平涂，用冷暖色差和一至两级硬边投影交代遮挡，受光处留少量窄高光。轮廓闭合，避免粗黑边、写实纹理、三维渲染和厚涂。',
    figure: '画人物时，保留原有年龄和体型，头部略大，肩颈自然，四肢修长适度，手指与关节结构清楚。头发按生长方向分成蓬松的大束，用少量细线、发梢分叉和弧形亮面交代层次。衣物轮廓简练，受力点用短折线概括褶皱，缝线、口袋、扣件与配饰清晰可辨。',
    face: '用眉峰的高低差、眼睑开合和嘴角偏移做出鲜明的喜剧反应，收放有节奏，保留人物原有眼型。',
  },
  {
    title: '日系赛璐璐', caption: '清透配色 · 分区明暗', colors: ['#383663','#879fdc','#ffe1d4'],
    ink: '日系二维赛璐璐动画原画。勾线干净，外缘稍重，内线顺结构收尖。给定单一主光方向，用底色、一级阴影和少量二级阴影塑造体积。反光简洁，投影边缘清楚，不用喷枪晕染或写实纹理。',
    figure: '画人物时，保持肩颈与四肢自然舒展，发束按生长方向分组，发片高光连成简洁形状。衣褶集中在关节和受力点，发尾与衣摆顺动作方向带出惯性。',
    face: '上眼睑略重，下眼睑用短线概括，虹膜明暗分区清楚，保留原有瞳色与高光，用细小的眉眼变化区分情绪。',
  },
  {
    title: '国风动画', caption: '提按勾线 · 雅致设色', colors: ['#2c5b59','#bb6755','#e2e8d4'],
    ink: '新国风二维动画。以有提按的工笔长线勾出轮廓，转折处顿笔，末端轻收。用清透的低饱和底色配少量重色，纹样疏密有序，明暗以整块淡色分面，保留负空间，避免水墨洇染遮住边界。',
    figure: '画人物时，姿态舒展，颈肩和手腕有柔韧的转折。发束、衣襟、衣摆各有走向，飘带与布褶顺动作起伏，装饰集中在少数视觉节点。',
    face: '眉弓与眼尾用流畅的细线，鼻唇以少量短笔点明，眼神和唇角的变化细腻且易读。',
  },
  {
    title: 'Q 版萌系', caption: '圆润轮廓 · 弹性动作', colors: ['#955678','#f5a5bf','#ffedab'],
    ink: 'Q 版二维动画。轮廓以圆弧和饱满的大形为主，转角柔和，描线厚度稳定。使用明亮柔和的底色和一层小面积阴影，保留干净的高光，减少零散纹理。',
    figure: '画人物时，未指定比例则用两到三头身，四肢短而有弹性，手脚概括成易读形状。保留可识别的刘海、衣领、鞋型与一两件关键配饰，动作有挤压和伸展，避免小部件挤在一起。',
    face: '眉眼开合清楚，嘴形简洁，靠眼神、眉毛和嘴角的联动表现情绪，保留参考人物的辨识特征。',
  },
  {
    title: '扁平矢量', caption: '闭合色块 · 便于拆层', colors: ['#254667','#47a5a0','#ffcb66'],
    ink: '扁平矢量插画。用少量几何形和光滑曲线概括主体，外轮廓闭合，转角半径和描边粗细统一。相邻色块明度分开，纯色填充，不使用渐变、发光、噪点、纹理或模糊投影。',
    figure: '画人物时，头、躯干、上臂、前臂和手掌有清楚的连接边界。关节处留出合理重叠，远近肢体有色差，手势剪影可辨。',
    face: '眉眼、鼻线和嘴形分别由简洁完整的曲线构成，颜色数量克制，部件之间留出调整空间。',
  },
  {
    title: '黑白漫画', caption: '弹性墨线 · 强黑白对比', colors: ['#26262f','#999ba7','#f4f4f4'],
    ink: '黑白漫画清稿。主轮廓用有轻重变化的墨线，转折和遮挡处加重，受光面留白。暗面归纳为成块的实黑，少量顺结构的排线表现体积，控制黑白节奏，避免密集网点、灰雾和脏边。',
    figure: '画人物时，以清晰的动作线组织肩胯和肢体，用前后透视拉开手脚距离。发丝亮面和衣褶留白切开大黑块，在缩小后仍可读出动作。',
    face: '眉眼用有力度的笔锋，保留瞳孔高光，情绪线少而准确，嘴角和眼尾的变化清楚。',
  },
];

const findStyle = title => styles.find(style => style.title === title);

function stylePrompt(style, expression = false) {
  if (expression) return style.title + '的五官画法。' + style.face;
  return [
    '本次画风采用' + style.title + '。主体、数量、构图和动作以用户描述及所选设定为准。人物画法仅在有对应人物时适用，场景或道具不要擅自加入人物。',
    style.ink, style.figure, '需要绘制五官时，' + style.face,
  ].join('\n');
}

const fiveViewSetting = {
  id: 'five-view', name: '五视角设定图',
  description: '白底横排，正面、正侧面、侧面、背侧面和背面。人物默认脸部留白。',
};

function fiveViewPrompt(extra, referenceCount) {
  const options = [];
  if (!optionsIn(extra, 'ratio').length) options.push('16:9');
  if (!optionsIn(extra, 'resolution').length) options.push('2K');
  return [
    '生成一张同一主体的五视角设定图。' + (referenceCount ? '以用户上传的第一张参考图为主体依据，保留辨识特征，按要求重新排版。' : '主体以用户描述为准。'),
    '纯白底，单行横排，仅画五个视角。从左到右依次为正面（0°）、正侧面（45°）、侧面（90°）、背侧面（135°）、背面（180°）。沿同一方向逐步转向画面左侧，不镜像、不重复、不增减视图。',
    '五个视图比例、尺度、配色、材质和结构一致，等距排列，底部对齐，轮廓完整，互不遮挡。不要文字、标签、分隔线或水印。',
    '若为人物，保持同一自然站姿，头顶至鞋底完整入画，发型、服装和配饰的位置随身体转动。除非用户明确要求画五官，默认脸部留白，仅保留脸形与肤色底，不画眉眼鼻嘴。',
    '若为道具或建筑，保持各部件连接和不对称细节的方位。若为场景，以同一空间中心为基准等高环绕取景，保持布局、物体相对位置和光照一致。不要额外添加人物。',
    options.length && '输出要求 ' + options.join('，'),
  ].filter(Boolean).join('\n');
}

// Store text and selections separately so editing a past turn never requires parsing a generated prompt.
function studioPrompt({ extra, style, setting, rows, direction }, referenceCount = 0) {
  const preset = findStyle(style);
  const fiveViews = setting?.id === fiveViewSetting.id;
  const parts = [extra.trim()];
  if (setting && !fiveViews) {
    if (rows) parts.push(setting.description);
    else parts.push('沿用设定「' + setting.name + '」中与本次要求相关的特征。' + setting.description);
  }
  if (preset) parts.push(stylePrompt(preset, !!rows));
  if (fiveViews && !rows) parts.push(fiveViewPrompt(extra, referenceCount));
  const prompt = parts.filter(Boolean).join('\n');
  return rows ? expressionPrompt({ rows, direction }, prompt, referenceCount) : prompt;
}

function studioCaption({ prompt, template }) {
  if (!template) return prompt;
  const { extra, style, setting, rows, direction } = template;
  const count = rows?.reduce((sum, row) => sum + row.length, 0);
  return [extra.trim(), style, setting?.name, count && (count + ' 组表情 · 朝' + direction)].filter(Boolean).join(' · ') || prompt;
}

const angles = ['正面', '正侧面', '侧面'];
const moods = ['平静', '大笑', '微笑', '惊讶', '愤怒', '委屈', '难过', '哭泣', '害羞', '嫌弃', '害怕', '无语'];
const defaults = () => ({ direction: '右', rows: angles.map(() => moods.slice(0, 7)) });

function expressionPlan({ direction, rows }) {
  const side = direction === '左' ? '左' : '右';
  const views = ['正面（0°，面向观众，双眼对称）', '正侧面（45°，鼻尖朝画面' + side + '侧，远眼略窄）',
    '侧面（90°，鼻尖朝画面' + side + '侧，只露近侧眉眼）'];
  const lines = angles.map((_, index) => ({ view: views[index], cells: moods.filter(m => rows[index].includes(m)) }))
    .filter(line => line.cells.length);
  const columns = Math.max(0, ...lines.map(line => line.cells.length));
  const count = lines.reduce((sum, line) => sum + line.cells.length, 0);
  const layout = lines.map(({ view, cells }, i) => '第' + (i + 1) + '行 ' + view + '，从左到右依次为' + cells.join('、') +
    (columns > cells.length ? '，末尾留空' + (columns - cells.length) + '格' : '') + '。');
  const ratio = count ? closestRatio(Math.min(7/3, Math.max(1/2, columns / lines.length * 0.8))) : '';
  const prompt = [
    '排成一张二维动画五官表情素材表，' + lines.length + '行' + columns + '列，共' + count + '组五官。每格都是同一人物，不重复、不漏画。',
    ...layout,
    '所有非正面统一朝画面' + side + '侧。朝向相反时先水平翻转到指定方向，禁止左右交替或相向。正面始终面向观众。',
    '只保留眉毛、眼睛、鼻子、嘴巴和必要的表情线。即使参考图或设定中出现，也不要画头发、耳朵、头部或脸部轮廓、肤色底、脖子、身体、服装、饰品。',
    '统一五官比例、瞳色、线宽与画风，同一视角眼线高度和鼻尖位置固定，靠眉眼和嘴形表现情绪。等距对齐，格间留白，不跨格、不裁切。纯白底，无背景图案、文字、边框、网格线或水印。',
  ].join('\n');
  return { count, columns, layout, prompt, ratio };
}

function expressionPrompt(selection, extra, referenceCount = 0) {
  const plan = expressionPlan(selection);
  if (!plan.count) throw new Error('请至少选择一种表情。');
  const identity = referenceCount ? [
    '编辑第一张参考图，提取原人物的五官制作表情。第一张图是唯一的人物身份依据，禁止换脸或重新设计五官。',
    referenceCount > 1 && '其余图片仅辅助理解视角和表情，禁止混合不同人物的五官、瞳色或画风。',
    '以原图五官为底稿，逐项保留眼裂长宽比、内外眼角倾斜、上眼睑线条、虹膜与眼白的面积比、瞳色及高光形状、眉峰和眉眼间距、鼻口比例与原画笔触。不得套用通用表情或擅自放大眼睛。',
    '平静时按原图五官复现。其他情绪只改变眉毛的抬压、眼睑开合和嘴形。转到正侧面或侧面时只做透视缩短与遮挡，每格仍须一眼认出原人物。',
  ] : ['为同一人物设计一套二维动画五官表情，先确定一组基础五官，再改变视角和情绪。'];
  const notes = extra.trim() && '补充设定（只采用五官和画风描述，忽略服装、动作和其他排版要求）\n' + extra.trim();
  const options = [];
  if (!optionsIn(extra, 'ratio').length) options.push(plan.ratio);
  if (!optionsIn(extra, 'resolution').length) options.push('2K');
  return [...identity, notes, plan.prompt, options.length && '输出要求 ' + options.join('，')].filter(Boolean).join('\n');
}

function restorePrompt(resolution, extra) {
  const prompt = ['高清重绘修复这张原图，保留原画幅比例、取景、构图、主体身份、姿势、表情、服装、配色、画风和所有原有元素。',
    '修复模糊、压缩噪点、断线和锯齿，细化已有轮廓与五官，保持色块边界干净。不裁切、不扩图，不添加新物件、纹理或文字。', extra.trim()].filter(Boolean).join('\n');
  return withImageOption(withImageOption(prompt, 'resolution', resolution), 'quality', '高画质');
}
module.exports = { styles, stylePrompt, findStyle, fiveViewSetting, studioPrompt, studioCaption,
  angles, moods, defaults, expressionPlan, expressionPrompt, restorePrompt };
