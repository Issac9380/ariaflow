# AriaFlow

给 [aria2](https://aria2.github.io/) 套上现代界面的 Windows 下载器。下载由 aria2 完成，AriaFlow 负责让它好用、好看。

[English](README.en.md)

| 深色主题 | 浅色主题 |
|---|---|
| ![正在下载](docs/screenshots/downloading-dark.png) | ![已完成](docs/screenshots/completed-light.png) |

## 特性

- **aria2 内核**：多线程、断点续传，支持 HTTP、HTTPS、FTP、SFTP、磁力链接和 BT 种子文件（可以只勾选要下的文件）。
- **任务管理**：暂停、继续、删除、重试（按原链接重新新建）、删除记录。
- **看得见的进度**：实时速度、剩余时间、连接数，以及最近 60 秒的下载和上传速度曲线。
- **任务详情**：文件列表、连接、Tracker、添加时间和完成时间。
- **找得到**：搜索，按名称或大小排序。
- **顺手的细节**：深色、浅色、跟随系统三种主题；简体中文和英文；关闭窗口后留在托盘继续下载。
- **自动更新**：在设置里检查更新，一键下载并安装。

## 安装

到 [Releases](https://github.com/Issac9380/ariaflow/releases) 下载 `AriaFlow_0.1.0_x64-setup.exe`，双击安装。

- 系统要求：Windows 10 或 11，64 位。
- 首次安装会检查 WebView2 运行时，没有的话安装程序会联网下载。
- 安装包没有做代码签名。Windows SmartScreen 可能提示“Windows 已保护你的电脑”：点“更多信息”，再点“仍要运行”。

## 使用

1. 点右上角的“新建任务”，每行粘贴一个链接；或者点“选择种子文件”。
2. 下载目录、同时下载的任务数、连接数、速度限制、主题和语言在“设置”里改。
3. 关闭窗口后 AriaFlow 留在托盘里继续下载。左键点托盘图标显示窗口，右键可以退出。

## 已知限制

- 只管理本机的 aria2，不能连接远程 aria2。
- 没有 RSS 和 Tracker 列表。
- 已经拿到元数据的种子任务失败后不能重试，需要重新添加种子文件；还没拿到元数据的磁力链接可以重试。
- “删除”只移除任务，不删除磁盘上已下载的文件。

## 从源码构建

需要 Node.js 20.19+ 或 22.12+、Rust（stable，MSVC 工具链）、Visual Studio 2022 Build Tools（“使用 C++ 的桌面开发”和 Windows 11 SDK）、WebView2 运行时。

```powershell
npm install
npm run tauri build
```

安装包在 `src-tauri/target/release/bundle/nsis/`。开发用 `npm run tauri dev`；测试是 `npm test`（前端）和 `src-tauri` 目录里的 `cargo test`（后端）。

## 目录

| 路径 | 内容 |
|---|---|
| `src/` | 前端：React 19、TypeScript、Tailwind CSS 4 |
| `src-tauri/src/` | 主进程：Rust，负责启动 aria2c、轮询状态、托盘和设置 |
| `src-tauri/binaries/` | 官方的 `aria2c.exe` |
| `third_party/aria2/` | aria2 的源码包和许可证 |
| `docs/` | 设计文档、实现计划、截图 |

## 许可证

AriaFlow 的代码用 [MIT 许可证](LICENSE)。

AriaFlow 附带 aria2 1.37.0，它用 GPLv2（附 OpenSSL 例外）。许可证和源码包在 [third_party/aria2/](third_party/aria2/)。
