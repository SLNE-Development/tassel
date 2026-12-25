//! Updates: check for a newer version (stable or beta channel) from the GitHub releases, download it in the
//! background with progress, install it when the user says so, and notice when a new version does not start
//! properly so that the previous one can be put back.
//!
//! Updates are signed (minisign key in tauri.conf.json, plugins.updater.pubkey); the updater plugin refuses
//! files whose signature does not match, and the installer for going back is checked the same way here.

use std::collections::HashMap;
use std::io::Write;
use std::path::{Component, Path, PathBuf, Prefix};
use std::sync::Mutex;
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::Duration;

use base64::Engine;
use base64::engine::general_purpose::STANDARD as BASE64;
use minisign_verify::{PublicKey, Signature};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use tauri::{AppHandle, Emitter, Manager, State, Url};
use tauri_plugin_updater::{Update, UpdaterExt};

use crate::bridge::MAIN_WINDOW;

const REPOSITORY: &str = "slne-development/tassel";
const STABLE_ENDPOINT: &str = "https://github.com/slne-development/tassel/releases/latest/download/latest.json";
const PROGRESS_EVENT: &str = "update://progress";
const CONNECT_TIMEOUT: Duration = Duration::from_secs(15);
/// The longest pause between two pieces of an answer.
const READ_TIMEOUT: Duration = Duration::from_secs(30);
/// The longest a question to GitHub may take as a whole (not for downloads).
const CHECK_TIMEOUT: Duration = Duration::from_secs(30);
/// After this many starts of a freshly installed version without the editor reporting that it is ready,
/// going back to the previous version is offered.
const FAILED_STARTS: u32 = 2;

/// Whether the previous version can be put back on `os`: only the Windows installer can be run from here.
fn rollback_supported(os: &str) -> bool {
  os == "windows"
}

/// The public key the updater plugin checks its downloads with (tauri.conf.json, plugins.updater.pubkey).
fn updater_public_key(plugins: &HashMap<String, Value>) -> Result<String, String> {
  plugins
    .get("updater")
    .and_then(|updater| updater["pubkey"].as_str())
    .map(str::to_string)
    .ok_or_else(|| "The app has no update key to check the installer with".to_string())
}

/// The text of a minisign file that was stored as base64 (the public key, a `.sig` asset).
fn minisign_text(encoded: &str) -> Option<String> {
  String::from_utf8(BASE64.decode(encoded.trim()).ok()?).ok()
}

fn decode_public_key(key: &str) -> Result<PublicKey, String> {
  minisign_text(key).and_then(|text| PublicKey::decode(&text).ok()).ok_or_else(|| "The update key of the app is not valid".to_string())
}

/// Checks `data` against the signature of the release, the way the updater plugin checks its downloads, and
/// that it was signed as `name`: the signature of an older installer must not pass for another one.
fn verify_installer(data: &[u8], name: &str, signature: &str, public_key: &str) -> Result<(), String> {
  let public_key = decode_public_key(public_key)?;
  let signature = minisign_text(signature)
    .and_then(|text| Signature::decode(&text).ok())
    .ok_or("The signature of the installer cannot be read; it was not started")?;
  public_key.verify(data, &signature, true).map_err(|_| "The signature of the installer does not match; it was not started")?;
  // Trustworthy only now: `verify` covers the trusted comment (tab separated `key:value` pairs).
  if signature.trusted_comment().split('\t').find_map(|field| field.strip_prefix("file:")) != Some(name) {
    return Err("The signature belongs to another file; the installer was not started".into());
  }
  Ok(())
}

/// Name and address of the Windows installer of `version` among the assets of a release, and the address of
/// its signature.
fn installer_assets(release: &Value, version: &str) -> Result<(String, String, String), String> {
  let assets = || {
    release["assets"].as_array().into_iter().flatten().filter_map(|asset| Some((asset["name"].as_str()?, asset["browser_download_url"].as_str()?)))
  };
  let suffix = format!("_{version}_x64-setup.exe");
  let (name, url) = assets()
    .find(|(name, _)| name.ends_with(&suffix))
    .ok_or_else(|| format!("Version {version} has no Windows installer to go back to"))?;
  let signature_name = format!("{name}.sig");
  let (_, signature) = assets()
    .find(|(asset, _)| *asset == signature_name)
    .ok_or_else(|| format!("The installer of version {version} has no signature, so it cannot be checked"))?;
  Ok((name.to_string(), url.to_string(), signature.to_string()))
}

