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

/// Whether the previous version can be put back on `os`: only the Windows installer can be run from here.
fn rollback_supported(os: &str) -> bool {
  os == "windows"
}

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
  json!({ "current": current, "previous": health.from, "starts": health.starts, "rollbackSuggested": rollback_supported(std::env::consts::OS) && health.rollback_suggested(&current) })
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
  if !rollback_supported(std::env::consts::OS) {
    return Err("Restoring the previous version is only possible on Windows".into());
  }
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
  std::process::Command::new(&target).spawn().map_err(|e| format!("Could not start the installer: {e}"))?;
  // Only now: if the installer did not start, the offer has to come back.
  if let Some(path) = health_path(&app) {
    let _ = std::fs::remove_file(path);
  }
  app.exit(0);
  Ok(())
}

/// Files handed to Tessel by the system (command line, a second start, macOS opening a file): queued until
/// the editor asks for them once it is up, sent to it as `app://open-files` from then on.
#[derive(Default)]
pub struct StartupFiles(Mutex<Queue>);

#[derive(Default)]
struct Queue {
  files: Vec<String>,
  asked: bool,
}

impl StartupFiles {
  /// Takes in `files` and returns those to send now; before the editor asked, they are all kept for it.
  pub fn add(&self, files: Vec<String>) -> Vec<String> {
    let mut queue = self.0.lock().unwrap();
    if queue.asked {
      return files;
    }
    queue.files.extend(files);
    Vec::new()
  }

  /// The queued files, when the editor asks for them.
  pub fn take(&self) -> Vec<String> {
    let mut queue = self.0.lock().unwrap();
    queue.asked = true;
    std::mem::take(&mut queue.files)
  }
}

fn opens_in_editor(path: &str) -> bool {
  let lower = path.to_ascii_lowercase();
  [".tessel", ".json", ".bbmodel"].iter().any(|ext| lower.ends_with(ext))
}

/// Paths among the arguments that look like files the editor opens. Relative ones are taken from `cwd`, the
/// folder of the process that was started with them.
pub fn file_arguments(args: &[String], cwd: &Path) -> Vec<String> {
  args
    .iter()
    .skip(1)
    .filter(|arg| !arg.starts_with('-') && opens_in_editor(arg))
    .map(|arg| {
      if Path::new(arg).is_absolute() {
        return arg.clone();
      }
      // `components` drops the `./` in the middle; no canonicalize, which gives \\?\ paths on Windows.
      cwd.join(arg).components().collect::<PathBuf>().to_string_lossy().into_owned()
    })
    .collect()
}

/// The paths of the `file:` URLs that macOS asks to open.
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
pub fn file_urls(urls: &[Url]) -> Vec<String> {
  urls
    .iter()
    .filter(|url| url.scheme() == "file")
    .filter_map(|url| url.to_file_path().ok())
    .map(|path| path.to_string_lossy().into_owned())
    .filter(|path| opens_in_editor(path))
    .collect()
}

/// Brings the running editor to the front and hands it `files`.
pub fn open_files(app: &AppHandle, files: Vec<String>) {
  let send = app.state::<StartupFiles>().add(files);
  if let Some(window) = app.get_webview_window(MAIN_WINDOW) {
    let _ = window.unminimize();
    let _ = window.set_focus();
    if !send.is_empty() {
      let _ = window.emit("app://open-files", send);
    }
  }
}

#[tauri::command]
pub fn startup_files(files: State<'_, StartupFiles>) -> Vec<String> {
  files.take()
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
  fn offers_the_previous_version_on_windows_only() {
    assert!(rollback_supported("windows"));
    assert!(!rollback_supported("macos"));
    assert!(!rollback_supported("linux"));
  }

  #[test]
  fn finds_project_files_in_the_arguments() {
    let dir = std::env::temp_dir();
    let stadt = dir.join("Stadt.tessel").to_string_lossy().into_owned();
    let model = dir.join("model.JSON").to_string_lossy().into_owned();
    let args = ["tessel", "--flag", &stadt, &model, "notes.txt"].map(String::from);
    // Absolute paths stay exactly as they were passed, wherever the second start came from.
    assert_eq!(file_arguments(&args, &dir.join("elsewhere")), vec![stadt, model]);
  }

  #[test]
  fn takes_relative_arguments_from_the_folder_of_the_start() {
    let cwd = std::env::temp_dir().join("work");
    let args = ["tessel", "chair.tessel", "./table.tessel", "sub/lamp.json"].map(String::from);
    let expected: Vec<String> = [cwd.join("chair.tessel"), cwd.join("table.tessel"), cwd.join("sub").join("lamp.json")]
      .map(|path| path.to_string_lossy().into_owned())
      .into();
    assert_eq!(file_arguments(&args, &cwd), expected);
    // Without a known folder the argument is passed on as it is.
    assert_eq!(file_arguments(&args[..2], Path::new("")), vec!["chair.tessel".to_string()]);
  }

  #[test]
  fn queues_files_until_the_editor_asked_for_them() {
    let files = StartupFiles::default();
    assert!(files.add(vec!["a.tessel".into()]).is_empty());
    assert!(files.add(vec!["b.tessel".into()]).is_empty());
    assert_eq!(files.take(), vec!["a.tessel".to_string(), "b.tessel".to_string()]);
    assert_eq!(files.add(vec!["c.tessel".into()]), vec!["c.tessel".to_string()]);
    assert!(files.take().is_empty());
  }

  #[test]
  fn reads_the_paths_of_opened_file_urls() {
    let path = std::env::temp_dir().join("Ein Stuhl.tessel");
    let urls = [
      Url::from_file_path(&path).unwrap(),
      Url::from_file_path(std::env::temp_dir().join("notes.txt")).unwrap(),
      Url::parse("https://example.com/x.tessel").unwrap(),
    ];
    assert_eq!(file_urls(&urls), vec![path.to_string_lossy().into_owned()]);
  }
}
