//! The eight Tauri commands the frontend calls.

use crate::engine::{self, Engine, EngineInfo};
use crate::settings::{self, Settings};
use crate::AppState;
use serde::Serialize;
use serde_json::{json, Value};
use std::path::Path;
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
    let engine = state
        .engine
        .as_ref()
        .ok_or_else(|| engine_unavailable(&state))?;
    engine.call(&method, params).await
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
    state: State<'_, AppState>,
    settings: Settings,
) -> Result<(), String> {
    settings::save(&state.settings_path, &settings)?;
    {
        let mut current = state
            .settings
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        *current = settings.clone();
    }
    if let Some(engine) = state.engine.as_ref() {
        apply_settings(engine, &settings).await?;
    }
    Ok(())
}

/// Pushes the runtime-changeable settings into aria2.
pub(crate) async fn apply_settings(engine: &Engine, settings: &Settings) -> Result<(), String> {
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
        .call("aria2.changeGlobalOption", vec![options])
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

/// Opens a file or folder, but only when it lives inside the download
/// directory: the frontend must not be able to launch arbitrary paths.
#[tauri::command]
pub fn open_path(
    app: AppHandle,
    state: State<'_, AppState>,
    path: String,
    reveal: bool,
) -> Result<(), String> {
    let dir = state
        .settings
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
        .download_dir
        .clone();
    if !engine::is_path_allowed(Path::new(&path), Path::new(&dir)) {
        return Err(format!("path is outside the download directory: {path}"));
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

#[tauri::command]
pub fn engine_info(state: State<'_, AppState>) -> EngineInfo {
    match state.engine.as_ref() {
        Some(engine) => engine.info(),
        None => EngineInfo {
            version: String::new(),
            port: 0,
            pid: 0,
            running: false,
        },
    }
}

/// Stops aria2 so it saves its session before an update is installed.
///
/// On Windows the updater launches the installer and ends the process without
/// going through `RunEvent::Exit`, so the frontend calls this first. Until
/// then downloads keep running, including while the installer is downloading.
#[tauri::command]
pub async fn prepare_update(app: AppHandle) {
    crate::stop_engine(&app);
}

fn engine_unavailable(state: &AppState) -> String {
    state
        .engine_error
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
    use super::base64_encode;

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
}
