mod commands;
mod poller;
mod tray;

pub mod engine;
pub mod settings;

use std::path::PathBuf;
use std::sync::Mutex;
use tauri::Manager;

/// Everything the commands and the poller share.
pub struct AppState {
    /// `None` when aria2 could not be started; the app still runs.
    pub engine: Option<engine::Engine>,
    pub engine_error: Option<String>,
    pub settings: Mutex<settings::Settings>,
    pub settings_path: PathBuf,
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
            let settings = settings::load(&settings_path);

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
            });
            poller::spawn(app.handle().clone());
            tray::setup(app.handle())?;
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
            commands::engine_info
        ])
        .build(tauri::generate_context!())
        .expect("error while running AriaFlow")
        .run(|app, event| {
            if let tauri::RunEvent::Exit = event {
                if let Some(engine) = app.state::<AppState>().engine.as_ref() {
                    tauri::async_runtime::block_on(engine.shutdown());
                }
            }
        });
}
