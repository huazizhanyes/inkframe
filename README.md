# 闪帧Ai画师

用 Codex 把参考图重绘成可编辑的分层 SVG。支持表情、场景、道具和动画人物素材，也可以把定稿表情做成带嘴型和眨眼的动画，导出 Animate 工程。

**[下载 Windows 安装包](https://github.com/huazizhanyes/inkframe/releases/latest)**

**推荐 Codex 中转站 · [HZZY 中转站](https://sub2api.hzzy.top/)**

在站点获取 API 密钥，再到应用的「Codex 设置 → 配置中转站」粘贴密钥并验证。已有可用的本机 Codex 时，可以直接开始绘制。

![闪帧Ai画师工作台，左侧是项目与版本，中间是参考图和标注分层的 SVG 对照，右侧是图层列表](docs/screenshots/workbench.png)

## 重绘效果对比

### 场景 · 古代寝室

![古代寝室场景对比，左侧参考图，右侧分层 SVG](docs/screenshots/scene-comparison.jpg)

### 道具 · 金色斧头

![金色斧头道具对比，左侧参考图，右侧分层 SVG](docs/screenshots/prop-comparison.jpg)

### 表情

![表情对比，左侧参考图，右侧分层 SVG](docs/screenshots/expression-comparison.jpg)

## 1. 连接 Codex

打开右上角「Codex 设置 → 连接」。软件会检测本机 CLI 和凭据。

- **已配置本机 Codex**：可以直接绘制，也可以先点「验证连接」。需要登录时可以用 ChatGPT 账号登录。
- **Windows x64 安装包**：自 v0.1.2 起随包附带官方 Codex CLI，首次打开即可检测并进入配置。若使用的构建未包含 CLI，可在连接设置点击「一键安装 Codex」，下载完成后会校验并自动检测。
- **使用中转站**：在 [HZZY 中转站](https://sub2api.hzzy.top/) 获取密钥，打开「配置中转站」，使用预填地址，输入密钥并点击「验证并启用」。也可以填入其他支持 Codex Responses 的 API 基地址。验证模型 ID 可在「高级设置」修改。

验证时，Codex 会提交一张内置样例图，可能产生少量用量。密钥使用系统加密存储，连接设置作用于应用启动的 Codex，可随时切回本机配置。

![配置 Codex 中转站表单，显示预填的 HZZY 地址和空白密钥栏](docs/screenshots/codex-relay.png)

## 2. 选择绘制模型

在顶部下拉框选择模型。「Codex 设置 → 模型」可搜索当前 Codex 的模型目录，并勾选要显示在工具栏里的模型。默认优先显示可用的 6.2 Sol、6 Astra、6.1 Sol 和 6.2 Astra。

## 3. 导入参考图并开始绘制

1. 点左侧「＋」，选择**表情、场景、道具或人物**，给项目起名。也可以打开内置的「橘子微笑」示例。人物类型为后续动画制作细分手臂、手、腿和脚等部件，并补画肩根和腋下衣料，让抬手后露出的部位依然完整。
2. 将 PNG、JPEG 或 WebP 拖入画布，或点「导入」。应用会识别图片的实际编码。
3. 点「开始绘制」。应用把参考图和指令交给 Codex App Server，由 Codex 执行对应 Skill，手绘原生 SVG。绘制首稿时，右侧会显示参考图、当前阶段和用时。新人物项目导入 V3 验收使用的原始 PNG 时，直接载入已验收的 24 层 V3 成品。
4. 首稿保存后，点「对照」查看效果。用滚轮缩放，点击右侧图层可高亮画布中的对应部件，也可以独显或发送局部修改指令。拖动图层的把手可调整叠放顺序，点击回收站图标可删除对应图层或路径。保存前可以撤销或放弃，点击「保存」会生成一个新版本。
5. 普通绘制工作台提供 SVG 导出。点击「导出 SVG」保存整图，选中顶层图层后点「导出图层」可单独保存部件。

![新建项目对话框中的表情、场景和道具选项](docs/screenshots/new-project.png)

### 切换项目与继续绘制

- 最多同时运行 5 个项目。绘制中可以切换或新建项目，已启动的任务会继续运行。
- 每个项目沿用同一个 Codex 会话。「从 vN 继续」会在该会话中使用所选版本作为底稿。
- 点「停止」会中断当前回合。「继续」会先查原回合，仍在运行就接回，已中断就从保留的草稿继续。已有完整稿及匹配的对照截图时，只补视觉结论和保存。
- 临时断线会自动检查原任务，间隔逐步延长至 60 秒。已确认中断且没有可用草稿时，会提示重新开始所需的绘制。手动停止或额度不足后，点「继续」才会恢复。

## 4. 制作动态表情

将表情「设为定稿」，再点「制作动态表情」。Codex 会按照定稿嘴型绘制第二个说话姿态。可勾选眼睛眨动，在六帧时间轴中播放检查。支持导出 FLA、SVG 和 GIF。要在 Adobe Animate 中继续编辑图层和时间轴，请选择 FLA。

![动态表情编辑器，包含预览、嘴型图层、眨眼选项、六帧时间轴和 Animate 工程导出](docs/screenshots/motion.png)

## 管理项目与资产

- 打开「Codex 设置 → 存储」选择项目目录。参考图、分层 SVG、版本和动态稿一起保存。切换时可以复制已有项目，也可以直接打开新目录。
- 点项目行右侧的铅笔图标可重命名。点回收站图标并确认后，会将该项目移到系统回收站。

## 许愿池与群二维码

点击右上角「许愿池」，左边是随软件附带的微信赞赏码，右边是交流群二维码。每次打开弹窗或点击「刷新二维码」都会重新获取群码。

| 微信赞赏 | 加入交流群 |
| :---: | :---: |
| <img src="ui/assets/appreciation-qr.jpg" alt="微信赞赏码" width="220"> | <img src="https://wechat-qun.hzzy.xyz/community-qr.png" alt="微信交流群二维码" width="220"> |

[直接打开最新群码](https://wechat-qun.hzzy.xyz/community-qr.png)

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

在 Mac 上安装 Node.js 24 或更新版本，再进入本仓库目录打包。构建会从 npm 下载并校验对应架构的 Codex CLI。

```sh
npm ci
npm run package:mac
```

DMG 输出到 `dist/`，默认跟随当前 Node.js 的架构。`arm64` 对应 Apple Silicon，`x64` 对应 Intel。需要同时生成两个架构时，运行 `npm run package:mac -- --arm64 --x64`。

打开 DMG 后，把应用拖进「应用程序」。安装版会自动检测自带的 Codex CLI。使用 `npm start` 运行源码时，先安装 [Codex CLI](https://developers.openai.com/codex/cli/)。也可以通过设置中的「选择程序」指定 CLI，路径可用 `command -v codex` 查看。

没有 Apple Developer ID、本机需要给应用签名时，可以用 `npm run package:mac -- --config.mac.identity=- --config.mac.hardenedRuntime=false` 生成临时签名的测试包。向其他用户正式分发前，请使用 Apple Developer ID 签名并公证。

v0.1.3 的 Mac 安装包使用临时签名。如果你确认安装包来自本仓库的 GitHub Release，遇到「Apple 无法验证」时，先把应用拖进「应用程序」并尝试打开，再到「系统设置 → 隐私与安全性」点击「仍要打开」，然后确认。参见 [Apple 支持](https://support.apple.com/zh-cn/102445)。

## 版本发布

Windows x64 安装版支持国内 HTTPS 更新源。启动时及运行中每 6 小时检查一次，发现新版会提示下载。同一版本在本次运行只弹一次，右上角保留更新提示。下载完成后可立即重启，或稍后从托盘退出时安装。0.1.4 老安装包需手动覆盖安装一次带更新源的新版。

### 国内 Windows 更新源

1. 在阿里云 OSS 控制台创建专用 Bucket，地域选中国内地（如杭州），存储类型选标准，读写权限选私有。创建 `windows/x64/` 目录。
2. 准备一个已完成 ICP 备案的域名。到 CDN 控制台的「域名管理 → 添加域名」，填写自己的下载子域名，加速区域选「仅中国内地」，业务类型选「大文件下载」。按提示验证域名归属，源站类型选「OSS 域名」，选择刚创建的 Bucket。
3. 在加速域名的「回源配置 → 阿里云 OSS 私有 Bucket 回源」完成角色授权，再开启私有 Bucket 回源，选择「同账号回源」。CDN 对用户提供公开读取，OSS 保持私有。更新目录只放公开分发的程序文件。
4. 在该域名启用 HTTPS 并配置匹配子域名的证书，到 DNS 服务商添加 CNAME，记录值使用 CDN 分配的地址。在 CDN 缓存规则中按文件后缀名添加 `yml` 规则，过期时间设置为 0 秒，按版本命名的安装包及 blockmap 可设置较长缓存。支持单段 Range 请求时可使用差分下载。
5. 在项目根目录运行以下 PowerShell 命令。把示例域名换成自己的 CDN 域名，首次过渡包与后续版本使用同一目录。每次发布新版本时递增一次版本号。

```powershell
$env:INKFRAME_UPDATE_URL = 'https://updates.example.com/windows/x64/'
npm version patch --no-git-tag-version
npm run package -- --x64
```

6. 在 `dist/` 找到同一次构建生成的 `.exe`、`.exe.blockmap` 和 `latest.yml`。先把前两项按原文件名传到 OSS 的 `windows/x64/`，通过 CDN 确认能下载后，最后上传或覆盖清单，再在 CDN 刷新该清单的 URL。保留旧版本的 blockmap。可用浏览器无痕窗口打开清单，核对版本号。然后在测试机从上一版本点击下载、重启，重新打开更新窗口检查当前版本。

使用已登录的 OSS 控制台即可上传，无需为桌面端创建 AccessKey。打包命令只使用公开 HTTPS 目录，未指定目录的本地包关闭 Windows 应用内更新。若以后改为自动上传，发布身份的写权限应限定到发布 Bucket 的更新目录。

公开分发建议从过渡版本开始使用同一发布者的 Windows 代码签名。准备好 electron-builder 可用的签名身份后，在打包终端设置 `$env:INKFRAME_SIGN_WINDOWS = '1'` 强制签名，检查安装包的 Authenticode 状态和 `dist/win-unpacked/resources/app-update.yml` 中的 `publisherName`。签名私钥和口令放在仓库外的证书存储或发布环境。未签名测试包使用 HTTPS 和清单中的 SHA-512 校验下载内容。

macOS 正式包由 GitHub Actions 的 `Package macOS release` 工作流生成。运行前，在仓库的 Actions secrets 中配置以下凭据：

- `MAC_CSC_LINK`：包含私钥的 Developer ID Application `.p12` 文件的 Base64 内容。
- `MAC_CSC_KEY_PASSWORD`：导出 `.p12` 时设置的密码。
- `APPLE_ID`、`APPLE_APP_SPECIFIC_PASSWORD`、`APPLE_TEAM_ID`：用于 Apple 公证的开发者账号、App 专用密码和开发者团队 ID。

从对应的构建分支或标签启动工作流，填写版本标签及可选的 Release 草稿 ID。Apple 芯片和 Intel 安装包分别验证签名、启动包内 Codex 并测试 SVG 导出。默认流程还会公证并执行 Gatekeeper 检查。选用 `ad-hoc` 时，工作流生成临时签名的 DMG。通过检查的安装包可从 Actions 下载，填写草稿 ID 时也会上传到对应草稿。

## 项目结构

- `ui/` React 工作台。
- `desktop/` Electron 主进程、Codex App Server 连接、项目存储和 SVG 校验。
- `resources/skills/` 表情、场景、道具与动画人物的绘制 Skill。
- `resources/demo/` 随应用发布的原创简单表情和参考图。

MIT 许可覆盖 Inkframe 应用源码、场景和道具 Skill，以及橘子示例。随应用分发的表情 Skill 为作者提供的既有材料，其再分发许可由权利人决定。Codex CLI 使用其自身的许可条款。
