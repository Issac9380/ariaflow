//! The nine Tauri commands the frontend calls.

use crate::engine::{self, Engine, EngineInfo};
use crate::settings::{self, Settings};
use crate::tray;
use crate::AppState;
use serde::Serialize;
use serde_json::{json, Value};
use std::path::Path;
use std::sync::atomic::Ordering;
use std::time::Duration;
use tauri::{AppHandle, State};
use tauri_plugin_dialog::DialogExt;
use tauri_plugin_opener::OpenerExt;

/// A `.torrent` picked in a file dialog, ready for `aria2.addTorrent`.
#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct TorrentFile {
    pub name: String,
    pub data_base64: String,
}

/// Forwards one whitelisted `aria2.*` method. The frontend never sees the
/// RPC secret: [`Engine::call`] adds it.
#[tauri::command]
pub async fn rpc(
    state: State<'_, AppState>,
    method: String,
    params: Vec<Value>,
) -> Result<Value, String> {
    if !engine::is_allowed(&method) {
        return Err(format!("method is not allowed: {method}"));
    }
    let engine = state.engine().ok_or_else(|| engine_unavailable(&state))?;
    // “另存为”只能是文件名：带路径的名字会让 aria2 写到下载目录外面
    if let Some(out) = add_options(&method, &params)
        .and_then(|options| options.get("out"))
        .and_then(Value::as_str)
    {
        if !engine::is_file_name(out) {
            return Err(format!("the out option must be a file name without a path: {out}"));
        }
    }
    let dir = download_dir_option(&method, &params);
    let answer = engine.call(&method, params).await?;
    // Only a download aria2 accepted counts: that folder now holds its files.
    if let Some(dir) = dir {
        state.remember_dir(&dir);
    }
    Ok(answer)
}

/// The options object of an `add*` call, when the call has one.
fn add_options<'a>(method: &str, params: &'a [Value]) -> Option<&'a Value> {
    match method {
        "aria2.addUri" | "aria2.addMetalink" => params.get(1),
        "aria2.addTorrent" => params.get(2),
        _ => None,
    }
}

/// The `dir` option of an `add*` call, when it has one.
fn download_dir_option(method: &str, params: &[Value]) -> Option<String> {
    add_options(method, params)?
        .get("dir")?
        .as_str()
        .filter(|dir| !dir.is_empty())
        .map(str::to_string)
}

#[tauri::command]
pub fn get_settings(state: State<'_, AppState>) -> Settings {
    state
        .settings
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
        .clone()
}

#[tauri::command]
pub async fn save_settings(
    app: AppHandle,
    state: State<'_, AppState>,
    settings: Settings,
) -> Result<(), String> {
    settings::save(&state.settings_path, &settings)?;
    let previous = {
        let mut current = state
            .settings
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        std::mem::replace(&mut *current, settings.clone())
    };
    // Files already downloaded into the old folder must stay openable.
    if previous.download_dir != settings.download_dir {
        state.remember_dir(&previous.download_dir);
    }
    if previous.language != settings.language {
        tray::apply_language(&app, &settings.language);
    }
    // Without an engine there is nothing to push the limits to; they are
    // applied at the next start. Appearance settings still take effect.
    if let Some(engine) = state.engine() {
        apply_settings(&engine, &settings, None).await?;
    }
    Ok(())
}

/// Pushes the runtime-changeable settings into aria2.
pub(crate) async fn apply_settings(
    engine: &Engine,
    settings: &Settings,
    timeout: Option<Duration>,
) -> Result<(), String> {
    let mut options = json!({
        "max-concurrent-downloads": settings.max_concurrent.to_string(),
        "max-connection-per-server": settings.max_connections.to_string(),
        "max-overall-download-limit": settings.max_overall_download_limit.to_string(),
        "max-overall-upload-limit": settings.max_overall_upload_limit.to_string(),
    });
    if !settings.download_dir.is_empty() {
        options["dir"] = json!(settings.download_dir);
    }
    engine
        .call_with_timeout("aria2.changeGlobalOption", vec![options], timeout)
        .await
        .map(|_| ())
}

