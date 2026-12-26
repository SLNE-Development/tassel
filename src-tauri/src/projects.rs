//! Projects: folders (usually git repositories) that Tessel remembers, and file access scoped to them.
//!
//! The webview may read and write any file of the project kinds below inside a registered project
//! root, but nothing outside it: every relative path is checked lexically (no `..`, no drive letters,
//! no `.git`) and then against the real location on disk, so a symbolic link cannot lead out either.
//! Outside projects the extension allow-list of `files.rs` stays in force.

use std::path::{Component, Path, PathBuf};
use std::sync::Mutex;
use std::time::UNIX_EPOCH;

use serde::{Deserialize, Serialize};

use crate::files;

/// File kinds that belong in a project: Tessel documents, Minecraft models and resource-pack data
/// (`.json`, `.mcmeta`), images (textures), and the 3D formats Tessel imports and exports.
pub const PROJECT_EXTENSIONS: [&str; 15] =
  ["tessel", "json", "bbmodel", "mcmeta", "png", "jpg", "jpeg", "webp", "glb", "gltf", "obj", "mtl", "stl", "ply", "fbx"];
/// Largest file read as text or bytes through the project commands.
pub const MAX_PROJECT_FILE_BYTES: u64 = files::MAX_IMPORT_BYTES;
/// Starts the error of `write_new_bytes` for an existing file; src/bridge/projects.ts matches it.
pub const EXISTS_MARKER: &str = "file-exists:";
/// Upper bound for a recursive listing, so a huge folder cannot stall the editor.
pub const MAX_LISTED_ENTRIES: usize = 5000;

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Project {
  /// Stable id (hex), independent of name and folder.
  pub id: String,
  pub name: String,
  /// Absolute path of the project folder.
  pub path: String,
  /// URL of the `origin` remote, if the folder is a git repository with one.
  #[serde(default)]
  pub remote: Option<String>,
}

#[derive(Debug, Default, Serialize, Deserialize)]
struct StoredProjects {
  #[serde(default)]
  version: u32,
  #[serde(default)]
  projects: Vec<Project>,
}

/// The remembered projects, persisted as JSON (`projects.json` in the app config folder).
pub struct Registry {
  file: PathBuf,
  projects: Mutex<Vec<Project>>,
  /// Why the file could not be read at startup; saving is refused then, so it is never overwritten.
  unreadable: Option<String>,
  /// What the file is called in messages ("project list").
  label: &'static str,
}

impl Registry {
  /// Names the list in error messages (the registry also holds the texture library folders).
  pub fn labeled(mut self, label: &'static str) -> Self {
    self.label = label;
    self
  }

  /// Loads the list; a missing or broken file is an empty list. A broken file is renamed to
  /// `<name>.damaged`, so that the next save does not overwrite it. A file that exists but cannot be
  /// read is not an empty list: every change is refused (see `files::load_json`).
  pub fn load(file: PathBuf) -> Self {
    let loaded = files::load_json::<StoredProjects>(&file);
    Self { file, projects: Mutex::new(loaded.value.projects), unreadable: loaded.unreadable, label: "project list" }
  }

  pub fn list(&self) -> Vec<Project> {
    self.projects.lock().unwrap().clone()
  }

  /// Writes `next` and, only if that worked, makes it the list in memory.
  fn commit(&self, projects: &mut Vec<Project>, next: Vec<Project>) -> Result<(), String> {
    files::refuse_if_unreadable(&self.unreadable, self.label)?;
    let stored = StoredProjects { version: 1, projects: next };
    let json = serde_json::to_vec_pretty(&stored).map_err(|e| e.to_string())?;
    files::write_bytes_blocking(&self.file, &json).map_err(|e| format!("Could not save the {}: {e}", self.label))?;
    *projects = stored.projects;
    Ok(())
  }

