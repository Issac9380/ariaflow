# AriaFlow

A modern Windows interface for [aria2](https://aria2.github.io/). aria2 does the downloading; AriaFlow makes it pleasant to use and to look at.

[简体中文](README.md)

| Dark theme | Light theme |
|---|---|
| ![Downloading](docs/screenshots/downloading-dark.png) | ![Completed](docs/screenshots/completed-light.png) |

## Features

- **aria2 engine**: multi-connection downloads with resume, for HTTP, HTTPS, FTP, SFTP, magnet links and BitTorrent files (pick the files you want).
- **Task management**: pause, resume, remove, retry (re-adds the original link), delete record.
- **Visible progress**: live speed, time left and connection count, plus a chart of the last 60 seconds of download and upload speed.
- **Task details**: files, connections, trackers, added and finished time.
- **Find things**: search, sort by name or size.
- **Small comforts**: dark, light and system themes; English and Simplified Chinese; closing the window leaves it running in the tray.
- **Automatic updates**: check for updates in Settings, then download and install with one click.

## Install

Download `AriaFlow_0.1.0_x64-setup.exe` from [Releases](https://github.com/Issac9380/ariaflow/releases) and run it.

- Requires Windows 10 or 11, 64-bit.
- The installer checks for the WebView2 runtime and downloads it if it is missing.
- The installer is not code-signed. Windows SmartScreen may show “Windows protected your PC”: choose “More info”, then “Run anyway”.

## Usage

1. Choose “New task”, paste one link per line, or pick a torrent file.
2. The download folder, number of simultaneous downloads, connections, speed limits, theme and language are in Settings.
3. Closing the window leaves AriaFlow in the tray, still downloading. Left-click the tray icon to show the window; right-click to quit.

## Known limits

- It manages only a local aria2, not a remote one.
- No RSS or tracker lists.
- A failed torrent that already has metadata cannot be retried; add the torrent file again. Magnet links that have not fetched metadata yet can be retried.
- “Remove” only removes the task. It does not delete the downloaded file.

## Build from source

You need Node.js 20.19+ or 22.12+, Rust (stable, MSVC toolchain), Visual Studio 2022 Build Tools (“Desktop development with C++” and the Windows 11 SDK), and the WebView2 runtime.

```powershell
npm install
npm run tauri build
```

The installer is written to `src-tauri/target/release/bundle/nsis/`. For development use `npm run tauri dev`; the tests are `npm test` (frontend) and `cargo test` in `src-tauri` (backend).

## Layout

| Path | Contents |
|---|---|
| `src/` | Frontend: React 19, TypeScript, Tailwind CSS 4 |
| `src-tauri/src/` | Main process: Rust; starts aria2c, polls state, tray and settings |
| `src-tauri/binaries/` | The official `aria2c.exe` |
| `third_party/aria2/` | aria2 source tarball and licenses |
| `docs/` | Design doc, implementation plan, screenshots |

## License

AriaFlow's own code is under the [MIT License](LICENSE).

AriaFlow bundles aria2 1.37.0, which is licensed under GPLv2 with the OpenSSL exception. Its licenses and source tarball are in [third_party/aria2/](third_party/aria2/).
