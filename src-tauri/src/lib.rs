mod commands;
mod poller;
mod tray;

pub mod engine;
pub mod settings;

use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;
use tauri::Manager;

/// Everything the commands and the poller share.
pub struct AppState {
    /// `None` when aria2 could not be started; the app still runs.
    pub engine: Option<engine::Engine>,
    pub engine_error: Option<String>,
    pub settings: Mutex<settings::Settings>,
    pub settings_path: PathBuf,
    /// Every directory handed to aria2, oldest first.
    pub known_dirs: Mutex<Vec<String>>,
    pub known_dirs_path: PathBuf,
    /// Set once the engine is being stopped on purpose; the poller then stays
    /// quiet instead of reporting the engine as unreachable.
    pub stopping: AtomicBool,
}

impl AppState {
    /// Remembers a directory aria2 was told to download into, so files in it
    /// can be opened later. The list is bounded; the oldest entries go first.
    pub fn remember_dir(&self, dir: &str) {
        if dir.is_empty() {
            return;
        }
        let mut dirs = self
            .known_dirs
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        let key = |value: &str| value.trim_end_matches(['\\', '/']).to_lowercase();
        if dirs.iter().any(|known| key(known) == key(dir)) {
            return;
        }
        dirs.push(dir.to_string());
        if dirs.len() > settings::KNOWN_DIRS_LIMIT {
            let excess = dirs.len() - settings::KNOWN_DIRS_LIMIT;
            dirs.drain(..excess);
        }
        if let Err(error) = settings::save_known_dirs(&self.known_dirs_path, &dirs) {
            eprintln!("failed to save the known download directories: {error}");
        }
    }
}

/// Asks aria2 to save its session and quit, and waits for it.
///
/// Safe to call from any thread, a tokio worker included: the wait runs on a
/// thread of its own, because `block_on` panics inside a runtime.
fn stop_engine(app: &tauri::AppHandle) {
    let state = app.state::<AppState>();
    state.stopping.store(true, Ordering::SeqCst);
    if let Some(engine) = state.engine.as_ref() {
        std::thread::scope(|scope| {
            scope
                .spawn(|| tauri::async_runtime::block_on(engine.shutdown()))
                .join()
                .ok();
        });
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        // Must be the first plugin: it has to claim the single-instance lock
        // before any other startup work happens.
        .plugin(tauri_plugin_single_instance::init(|app, _argv, _cwd| {
            tray::show_main_window(app);
        }))
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .setup(|app| {
            let data_dir = app.path().app_data_dir()?;
            std::fs::create_dir_all(&data_dir)?;
            let settings_path = data_dir.join("settings.json");
            let known_dirs_path = data_dir.join("known-dirs.json");
            let settings = settings::load(&settings_path);
            let language = settings.language.clone();

            let (engine, engine_error) = match engine::Engine::start(&settings, &data_dir) {
                Ok(engine) => (Some(engine), None),
                Err(error) => (None, Some(error)),
            };
            if let Some(engine) = engine.as_ref() {
                // Limits and the download directory live in the settings file,
                // aria2 only knows what it was started with.
                if let Err(error) =
                    tauri::async_runtime::block_on(commands::apply_settings(engine, &settings))
                {
                    eprintln!("failed to apply the saved settings to aria2: {error}");
                }
            }

            app.manage(AppState {
                engine,
                engine_error,
                settings: Mutex::new(settings),
                settings_path,
                known_dirs: Mutex::new(settings::load_known_dirs(&known_dirs_path)),
                known_dirs_path,
                stopping: AtomicBool::new(false),
            });
            poller::spawn(app.handle().clone());
            tray::setup(app.handle(), &language)?;
            Ok(())
        })
        .on_window_event(|window, event| {
            if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                let minimize_to_tray = window
                    .app_handle()
                    .state::<AppState>()
                    .settings
                    .lock()
                    .map(|settings| settings.minimize_to_tray)
                    .unwrap_or(false);
                if minimize_to_tray {
                    api.prevent_close();
                    let _ = window.hide();
                }
            }
        })
        .invoke_handler(tauri::generate_handler![
            commands::rpc,
            commands::get_settings,
            commands::save_settings,
            commands::pick_torrent,
            commands::pick_directory,
            commands::open_path,
            commands::engine_info,
            commands::prepare_update
        ])
        .build(tauri::generate_context!())
        .expect("error while running AriaFlow")
        .run(|app, event| {
            if let tauri::RunEvent::Exit = event {
                stop_engine(app);
            }
        });
}