  /// Registers an existing folder. A folder that is already registered is returned as it is
  /// (with its remote refreshed). `name` defaults to the folder name.
  pub fn add(&self, path: &str, name: Option<&str>, remote: Option<String>) -> Result<Project, String> {
    let folder = Path::new(path.trim());
    if !folder.is_absolute() {
      return Err(format!("\"{}\" is not an absolute path", folder.display()));
    }
    if !folder.is_dir() {
      return Err(format!("\"{}\" is not a folder", folder.display()));
    }
    let canonical = std::fs::canonicalize(folder).map_err(|e| format!("Could not open \"{}\": {e}", folder.display()))?;
    let mut projects = self.projects.lock().unwrap();
    let mut next = projects.clone();
    if let Some(existing) = next.iter_mut().find(|p| same_folder(&p.path, &canonical)) {
      if remote.is_some() {
        existing.remote = remote;
      }
      let project = existing.clone();
      self.commit(&mut projects, next)?;
      return Ok(project);
    }
    let name = name
      .map(str::trim)
      .filter(|n| !n.is_empty())
      .map(str::to_string)
      .unwrap_or_else(|| folder.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_else(|| "Project".into()));
    let project = Project { id: new_id()?, name, path: clean_path(folder), remote };
    next.push(project.clone());
    self.commit(&mut projects, next)?;
    Ok(project)
  }

  /// Forgets a project; its folder stays on disk.
  pub fn remove(&self, id: &str) -> Result<(), String> {
    let mut projects = self.projects.lock().unwrap();
    let mut next = projects.clone();
    next.retain(|p| p.id != id);
    if next.len() == projects.len() {
      return Err(format!("There is no project with the id \"{id}\""));
    }
    self.commit(&mut projects, next)
  }

  pub fn rename(&self, id: &str, name: &str) -> Result<Project, String> {
    let name = name.trim();
    if name.is_empty() {
      return Err("The project name must not be empty".into());
    }
    let mut projects = self.projects.lock().unwrap();
    let mut next = projects.clone();
    let project = next
      .iter_mut()
      .find(|p| p.id == id)
      .ok_or_else(|| format!("There is no project with the id \"{id}\""))?;
    project.name = name.to_string();
    let project = project.clone();
    self.commit(&mut projects, next)?;
    Ok(project)
  }

  /// A project by id, by name (case-insensitive) or by its folder.
  pub fn find(&self, key: &str) -> Result<Project, String> {
    let key = key.trim();
    let projects = self.projects.lock().unwrap();
    let found = projects
      .iter()
      .find(|p| p.id == key)
      .or_else(|| projects.iter().find(|p| p.name.eq_ignore_ascii_case(key)))
      .or_else(|| {
        let canonical = std::fs::canonicalize(key).ok()?;
        projects.iter().find(|p| same_folder(&p.path, &canonical))
      });
    match found {
      Some(project) => Ok(project.clone()),
      None if projects.is_empty() => Err(format!("There is no project \"{key}\". No projects are registered yet.")),
      None => Err(format!(
        "There is no project \"{key}\". Projects: {}.",
        projects.iter().map(|p| format!("{} ({})", p.name, p.id)).collect::<Vec<_>>().join(", ")
      )),
    }
  }
}

fn same_folder(stored: &str, canonical: &Path) -> bool {
  std::fs::canonicalize(stored).is_ok_and(|p| p == canonical)
}

/// An absolute path without `.` components and without a trailing separator.
fn clean_path(path: &Path) -> String {
  let cleaned: PathBuf = path.components().filter(|c| !matches!(c, Component::CurDir)).collect();
  cleaned.to_string_lossy().into_owned()
}

fn new_id() -> Result<String, String> {
  let mut bytes = [0u8; 8];
  getrandom::fill(&mut bytes).map_err(|e| e.to_string())?;
  Ok(bytes.iter().map(|b| format!("{b:02x}")).collect())
}

// ---- path scoping ------------------------------------------------------------------------------