/// Only the version the health record names can be restored, and only while that is offered.
fn rollback_allowed(health: &Health, current: &str, os: &str, requested: &str) -> Result<(), String> {
  if !rollback_supported(os) {
    return Err("Restoring the previous version is only possible on Windows".into());
  }
  if !health.rollback_suggested(current) || health.from.as_deref() != Some(requested) {
    return Err(format!("Version {requested} cannot be restored"));
  }
  if !requested.chars().all(|c| c.is_ascii_alphanumeric() || c == '.' || c == '-') {
    return Err("Invalid version".into());
  }
  Ok(())
}

/// Writes the checked installer into a new folder below `parent` with an unpredictable name, so that no other
/// program can put a file of its own there before it is started.
fn save_installer(parent: &Path, name: &str, bytes: &[u8]) -> Result<PathBuf, String> {
  let failed = |e: &dyn std::fmt::Display| format!("Could not save the installer: {e}");
  let mut random = [0u8; 16];
  getrandom::fill(&mut random).map_err(|e| failed(&e))?;
  let dir = parent.join(format!("tessel-rollback-{:032x}", u128::from_ne_bytes(random)));
  // Fails if it exists already, as does `create_new` below.
  std::fs::create_dir(&dir).map_err(|e| failed(&e))?;
  let target = dir.join(name);
  let written = std::fs::OpenOptions::new().write(true).create_new(true).open(&target).and_then(|mut file| file.write_all(bytes));
  match written {
    Ok(()) => Ok(target),
    Err(e) => {
      let _ = std::fs::remove_dir_all(&dir);
      Err(failed(&e))
    }
  }
}

/// A GET request that fails on an error status, so that an error page is never taken for the answer.
async fn get(url: &str) -> Result<reqwest::Response, String> {
  send(client()?.get(url)).await
}

/// `get` for a question to the API, which as a whole may not take long.
async fn ask(url: &str) -> Result<reqwest::Response, String> {
  send(client()?.get(url).timeout(CHECK_TIMEOUT)).await
}

async fn send(request: reqwest::RequestBuilder) -> Result<reqwest::Response, String> {
  request.send().await.and_then(reqwest::Response::error_for_status).map_err(|e| format!("Could not load from GitHub: {e}"))
}

/// Records `health` for the installation that `install` starts; if that fails, the record of before is put
/// back, so that a pending offer to go back survives.
fn recording(path: Option<&Path>, health: &Health, install: impl FnOnce() -> Result<(), String>) -> Result<(), String> {
  let before = path.and_then(|path| std::fs::read(path).ok());
  if let Some(path) = path {
    write_health(path, health);
  }
  let result = install();
  if result.is_err()
    && let Some(path) = path
  {
    let _ = match before {
      Some(before) => std::fs::write(path, before),
      None => std::fs::remove_file(path),
    };
  }
  result
}

/// Gives up on a server that cannot be reached or stops sending. No total limit: a large download may
/// take as long as it keeps coming.
fn limited(builder: reqwest::ClientBuilder, read: Duration) -> reqwest::ClientBuilder {
  builder.connect_timeout(CONNECT_TIMEOUT).read_timeout(read)
}

impl UpdaterState {
  /// Starts a check; only the newest one may store what it finds.
  fn begin_check(&self) -> u64 {
    self.checks.fetch_add(1, Ordering::SeqCst) + 1
  }

  fn keep_found(&self, check: u64, found: Option<Update>) {
    let mut update = self.update.lock().unwrap();
    if self.checks.load(Ordering::SeqCst) == check {
      *update = found;
      *self.bytes.lock().unwrap() = None;
    }
  }
}

#[derive(Default)]
pub struct UpdaterState {
  update: Mutex<Option<Update>>,
  bytes: Mutex<Option<Vec<u8>>>,
  rollback: Mutex<Option<PreparedRollback>>,
  /// The number of the newest check.
  checks: AtomicU64,
}

