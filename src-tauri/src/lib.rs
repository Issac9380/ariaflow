mod commands;
mod poller;
mod tray;

pub mod engine;
pub mod settings;

use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::{self, Receiver, RecvTimeoutError, Sender};
use std::sync::{Arc, Mutex, RwLock};
use std::thread::JoinHandle;
use std::time::Duration;
use tauri::Manager;

/// How long a quit waits for a start that is in progress. A start notices
/// `stopping` within a few hundredths of a second; past this it is stuck in
/// a system call and the quit goes on without it.
const START_JOIN_TIMEOUT: Duration = Duration::from_secs(3);

/// Everything the commands and the poller share.
pub struct AppState {
    /// `None` while aria2 is not running: it is being started, or the last
    /// start failed; the app still runs.
    pub engine: RwLock<Option<Arc<engine::Engine>>>,
    /// Why the last start failed.
    pub engine_error: Mutex<Option<String>>,
    /// True while aria2 is being started, or an old engine is being shut
    /// down before a new one is started.
    pub starting: AtomicBool,
    pub settings: Mutex<settings::Settings>,
    pub settings_path: PathBuf,
    /// Every directory handed to aria2, oldest first.
    pub known_dirs: Mutex<Vec<String>>,
    pub known_dirs_path: PathBuf,
    /// Set once the engine is being stopped on purpose: a start that is still
    /// in progress gives up, and the poller stays quiet instead of reporting
    /// the engine as unreachable.
    pub stopping: AtomicBool,
    /// Where aria2's session file and log live.
    pub data_dir: PathBuf,
    /// The thread that starts aria2, kept so that quitting can wait for it.
    start_thread: Mutex<Option<JoinHandle<()>>>,
    /// Receives a signal when the start thread has ended.
    start_done: Mutex<Option<Receiver<()>>>,
}

impl AppState {
    /// The engine, when it is running.
    pub fn engine(&self) -> Option<Arc<engine::Engine>> {
        self.engine
            .read()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .clone()
    }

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

/// Ends a start when its thread ends, however it ends: clears `starting` and
/// tells a quit that is waiting for the thread.
struct StartFlag {
    app: tauri::AppHandle,
    done: Sender<()>,
}

impl Drop for StartFlag {
    fn drop(&mut self) {
        let state = self.app.state::<AppState>();
        state.starting.store(false, Ordering::SeqCst);
        let _ = self.done.send(());
    }
}

/// Marks a start as in progress and forgets the last failure. `false` when a
/// start is already in progress.
fn claim_start(state: &AppState) -> bool {
    if state
        .starting
        .compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst)
        .is_err()
    {
        return false;
    }
    *state
        .engine_error
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner()) = None;
    true
}

/// Starts aria2 on a thread of its own and returns at once, so that the
/// window is painted and the frontend stays responsive while aria2 is slow
/// to answer: a cold start can take many seconds. Returns `false` when a
/// start is already in progress, or the thread could not be created.
///
/// Until the thread has stored the engine, or the reason it failed, the
/// poller reports `starting` and the frontend shows "connecting".
pub fn start_engine(app: &tauri::AppHandle) -> bool {
    claim_start(&app.state::<AppState>()) && spawn_start(app).is_ok()
}

/// Runs the start on a thread of its own. The start must have been claimed
/// with [`claim_start`].
fn spawn_start(app: &tauri::AppHandle) -> Result<(), String> {
    let state = app.state::<AppState>();
    let (done, wait) = mpsc::channel();
    let handle = app.clone();
    let thread = std::thread::Builder::new()
        .name("aria2-start".to_string())
        .spawn(move || {
            let _flag = StartFlag {
                app: handle.clone(),
                done,
            };
            let state = handle.state::<AppState>();
            let settings = current_settings(&state);
            match engine::Engine::start(&settings, &state.data_dir, &state.stopping) {
                Ok(engine) => {
                    // The app is quitting: dropping the engine ends aria2.
                    if state.stopping.load(Ordering::SeqCst) {
                        return;
                    }
                    let engine = Arc::new(engine);
                    // Limits and the download directory live in the settings file,
                    // aria2 only knows what it was started with.
                    let current = current_settings(&state);
                    apply_settings(&engine, &current);
                    if state.stopping.load(Ordering::SeqCst) {
                        return;
                    }
                    *state
                        .engine
                        .write()
                        .unwrap_or_else(|poisoned| poisoned.into_inner()) = Some(engine.clone());
                    // A save that landed between the read above and the store saw
                    // no engine and pushed nothing: catch up with it here.
                    let latest = current_settings(&state);
                    if latest != current && !state.stopping.load(Ordering::SeqCst) {
                        apply_settings(&engine, &latest);
                    }
                }
                Err(error) => {
                    if !state.stopping.load(Ordering::SeqCst) {
                        *state
                            .engine_error
                            .lock()
                            .unwrap_or_else(|poisoned| poisoned.into_inner()) = Some(error);
                    }
                }
            }
        });
    match thread {
        Ok(thread) => {
            *state
                .start_thread
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner()) = Some(thread);
            *state
                .start_done
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner()) = Some(wait);
            Ok(())
        }
        Err(error) => {
            let reason = format!("failed to start the engine thread: {error}");
            *state
                .engine_error
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner()) = Some(reason.clone());
            state.starting.store(false, Ordering::SeqCst);
            Err(reason)
        }
    }
}

fn current_settings(state: &AppState) -> settings::Settings {
    state
        .settings
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
        .clone()
}

/// Pushes the settings into aria2 and waits for the answer.
fn apply_settings(engine: &engine::Engine, settings: &settings::Settings) {
    if let Err(error) = tauri::async_runtime::block_on(commands::apply_settings(engine, settings, None))
    {
        eprintln!("failed to apply the saved settings to aria2: {error}");
    }
}