/// Whether `name` can be a file or folder name on every platform Tessel runs on.
pub fn valid_name(name: &str) -> bool {
  const FORBIDDEN: &str = "<>:\"/\\|?*";
  if name.is_empty() || name == "." || name == ".." || name.ends_with(['.', ' ']) || name.starts_with(' ') {
    return false;
  }
  if name.chars().any(|c| c.is_control() || FORBIDDEN.contains(c)) {
    return false;
  }
  let stem = name.split('.').next().unwrap_or_default().to_ascii_lowercase();
  let reserved = matches!(stem.as_str(), "con" | "prn" | "aux" | "nul")
    || (stem.len() == 4 && (stem.starts_with("com") || stem.starts_with("lpt")) && stem.ends_with(|c: char| c.is_ascii_digit()));
  !reserved
}

/// The components of a project-relative path (`/` or `\` separated). Rejects anything that could
/// leave the project or touch git's own data: absolute paths, drive letters, `..`, `.git`.
pub fn relative_components(relative: &str) -> Result<Vec<String>, String> {
  let trimmed = relative.trim();
  if trimmed.starts_with(['/', '\\']) || Path::new(trimmed).is_absolute() || trimmed.contains(':') {
    return Err(format!("\"{}\" must be a path inside the project, relative to its folder", short(trimmed)));
  }
  let mut parts = Vec::new();
  for part in trimmed.split(['/', '\\']) {
    match part {
      "" | "." => {}
      ".." => return Err(format!("\"{}\" leads out of the project", short(trimmed))),
      _ if part.eq_ignore_ascii_case(".git") => return Err("The .git folder of a project cannot be accessed".into()),
      _ if !valid_name(part) => return Err(format!("\"{}\" is not a valid file or folder name", short(part))),
      _ => parts.push(part.to_string()),
    }
  }
  Ok(parts)
}

/// `relative` as an absolute path inside `root`. The deepest part of it that exists on disk must
/// really be inside the root (symbolic links and junctions are resolved).
pub fn resolve(root: &Path, relative: &str) -> Result<PathBuf, String> {
  let parts = relative_components(relative)?;
  let canonical_root = std::fs::canonicalize(root).map_err(|e| format!("The project folder \"{}\" is not available: {e}", root.display()))?;
  let mut path = root.to_path_buf();
  for part in &parts {
    path.push(part);
  }
  let mut existing = path.as_path();
  while !existing.exists() {
    existing = match existing.parent() {
      Some(parent) => parent,
      None => break,
    };
  }
  let canonical = std::fs::canonicalize(existing).map_err(|e| format!("Could not open \"{}\": {e}", existing.display()))?;
  if !canonical.starts_with(&canonical_root) {
    return Err(format!("\"{}\" leads out of the project", short(relative)));
  }
  Ok(path)
}

/// A path the caller gave either relative to the project or as an absolute path inside it → relative, `/`-separated.
pub fn to_relative(root: &Path, path: &str) -> Result<String, String> {
  let candidate = Path::new(path.trim());
  if !candidate.is_absolute() {
    return Ok(relative_components(path)?.join("/"));
  }
  let canonical_root = std::fs::canonicalize(root).map_err(|e| format!("The project folder is not available: {e}"))?;
  // The file may not exist yet: resolve its folder.
  let (folder, file) = match (candidate.parent(), candidate.file_name()) {
    (Some(folder), Some(file)) => (folder, Some(file)),
    _ => (candidate, None),
  };
  let canonical_folder = std::fs::canonicalize(folder).map_err(|_| format!("\"{}\" is not inside the project folder {}", short(path), root.display()))?;
  let inside = canonical_folder
    .strip_prefix(&canonical_root)
    .map_err(|_| format!("\"{}\" is not inside the project folder {}", short(path), root.display()))?;
  let mut parts: Vec<String> = inside.components().map(|c| c.as_os_str().to_string_lossy().into_owned()).collect();
  if let Some(file) = file {
    parts.push(file.to_string_lossy().into_owned());
  }
  Ok(relative_components(&parts.join("/"))?.join("/"))
}