/// The checked installer of the previous version, kept in memory until it is started.
struct PreparedRollback {
  version: String,
  installer: Vec<u8>,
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
  limited(reqwest::Client::builder(), READ_TIMEOUT)
    .user_agent("Tessel-Updater")
    .build()
    .map_err(|e| format!("Could not set up the download: {e}"))
}

/// latest.json of the newest release including pre-releases (the beta channel).
async fn beta_endpoint() -> Result<String, String> {
  let url = format!("https://api.github.com/repos/{REPOSITORY}/releases?per_page=20");
  let releases: Value = ask(&url)
    .await?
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
  let check = state.begin_check();
  let endpoint = match channel.as_deref() {
    Some("beta") => beta_endpoint().await?,
    _ => STABLE_ENDPOINT.to_string(),
  };
  let url = Url::parse(&endpoint).map_err(|e| format!("Bad update address: {e}"))?;
  let updater = app
    .updater_builder()
    .endpoints(vec![url])
    .map_err(|e| format!("Bad update address: {e}"))?
    // The total limit holds for the check only; the plugin gives the download none. The others hold for both.
    .timeout(CHECK_TIMEOUT)
    .configure_client(|builder| limited(builder, READ_TIMEOUT))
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
  state.keep_found(check, found);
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
  let health = Health { from: Some(app.package_info().version.to_string()), to: Some(update.version.clone()), starts: 0 };
  let installed = recording(health_path(&app).as_deref(), &health, || update.install(&bytes).map_err(|e| format!("The update could not be installed: {e}")));
  if let Err(e) = installed {
    // Kept, so that installing can be tried again without downloading.
    *state.bytes.lock().unwrap() = Some(bytes);
    return Err(e);
  }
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

/// Whether `version` may be restored right now.
fn check_rollback(app: &AppHandle, version: &str) -> Result<(), String> {
  let current = app.package_info().version.to_string();
  let health = health_path(app).map(|path| read_health(&path)).unwrap_or_default();
  rollback_allowed(&health, &current, std::env::consts::OS, version)
}

/// First step of putting the previous version back: downloads its Windows installer from the GitHub release
/// and checks its signature. Nothing is written or started yet.
#[tauri::command]
pub async fn update_rollback_prepare(app: AppHandle, state: State<'_, UpdaterState>, version: String) -> Result<(), String> {
  check_rollback(&app, &version)?;
  if state.rollback.lock().unwrap().as_ref().is_some_and(|prepared| prepared.version == version) {
    return Ok(());
  }
  let public_key = updater_public_key(&app.config().plugins.0)?;
  let url = format!("https://api.github.com/repos/{REPOSITORY}/releases/tags/v{version}");
  let release: Value = ask(&url).await?.json().await.map_err(|e| format!("GitHub sent an unexpected answer: {e}"))?;
  let (name, url, signature_url) = installer_assets(&release, &version)?;
  let failed = |e: reqwest::Error| format!("The download failed: {e}");
  let signature = get(&signature_url).await?.text().await.map_err(failed)?;
  let bytes = get(&url).await?.bytes().await.map_err(failed)?;
  verify_installer(&bytes, &name, &signature, &public_key)?;
  *state.rollback.lock().unwrap() = Some(PreparedRollback { version, installer: bytes.to_vec() });
  Ok(())
}

/// Second step: runs the prepared installer and closes Tessel. The installer and the health record stay
/// until it was started, so that a failed attempt can be repeated.
#[tauri::command]
pub fn update_rollback_start(app: AppHandle, state: State<'_, UpdaterState>) -> Result<(), String> {
  let slot = state.rollback.lock().unwrap();
  let prepared = slot.as_ref().ok_or("The previous version has not been downloaded yet")?;
  check_rollback(&app, &prepared.version)?;
  let target = save_installer(&std::env::temp_dir(), &format!("Tessel_{}_setup.exe", prepared.version), &prepared.installer)?;
  if let Err(e) = std::process::Command::new(&target).spawn() {
    if let Some(dir) = target.parent() {
      let _ = std::fs::remove_dir_all(dir);
    }
    return Err(format!("Could not start the installer: {e}"));
  }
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

/// `path` without `.` and `..`, resolved by name only (no canonicalize, which gives \\?\ paths on Windows), so
/// that one file has one path however it was written. Drive letters are written in upper case.
fn normalized(path: &Path) -> PathBuf {
  let mut out = PathBuf::new();
  for part in path.components() {
    match part {
      Component::CurDir => {}
      Component::ParentDir => match out.components().next_back() {
        Some(Component::Normal(_)) => {
          out.pop();
        }
        // There is nothing above the root.
        Some(Component::RootDir) => {}
        _ => out.push(part),
      },
      Component::Prefix(prefix) => match prefix.kind() {
        Prefix::Disk(letter) => out.push(format!("{}:", char::from(letter.to_ascii_uppercase()))),
        _ => out.push(part),
      },
      _ => out.push(part),
    }
  }
  out
}

/// The full path of a file argument of a process that was started in `cwd`. None for a drive-relative one
/// (`D:x.tessel`) on another drive than `cwd`: the folder it means is not known here.
fn argument_path(arg: &Path, cwd: &Path) -> Option<PathBuf> {
  let mut parts = arg.components();
  if let Some(Component::Prefix(drive)) = parts.next()
    && !arg.has_root()
  {
    let same = matches!(cwd.components().next(), Some(Component::Prefix(here)) if here.as_os_str().eq_ignore_ascii_case(drive.as_os_str()));
    return same.then(|| normalized(&cwd.join(parts.as_path())));
  }
  Some(normalized(&cwd.join(arg)))
}

/// Paths among the arguments that look like files the editor opens. Relative ones are taken from `cwd`, the
/// folder of the process that was started with them.
pub fn file_arguments(args: &[String], cwd: &Path) -> Vec<String> {
  args
    .iter()
    .skip(1)
    .filter(|arg| !arg.starts_with('-') && opens_in_editor(arg))
    .filter_map(|arg| argument_path(Path::new(arg), cwd))
    .map(|path| path.to_string_lossy().into_owned())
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

  // Made with a throwaway key (`tauri signer`) for the payload below; the private key is not kept.
  const PAYLOAD: &[u8] = b"not an installer\n";
  const NAME: &str = "Tessel_0.3.0_x64-setup.exe";
  const PUBLIC_KEY: &str = "dW50cnVzdGVkIGNvbW1lbnQ6IG1pbmlzaWduIHB1YmxpYyBrZXk6IDExNUIzQ0FFMjcwRjZCNTIKUldSU2F3OG5yanhiRVdtMWtXbDc1aFdXQUdsTkxQSndKTVdBY081TlRna09TWm5zbE9CaGZlMUwK";
  const OTHER_PUBLIC_KEY: &str = "dW50cnVzdGVkIGNvbW1lbnQ6IG1pbmlzaWduIHB1YmxpYyBrZXk6IEFCQjNFNTczQTAyMjNCMUEKUldRYU95S2djK1d6cTVjdDVFM2xJd2FjRzlSU1YrWWtFYndhZllGbkFvZVBJZDAwZEpDNkErR3UK";
  const SIGNATURE: &str = "dW50cnVzdGVkIGNvbW1lbnQ6IHNpZ25hdHVyZSBmcm9tIHRhdXJpIHNlY3JldCBrZXkKUlVSU2F3OG5yanhiRWY4by93alJrejF3eWovam9ZN29uRUhSQWtqRFBJdlkxemFXSCtPeTBSRUwra1RTWk5xdm9FTkFwUFlxdW1CeUo2NlVicGtXN1Z4eDRYdGxPSHJsNXdJPQp0cnVzdGVkIGNvbW1lbnQ6IHRpbWVzdGFtcDoxNzk4MTk4MDA4CWZpbGU6VGVzc2VsXzAuMy4wX3g2NC1zZXR1cC5leGUKR1V0T2lqMVcyMG9sbGtiOWM1cVlxcGZWbGFkWCtZSnowcTE4K0lnSWUvU1c3UmVBWjcxOFgvdkFUWjUrUGJldyt5RGI0N21YQUlsYXMvM1JzTDllQmc9PQo=";

  #[test]
  fn accepts_an_installer_only_with_its_own_signature() {
    assert_eq!(verify_installer(PAYLOAD, NAME, SIGNATURE, PUBLIC_KEY), Ok(()));
    // As downloaded, the file may end with a line break.
    assert_eq!(verify_installer(PAYLOAD, NAME, &format!("{SIGNATURE}\n"), PUBLIC_KEY), Ok(()));
    assert!(verify_installer(b"not an installer!", NAME, SIGNATURE, PUBLIC_KEY).is_err());
    assert!(verify_installer(PAYLOAD, NAME, SIGNATURE, OTHER_PUBLIC_KEY).is_err());
    assert!(verify_installer(PAYLOAD, NAME, "<html>Not Found</html>", PUBLIC_KEY).is_err());
    assert!(verify_installer(PAYLOAD, NAME, "", PUBLIC_KEY).is_err());
    // A genuine signature of another (older) installer under a new name.
    assert!(verify_installer(PAYLOAD, "Tessel_0.4.0_x64-setup.exe", SIGNATURE, PUBLIC_KEY).is_err());
  }

  #[test]
  fn takes_the_installer_of_the_version_with_its_signature() {
    let asset = |name: &str| json!({ "name": name, "browser_download_url": format!("https://example.com/{name}") });
    let release = json!({ "assets": [asset("latest.json"), asset(NAME), asset(&format!("{NAME}.sig"))] });
    assert_eq!(
      installer_assets(&release, "0.3.0"),
      Ok((NAME.to_string(), format!("https://example.com/{NAME}"), format!("https://example.com/{NAME}.sig")))
    );
    // An older installer put into the release under its own name, with its genuine signature.
    assert!(installer_assets(&release, "0.4.0").is_err());
    assert!(installer_assets(&release, "10.3.0").is_err());
    let unsigned = json!({ "assets": [asset(NAME)] });
    assert!(installer_assets(&unsigned, "0.3.0").unwrap_err().contains("signature"));
  }

  #[test]
  fn reads_the_public_key_of_the_app_configuration() {
    let config: Value = serde_json::from_str(include_str!("../tauri.conf.json")).unwrap();
    let plugins = serde_json::from_value(config["plugins"].clone()).unwrap();
    let key = updater_public_key(&plugins).unwrap();
    assert!(decode_public_key(&key).is_ok());
  }

  #[test]
  fn restores_only_the_recorded_version_while_the_offer_stands() {
    let health = Health { from: Some("0.2.1".into()), to: Some("0.3.0".into()), starts: 3 };
    assert_eq!(rollback_allowed(&health, "0.3.0", "windows", "0.2.1"), Ok(()));
    assert!(rollback_allowed(&health, "0.3.0", "windows", "0.1.0").is_err());
    assert!(rollback_allowed(&health, "0.3.0", "linux", "0.2.1").is_err());
    assert!(rollback_allowed(&health, "0.3.0", "macos", "0.2.1").is_err());
    // Another version is running, too few failed starts, or nothing recorded.
    assert!(rollback_allowed(&health, "0.4.0", "windows", "0.2.1").is_err());
    assert!(rollback_allowed(&Health { starts: 1, ..health.clone() }, "0.3.0", "windows", "0.2.1").is_err());
    assert!(rollback_allowed(&Health::default(), "0.3.0", "windows", "0.2.1").is_err());
    let odd = Health { from: Some("../x".into()), ..health };
    assert!(rollback_allowed(&odd, "0.3.0", "windows", "../x").is_err());
  }

  #[test]
  fn saves_the_installer_into_a_new_folder_every_time() {
    let parent = std::env::temp_dir().join(format!("tessel-updater-test-{}", std::process::id()));
    std::fs::create_dir_all(&parent).unwrap();
    let first = save_installer(&parent, "setup.exe", b"one").unwrap();
    let second = save_installer(&parent, "setup.exe", b"two").unwrap();
    assert_ne!(first.parent(), second.parent());
    assert_ne!(first.parent(), Some(parent.as_path()));
    assert_eq!(std::fs::read(&first).unwrap(), b"one");
    assert_eq!(std::fs::read(&second).unwrap(), b"two");
    // A write that fails leaves nothing behind.
    assert!(save_installer(&parent, "missing/setup.exe", b"three").is_err());
    assert_eq!(std::fs::read_dir(&parent).unwrap().count(), 2);
    std::fs::remove_dir_all(&parent).unwrap();
  }

  #[test]
  fn keeps_the_record_of_before_when_installing_fails() {
    let dir = std::env::temp_dir().join(format!("tessel-record-test-{}", std::process::id()));
    let path = dir.join("update-state.json");
    let new = Health { from: Some("0.3.0".into()), to: Some("0.4.0".into()), starts: 0 };
    let fail = || Err("no".to_string());
    assert!(recording(Some(&path), &new, fail).is_err());
    assert!(!path.exists());
    let pending = Health { from: Some("0.2.1".into()), to: Some("0.3.0".into()), starts: 3 };
    write_health(&path, &pending);
    assert!(recording(Some(&path), &new, fail).is_err());
    assert_eq!(read_health(&path), pending);
    // The installer finds the new record already there.
    assert_eq!(recording(Some(&path), &new, || Ok(assert_eq!(read_health(&path), new))), Ok(()));
    assert_eq!(read_health(&path), new);
    std::fs::remove_dir_all(&dir).unwrap();
  }

  #[test]
  fn ignores_the_answer_of_a_check_that_was_overtaken() {
    let state = UpdaterState::default();
    let old = state.begin_check();
    let new = state.begin_check();
    *state.bytes.lock().unwrap() = Some(vec![1]);
    state.keep_found(old, None);
    assert!(state.bytes.lock().unwrap().is_some());
    state.keep_found(new, None);
    assert!(state.bytes.lock().unwrap().is_none());
  }

  #[test]
  fn gives_up_on_a_server_that_stops_answering() {
    // Accepts the connection and never says anything.
    let server = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    let url = format!("http://{}/", server.local_addr().unwrap());
    let client = limited(reqwest::Client::builder().no_proxy(), Duration::from_millis(200)).build().unwrap();
    // The outer limit only ends the test if the client never does.
    let started = std::time::Instant::now();
    let request = tauri::async_runtime::block_on(async { client.get(url).timeout(Duration::from_secs(5)).send().await });
    let error = request.unwrap_err();
    assert!(error.is_timeout());
    assert!(started.elapsed() < Duration::from_secs(1));
  }

  #[test]
  fn resolves_dots_in_paths_by_name() {
    let base = std::env::temp_dir().join("work");
    let cwd = base.join("a");
    let args = ["tessel", "../x.tessel", "./b/../y.tessel"].map(String::from);
    let expected = vec![base.join("x.tessel").to_string_lossy().into_owned(), cwd.join("y.tessel").to_string_lossy().into_owned()];
    assert_eq!(file_arguments(&args, &cwd), expected);
    let absolute = ["tessel".to_string(), cwd.join("..").join("x.tessel").to_string_lossy().into_owned()];
    assert_eq!(file_arguments(&absolute, &cwd), expected[..1]);
  }

  #[cfg(windows)]
  #[test]
  fn writes_drive_letters_in_upper_case() {
    let args = ["tessel", "c:\\a\\x.tessel", "C:\\a\\x.tessel", "x.tessel"].map(String::from);
    assert_eq!(file_arguments(&args, Path::new("c:\\a")), ["C:\\a\\x.tessel"; 3]);
  }

  #[cfg(windows)]
  #[test]
  fn resolves_drive_relative_arguments_only_on_the_drive_of_the_start() {
    let args = ["tessel", "c:chair.tessel", "D:lamp.tessel", "\\root.tessel"].map(String::from);
    assert_eq!(file_arguments(&args, Path::new("C:\\work")), ["C:\\work\\chair.tessel", "C:\\root.tessel"]);
    assert_eq!(file_arguments(&args[..3], Path::new("")), Vec::<String>::new());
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
