//! The macOS menu: Tauri's default one (`Menu::default`), except for Quit. The predefined entry calls
//! `terminate:`, which ends the process without a close request, so unsaved work was lost on Cmd+Q. Ours closes
//! the window, and the webview's close guard asks. Quit in the Dock and a system shutdown still end the app
//! without asking: tao does not implement `applicationShouldTerminate`.
//!
//! Compiled everywhere, so that it is checked without a Mac; only macOS installs it.
#![cfg_attr(not(target_os = "macos"), allow(dead_code))]

use tauri::menu::{AboutMetadata, HELP_SUBMENU_ID, Menu, MenuEvent, MenuItem, PredefinedMenuItem, Submenu, WINDOW_SUBMENU_ID};
use tauri::{AppHandle, Manager, Runtime};

const QUIT: &str = "quit";

pub fn build<R: Runtime>(app: &AppHandle<R>) -> tauri::Result<Menu<R>> {
  let name = app.package_info().name.clone();
  let about = AboutMetadata {
    name: Some(name.clone()),
    version: Some(app.package_info().version.to_string()),
    copyright: app.config().bundle.copyright.clone(),
    authors: app.config().bundle.publisher.clone().map(|publisher| vec![publisher]),
    ..Default::default()
  };
  Menu::with_items(
    app,
    &[
      &Submenu::with_items(
        app,
        &name,
        true,
        &[
          &PredefinedMenuItem::about(app, None, Some(about))?,
          &PredefinedMenuItem::separator(app)?,
          &PredefinedMenuItem::services(app, None)?,
          &PredefinedMenuItem::separator(app)?,
          &PredefinedMenuItem::hide(app, None)?,
          &PredefinedMenuItem::hide_others(app, None)?,
          &PredefinedMenuItem::separator(app)?,
          &MenuItem::with_id(app, QUIT, format!("Quit {name}"), true, Some("CmdOrCtrl+Q"))?, // an accelerator that does not parse is silently dropped
        ],
      )?,
      &Submenu::with_items(app, "File", true, &[&PredefinedMenuItem::close_window(app, None)?])?,
      &Submenu::with_items(
        app,
        "Edit",
        true,
        &[
          &PredefinedMenuItem::undo(app, None)?,
          &PredefinedMenuItem::redo(app, None)?,
          &PredefinedMenuItem::separator(app)?,
          &PredefinedMenuItem::cut(app, None)?,
          &PredefinedMenuItem::copy(app, None)?,
          &PredefinedMenuItem::paste(app, None)?,
          &PredefinedMenuItem::select_all(app, None)?,
        ],
      )?,
      &Submenu::with_items(app, "View", true, &[&PredefinedMenuItem::fullscreen(app, None)?])?,
      &Submenu::with_id_and_items(
        app,
        WINDOW_SUBMENU_ID,
        "Window",
        true,
        &[
          &PredefinedMenuItem::minimize(app, None)?,
          &PredefinedMenuItem::maximize(app, None)?,
          &PredefinedMenuItem::separator(app)?,
          &PredefinedMenuItem::close_window(app, None)?,
        ],
      )?,
      // Empty: macOS adds its search field to it.
      &Submenu::with_id_and_items(app, HELP_SUBMENU_ID, "Help", true, &[])?,
    ],
  )
}

/// Cmd+Q asks the window to close, like its close button. Without a window there is nothing to ask.
pub fn handle<R: Runtime>(app: &AppHandle<R>, event: MenuEvent) {
  if event.id() != QUIT {
    return;
  }
  match app.get_webview_window("main") {
    Some(window) => {
      // A minimised window would show its question to nobody.
      let _ = window.unminimize();
      let _ = window.set_focus();
      if let Err(error) = window.close() {
        log::error!("could not ask the window to close: {error}");
      }
    }
    None => app.exit(0),
  }
}