/// Asks aria2 to save its session and quit, and waits for it.
///
/// Safe to call from any thread, a tokio worker included: the wait runs on a
/// thread of its own, because `block_on` panics inside a runtime.
fn stop_engine(app: &tauri::AppHandle) {
    let state = app.state::<AppState>();
    state.stopping.store(true, Ordering::SeqCst);
    // A start that is in progress notices `stopping` and gives up. Wait for
    // it with a deadline: it is normally gone within a few hundredths of a
    // second, and a thread stuck in a system call must not hold the quit.
    // Past the deadline the job object ends aria2c when the process exits.
    let done = state
        .start_done
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
        .take();
    let ended = match done {
        Some(done) => !matches!(done.recv_timeout(START_JOIN_TIMEOUT), Err(RecvTimeoutError::Timeout)),
        None => true,
    };
    if ended {
        let thread = state
            .start_thread
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .take();
        if let Some(thread) = thread {
            let _ = thread.join();
        }
    }
    let engine = state
        .engine
        .write()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
        .take();
    if let Some(engine) = engine {
        std::thread::scope(|scope| {
            scope
                .spawn(|| tauri::async_runtime::block_on(engine.shutdown()))
                .join()
                .ok();
        });
    }
}

/// Paints the window in the theme's background colour before the webview has
/// drawn anything, so that a slow start does not show a white window.
///
/// Best effort: a window that cannot be found or painted is left as it is.
/// The page paints itself right after, in the same theme.
fn paint_window_background(app: &tauri::AppHandle, theme: &str) {
    let Some(window) = app.get_webview_window("main") else {
        return;
    };
    let dark = match theme {
        "dark" => true,
        "light" => false,
        // "system": the same registry value the page's media query follows.
        _ => window
            .theme()
            .map(|theme| theme == tauri::Theme::Dark)
            .unwrap_or(true),
    };
    let hex = if dark { "#0D181C" } else { "#F3F6F7" };
    let Ok(color) = hex.parse::<tauri::window::Color>() else {
        return;
    };
    let _ = window.set_background_color(Some(color));
}

/// Opens the main window.
///
/// It is built hidden and shown only once its background is painted in the
/// theme's colour: a window that is created visible shows the webview's white
/// default until the page has drawn itself.
fn open_main_window(app: &tauri::AppHandle, theme: &str) -> Result<(), String> {
    let config = app
        .config()
        .app
        .windows
        .iter()
        .find(|window| window.label == "main")
        .ok_or_else(|| "the main window is missing from the configuration".to_string())?;
    let window = tauri::WebviewWindowBuilder::from_config(app, config)
        .map_err(|error| error.to_string())?
        .visible(false)
        .initialization_script(theme_script(theme))
        .build()
        .map_err(|error| error.to_string())?;
    paint_window_background(app, theme);
    window.show().map_err(|error| error.to_string())?;
    // The window was created hidden, so it could not take the focus then.
    let _ = window.set_focus();
    Ok(())
}

/// A script that gives the page the saved theme before it paints anything.
/// The page only learns the theme from `get_settings`, which answers after
/// the first paint; without this it would paint in the default theme first
/// and switch once the answer is in.
///
/// The script runs when the document is created, before the page has a
/// document element. It waits for that element, which is still before
/// anything is painted.
fn theme_script(theme: &str) -> String {
    // The theme comes from the settings file: quote it as a JSON string, so
    // that no value can end the string early.
    let theme = serde_json::Value::String(theme.to_string()).to_string();
    format!(
        "if (window === window.top) {{ try {{ var dark = {theme} === 'dark' || ({theme} === 'system' && !window.matchMedia('(prefers-color-scheme: light)').matches); var paint = function () {{ document.documentElement.classList.toggle('dark', dark); }}; if (document.documentElement) {{ paint(); }} else {{ new MutationObserver(function (_, observer) {{ if (!document.documentElement) return; observer.disconnect(); paint(); }}).observe(document, {{ childList: true }}); }} }} catch (error) {{}} }}"
    )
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
            let theme = settings.theme.clone();

            app.manage(AppState {
                engine: RwLock::new(None),
                engine_error: Mutex::new(None),
                starting: AtomicBool::new(false),
                settings: Mutex::new(settings),
                settings_path,
                known_dirs: Mutex::new(settings::load_known_dirs(&known_dirs_path)),
                known_dirs_path,
                stopping: AtomicBool::new(false),
                data_dir,
                start_thread: Mutex::new(None),
                start_done: Mutex::new(None),
            });
            open_main_window(app.handle(), &theme)?;
            // Not on the main thread: a cold start can take many seconds, and
            // the window has to be painted in the meantime.
            start_engine(app.handle());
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
            commands::prepare_update,
            commands::restart_engine
        ])
        .build(tauri::generate_context!())
        .expect("error while running AriaFlow")
        .run(|app, event| {
            if let tauri::RunEvent::Exit = event {
                stop_engine(app);
            }
        });
}

#[cfg(test)]
mod tests {
    use super::theme_script;

    #[test]
    fn the_page_gets_the_saved_theme_before_it_paints() {
        let script = theme_script("light");
        assert!(script.contains("\"light\" === 'dark'"), "{script}");
        assert!(
            script.contains("classList.toggle('dark', dark)"),
            "{script}"
        );
        // The script runs before the page has a document element.
        assert!(script.contains("MutationObserver"), "{script}");
    }

    #[test]
    fn a_theme_from_the_settings_file_cannot_end_the_script_string_early() {
        let script = theme_script("x\"; alert(1); //");
        assert!(script.contains("x\\\"; alert(1); //"), "{script}");
        assert!(!script.contains("x\"; alert(1)"), "{script}");
    }
}