fn require_project_extension(relative: &str) -> Result<(), String> {
  let extension = files::extension(relative);
  if PROJECT_EXTENSIONS.contains(&extension.as_str()) {
    Ok(())
  } else {
    Err(format!("\"{}\" must end in .{}", short(relative), PROJECT_EXTENSIONS.join(", .")))
  }
}

fn short(text: &str) -> String {
  crate::tools::short(text)
}

// ---- listing and file operations ---------------------------------------------------------------

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Entry {
  pub name: String,
  /// Relative to the project root, `/`-separated.
  pub path: String,
  /// `dir` or `file`.
  pub kind: &'static str,
  pub size: u64,
  /// Last change, milliseconds since 1970.
  pub modified: u64,
  /// Git status of the file (or, for a folder, whether something inside changed): `modified`,
  /// `new`, `deleted`, `renamed`, `conflicted`; absent when unchanged or not in a repository.
  #[serde(skip_serializing_if = "Option::is_none")]
  pub git: Option<String>,
}

/// The folders and project files directly inside `relative` (hidden entries such as `.git` are left
/// out), folders first, then by name.
pub fn list_dir(root: &Path, relative: &str) -> Result<Vec<Entry>, String> {
  let folder = resolve(root, relative)?;
  let prefix = relative_components(relative)?.join("/");
  let read = std::fs::read_dir(&folder).map_err(|e| format!("Could not list \"{}\": {e}", folder.display()))?;
  let mut entries = Vec::new();
  for item in read.flatten() {
    let name = item.file_name().to_string_lossy().into_owned();
    if name.starts_with('.') {
      continue;
    }
    let Ok(meta) = item.metadata() else { continue };
    let is_dir = meta.is_dir();
    if !is_dir && !PROJECT_EXTENSIONS.contains(&files::extension(&name).as_str()) {
      continue;
    }
    let modified = meta.modified().ok().and_then(|t| t.duration_since(UNIX_EPOCH).ok()).map_or(0, |d| d.as_millis() as u64);
    entries.push(Entry {
      path: if prefix.is_empty() { name.clone() } else { format!("{prefix}/{name}") },
      name,
      kind: if is_dir { "dir" } else { "file" },
      size: if is_dir { 0 } else { meta.len() },
      modified,
      git: None,
    });
  }
  entries.sort_by(|a, b| (a.kind != "dir").cmp(&(b.kind != "dir")).then_with(|| a.name.to_lowercase().cmp(&b.name.to_lowercase())));
  Ok(entries)
}

/// Every project file below `relative` (folders are walked, not listed), up to `MAX_LISTED_ENTRIES`.
/// The second value is true if the listing was cut off.
pub fn list_files(root: &Path, relative: &str) -> Result<(Vec<Entry>, bool), String> {
  let mut files = Vec::new();
  let mut pending = vec![relative_components(relative)?.join("/")];
  while let Some(folder) = pending.pop() {
    for entry in list_dir(root, &folder)? {
      if entry.kind == "dir" {
        pending.push(entry.path);
      } else {
        if files.len() >= MAX_LISTED_ENTRIES {
          return Ok((files, true));
        }
        files.push(entry);
      }
    }
  }
  files.sort_by_key(|entry| entry.path.to_lowercase());
  Ok((files, false))
}

fn path_text(path: &Path) -> String {
  path.to_string_lossy().into_owned()
}

pub async fn read_bytes(root: &Path, relative: &str) -> Result<Vec<u8>, String> {
  require_project_extension(relative)?;
  let path = resolve(root, relative)?;
  files::read_bytes_capped(&path_text(&path), MAX_PROJECT_FILE_BYTES, "open").await
}

pub async fn read_text(root: &Path, relative: &str) -> Result<String, String> {
  files::decode_text(&read_bytes(root, relative).await?).map_err(|e| format!("\"{}\" cannot be read: {e}", short(relative)))
}

