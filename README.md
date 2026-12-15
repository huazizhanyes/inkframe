# 闪帧Ai画师 · Inkframe 1.0.1

把一张参考图重绘成**可逐层编辑的 SVG**，或先在「生图」里生成图片，再把选中的结果送到「绘制」。适合准备动画人物、表情、道具和分层背景。

**[下载 Windows / macOS 安装包](https://github.com/huazizhanyes/inkframe/releases/latest)** · [如何选绘制模式](#六种绘制模式) · [导入 Adobe Animate](#导出与交付) · [源码与打包](#从源码运行)

| 我的电脑 | 在 Release 的 Assets 里选择 |
| --- | --- |
| Windows 64 位（Intel / AMD） | `Windows-x64.exe` |
| Mac，Apple 芯片（M 系列） | `macOS-arm64.dmg` |
| Mac，Intel 芯片 | `macOS-x64.dmg` |

GitHub 版内含 Codex CLI，不含模型额度。Windows 包未做发布者签名，Mac 包为临时签名、未经 Apple 公证。请核对下载来源与 Release 校验值。首次使用可打开「橘子微笑」示例体验图层和导出，无需发起模型请求。使用 AI 绘制或生图需要联网，提示词和所用参考图会发给所选服务，费用及权限由服务方决定。

![场景绘制示例：左侧为参考图，右侧为分层 SVG](docs/screenshots/scene-comparison.jpg)

## 1.0.1 更新

- **修订版**：修复长提示词撑宽生图页面、项目标题挤占操作栏的问题。标题过长时自动省略，悬停可查看完整标题，原始提示词不变。
- **应用内更新**：正式安装包启用国内更新源。Windows 可在应用内下载更新并重启安装，Mac 提示下载对应芯片的 DMG。之前显示「当前安装包尚未配置应用内更新服务」的用户，需要手动覆盖安装一次修订版。
- **新增闪帧图坊**：在「生图」里用 Agent 讨论想法、生成或修改图片，也可以选「直出」。支持上传参考图、选择画幅与清晰度、搜索历史对话、保存原图和一键转入绘制。
- **六种绘制模式**：单独画头用「头像/部件」，保留整张插画用「原图精绘」。新建项目用左右卡片切换，每个未开画的项目单独记住选择。
- **动画素材**：人物按角度、姿势和遮挡关系处理四肢与关节；场景优先分开需要移动的对象和前后景。场景和原图精绘优先复用相似的叶簇、瓦片和水纹，减少重复路径。
- **任务中心**：可连续添加项目，最多同时绘制 5 个，其余排队。支持调整顺序、置顶、取消等待，以及中断后的恢复。草稿预览带绘制状态和耗时，完成后回到图层。
- **模型与版本**：刷新模型列表、勾选常用模型、查看每次绘制使用的模型和历史草稿。支持在重连等待时换模型。密钥可切换显示，支持查询余额的中转站可手动刷新余额。
- **项目管理**：项目移入回收站后可恢复；首稿要求和修改指令按项目、版本记忆。可清理历史草稿，保留成品和参考图。
- **导出修复**：Adobe Animate 兼容 SVG 可以展开裁切路径中直接引用的基本图形，修复部分河道、桥面等带裁切的作品无法导出整图或单层的问题。

## 第一次使用

1. 打开右上角 **连接设置 → 连接**。可以沿用本机 Codex、登录账号，或点「配置中转站」填写 API 地址与密钥，点「验证并启用」。可选用 [HZZY 中转站](https://sub2api.hzzy.top/) 或其他兼容 Codex Responses 的服务。验证会提交一张内置样例图，可能产生少量用量。密钥通过系统加密存储。
2. 在 **连接设置 → 模型** 点「刷新模型」，搜索名称或 ID，勾选希望放在顶部菜单中的模型。回到工作台选择绘制模型和推理强度。列表可见不代表当前账号一定有使用权限。
3. **已有图片**：在「绘制」点左侧「＋」，选类型并命名。拖入、粘贴或导入图片，写下想保留、去掉或拆开的部分，点「开始绘制」。支持 PNG、JPEG、WebP，最大 15 MB、33,554,432 像素，单边不超过 16,384 像素。
4. **还没有图片**：切到「生图」，在连接设置中沿用支持生图的 Codex 中转站，或添加独立生图渠道并获取模型。用文字或参考图生成图片后，点「去绘制」直接新建项目。确认绘制类型后再开始分层。

## 六种绘制模式

| 想得到什么 | 选择 | 可以这样写要求 |
| --- | --- | --- |
| 可活动的半身或全身人物 | **人物** | 保留抱臂姿势，左右手臂分层，补齐被挡住的上臂，不补画幅外的腿。 |
| 完整头像，或单独一只手等局部 | **头像/部件** | 只画头像，保留发饰、耳环和原图裁切。 |
| 眉眼鼻嘴，不需要头发和脸形 | **表情** | 保留挑眉和嘴角弧度。可隐藏满幅肤色底。 |
| 透明背景的独立物件 | **道具** | 只画盖碗，杯盖、碗身和托盘分开，不保留手。 |
| 有景深、能移动物件的动画背景 | **场景** | 保留河道和两岸建筑，船、垂柳、前景栏杆分层。 |
| 保留人物、物件和环境的完整插画 | **原图精绘** | 保留原构图、比例和光影，去掉文字，不强拆关节。 |

**场景和原图精绘不是画质档位。** 要让船单独移动、让前后景产生视差，选场景；要保留画面中的人和景、尽量还原整张图，选原图精绘。当前版本手动选择类型。

<details>
<summary>查看道具与表情的参考图和绘制结果</summary>

![道具对照](docs/screenshots/prop-comparison.jpg)

![表情对照](docs/screenshots/expression-comparison.jpg)

</details>

## 排队与续画

- **查看进度**：出现草稿不表示绘制完成。右侧「绘制记录」可查看阶段与耗时，顶部「任务中心」可拖动排队项、置顶或取消等待。空出并发名额后自动补位。
- **临时断线**：程序会检查原任务。需要改用其他模型时，在等待重连期间切换；已经运行的模型请求不能直接换模型。手动停止或额度不足后，处理好原因再点「继续」。
- **退出后恢复**：重新启动时先恢复可续画任务，再按本机保存的队列顺序提交。不要重复提交；队列不会随项目文件夹迁移。

## 编辑与版本

1. 点「对照」同时查看参考图和成品。滚轮缩放，点击图层高亮或独显，也可从画布拾取对应对象。
2. 选中需要修改的图层，说明要改的部分。拖动把手调整叠放顺序，或删除多余图层和路径。手动编辑保存前可以撤销或放弃，保存后生成新版本。
3. 在「版本记录」查看绘制模型和旧稿，选「从 vN 继续」以指定版本为底稿。使用「历史草稿空间」清理已完成的中间稿与重复 SVG，保留成品、参考图和续画记录。清理不可撤销。
4. 项目行右侧「…」可改名或直接移到回收站，误操作可恢复。在「连接设置 → 存储」更换项目目录时，可复制旧项目或直接打开新目录。

## 导出与交付

点击「导出 SVG」保存整图，或选中一个顶层对象后点「导出图层」。

| 导出选项 | 适用情况 |
| --- | --- |
| **SVG 1.1** | 保留原有矢量结构和图形复用，用于浏览器、通用矢量编辑器或轻量存档。 |
| **Adobe Animate** | 展开复用图形，将轮廓转换为可编辑的直线与曲线。输出仍是 `.svg`，不是 `.fla`。展开后体积可能变大。 |
| **另存原始 SVG** | 保留未经导出转换的原稿，便于备份或排查编辑器兼容问题。 |

多个部件需要对齐时，建议导出时保留「固定画布尺寸」。导入 Animate 后检查裁切、图案填充、半透明叠色和关节遮挡。旧作品遇到裁切引用报错，可在 1.0.1 中直接重新导出，不必重画。

## 许愿池与群二维码

点击右上角「许愿池」，扫码加入交流群。每次打开弹窗或点击「刷新二维码」都会重新获取群码。

<img src="https://wechat-qun.hzzy.xyz/community-qr.png" alt="微信交流群二维码" width="220">

[直接打开最新群码](https://wechat-qun.hzzy.xyz/community-qr.png)

## 从源码运行

需要 Node.js 24 或更新版本。应用预览和 SVG 导出无需 Python。随表情 Skill 提供的独立辅助脚本保留其原有依赖。

```powershell
npm ci
npm start
npm test
npm run package
```

`npm run package` 将 NSIS 安装包写入 `dist/`。Windows 源码不包含 `resources/codex-cli/`，需要内置 CLI 时请使用下方服务器工作流或按其校验步骤准备该目录。桌面冒烟测试使用本机 CLI 读取模型目录，除此之外默认只运行本地交互。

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

## 版本发布

在 GitHub 仓库的 Actions variables 中设置 `INKFRAME_UPDATE_URL` 和 `INKFRAME_MAC_UPDATE_URL`，分别填写 Windows 和 Mac 的公开 HTTPS 更新目录。正式工作流会检查安装包内的更新配置，缺少地址将停止构建。自建本地包仍可不配置更新源。

在 GitHub Actions 中从同一提交运行 `Package Windows release` 和 `Package macOS release`，输入与 package.json 一致的版本标签（如 `v1.0.1`）。填写同一 GitHub Release 草稿 ID 可上传安装包到草稿；检查两个工作流和三个安装包后再公开。

配置国内 HTTPS 更新源的 Windows x64 安装版启动时及运行中每 6 小时检查一次，发现新版会提示下载。同一版本在本次运行只弹一次，右上角保留更新提示。下载完成后可立即重启，或稍后从托盘退出时安装。旧安装包需手动覆盖安装一次带更新源的新版。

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

### 国内 macOS 更新源

Mac 安装版可从 OSS/CDN 检查新版，使用浏览器下载与当前应用架构一致的 DMG。打开 DMG 前请退出正在运行的软件，再将新版拖入「应用程序」并替换。旧安装版需要手动安装一次带更新地址的过渡版。

在 Mac 项目根目录运行下面的命令，把示例域名替换为自己的下载域名。临时签名可用于自测。默认打当前架构，同时发布两种架构时，在同一条打包命令中加上 `--arm64 --x64`。

```sh
npm ci
export INKFRAME_MAC_UPDATE_URL='https://updates.example.com/inkframe-updates/mac/'
npm run package:mac -- --config.mac.identity=- --config.mac.hardenedRuntime=false
```

将 `dist/` 中本次构建的 DMG 按原名上传到该目录，确认可下载后，最后上传同次构建生成的 `latest-mac.yml`。为清单配置 0 秒 CDN 缓存；覆盖后刷新清单 URL。测试新版本时，先安装过渡版，再提高版本号并重新打包上传，打开过渡版检查更新。两个版本打包时使用同一个地址。

使用下方 Actions 工作流时，在仓库 Actions variables 中设置公开地址 `INKFRAME_MAC_UPDATE_URL`，测试时勾选 `ad-hoc`。下载并解压 `Inkframe-macOS-arm64`、`Inkframe-macOS-x64` 和 `Inkframe-OSS-manifest` 三份产物，即可从 OSS 控制台按上述顺序上传两个 DMG 和合并清单。

macOS 正式包由 GitHub Actions 的 `Package macOS release` 工作流生成。运行前，在仓库的 Actions secrets 中配置以下凭据：

- `MAC_CSC_LINK`：包含私钥的 Developer ID Application `.p12` 文件的 Base64 内容。
- `MAC_CSC_KEY_PASSWORD`：导出 `.p12` 时设置的密码。
- `APPLE_ID`、`APPLE_APP_SPECIFIC_PASSWORD`、`APPLE_TEAM_ID`：用于 Apple 公证的开发者账号、App 专用密码和开发者团队 ID。

从对应的构建分支或标签启动工作流，填写版本标签及可选的 Release 草稿 ID。Apple 芯片和 Intel 安装包分别验证签名、启动包内 Codex 并测试 SVG 导出。默认流程还会公证并执行 Gatekeeper 检查。选用 `ad-hoc` 时，工作流生成临时签名的 DMG。通过检查的安装包可从 Actions 下载，填写草稿 ID 时也会上传到对应草稿。

## 项目结构

- `ui/` React 工作台。
- `desktop/` Electron 主进程、Codex App Server 连接、项目存储和 SVG 校验。
- `resources/skills/` 人物、头像/部件、原图精绘、表情、场景与道具的绘制 Skill。
- `resources/demo/` 随应用发布的原创简单表情和参考图。

MIT 许可覆盖 Inkframe 应用源码、场景和道具 Skill，以及橘子示例。随应用分发的表情 Skill 为作者提供的既有材料，其再分发许可由权利人决定。Codex CLI 使用其自身的许可条款。
