//! The tray icon: restore the window, or quit for real.

use tauri::menu::{MenuBuilder, MenuItem, MenuItemBuilder};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Manager, Wry};

/// The two menu items, kept so their labels can follow the language setting.
struct TrayItems {
    show: MenuItem<Wry>,
    quit: MenuItem<Wry>,
}

pub fn setup(app: &AppHandle, language: &str) -> tauri::Result<()> {
    let (show_label, quit_label) = labels(language);
    let show = MenuItemBuilder::with_id("show", show_label).build(app)?;
    let quit = MenuItemBuilder::with_id("quit", quit_label).build(app)?;
    let menu = MenuBuilder::new(app).items(&[&show, &quit]).build()?;

    let mut tray = TrayIconBuilder::with_id("main")
        .menu(&menu)
        .tooltip("AriaFlow")
        // Left click shows the window, so the menu stays on right click.
        .show_menu_on_left_click(false)
        .on_menu_event(|app, event| match event.id().as_ref() {
            "show" => show_main_window(app),
            "quit" => app.exit(0),
            _ => {}
        })
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                ..
            } = event
            {
                show_main_window(tray.app_handle());
            }
        });
    if let Some(icon) = app.default_window_icon() {
        tray = tray.icon(icon.clone());
    }
    tray.build(app)?;
    app.manage(TrayItems { show, quit });
    Ok(())
}

/// Switches the tray menu to the language in the settings.
pub fn apply_language(app: &AppHandle, language: &str) {
    let Some(items) = app.try_state::<TrayItems>() else {
        return;
    };
    let (show, quit) = labels(language);
    let _ = items.show.set_text(show);
    let _ = items.quit.set_text(quit);
}

/// "auto" follows the Windows display language, the rule the frontend uses.
fn labels(language: &str) -> (&'static str, &'static str) {
    let chinese = match language {
        "zh" => true,
        "en" => false,
        _ => system_is_chinese(),
    };
    if chinese {
        ("显示 AriaFlow", "退出")
    } else {
        ("Show AriaFlow", "Quit")
    }
}

#[cfg(windows)]
fn system_is_chinese() -> bool {
    // The primary language id is the low ten bits; 0x04 is Chinese.
    // SAFETY: no arguments, no pointers, nothing to uphold.
    let language = unsafe { windows_sys::Win32::Globalization::GetUserDefaultUILanguage() };
    language & 0x3ff == 0x04
}

#[cfg(not(windows))]
fn system_is_chinese() -> bool {
    false
}

/// Shows and focuses the main window, also used when a second instance starts.
pub fn show_main_window(app: &AppHandle) {
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.show();
        let _ = window.unminimize();
        let _ = window.set_focus();
    }
}

#[cfg(test)]
mod tests {
    use super::labels;

    #[test]
    fn labels_follow_the_setting() {
        assert_eq!(labels("zh"), ("显示 AriaFlow", "退出"));
        assert_eq!(labels("en"), ("Show AriaFlow", "Quit"));
        // "auto" depends on the machine; it must be one of the two.
        let (show, quit) = labels("auto");
        assert!(show == "显示 AriaFlow" || show == "Show AriaFlow");
        assert!(quit == "退出" || quit == "Quit");
    }
}