/// Where `relative` may be written: a project kind inside the root that is not a folder.
fn writable(root: &Path, relative: &str) -> Result<PathBuf, String> {
  require_project_extension(relative)?;
  let path = resolve(root, relative)?;
  if relative_components(relative)?.is_empty() || path.is_dir() {
    return Err(format!("\"{}\" is a folder", short(relative)));
  }
  Ok(path)
}

/// Writes a project file, creating missing folders.
pub async fn write_bytes(root: &Path, relative: &str, bytes: &[u8]) -> Result<PathBuf, String> {
  let path = writable(root, relative)?;
  files::write_bytes(&path_text(&path), bytes).await?;
  Ok(path)
}

/// Like `write_bytes`, but never replaces a file: an existing one is an error starting with `EXISTS_MARKER`.
pub async fn write_new_bytes(root: &Path, relative: &str, bytes: &[u8]) -> Result<PathBuf, String> {
  let path = writable(root, relative)?;
  let (target, bytes, label) = (path.clone(), bytes.to_vec(), short(relative));
  // The atomic writer links the finished file under its name, so nothing can slip in between.
  tokio::task::spawn_blocking(move || {
    files::write_new_bytes_blocking(&target, &bytes).map_err(|e| match e.kind() {
      std::io::ErrorKind::AlreadyExists => format!("{EXISTS_MARKER} \"{label}\" already exists"),
      _ => format!("Could not write \"{}\": {e}", target.display()),
    })
  })
  .await
  .map_err(|e| format!("Could not write the file: {e}"))??;
  Ok(path)
}

pub fn create_dir(root: &Path, relative: &str) -> Result<PathBuf, String> {
  let path = resolve(root, relative)?;
  if path.exists() {
    return Err(format!("\"{}\" already exists", short(relative)));
  }
  std::fs::create_dir_all(&path).map_err(|e| format!("Could not create \"{}\": {e}", short(relative)))?;
  Ok(path)
}

/// Renames or moves a file or folder inside the project. The target must not exist; a file keeps
/// to the project kinds.
pub fn rename(root: &Path, from: &str, to: &str) -> Result<PathBuf, String> {
  if relative_components(from)?.is_empty() || relative_components(to)?.is_empty() {
    return Err("The project folder itself cannot be renamed here".into());
  }
  let source = resolve(root, from)?;
  let target = resolve(root, to)?;
  if !source.exists() {
    return Err(format!("\"{}\" does not exist", short(from)));
  }
  if source.is_file() {
    require_project_extension(to)?;
  }
  // An existing target is only fine if it is the source itself: a change of letter case on a
  // file system that ignores it.
  if target.exists() && !same_entry(&source, &target) {
    return Err(format!("\"{}\" already exists", short(to)));
  }
  if let Some(parent) = target.parent() {
    std::fs::create_dir_all(parent).map_err(|e| format!("Could not create \"{}\": {e}", parent.display()))?;
  }
  std::fs::rename(&source, &target).map_err(|e| format!("Could not rename \"{}\": {e}", short(from)))?;
  Ok(target)
}

/// Whether two paths name one entry on disk. A link is never the same as anything: resolving it would
/// compare what it points to, and two links to one target are two entries.
fn same_entry(a: &Path, b: &Path) -> bool {
  !a.is_symlink() && !b.is_symlink() && matches!((std::fs::canonicalize(a), std::fs::canonicalize(b)), (Ok(a), Ok(b)) if a == b)
}

/// Moves a file or folder of the project to the trash (the recycle bin on Windows).
pub fn delete(root: &Path, relative: &str) -> Result<(), String> {
  if relative_components(relative)?.is_empty() {
    return Err("The project folder itself cannot be deleted here".into());
  }
  let path = resolve(root, relative)?;
  if !path.exists() {
    return Err(format!("\"{}\" does not exist", short(relative)));
  }
  if path.is_file() {
    require_project_extension(relative)?;
  }
  trash::delete(&path).map_err(|e| format!("Could not move \"{}\" to the trash: {e}", short(relative)))
}

#[cfg(test)]
#[path = "projects_tests.rs"]
mod tests;
