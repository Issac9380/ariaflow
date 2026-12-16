# AriaFlow 设计文档

日期：2026-12-16
状态：已批准
实现计划：`docs/superpowers/plans/2026-12-16-ariaflow.md`

## 1. 意图

把 aria2 封装成桌面下载工具 AriaFlow，公开发布到 GitHub（账号 Issac9380）。用户要的是：双击即可运行的 Windows 可执行文件，界面符合现代互联网产品的观感，仓库可以公开分享。

## 2. 目标

- Windows 可执行文件：一个 NSIS 安装包，体积小。
- 界面美观、互联网化：侧边导航、卡片式任务列表、实时进度和速度曲线、深浅两套主题、中英文切换。
- 下载管理完整：新建（链接 / 磁力 / 种子文件）、暂停 / 继续 / 删除 / 重试、种子文件选择、限速、任务详情（文件 / peers / trackers）、打开文件或文件夹。
- 常驻后台：托盘图标，关闭窗口时最小化到托盘，单实例。
- 自动更新：通过 GitHub Releases 检查并安装新版本。
- 公开仓库：README（中英）、LICENSE、第三方许可和源码。

## 3. 非目标（v1 不做）

- macOS / Linux 安装包。代码尽量不写死 Windows，但 v1 只发布 Windows。
- 连接远程 aria2 服务器。
- RSS 订阅、浏览器扩展、Tracker 列表自动更新。
- 便携版和 GitHub Actions 发布工作流。构建和发布都在本机完成。
- Windows 代码签名。需要付费证书；未签名的安装包会触发 SmartScreen 提示，在 README 里说明。

## 4. 反目标

- 不做遥测、统计、广告。
- 不把 aria2 RPC 暴露到局域网或公网。
- 不把 RPC 密钥交给前端页面。

## 5. 约束

- aria2 是 GPLv2。仓库里保留它的 COPYING、LICENSE.OpenSSL 和 1.37.0 源码包（`third_party/aria2/`），应用自身代码用 MIT。
- 本机安装 Visual Studio Build Tools（MSVC v143 和 Windows 11 SDK），Rust 切到 stable-x86_64-pc-windows-msvc。本机构建和发布用同一套工具链。
- 发布包在本机构建并上传。`aria2c.exe` 放在 `src-tauri/binaries/aria2c-x86_64-pc-windows-msvc.exe`，这是 Tauri 要求的 sidecar 位置。
- 自动更新用的签名私钥不能进仓库，只放在本机 `.keys/`（已 gitignore）。这个文件丢了，已安装的用户就收不到自动更新。
- 提交身份：Issac <216286947+Issac9380@users.noreply.github.com>，不暴露真实邮箱。

## 6. 方案对比

| 方案 | 优点 | 缺点 | 结论 |
|---|---|---|---|
| Electron + 官方 aria2c | 网页技术，本机工具链齐全 | 体积 80–100MB | 未选 |
| Tauri + 官方 aria2c | 体积约 10MB | 需要 Rust 和 C++ 工具链 | 用户选定 |
| Electron + aria2.js | 不用原生二进制 | 慢，不是官方 aria2 | 未选 |

## 7. 架构

### 7.1 进程模型

- `AriaFlow.exe`（Tauri 主进程，Rust）启动时拉起 `aria2c.exe` 子进程。参数：`--enable-rpc`、`--rpc-listen-all=false`、`--rpc-listen-port=<空闲端口>`、`--rpc-secret=<随机 32 位十六进制>`、`--rpc-max-request-size=32M`、`--dir=<下载目录>`、`--input-file` 和 `--save-session` 指向同一个会话文件、`--save-session-interval=30`、`--seed-time=0`、`--max-concurrent-downloads=5`、`--max-connection-per-server=16`、`--split=16`、`--continue`、`--log`。
- 不传 `--force-save`：已完成和已移除的任务不进会话文件，重启后不会被重新下载。AriaFlow 自己记已结束的任务（出现时间、结束时间、原始链接、结束时的状态），存在本地存储里，最多 500 条；重启后“已完成”和“失败”两个列表从这里恢复。aria2 1.37 不报告添加和完成时间，这两个时间由 AriaFlow 记。
- 退出时先调用 `aria2.shutdown`，等它存好会话后退出，最多等 6 秒，没退出就强制结束。
- 更新安装前先做同样的事：安装包下载完成后，前端调用 `prepare_update` 命令停掉 aria2，再启动安装器。Windows 上更新器启动安装器后直接结束进程，不经过正常退出流程；下载安装包期间下载任务照常进行。
- aria2c 放进一个 Windows 作业对象（kill-on-close）：AriaFlow 崩溃、被强行结束或直接退出时，系统连带结束 aria2c，不留后台进程。
- 同一时刻只允许一个实例（`tauri-plugin-single-instance`）。第二个实例启动时唤起已有窗口。

### 7.2 前后端分工

