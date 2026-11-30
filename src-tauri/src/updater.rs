//! Updates: check for a newer version (stable or beta channel) from the GitHub releases, download it in the
//! background with progress, install it when the user says so, and notice when a new version does not start
//! properly so that the previous one can be put back.
//!
//! Updates are signed (minisign key in tauri.conf.json, plugins.updater.pubkey); the updater plugin refuses
//! files whose signature does not match.

use std::path::{Path, PathBuf};
use std::sync::Mutex;

use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use tauri::{AppHandle, Emitter, Manager, State, Url};
use tauri_plugin_updater::{Update, UpdaterExt};

use crate::bridge::MAIN_WINDOW;

const REPOSITORY: &str = "slne-development/tassel";
const STABLE_ENDPOINT: &str = "https://github.com/slne-development/tassel/releases/latest/download/latest.json";
const PROGRESS_EVENT: &str = "update://progress";
/// After this many starts of a freshly installed version without the editor reporting that it is ready,
/// going back to the previous version is offered.
const FAILED_STARTS: u32 = 2;

#[derive(Default)]
pub struct UpdaterState {
  update: Mutex<Option<Update>>,
  bytes: Mutex<Option<Vec<u8>>>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Health {
  /// The version that was installed by an update, and the one before it.
  pub from: Option<String>,
  pub to: Option<String>,
  /// Starts of `to` without the editor confirming that it came up.
  pub starts: u32,
}

impl Health {
  /// Whether going back to `from` should be offered.
  pub fn rollback_suggested(&self, current: &str) -> bool {
    self.to.as_deref() == Some(current) && self.from.is_some() && self.starts > FAILED_STARTS
  }
}

fn health_path(app: &AppHandle) -> Option<PathBuf> {
  app.path().app_config_dir().ok().map(|dir| dir.join("update-state.json"))
}

fn read_health(path: &Path) -> Health {
  std::fs::read_to_string(path).ok().and_then(|text| serde_json::from_str(&text).ok()).unwrap_or_default()
}

fn write_health(path: &Path, health: &Health) {
  if let Some(dir) = path.parent() {
    let _ = std::fs::create_dir_all(dir);
  }
  if let Ok(text) = serde_json::to_string(health) {
    let _ = std::fs::write(path, text);
  }
}

/// The next state of the health record at a start of `current`.
pub fn on_start(mut health: Health, current: &str) -> Health {
  if health.to.as_deref() == Some(current) {
    health.starts += 1;
  }
  health
}

/// Counts this start of a freshly updated version (called once at startup).
pub fn record_start(app: &AppHandle) {
  let Some(path) = health_path(app) else { return };
  let health = read_health(&path);
  if health.to.is_none() {
    return;
  }
  write_health(&path, &on_start(health, &app.package_info().version.to_string()));
}

fn client() -> Result<reqwest::Client, String> {
  reqwest::Client::builder()
    .user_agent("Tessel-Updater")
    .build()
    .map_err(|e| format!("Could not set up the download: {e}"))
}

/// latest.json of the newest release including pre-releases (the beta channel).
async fn beta_endpoint() -> Result<String, String> {
  let url = format!("https://api.github.com/repos/{REPOSITORY}/releases?per_page=20");
  let releases: Value = client()?
    .get(url)
    .send()
    .await
    .map_err(|e| format!("Could not reach GitHub: {e}"))?
    .json()
    .await
    .map_err(|e| format!("GitHub sent an unexpected answer: {e}"))?;
  releases
    .as_array()
    .into_iter()
    .flatten()
    .filter(|release| !release["draft"].as_bool().unwrap_or(false))
    .find_map(|release| {
      release["assets"].as_array()?.iter().find(|asset| asset["name"] == "latest.json")?["browser_download_url"].as_str().map(str::to_string)
    })
    .ok_or_else(|| "No release with update information (latest.json) was found".to_string())
}

#[tauri::command]
pub async fn update_check(app: AppHandle, state: State<'_, UpdaterState>, channel: Option<String>) -> Result<Value, String> {
  let endpoint = match channel.as_deref() {
    Some("beta") => beta_endpoint().await?,
    _ => STABLE_ENDPOINT.to_string(),
  };
  let url = Url::parse(&endpoint).map_err(|e| format!("Bad update address: {e}"))?;
  let updater = app
    .updater_builder()
    .endpoints(vec![url])
    .map_err(|e| format!("Bad update address: {e}"))?
    .build()
    .map_err(|e| format!("The updater is not available: {e}"))?;
  let found = updater.check().await.map_err(|e| format!("Could not check for updates: {e}"))?;
  let current = app.package_info().version.to_string();
  let answer = match &found {
    Some(update) => json!({
      "current": current,
      "available": { "version": update.version, "notes": update.body.clone().unwrap_or_default(), "date": update.date.map(|d| d.to_string()) },
    }),
    None => json!({ "current": current, "available": null }),
  };
  *state.update.lock().unwrap() = found;
  *state.bytes.lock().unwrap() = None;
  Ok(answer)
}

/// Downloads the update found by `update_check`; progress arrives as `update://progress { downloaded, total }`.
#[tauri::command]
pub async fn update_download(app: AppHandle, state: State<'_, UpdaterState>) -> Result<Value, String> {
  let Some(update) = state.update.lock().unwrap().clone() else {
    return Err("There is no update to download; check for updates first".into());
  };
  let window = app.get_webview_window(MAIN_WINDOW);
  let mut downloaded: u64 = 0;
  let bytes = update
    .download(
      |chunk, total| {
        downloaded += chunk as u64;
        if let Some(window) = &window {
          let _ = window.emit(PROGRESS_EVENT, json!({ "downloaded": downloaded, "total": total }));
        }
      },
      || {},
    )
    .await
    .map_err(|e| format!("The download failed (or its signature did not match): {e}"))?;
  let size = bytes.len();
  *state.bytes.lock().unwrap() = Some(bytes);
  Ok(json!({ "version": update.version, "bytes": size }))
}

/// Installs the downloaded update. On Windows the installer takes over and the app closes.
#[tauri::command]
pub fn update_install(app: AppHandle, state: State<'_, UpdaterState>) -> Result<(), String> {
  let update = state.update.lock().unwrap().clone().ok_or("There is no update to install")?;
  let bytes = state.bytes.lock().unwrap().take().ok_or("The update has not been downloaded yet")?;
  if let Some(path) = health_path(&app) {
    let health = Health { from: Some(app.package_info().version.to_string()), to: Some(update.version.clone()), starts: 0 };
    write_health(&path, &health);
  }
  update.install(bytes).map_err(|e| format!("The update could not be installed: {e}"))?;
  app.restart();
}

/// What the start-up check knows: whether the running version came from an update that did not start well.
#[tauri::command]
pub fn update_health(app: AppHandle) -> Value {
  let current = app.package_info().version.to_string();
  let health = health_path(&app).map(|path| read_health(&path)).unwrap_or_default();
  json!({ "current": current, "previous": health.from, "starts": health.starts, "rollbackSuggested": health.rollback_suggested(&current) })
}

/// The editor is up: the running version works, nothing to roll back.
#[tauri::command]
pub fn update_confirm_started(app: AppHandle) {
  if let Some(path) = health_path(&app) {
    let _ = std::fs::remove_file(path);
  }
}

/// Puts the previous version back: downloads its Windows installer from the GitHub release and runs it.
#[tauri::command]
pub async fn update_rollback(app: AppHandle, version: String) -> Result<(), String> {
  if !version.chars().all(|c| c.is_ascii_alphanumeric() || c == '.' || c == '-') {
    return Err("Invalid version".into());
  }
  let url = format!("https://api.github.com/repos/{REPOSITORY}/releases/tags/v{version}");
  let release: Value = client()?
    .get(url)
    .send()
    .await
    .map_err(|e| format!("Could not reach GitHub: {e}"))?
    .json()
    .await
    .map_err(|e| format!("GitHub sent an unexpected answer: {e}"))?;
  let asset = release["assets"]
    .as_array()
    .into_iter()
    .flatten()
    .find(|asset| asset["name"].as_str().is_some_and(|name| name.ends_with("_x64-setup.exe")))
    .and_then(|asset| asset["browser_download_url"].as_str())
    .ok_or_else(|| format!("Version {version} has no Windows installer to go back to"))?;
  let bytes = client()?
    .get(asset)
    .send()
    .await
    .map_err(|e| format!("The download failed: {e}"))?
    .bytes()
    .await
    .map_err(|e| format!("The download failed: {e}"))?;
  let target = std::env::temp_dir().join(format!("Tessel_{version}_setup.exe"));
  tokio::fs::write(&target, &bytes).await.map_err(|e| format!("Could not save the installer: {e}"))?;
  if let Some(path) = health_path(&app) {
    let _ = std::fs::remove_file(path);
  }
  std::process::Command::new(&target).spawn().map_err(|e| format!("Could not start the installer: {e}"))?;
  app.exit(0);
  Ok(())
}

/// Files passed on the command line (double-click on a .tessel file): opened by the editor once it is up.
#[derive(Default)]
pub struct StartupFiles(pub Mutex<Vec<String>>);

/// Paths among the arguments that look like files the editor opens.
pub fn file_arguments(args: &[String]) -> Vec<String> {
  args
    .iter()
    .skip(1)
    .filter(|arg| !arg.starts_with('-'))
    .filter(|arg| {
      let lower = arg.to_ascii_lowercase();
      [".tessel", ".json", ".bbmodel"].iter().any(|ext| lower.ends_with(ext))
    })
    .cloned()
    .collect()
}

#[tauri::command]
pub fn startup_files(files: State<'_, StartupFiles>) -> Vec<String> {
  std::mem::take(&mut *files.0.lock().unwrap())
}

#[cfg(test)]
mod tests {
  use super::*;

  #[test]
  fn counts_starts_of_the_updated_version_only() {
    let health = Health { from: Some("0.2.1".into()), to: Some("0.3.0".into()), starts: 0 };
    let health = on_start(health, "0.3.0");
    assert_eq!(health.starts, 1);
    assert!(!health.rollback_suggested("0.3.0"));
    let health = on_start(on_start(health, "0.3.0"), "0.3.0");
    assert!(health.rollback_suggested("0.3.0"));
    assert!(!health.rollback_suggested("0.2.1"));
    assert_eq!(on_start(Health::default(), "0.3.0"), Health::default());
  }

  #[test]
  fn finds_project_files_in_the_arguments() {
    let args = ["tessel.exe", "--flag", "C:\\a\\Stadt.tessel", "C:\\b\\model.JSON", "C:\\c\\notes.txt"].map(String::from);
    assert_eq!(file_arguments(&args), vec!["C:\\a\\Stadt.tessel".to_string(), "C:\\b\\model.JSON".to_string()]);
  }
}
