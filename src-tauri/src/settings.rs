//! Persistent user settings, stored as one JSON file.

use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};

/// Everything the user can change, mirrored 1:1 by `src/lib/types.ts`.
///
/// Missing fields in the file fall back to [`Settings::default`], so a file
/// written by an older version still loads.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct Settings {
    pub download_dir: String,
    pub max_concurrent: u32,
    pub max_connections: u32,
    /// Bytes per second, 0 means unlimited.
    pub max_overall_download_limit: u64,
    pub max_overall_upload_limit: u64,
    /// "system" | "dark" | "light"
    pub theme: String,
    /// "auto" | "zh" | "en"
    pub language: String,
    pub minimize_to_tray: bool,
}

impl Default for Settings {
    fn default() -> Self {
        Self {
            download_dir: default_download_dir(),
            max_concurrent: 5,
            max_connections: 16,
            max_overall_download_limit: 0,
            max_overall_upload_limit: 0,
            theme: "dark".to_string(),
            language: "auto".to_string(),
            minimize_to_tray: true,
        }
    }
}

/// The user's Downloads folder, or the home directory when it cannot be found.
///
/// An unknown home directory yields an empty string rather than the process
/// working directory: the engine then starts without `--dir`.
pub fn default_download_dir() -> String {
    let Some(home) = std::env::var_os("USERPROFILE")
        .or_else(|| std::env::var_os("HOME"))
        .filter(|value| !value.is_empty())
        .map(PathBuf::from)
    else {
        return String::new();
    };
    let downloads = home.join("Downloads");
    if downloads.is_dir() || std::fs::create_dir_all(&downloads).is_ok() {
        downloads.to_string_lossy().into_owned()
    } else {
        home.to_string_lossy().into_owned()
    }
}

/// Reads the settings file. A missing or unparsable file yields the defaults.
pub fn load(path: &Path) -> Settings {
    match std::fs::read_to_string(path) {
        Ok(text) => serde_json::from_str(&text).unwrap_or_default(),
        Err(_) => Settings::default(),
    }
}

/// Writes the settings file atomically: temp file first, then rename over it.
pub fn save(path: &Path, settings: &Settings) -> Result<(), String> {
    let json = serde_json::to_string_pretty(settings).map_err(|err| err.to_string())?;
    write_atomic(path, &json)
}

/// How many download directories are remembered.
pub const KNOWN_DIRS_LIMIT: usize = 64;

/// Directories AriaFlow has handed to aria2, oldest first.
///
/// A task can be saved to a folder of its own, and the default download
/// directory can change later. `open_path` accepts files inside any of these,
/// so "Open" keeps working for tasks that live somewhere else.
pub fn load_known_dirs(path: &Path) -> Vec<String> {
    match std::fs::read_to_string(path) {
        Ok(text) => serde_json::from_str(&text).unwrap_or_default(),
        Err(_) => Vec::new(),
    }
}

pub fn save_known_dirs(path: &Path, dirs: &[String]) -> Result<(), String> {
    let json = serde_json::to_string_pretty(dirs).map_err(|err| err.to_string())?;
    write_atomic(path, &json)
}

fn write_atomic(path: &Path, json: &str) -> Result<(), String> {
    let dir = path
        .parent()
        .ok_or_else(|| format!("{} has no parent directory", path.display()))?;
    std::fs::create_dir_all(dir)
        .map_err(|err| format!("failed to create {}: {err}", dir.display()))?;
    // 每次写用独立的临时文件：两条保存同时进行时不会互相覆盖对方的临时文件
    let name = path
        .file_name()
        .ok_or_else(|| format!("{} has no file name", path.display()))?
        .to_string_lossy()
        .into_owned();
    let tmp = dir.join(format!(".{name}.{}.tmp", uuid::Uuid::new_v4().simple()));
    std::fs::write(&tmp, json).map_err(|err| format!("failed to write {}: {err}", tmp.display()))?;
    std::fs::rename(&tmp, path)
        .map_err(|err| format!("failed to replace {}: {err}", path.display()))?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_dir(tag: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "ariaflow-settings-{tag}-{}",
            uuid::Uuid::new_v4().simple()
        ));
        std::fs::create_dir_all(&dir).expect("create temp dir");
        dir
    }

    #[test]
    fn default_values() {
        let s = Settings::default();
        assert_eq!(s.max_concurrent, 5);
        assert_eq!(s.max_connections, 16);
        assert_eq!(s.max_overall_download_limit, 0);
        assert_eq!(s.max_overall_upload_limit, 0);
        assert_eq!(s.theme, "dark");
        assert_eq!(s.language, "auto");
        assert!(s.minimize_to_tray);
        assert_eq!(s.download_dir, default_download_dir());
        assert!(!s.download_dir.is_empty());
    }

    #[test]
    fn load_missing_file_returns_default() {
        let dir = temp_dir("missing");
        assert_eq!(load(&dir.join("settings.json")), Settings::default());
    }

    #[test]
    fn load_partial_file_fills_defaults() {
        let dir = temp_dir("partial");
        let path = dir.join("settings.json");
        std::fs::write(&path, r#"{"maxConcurrent": 9, "theme": "light"}"#).unwrap();
        let s = load(&path);
        assert_eq!(s.max_concurrent, 9);
        assert_eq!(s.theme, "light");
        assert_eq!(s.max_connections, 16);
        assert_eq!(s.max_overall_upload_limit, 0);
        assert_eq!(s.language, "auto");
        assert!(s.minimize_to_tray);
    }

    #[test]
    fn save_then_load_roundtrip() {
        let dir = temp_dir("roundtrip");
        let path = dir.join("settings.json");
        let mut s = Settings::default();
        s.download_dir = dir.join("dl").to_string_lossy().into_owned();
        s.max_concurrent = 3;
        s.max_connections = 8;
        s.max_overall_download_limit = 1024;
        s.max_overall_upload_limit = 2048;
        s.theme = "light".to_string();
        s.language = "en".to_string();
        s.minimize_to_tray = false;
        save(&path, &s).unwrap();
        assert_eq!(load(&path), s);
    }

    #[test]
    fn load_corrupt_file_returns_default() {
        let dir = temp_dir("corrupt");
        let path = dir.join("settings.json");
        std::fs::write(&path, "{ this is not json").unwrap();
        assert_eq!(load(&path), Settings::default());
    }

    #[test]
    fn known_dirs_roundtrip_and_tolerate_bad_files() {
        let dir = temp_dir("dirs");
        let path = dir.join("known-dirs.json");
        assert!(load_known_dirs(&path).is_empty());

        let dirs = vec!["C:\\Users\\Issac\\Downloads".to_string(), "D:\\Videos".to_string()];
        save_known_dirs(&path, &dirs).unwrap();
        assert_eq!(load_known_dirs(&path), dirs);

        std::fs::write(&path, "{ not a list").unwrap();
        assert!(load_known_dirs(&path).is_empty());
    }

    #[test]
    fn concurrent_saves_all_succeed_and_leave_no_temp_files() {
        let dir = temp_dir("concurrent");
        let path = dir.join("settings.json");
        let handles: Vec<_> = (1..=8u32)
            .map(|n| {
                let path = path.clone();
                std::thread::spawn(move || {
                    let mut settings = Settings::default();
                    settings.max_concurrent = n;
                    save(&path, &settings).unwrap();
                })
            })
            .collect();
        for handle in handles {
            handle.join().unwrap();
        }

        let loaded = load(&path);
        assert!((1..=8).contains(&loaded.max_concurrent));
        assert_eq!(std::fs::read_dir(&dir).unwrap().count(), 1);
    }
}
