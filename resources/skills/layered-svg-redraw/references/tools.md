# 工具用法

所有命令中的路径相对于当前工作目录；`<skill-dir>` 替换为本 Skill 的实际路径。脚本跨平台，无个人绝对路径，无 API Key，无远程服务。

## 结构检查与导出

需要 Python 3.10+；这两个命令不需要第三方依赖。

```sh
python <skill-dir>/scripts/svg_workbench.py check drawing.svg
python <skill-dir>/scripts/svg_workbench.py export drawing.svg --out deliverables --background background --reference reference.png
```

`--background` 是要去掉的顶层背景组 ID。不是背景组的 SVG 不传该参数，脚本不会猜测背景。`--reference` 可选，PNG/JPEG/WebP/GIF 参考图只嵌入 HTML，绝不会进入 SVG。

输出 `drawing.svg`、可选的 `drawing-transparent.svg`、`parts/`、`layers.json`、`layers-preview.html` 和 `checks.json`。parts 包含全部图层（包括存在的背景），layers.json 明确标记 background，记录从底到顶的顺序。

检查包括 XML、画布、ID、顶层组、资源依赖与纯矢量限制。它不是完备 SVG 标准验证器，不证明绘画相似或曲线正确。样式表会提示警告；为避免拆层后失去 CSS 继承或顺序依赖，推荐显式属性。

## 浏览器渲染

只在缺少现成的渲染手段且需要本渲染脚本时安装：

```sh
python -m pip install -r <skill-dir>/scripts/requirements-render.txt
python -m playwright install chromium
```

```sh
python <skill-dir>/scripts/svg_workbench.py render deliverables/drawing.svg --output deliverables/preview.png --scale 4 --reference reference.png
```

脚本输出原生矢量渲染的 PNG 和渲染报告；有参考图时同时输出 `preview-comparison.png`。参考图按比例适配，不拉伸；参考裁切与 SVG 画布应由绘图者事先对齐。对照标题用英文，避免依赖平台中文字体。

Chromium 不在 Playwright 默认位置时，传 `--browser-executable <浏览器路径>`。如果原有库版本可运行，不必为了版本号更新环境。脚本捕获 SVG 路径解析及页面错误，但仍需实际打开预览看效果。

## 复现随包示例

```sh
python <skill-dir>/assets/expression-example/draw_expression.py --out example-output
python <skill-dir>/scripts/svg_workbench.py export example-output/expression-layered.svg --out example-deliverables --background skin-background
python <skill-dir>/scripts/svg_workbench.py render example-deliverables/drawing.svg --output example-deliverables/preview.png --scale 4
```

示例绘图源码仅需要 Python 标准库。示例生成器的 parts 清单不含背景，而通用工具的清单含全部图层；两种清单均以自身文件内容为准，不混用。