#[tauri::command]
pub async fn pick_torrent(app: AppHandle) -> Result<Option<TorrentFile>, String> {
    let (sender, receiver) = tokio::sync::oneshot::channel();
    app.dialog()
        .file()
        .add_filter("Torrent (*.torrent)", &["torrent"])
        .pick_file(move |path| {
            let _ = sender.send(path);
        });
    let Some(picked) = receiver
        .await
        .map_err(|_| "the file dialog was closed".to_string())?
    else {
        return Ok(None);
    };
    let path = picked.into_path().map_err(|err| err.to_string())?;
    let data = std::fs::read(&path)
        .map_err(|err| format!("failed to read {}: {err}", path.display()))?;
    let name = path
        .file_name()
        .map(|name| name.to_string_lossy().into_owned())
        .unwrap_or_default();
    Ok(Some(TorrentFile {
        name,
        data_base64: base64_encode(&data),
    }))
}

#[tauri::command]
pub async fn pick_directory(
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<Option<String>, String> {
    let start = state
        .settings
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
        .download_dir
        .clone();
    let (sender, receiver) = tokio::sync::oneshot::channel();
    let mut dialog = app.dialog().file();
    if !start.is_empty() && Path::new(&start).is_dir() {
        dialog = dialog.set_directory(&start);
    }
    dialog.pick_folder(move |path| {
        let _ = sender.send(path);
    });
    let Some(picked) = receiver
        .await
        .map_err(|_| "the folder dialog was closed".to_string())?
    else {
        return Ok(None);
    };
    let path = picked.into_path().map_err(|err| err.to_string())?;
    Ok(Some(path.to_string_lossy().into_owned()))
}

/// Opens a file or folder, but only when it lives inside a directory AriaFlow
/// downloads into: the default one or one a task was saved to. The frontend
/// must not be able to launch arbitrary paths, and a file name that came from
/// a server must not be able to step out of its folder.
#[tauri::command]
pub fn open_path(
    app: AppHandle,
    state: State<'_, AppState>,
    path: String,
    reveal: bool,
) -> Result<(), String> {
    let mut roots = vec![state
        .settings
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
        .download_dir
        .clone()];
    roots.extend(
        state
            .known_dirs
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .iter()
            .cloned(),
    );
    let allowed = roots
        .iter()
        .filter(|root| !root.is_empty())
        .any(|root| engine::is_path_allowed(Path::new(&path), Path::new(root)));
    if !allowed {
        return Err(format!("path is outside the download directories: {path}"));
    }
    if reveal {
        app.opener()
            .reveal_item_in_dir(&path)
            .map_err(|err| err.to_string())
    } else {
        shell_open(&path)
    }
}

/// 用系统默认程序打开文件。
///
/// 直接调 `ShellExecuteW`：立即返回，失败时带系统错误码。插件的 `open_path`
/// 会先起一个隐藏的 PowerShell 去打开，慢半秒，而且它后来有没有成功调用方不知道。
#[cfg(windows)]
fn shell_open(path: &str) -> Result<(), String> {
    use std::os::windows::ffi::OsStrExt;
    use windows_sys::Win32::UI::Shell::ShellExecuteW;
    use windows_sys::Win32::UI::WindowsAndMessaging::SW_SHOWNORMAL;

    mark_downloaded(path);

    let wide = |text: &str| -> Vec<u16> {
        std::ffi::OsStr::new(text)
            .encode_wide()
            .chain(std::iter::once(0))
            .collect()
    };
    let verb = wide("open");
    let file = wide(path);

    // SAFETY: 两个字符串都以 NUL 结尾，调用期间不被修改；其余参数为空指针。
    let result = unsafe {
        ShellExecuteW(
            std::ptr::null_mut(),
            verb.as_ptr(),
            file.as_ptr(),
            std::ptr::null(),
            std::ptr::null(),
            SW_SHOWNORMAL,
        )
    };

    // 大于 32 是成功；小于等于 32 是错误码
    if result as isize > 32 {
        Ok(())
    } else {
        Err(format!("cannot open {path}: system error {}", result as isize))
    }
}

#[cfg(not(windows))]
fn shell_open(path: &str) -> Result<(), String> {
    tauri_plugin_opener::open_path(path, None::<&str>).map_err(|err| err.to_string())
}

/// Marks a file as downloaded from the internet, the way a browser does.
///
/// Windows uses the mark to decide whether to check a program or script before
/// it runs (SmartScreen, the script-host warnings). aria2 does not write it,
/// so a file saved by AriaFlow would otherwise be launched unchecked. A mark
/// that is already there is left alone. Best effort: a filesystem without
/// alternate data streams just skips it.
#[cfg(windows)]
pub(crate) fn mark_downloaded(path: &str) {
    if !Path::new(path).is_file() {
        return;
    }
    let stream = format!("{path}:Zone.Identifier");
    if std::fs::metadata(&stream).is_ok() {
        return;
    }
    let _ = std::fs::write(&stream, b"[ZoneTransfer]\r\nZoneId=3\r\n");
}

#[cfg(not(windows))]
pub(crate) fn mark_downloaded(_path: &str) {}

#[tauri::command]
pub fn engine_info(state: State<'_, AppState>) -> EngineInfo {
    match state.engine() {
        Some(engine) => engine.info(),
        None => EngineInfo {
            version: String::new(),
            port: 0,
            pid: 0,
            running: false,
        },
    }
}

/// Asks aria2 to write its session file before an update is installed.
///
/// The engine keeps running. If the install does not happen (the user
/// declines the elevation prompt, the installer cannot be launched), downloads
/// carry on as if nothing had been asked. When the installer does run, the
/// app process is gone by then or the installer closes it.
#[tauri::command]
pub async fn prepare_update(state: State<'_, AppState>) -> Result<(), String> {
    if let Some(engine) = state.engine() {
        // aria2 saves the session on its own every 30 seconds, so a failure
        // here is not a reason to block the update.
        let _ = engine.call("aria2.saveSession", vec![]).await;
    }
    Ok(())
}

/// Starts aria2 again after a failed or lost connection, without restarting
/// the app. The frontend shows "connecting" until the poller reports back.
///
/// The start is claimed before anything else happens: a second click while
/// the old engine is still shutting down is refused, and the poller reports
/// "starting" for the whole restart.
#[tauri::command]
pub async fn restart_engine(app: AppHandle, state: State<'_, AppState>) -> Result<(), String> {
    if state.stopping.load(Ordering::SeqCst) {
        return Err("AriaFlow is shutting down".to_string());
    }
    if !crate::claim_start(&state) {
        return Err("the download engine is already starting".to_string());
    }
    let old = state
        .engine
        .write()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
        .take();
    if let Some(engine) = old {
        // The offline screen can come from a single failed poll while aria2 is
        // fine, for instance right after the machine wakes up. Ending a
        // running engine would interrupt every download, so ask aria2 first;
        // the next poll then recovers on its own.
        if engine.is_healthy().await {
            *state
                .engine
                .write()
                .unwrap_or_else(|poisoned| poisoned.into_inner()) = Some(engine);
            state.starting.store(false, Ordering::SeqCst);
            return Ok(());
        }
        engine.shutdown().await;
    }
    crate::spawn_start(&app)
}

fn engine_unavailable(state: &AppState) -> String {
    if state.starting.load(Ordering::SeqCst) {
        return "the download engine is starting".to_string();
    }
    state
        .engine_error
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
        .clone()
        .unwrap_or_else(|| "the download engine is not running".to_string())
}

const BASE64_ALPHABET: &[u8; 64] =
    b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

/// Standard base64 with padding, which is what `aria2.addTorrent` expects.
fn base64_encode(data: &[u8]) -> String {
    let mut out = String::with_capacity(data.len().div_ceil(3) * 4);
    for chunk in data.chunks(3) {
        let bytes = [
            chunk[0],
            chunk.get(1).copied().unwrap_or(0),
            chunk.get(2).copied().unwrap_or(0),
        ];
        let bits = u32::from(bytes[0]) << 16 | u32::from(bytes[1]) << 8 | u32::from(bytes[2]);
        out.push(BASE64_ALPHABET[(bits >> 18) as usize & 63] as char);
        out.push(BASE64_ALPHABET[(bits >> 12) as usize & 63] as char);
        out.push(if chunk.len() > 1 {
            BASE64_ALPHABET[(bits >> 6) as usize & 63] as char
        } else {
            '='
        });
        out.push(if chunk.len() > 2 {
            BASE64_ALPHABET[bits as usize & 63] as char
        } else {
            '='
        });
    }
    out
}

#[cfg(test)]
mod tests {
    use super::{base64_encode, download_dir_option};
    use serde_json::json;

    #[test]
    fn base64_matches_the_rfc_4648_vectors() {
        assert_eq!(base64_encode(b""), "");
        assert_eq!(base64_encode(b"f"), "Zg==");
        assert_eq!(base64_encode(b"fo"), "Zm8=");
        assert_eq!(base64_encode(b"foo"), "Zm9v");
        assert_eq!(base64_encode(b"foob"), "Zm9vYg==");
        assert_eq!(base64_encode(b"fooba"), "Zm9vYmE=");
        assert_eq!(base64_encode(b"foobar"), "Zm9vYmFy");
    }

    #[test]
    fn download_dir_option_reads_the_dir_of_add_calls() {
        let options = json!({ "dir": "D:\\Videos", "out": "a.mp4" });
        let uris = json!(["http://example.com/a"]);
        assert_eq!(
            download_dir_option("aria2.addUri", &[uris.clone(), options.clone()]).as_deref(),
            Some("D:\\Videos")
        );
        assert_eq!(
            download_dir_option("aria2.addMetalink", &[uris.clone(), options.clone()]).as_deref(),
            Some("D:\\Videos")
        );
        assert_eq!(
            download_dir_option("aria2.addTorrent", &[json!("base64"), json!([]), options])
                .as_deref(),
            Some("D:\\Videos")
        );
        assert_eq!(download_dir_option("aria2.addUri", &[uris.clone()]), None);
        assert_eq!(
            download_dir_option("aria2.addUri", &[uris.clone(), json!({ "out": "a" })]),
            None
        );
        assert_eq!(
            download_dir_option("aria2.addUri", &[uris.clone(), json!({ "dir": "" })]),
            None
        );
        assert_eq!(
            download_dir_option("aria2.tellStatus", &[json!("gid"), json!({ "dir": "D:\\" })]),
            None
        );
    }

    #[cfg(windows)]
    #[test]
    fn opening_a_missing_file_reports_the_system_error() {
        let path = "Z:\\ariaflow-does-not-exist.zzz";
        let error = super::shell_open(path).unwrap_err();
        assert!(
            error.starts_with("cannot open Z:\\ariaflow-does-not-exist.zzz: system error "),
            "{error}"
        );
    }

    #[cfg(windows)]
    #[test]
    fn marks_a_file_as_downloaded_and_leaves_an_existing_mark_alone() {
        let dir = std::env::temp_dir().join(format!(
            "ariaflow-motw-{}",
            uuid::Uuid::new_v4().simple()
        ));
        std::fs::create_dir_all(&dir).unwrap();
        let file = dir.join("setup.exe");
        std::fs::write(&file, b"MZ").unwrap();
        let stream = format!("{}:Zone.Identifier", file.display());
        let path = file.to_string_lossy().into_owned();

        super::mark_downloaded(&path);
        assert_eq!(
            std::fs::read_to_string(&stream).unwrap(),
            "[ZoneTransfer]\r\nZoneId=3\r\n"
        );

        std::fs::write(&stream, "custom").unwrap();
        super::mark_downloaded(&path);
        assert_eq!(std::fs::read_to_string(&stream).unwrap(), "custom");

        // A folder is not marked, and no stream is created for it.
        let folder = dir.join("sub");
        std::fs::create_dir_all(&folder).unwrap();
        super::mark_downloaded(&folder.to_string_lossy());
        assert!(!std::path::Path::new(&format!("{}:Zone.Identifier", folder.display())).exists());
    }
}
