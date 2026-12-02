# 闪帧Ai画师

打开闪帧Ai画师后可直接试用「橘子微笑」示例。创建表情、场景或道具项目后，将参考图拖到画布，点击「开始绘制」。画布滚轮以鼠标指针为中心缩放。首稿保存后可以选中图层进行修改、独显或导出部件。道具 Skill 按参考图划分可编辑部件，例如手机的机身、屏幕和摄像模组。

## Windows

闪帧Ai画师启动时检测本机 Codex，可直接使用现有连接。右上角「Codex 设置」支持手动选择 `codex.exe` 或安装固定版本的官方 CLI。安装下载包含原生运行组件，软件会校验包的 SHA-512。

「连接」自动检测本机 Codex，按结果提供安装、登录、验证或更换配置的操作。已有本机配置可直接开始绘制，也可先点「验证连接」。配置中转站时默认填入推荐的 HZZY 地址，也可填入其他支持 Codex Responses 的 API 基地址。「高级设置」可更改验证模型 ID。点击「验证并启用」后，由 Codex 提交内置样例图，通过后才切换。密钥使用系统加密存储，设置作用于闪帧Ai画师启动的 Codex，随时可切回本机配置。

「模型」页读取当前 Codex App Server 的模型目录，可搜索和勾选工具栏模型。默认优先显示目录中可用的 6.2 Sol、6 Astra、6.1 Sol、6.2 Astra，连接之间独立保存选项。

项目和历史版本存放在 Electron 的用户数据目录。参考图、绘制任务和修改指令交给 Codex App Server，由 Codex 执行对应 Skill。通过原生 SVG 校验后保存新版本。选中图层修改时，系统还会检查其他图层及共享定义。点击早期版本可从该版本开始另一轮修改。

## 从源码运行

需要 Node.js 24 或更新版本。应用预览和 SVG 导出无需 Python。随表情 Skill 提供的独立辅助脚本保留其原有依赖。

```powershell
npm ci
npm start
npm test
npm run package
```

`npm run package` 将 NSIS 安装包写入 `dist/`。桌面冒烟测试使用本机 CLI 读取模型目录，除此之外默认只运行本地交互。

```powershell
npm run build
node test/desktop-smoke.cjs
```

配置了可用的模型提供方后，可以用 `INKFRAME_TEST_MODEL` 测试局部修改，用 `INKFRAME_TEST_INITIAL` 测试将 PNG 拖入画布后绘制。环境变量的值填入模型目录中的模型 ID。可用 `INKFRAME_TEST_RELAY_KEY` 检查推荐中转启用和验证失败时保留现有配置。这些检查会通过 Codex 提交实际模型请求。

## macOS 本机打包

在 Mac 上安装 Codex CLI 和 Node.js 24 或更新版本，克隆本仓库后运行以下命令。首次打开工作台时可使用「选择程序」定位本机 Codex。

```sh
npm ci
npm start
npm run package:mac
```

DMG 输出到 `dist/`，分别适用于 Apple Silicon 和 Intel。先在 Mac 上验证启动、参考图导入、Codex 连接和 SVG 导出。向其他用户分发前，可使用 Apple Developer ID 签名并公证。

## 版本发布

应用右上角的 GitHub 图标打开本仓库。点击「检查更新」可比较当前版本和 GitHub 最新正式 Release，发现新版本后可打开下载页面。

发布时同步更新 `package.json` 和 `package-lock.json` 中的版本号，例如使用 `npm version patch`。在 GitHub 发布对应的 `vX.Y.Z` 正式 Release，并上传已测试的 Windows 安装包和 macOS DMG。

## 项目结构

- `ui/` React 工作台。
- `desktop/` Electron 主进程、Codex App Server 连接、项目存储和 SVG 校验。
- `resources/skills/` 表情 Skill 的应用内副本，以及场景和道具 Skill。
- `resources/demo/` 随应用发布的原创简单表情和参考图。

MIT 许可覆盖 Inkframe 应用源码、场景和道具 Skill，以及橘子示例。随应用分发的表情 Skill 为作者提供的既有材料，其再分发许可由权利人决定。Codex CLI 使用其自身的许可条款。