- 前端不直接访问 aria2。它调用 Tauri 命令 `rpc(method, params)`，Rust 端补上密钥后转发到 `http://127.0.0.1:<port>/jsonrpc`。
- 方法白名单：`addUri`、`addTorrent`、`addMetalink`、`remove`、`forceRemove`、`pause`、`pauseAll`、`unpause`、`unpauseAll`、`tellStatus`、`tellActive`、`tellWaiting`、`tellStopped`、`getUris`、`getFiles`、`getPeers`、`getServers`、`getGlobalStat`、`changeGlobalOption`、`changeOption`、`getGlobalOption`、`getOption`、`purgeDownloadResult`、`removeDownloadResult`、`getSessionInfo`、`getVersion`。
- 进度更新：Rust 端每秒轮询一次（正在下载、等待中、已结束、全局统计），以 `aria2://state` 事件推给前端。这和我最初说的 WebSocket 不同：轮询不用处理断线重连，更稳；界面体验一样是每秒刷新。
- 其它命令：`get_settings` / `save_settings`、`pick_torrent`（弹窗选种子文件，返回 base64）、`pick_directory`、`open_path`（只允许打开下载目录内的路径）、`engine_info`、`prepare_update`（更新安装前停掉 aria2）。

### 7.3 界面

- 布局：左侧导航（正在下载 / 等待中 / 已完成 / 失败 / 设置，底部显示全局速度和版本），顶部工具条（搜索、排序、主题、语言），主区是任务卡片。
- 任务卡片：名称、进度条、已下载 / 总大小、下载 / 上传速度、剩余时间、连接数 / 做种数。操作：暂停 / 继续、重试、删除、详情、打开。
- 详情抽屉：文件列表（种子可在开始前勾选要下载的文件）、peers、trackers、连接信息。
- 新建任务对话框：多行链接输入（自动识别磁力）、种子文件选择、保存目录、文件名、单任务连接数。
- 速度曲线：最近 60 秒的下载 / 上传速度面积图。
- 设置页：下载目录、最大同时任务数、单服务器最大连接数、全局下载 / 上传限速、主题、语言、关闭时最小化到托盘、检查更新。
- 外观：现代互联网产品风格，渐变强调色，圆角卡片，深色为默认主题（可切换）。具体配色和字体在实现时确定。

### 7.4 自动更新

- 用 `tauri-plugin-updater`，更新源是 `https://github.com/Issac9380/ariaflow/releases/latest/download/latest.json`。
- 打包时生成一对签名密钥。公钥写进 `tauri.conf.json`；私钥放在本机 `.keys/`，发布时用它给安装包签名。
- 私钥只有这一份。丢了就再也无法发布自动更新，必须保留。

### 7.5 目录结构

仓库根目录就是当前工作目录。`downloads/`（下载的压缩包和解压的源码树）和 `tmp/`（一次性验证工程）不进仓库，发布前删除。

```
README.md  README.en.md  LICENSE  .gitignore
docs/superpowers/specs/2026-12-16-ariaflow-design.md
third_party/aria2/   COPYING  LICENSE.OpenSSL  aria2-1.37.0.tar.xz  SOURCE.md
src/                 React 前端
src-tauri/           Rust 后端
```

### 7.6 发布产物

- 一个 NSIS 安装包 `AriaFlow_0.1.0_x64-setup.exe`，安装后得到 `AriaFlow.exe`，支持自动更新。

### 7.7 验证

- 类型检查和前端构建通过；Rust 编译通过。
- 启动真实应用，通过 WebView2 远程调试端口驱动界面：新建一个小文件下载并等它完成、暂停 / 继续、删除、切换主题和语言、设置保存后重启仍生效。
- 打包产物（安装版、便携版）在本机实际启动一次。
- 截图检查界面观感。
- 界面驱动方式已验证：启动应用时带 `WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS=--remote-debugging-port=<端口>`，就能用 Chrome DevTools 协议操作界面并截图。
- 自动更新验证到“能查到已发布的 v0.1.0、下载完成、签名校验通过”为止。安装并重启这一步要等第二个版本发布后才能验证。

## 8. 用户已决定

- 方案：Tauri + 官方 aria2c.exe。
- 应用名：AriaFlow（仓库名 `ariaflow`，exe 名 `AriaFlow.exe`）。
- 署名：GitHub 账号 Issac9380，邮箱用 GitHub 隐私邮箱。
- 用途：公开发布，上传到 GitHub。
- 构建环境：本机安装 Visual Studio Build Tools，统一用 MSVC 构建；一个应用只交付一个版本。

## 9. 我的决定

- 应用代码用 MIT；aria2 部分保留 GPLv2 并附源码。
- 用轮询代替 WebSocket。
- v1 只发布 Windows。
- 不做 Tracker 列表、远程 aria2、RSS。
- 前端不接触 RPC 密钥；`open_path` 只允许下载目录内的路径。
- 默认关闭到托盘；默认主题深色；语言按系统语言自动选择（中文系统用中文，其余用英文）。
- 构建和发布都在本机完成，不设 GitHub Actions 工作流。
- 只交付一个安装包，不做便携版。
- 签名私钥只放在本机 `.keys/`。
- 创建公开仓库和发布之前，先向你确认一次。

## 10. 留给实现者

- 依赖的具体版本，取构建时的最新稳定版。
- 配色、图标、插画的具体设计。
- 仓库描述、README 措辞、Release 说明。
