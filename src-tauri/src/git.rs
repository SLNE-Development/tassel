//! Git for projects, through libgit2 (the `git2` crate, built in): no separate git installation is
//! needed. HTTPS remotes on github.com authenticate with the GitHub token of the signed-in account,
//! which the caller passes in and which never leaves this module.
//!
//! Every function here blocks; the commands run them on a blocking thread.

use std::collections::{BTreeMap, HashMap, HashSet};
use std::path::Path;

use git2::build::{CheckoutBuilder, RepoBuilder};
use git2::{
  AttrCheckFlags, BranchType, Cred, Delta, Diff, ErrorClass, ErrorCode, FetchOptions, FileMode, Index, IndexAddOption, PushOptions, RemoteCallbacks, Repository,
  RepositoryState, Signature, Status, StatusOptions, Tree,
};
use serde::Serialize;

/// Name and e-mail for commits when the repository and the user's git config have none.
pub type Identity = (String, String);

const NO_IDENTITY: &str = "Nothing was committed: git does not know who you are. Sign in to GitHub in Tessel (Projects panel; \
  if you are signed in, check the connection) or set user.name and user.email in your git configuration.";

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FileStatus {
  /// Relative to the repository root, `/`-separated.
  pub path: String,
  /// `new`, `modified`, `deleted`, `renamed`, `typechange` or `conflicted`.
  pub status: &'static str,
  /// Whether the change is already staged.
  pub staged: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RepoStatus {
  pub is_repo: bool,
  /// Current branch; None when HEAD is detached or the folder is no repository.
  pub branch: Option<String>,
  pub detached: bool,
  /// `origin/<branch>` when it exists.
  pub upstream: Option<String>,
  /// Commits on the branch that the remote does not have yet.
  pub ahead: usize,
  /// Commits on the remote that the branch does not have yet (as of the last pull or fetch).
  pub behind: usize,
  pub remote: Option<String>,
  /// `clean` or an unfinished operation (`merge`, `rebase`, ...).
  pub state: &'static str,
  pub files: Vec<FileStatus>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Branches {
  pub current: Option<String>,
  pub local: Vec<String>,
  /// Branches of `origin` that have no local branch yet (switching to one creates it).
  pub remote: Vec<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CommitResult {
  pub commit: String,
  pub branch: Option<String>,
  pub files: usize,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PullResult {
  /// `up-to-date`, `fast-forward` or `merged`.
  pub result: &'static str,
  pub branch: String,
  pub commit: Option<String>,
}

pub fn open(path: &Path) -> Result<Repository, String> {
  Repository::open(path).map_err(|_| format!("\"{}\" is not a git repository", path.display()))
}

/// URL of the `origin` remote.
pub fn origin_url(path: &Path) -> Option<String> {
  let repo = Repository::open(path).ok()?;
  let remote = repo.find_remote("origin").ok()?;
  remote.url().ok().map(str::to_string)
}

fn status_name(status: Status) -> Option<(&'static str, bool)> {
  if status.is_conflicted() {
    return Some(("conflicted", false));
  }
  let staged = status.intersects(Status::INDEX_NEW | Status::INDEX_MODIFIED | Status::INDEX_DELETED | Status::INDEX_RENAMED | Status::INDEX_TYPECHANGE);
  let name = if status.intersects(Status::WT_NEW | Status::INDEX_NEW) {
    "new"
  } else if status.intersects(Status::WT_DELETED | Status::INDEX_DELETED) {
    "deleted"
  } else if status.intersects(Status::WT_RENAMED | Status::INDEX_RENAMED) {
    "renamed"
  } else if status.intersects(Status::WT_TYPECHANGE | Status::INDEX_TYPECHANGE) {
    "typechange"
  } else if status.intersects(Status::WT_MODIFIED | Status::INDEX_MODIFIED) {
    "modified"
  } else {
    return None;
  };
  Some((name, staged))
}

fn status_options() -> StatusOptions {
  let mut options = StatusOptions::new();
  options.include_untracked(true).recurse_untracked_dirs(true).renames_head_to_index(true).include_ignored(false);
  // Since git2 0.22 a status refreshes stale index entries and writes the index (taking `index.lock`).
  // Reading the status must not write to the repository: another git program may be using it.
  options.update_index(false);
  options
}

/// A temporary file that saving left behind after a crash: not part of the project.
fn is_leftover(file: &Path) -> bool {
  file.file_name().and_then(|name| name.to_str()).is_some_and(crate::files::is_temporary_file)
}

fn changed_files(repo: &Repository) -> Result<Vec<FileStatus>, String> {
  let mut options = status_options();
  let statuses = repo.statuses(Some(&mut options)).map_err(describe)?;
  let mut files: Vec<FileStatus> = statuses
    .iter()
    .filter_map(|entry| {
      let path = entry.path().ok()?.to_string();
      if is_leftover(Path::new(&path)) {
        return None;
      }
      let (status, staged) = status_name(entry.status())?;
      Some(FileStatus { path, status, staged })
    })
    .collect();
  files.sort_by(|a, b| a.path.cmp(&b.path));
  Ok(files)
}

/// Git status of every changed file by path, plus every folder that contains a change (as `modified`,
/// or `new` when everything changed inside it is new). Empty when the folder is no repository.
pub fn status_map(path: &Path) -> HashMap<String, String> {
  let mut map = HashMap::new();
  let Ok(repo) = Repository::open(path) else { return map };
  let Ok(files) = changed_files(&repo) else { return map };
  for file in files {
    let mut folder = file.path.as_str();
    while let Some(slash) = folder.rfind('/') {
      folder = &folder[..slash];
      let entry = map.entry(folder.to_string()).or_insert_with(|| file.status.to_string());
      if entry != file.status {
        *entry = "modified".into();
      }
    }
    map.insert(file.path.clone(), file.status.to_string());
  }
  map
}

fn current_branch(repo: &Repository) -> (Option<String>, bool) {
  match repo.head() {
    Ok(head) if head.is_branch() => (head.shorthand().ok().map(str::to_string), false),
    Ok(_) => (None, true),
    // An unborn branch (a new repository without commits): HEAD names it already.
    Err(_) => {
      let name = repo
        .find_reference("HEAD")
        .ok()
        .and_then(|head| head.symbolic_target().ok().flatten().map(str::to_string))
        .and_then(|target| target.strip_prefix("refs/heads/").map(str::to_string));
      (name, false)
    }
  }
}

/// The branch of a repository (None when detached) without looking at its files; None if the folder
/// is no repository.
pub fn head_branch(path: &Path) -> Option<Option<String>> {
  Repository::open(path).ok().map(|repo| current_branch(&repo).0)
}

fn state_name(state: RepositoryState) -> &'static str {
  match state {
    RepositoryState::Clean => "clean",
    RepositoryState::Merge => "merge",
    RepositoryState::Revert | RepositoryState::RevertSequence => "revert",
    RepositoryState::CherryPick | RepositoryState::CherryPickSequence => "cherry-pick",
    RepositoryState::Bisect => "bisect",
    RepositoryState::Rebase | RepositoryState::RebaseInteractive | RepositoryState::RebaseMerge => "rebase",
    RepositoryState::ApplyMailbox | RepositoryState::ApplyMailboxOrRebase => "apply-mailbox",
  }
}

pub fn status(path: &Path) -> Result<RepoStatus, String> {
  let Ok(repo) = Repository::open(path) else {
    return Ok(RepoStatus {
      is_repo: false,
      branch: None,
      detached: false,
      upstream: None,
      ahead: 0,
      behind: 0,
      remote: None,
      state: "clean",
      files: Vec::new(),
    });
  };
  let (branch, detached) = current_branch(&repo);
  let mut upstream = None;
  let (mut ahead, mut behind) = (0, 0);
  if let Some(name) = &branch {
    let remote_ref = format!("refs/remotes/origin/{name}");
    if let (Ok(local), Ok(remote)) = (repo.refname_to_id(&format!("refs/heads/{name}")), repo.refname_to_id(&remote_ref)) {
      upstream = Some(format!("origin/{name}"));
      (ahead, behind) = repo.graph_ahead_behind(local, remote).map_err(describe)?;
    } else if repo.refname_to_id(&remote_ref).is_ok() {
      upstream = Some(format!("origin/{name}"));
    }
  }
  Ok(RepoStatus {
    is_repo: true,
    branch,
    detached,
    upstream,
    ahead,
    behind,
    remote: origin_url(path),
    state: state_name(repo.state()),
    files: changed_files(&repo)?,
  })
}

pub fn branches(path: &Path) -> Result<Branches, String> {
  let repo = open(path)?;
  let (current, _) = current_branch(&repo);
  let mut local = Vec::new();
  for branch in repo.branches(Some(BranchType::Local)).map_err(describe)? {
    let (branch, _) = branch.map_err(describe)?;
    if let Some(name) = utf8_name(&branch)? {
      local.push(name.to_string());
    }
  }
  if let Some(name) = &current
    && !local.contains(name)
  {
    local.push(name.clone());
  }
  let mut remote = Vec::new();
  for branch in repo.branches(Some(BranchType::Remote)).map_err(describe)? {
    let (branch, _) = branch.map_err(describe)?;
    if let Some(name) = utf8_name(&branch)?
      && let Some(short) = name.strip_prefix("origin/")
      && short != "HEAD"
      && !local.iter().any(|l| l == short)
    {
      remote.push(short.to_string());
    }
  }
  local.sort();
  remote.sort();
  Ok(Branches { current, local, remote })
}

/// The branch's name, or `None` when it is not valid UTF-8 (such a branch is left out of the lists).
/// `Branch::name()` reports that as an error since git2 0.22, which would fail the whole list.
fn utf8_name<'a>(branch: &'a git2::Branch<'_>) -> Result<Option<&'a str>, String> {
  Ok(std::str::from_utf8(branch.name_bytes().map_err(describe)?).ok())
}

/// Switches to a local branch, or creates one that tracks `origin/<name>`. Refuses when uncommitted
/// changes would be overwritten.
pub fn switch_branch(path: &Path, name: &str) -> Result<String, String> {
  let repo = open(path)?;
  let name = name.trim();
  let local = match repo.find_branch(name, BranchType::Local) {
    Ok(branch) => branch,
    Err(_) => {
      let remote = repo
        .find_branch(&format!("origin/{name}"), BranchType::Remote)
        .map_err(|_| format!("There is no branch \"{name}\""))?;
      let commit = remote.get().peel_to_commit().map_err(describe)?;
      let mut branch = repo.branch(name, &commit, false).map_err(describe)?;
      branch.set_upstream(Some(&format!("origin/{name}"))).map_err(describe)?;
      branch
    }
  };
  let reference = local.get().name().ok().ok_or("The branch name is not valid UTF-8")?.to_string();
  let tree = local.get().peel_to_tree().map_err(describe)?;
  repo
    .checkout_tree(tree.as_object(), Some(CheckoutBuilder::new().safe()))
    .map_err(|e| checkout_error(e, "switch branches"))?;
  repo.set_head(&reference).map_err(describe)?;
  Ok(name.to_string())
}

/// Whether git itself knows who to commit as in this repository.
pub fn has_identity(path: &Path) -> bool {
  Repository::open(path).is_ok_and(|repo| repo.signature().is_ok())
}

fn signature(repo: &Repository, fallback: Option<&Identity>) -> Result<Signature<'static>, String> {
  if let Ok(signature) = repo.signature() {
    return Ok(signature.to_owned());
  }
  let (name, email) = fallback.ok_or(NO_IDENTITY)?;
  Signature::now(name, email).map_err(describe)
}

/// Whether git attributes hand this file to Git LFS.
fn in_lfs(repo: &Repository, path: &Path) -> bool {
  matches!(repo.get_attr(path, "filter", AttrCheckFlags::FILE_THEN_INDEX), Ok(Some("lfs")))
}

/// The small text file that stands for a file kept in Git LFS.
fn is_lfs_pointer(blob: &git2::Blob) -> bool {
  blob.content().starts_with(b"version https://git-lfs.github.com/spec/")
}

/// libgit2 has no LFS filter: a new or changed LFS file would go into the repository as it is. Only
/// what git-lfs staged itself (a pointer) may be committed.
fn refuse_lfs_content(repo: &Repository, diff: &Diff) -> Result<(), String> {
  let mut files: Vec<String> = diff
    .deltas()
    .filter(|delta| delta.status() != Delta::Deleted)
    .filter(|delta| matches!(delta.new_file().mode(), FileMode::Blob | FileMode::BlobExecutable))
    .filter_map(|delta| {
      let file = delta.new_file();
      let path = file.path().filter(|path| in_lfs(repo, path))?;
      let blob = repo.find_blob(file.id()).ok()?;
      (!is_lfs_pointer(&blob) && blob.size() > 0).then(|| path.to_string_lossy().into_owned())
    })
    .collect();
  if files.is_empty() {
    return Ok(());
  }
  // The index as it is on disk: what git-lfs staged there is still the pointer.
  let on_disk = repo.index().ok().and_then(|index| index.path().and_then(|file| Index::open(file).ok()));
  let staged: Vec<String> = files
    .iter()
    .filter(|file| {
      let entry = on_disk.as_ref().and_then(|index| index.get_path(Path::new(file.as_str()), 0));
      entry.is_some_and(|entry| repo.find_blob(entry.id).is_ok_and(|blob| is_lfs_pointer(&blob)))
    })
    .cloned()
    .collect();
  files.retain(|file| !staged.contains(file));
  if files.is_empty() {
    return Err(format!(
      "Nothing was committed: git-lfs has already staged {}, but Tessel cannot check that the staged pointer still \
       matches the file. Commit it with git.",
      staged.join(", ")
    ));
  }
  files.extend(staged);
  Err(format!(
    "Nothing was committed: {} must be stored with Git LFS, which Tessel cannot do. Commit these files with git and \
     git-lfs installed, or leave them out of the commit.",
    files.join(", ")
  ))
}

/// The index changes for the chosen files: every path, and whether it is added from disk or removed.
/// Only paths from the git status are taken, exactly as written there: names are never changed, and nothing
/// outside the repository can be named. A staged rename is listed under one of its two paths; choosing it takes both. A file that was taken
/// out of the index and is ignored (`git rm --cached`) is removed although it is still on disk.
fn chosen_changes(repo: &Repository, head: Option<&Tree>, root: &Path, files: &[String]) -> Result<Vec<(String, bool)>, String> {
  let index = repo.index().map_err(describe)?;
  let untracked_on_purpose = |file: &str| {
    head.is_some_and(|tree| tree.get_path(Path::new(file)).is_ok())
      && index.get_path(Path::new(file), 0).is_none()
      && repo.is_path_ignored(file).unwrap_or(false)
  };
  // A folder is there instead of the file (its files are listed themselves), unless it is a repository of
  // its own. Links count as they are, also when their target is missing.
  let is_file = |path: &Path| path.symlink_metadata().is_ok_and(|found| !found.is_dir() || path.join(".git").exists());
  let on_disk = |file: &str| is_file(&root.join(file)) && !untracked_on_purpose(file);
  let statuses = repo.statuses(Some(&mut status_options())).map_err(describe)?;
  let renames: Vec<(String, String)> = statuses
    .iter()
    .filter(|entry| entry.status().contains(Status::INDEX_RENAMED))
    .filter_map(|entry| {
      let delta = entry.head_to_index()?;
      let text = |path: Option<&Path>| path.and_then(Path::to_str).map(str::to_string);
      Some((text(delta.old_file().path())?, text(delta.new_file().path())?))
    })
    .collect();
  let listed: HashSet<String> = statuses.iter().filter_map(|entry| entry.path().ok().map(str::to_string)).collect();
  let mut changes = BTreeMap::new();
  for file in files {
    match renames.iter().find(|(old, new)| old == file || new == file) {
      Some((old, new)) => {
        // After a change of letter case only, Windows still finds a file under the old name.
        changes.insert(old.clone(), on_disk(old) && old.to_lowercase() != new.to_lowercase());
        changes.insert(new.clone(), on_disk(new));
      }
      None if listed.contains(file) => {
        // A repository inside this one is listed with a slash at the end, which the index does not know.
        let path = file.trim_end_matches('/');
        changes.insert(path.to_string(), on_disk(path));
      }
      None => {
        return Err(format!(
          "Nothing was committed: \"{file}\" is not among the changes that git reports. Get the status again and use the paths as they are written there."
        ));
      }
    }
  }
  Ok(changes.into_iter().collect())
}

/// Files with an unresolved conflict hold conflict markers or only one side. Stages 1 to 3 in the index
/// are the sides of a conflict; `git add` replaces them. Without chosen files every conflict counts.
fn refuse_conflicts(index: &Index, chosen: Option<&[(String, bool)]>) -> Result<(), String> {
  let mut files: Vec<String> = match chosen {
    Some(changes) => changes
      .iter()
      .filter(|(path, _)| (1..=3).any(|stage| index.get_path(Path::new(path), stage).is_some()))
      .map(|(path, _)| path.clone())
      .collect(),
    None => index
      .iter()
      .filter(|entry| (entry.flags >> 12) & 3 != 0)
      .map(|entry| String::from_utf8_lossy(&entry.path).into_owned())
      .collect(),
  };
  files.dedup();
  if files.is_empty() {
    return Ok(());
  }
  Err(format!(
    "Nothing was committed: {} still in conflict. Resolve the conflict with another git tool and mark it as resolved \
     (`git add`), or leave it out of the commit.",
    if files.len() == 1 { format!("{} is", files[0]) } else { format!("{} are", files.join(", ")) }
  ))
}

/// Removals first: an index that ignores letter case would otherwise drop a file just added.
fn apply_changes(index: &mut Index, changes: &[(String, bool)]) -> Result<(), String> {
  for (path, _) in changes.iter().filter(|(_, add)| !add) {
    index.remove_path(Path::new(path)).map_err(describe)?;
  }
  for (path, _) in changes.iter().filter(|(_, add)| *add) {
    index.add_path(Path::new(path)).map_err(describe)?;
  }
  Ok(())
}

/// The commit exists, but the index still shows the state before it. With chosen files only those are
/// reset: a plain `git reset` would also unstage what was not part of the commit.
fn index_behind(commit: &str, error: &str, chosen: Option<&[(String, bool)]>) -> String {
  let plain = |path: &str| path.chars().all(|c| c.is_alphanumeric() || matches!(c, '/' | '.' | '_' | '-'));
  let repair = match chosen {
    None => "Run `git reset`".to_string(),
    Some(paths) if paths.len() <= 5 => {
      let paths: Vec<String> = paths.iter().map(|(path, _)| if plain(path) { path.clone() } else { format!("\"{path}\"") }).collect();
      format!("Run `git reset -- {}`", paths.join(" "))
    }
    Some(_) => format!(
      "List the committed files with `git show --name-only --no-renames {commit}` and run `git reset -- <paths>` with them"
    ),
  };
  format!(
    "The commit {commit} was made, but the git index could not be updated: {error}. {repair} in the project folder to \
     repair the index; it keeps your files."
  )
}

/// Commits the given files (relative to the repository, deletions included) or, without a list,
/// every change. With a list the commit is HEAD plus these files; whatever else is staged stays
/// staged. Returns an error when there is nothing to commit; a failed commit changes nothing.
pub fn commit(path: &Path, message: &str, files: Option<&[String]>, identity: Option<&Identity>) -> Result<CommitResult, String> {
  let message = message.trim();
  if message.is_empty() {
    return Err("The commit message must not be empty".into());
  }
  let repo = open(path)?;
  if repo.state() != RepositoryState::Clean {
    return Err(format!("The repository is in the middle of a {}; finish it with another git tool first", state_name(repo.state())));
  }
  if files.is_some_and(<[String]>::is_empty) {
    return Err("No files were chosen for the commit".into());
  }
  let mut index = repo.index().map_err(describe)?;
  // The index is written after the commit, so make sure that it can be.
  if let Some(lock) = index.path().map(|file| file.with_extension("lock"))
    && lock.exists()
  {
    return Err(format!("Another git program is using the repository. If none is running, delete {}.", lock.display()));
  }
  let parent = repo.head().ok().and_then(|head| head.peel_to_commit().ok());
  // The index of the repository is changed in memory only, until the commit exists.
  let changes = match files {
    None => {
      refuse_conflicts(&index, None)?;
      // Above zero skips the file.
      let mut skip_temporary = |file: &Path, _: &[u8]| i32::from(is_leftover(file));
      index.add_all(["*"], IndexAddOption::DEFAULT, Some(&mut skip_temporary)).map_err(describe)?;
      index.update_all(["*"], None).map_err(describe)?;
      None
    }
    Some(files) => {
      let head = parent.as_ref().map(git2::Commit::tree).transpose().map_err(describe)?;
      let changes = chosen_changes(&repo, head.as_ref(), path, files)?;
      refuse_conflicts(&index, Some(&changes))?;
      match &head {
        Some(tree) => index.read_tree(tree).map_err(describe)?,
        None => index.clear().map_err(describe)?,
      }
      apply_changes(&mut index, &changes)?;
      Some(changes)
    }
  };
  let tree_id = index.write_tree().map_err(describe)?;
  let tree = repo.find_tree(tree_id).map_err(describe)?;
  if let Some(parent) = &parent
    && parent.tree_id() == tree_id
  {
    return Err("There is nothing to commit: the chosen files have no changes".into());
  }
  if parent.is_none() && tree.is_empty() {
    return Err("There is nothing to commit".into());
  }
  let old = parent.as_ref().map(git2::Commit::tree).transpose().map_err(describe)?;
  let diff = repo.diff_tree_to_tree(old.as_ref(), Some(&tree), None).map_err(describe)?;
  refuse_lfs_content(&repo, &diff)?;
  let changed = diff.deltas().len();
  let signature = signature(&repo, identity)?;
  let parents: Vec<&git2::Commit> = parent.iter().collect();
  let id = repo.commit(Some("HEAD"), &signature, &signature, message, &tree, &parents).map_err(describe)?;
  let mut update_index = || -> Result<(), String> {
    if let Some(changes) = &changes {
      index.read(true).map_err(describe)?;
      apply_changes(&mut index, changes)?;
    }
    index.write().map_err(describe)
  };
  update_index().map_err(|e| index_behind(&id.to_string(), &e, changes.as_deref()))?;
  let (branch, _) = current_branch(&repo);
  Ok(CommitResult { commit: id.to_string(), branch, files: changed })
}

/// Credentials for remote operations: the token for github.com over HTTPS, nothing otherwise.
/// libgit2 asks again after a rejected attempt; the second ask fails so it does not loop.
fn callbacks(token: Option<&str>) -> RemoteCallbacks<'_> {
  let mut callbacks = RemoteCallbacks::new();
  let mut asked = false;
  callbacks.credentials(move |url, _username, _allowed| {
    let github = url.starts_with("https://github.com/") || url.starts_with("https://www.github.com/");
    if asked || !github {
      return Err(git2::Error::new(ErrorCode::Auth, ErrorClass::Http, "authentication required"));
    }
    asked = true;
    match token {
      Some(token) => Cred::userpass_plaintext("x-access-token", token),
      None => Err(git2::Error::new(ErrorCode::Auth, ErrorClass::Http, "not signed in to GitHub")),
    }
  });
  callbacks
}

fn fetch_options(token: Option<&str>) -> FetchOptions<'_> {
  let mut options = FetchOptions::new();
  options.remote_callbacks(callbacks(token));
  options
}

/// Clones `url` into `destination` (which must not exist or be empty). True if the repository keeps
/// files in Git LFS: they are only pointers in the clone.
pub fn clone(url: &str, destination: &Path, token: Option<&str>) -> Result<bool, String> {
  if destination.exists() && std::fs::read_dir(destination).map(|mut d| d.next().is_some()).unwrap_or(true) {
    return Err(format!("\"{}\" already exists and is not empty", destination.display()));
  }
  let repo = RepoBuilder::new()
    .fetch_options(fetch_options(token))
    .clone(url, destination)
    .map_err(|e| remote_error(e, "clone"))?;
  let index = repo.index().map_err(describe)?;
  Ok(index.iter().any(|entry| std::str::from_utf8(&entry.path).is_ok_and(|path| in_lfs(&repo, Path::new(path)))))
}

/// Fetches every branch of `origin` (so other branches can be switched to), without changing files.
pub fn fetch_all(path: &Path, token: Option<&str>) -> Result<(), String> {
  let repo = open(path)?;
  let mut remote = repo.find_remote("origin").map_err(|_| "The project has no remote called \"origin\"".to_string())?;
  remote
    .fetch(&["+refs/heads/*:refs/remotes/origin/*"], Some(&mut fetch_options(token)), None)
    .map_err(|e| remote_error(e, "fetch"))
}

/// The branch a pull works on: the repository must be clean and on a branch.
fn pull_branch(repo: &Repository) -> Result<String, String> {
  if repo.state() != RepositoryState::Clean {
    return Err(format!("The repository is in the middle of a {}; finish it with another git tool first", state_name(repo.state())));
  }
  match current_branch(repo) {
    (Some(branch), false) => Ok(branch),
    _ => Err("No branch is checked out; switch to a branch first".into()),
  }
}

/// First half of a pull: downloads the current branch of `origin` into `refs/remotes/origin/<branch>`.
/// Returns the branch it fetched; `apply_fetched` must be given it. Does not touch files, the branch or the
/// index, so it can run while the project is still being edited.
pub fn fetch_branch(path: &Path, token: Option<&str>) -> Result<String, String> {
  let repo = open(path)?;
  let branch = pull_branch(&repo)?;
  let mut remote = repo.find_remote("origin").map_err(|_| "The project has no remote called \"origin\"".to_string())?;
  let refspec = format!("+refs/heads/{branch}:refs/remotes/origin/{branch}");
  remote.fetch(&[refspec.as_str()], Some(&mut fetch_options(token)), None).map_err(|e| remote_error(e, "pull"))?;
  Ok(branch)
}

/// Second half of a pull: brings the branch up to date with what `fetch_branch` downloaded, without
/// any network access. Checkout is safe: a file changed meanwhile that the update would overwrite stops it.
pub fn apply_fetched(path: &Path, fetched: &str, identity: Option<&Identity>) -> Result<PullResult, String> {
  let repo = open(path)?;
  let branch = pull_branch(&repo)?;
  if branch != fetched {
    return Err("The branch changed during the pull. Pull again.".into());
  }

  let Ok(theirs_id) = repo.refname_to_id(&format!("refs/remotes/origin/{branch}")) else {
    return Ok(PullResult { result: "up-to-date", branch, commit: None });
  };
  let theirs = repo.find_commit(theirs_id).map_err(describe)?;
  let local_ref = format!("refs/heads/{branch}");
  let ours = repo.head().ok().and_then(|head| head.peel_to_commit().ok());

  let Some(ours) = ours else {
    // A repository without commits takes over the remote branch.
    checkout_commit(&repo, &theirs, "pull")?;
    repo.reference(&local_ref, theirs_id, true, "pull: initial").map_err(describe)?;
    repo.set_head(&local_ref).map_err(describe)?;
    return Ok(PullResult { result: "fast-forward", branch, commit: Some(theirs_id.to_string()) });
  };
  if ours.id() == theirs_id || repo.graph_descendant_of(ours.id(), theirs_id).map_err(describe)? {
    return Ok(PullResult { result: "up-to-date", branch, commit: Some(ours.id().to_string()) });
  }
  if repo.graph_descendant_of(theirs_id, ours.id()).map_err(describe)? {
    checkout_commit(&repo, &theirs, "pull")?;
    repo.reference(&local_ref, theirs_id, true, "pull: fast-forward").map_err(describe)?;
    return Ok(PullResult { result: "fast-forward", branch, commit: Some(theirs_id.to_string()) });
  }

  // Both sides have new commits: merge in memory first, so a conflict changes nothing on disk.
  let mut merged = repo.merge_commits(&ours, &theirs, None).map_err(describe)?;
  if merged.has_conflicts() {
    let mut files: Vec<String> = merged
      .conflicts()
      .map_err(describe)?
      .flatten()
      .filter_map(|c| c.our.or(c.their).or(c.ancestor).map(|e| String::from_utf8_lossy(&e.path).into_owned()))
      .collect();
    files.sort();
    files.dedup();
    return Err(format!(
      "Pull stopped because you and someone else both changed {}. Nothing was changed. Keep your version by \
       renaming your file, committing, pulling and then putting your changes back, or discard your commit.",
      files.join(", ")
    ));
  }
  let tree_id = merged.write_tree_to(&repo).map_err(describe)?;
  let tree = repo.find_tree(tree_id).map_err(describe)?;
  let signature = signature(&repo, identity)?;
  let message = format!("Merge remote-tracking branch 'origin/{branch}'");
  let id = repo.commit(None, &signature, &signature, &message, &tree, &[&ours, &theirs]).map_err(describe)?;
  let commit = repo.find_commit(id).map_err(describe)?;
  checkout_commit(&repo, &commit, "pull")?;
  repo.reference(&local_ref, id, true, "pull: merge").map_err(describe)?;
  Ok(PullResult { result: "merged", branch, commit: Some(id.to_string()) })
}

fn checkout_commit(repo: &Repository, commit: &git2::Commit, action: &str) -> Result<(), String> {
  repo
    .checkout_tree(commit.as_object(), Some(CheckoutBuilder::new().safe()))
    .map_err(|e| checkout_error(e, action))
}

/// Pushes the current branch to `origin` (creating it there if needed).
pub fn push(path: &Path, token: Option<&str>) -> Result<String, String> {
  let repo = open(path)?;
  let (branch, detached) = current_branch(&repo);
  let branch = match (branch, detached) {
    (Some(branch), false) => branch,
    _ => return Err("No branch is checked out; switch to a branch first".into()),
  };
  if repo.head().is_err() {
    return Err("There are no commits to push yet".into());
  }
  let mut remote = repo.find_remote("origin").map_err(|_| "The project has no remote called \"origin\"".to_string())?;
  let mut rejected: Option<String> = None;
  {
    let mut callbacks = callbacks(token);
    callbacks.push_update_reference(|_reference, status| {
      if let Some(status) = status {
        rejected = Some(status.to_string());
      }
      Ok(())
    });
    let mut options = PushOptions::new();
    options.remote_callbacks(callbacks);
    let refspec = format!("refs/heads/{branch}:refs/heads/{branch}");
    remote.push(&[refspec.as_str()], Some(&mut options)).map_err(|e| remote_error(e, "push"))?;
  }
  if let Some(reason) = rejected {
    return Err(if reason.contains("fast-forward") || reason.contains("fetch first") {
      "The remote has changes that you do not have yet. Pull first, then push again.".into()
    } else {
      format!("The remote rejected the push: {reason}")
    });
  }
  // Remember what the remote has now, for ahead / behind.
  if let Ok(id) = repo.refname_to_id(&format!("refs/heads/{branch}")) {
    let _ = repo.reference(&format!("refs/remotes/origin/{branch}"), id, true, "push");
  }
  Ok(branch)
}

// ---- errors --------------------------------------------------------------------------------------

fn describe(error: git2::Error) -> String {
  error.message().to_string()
}

fn checkout_error(error: git2::Error, action: &str) -> String {
  if error.code() == ErrorCode::Conflict || error.class() == ErrorClass::Checkout {
    format!(
      "Cannot {action}: you have uncommitted changes to files that would be overwritten ({}). Commit or discard them first.",
      error.message()
    )
  } else {
    describe(error)
  }
}

/// A remote failure in words the user can act on.
fn remote_error(error: git2::Error, action: &str) -> String {
  let message = error.message().to_lowercase();
  if error.code() == ErrorCode::Auth || message.contains("authentication") || message.contains("401") || message.contains("403") {
    format!(
      "GitHub refused access while trying to {action}. Sign in to GitHub in Tessel (Projects panel) with an account \
       that has access to this repository, or sign out and in again if the login expired."
    )
  } else if error.code() == ErrorCode::NotFastForward || message.contains("non-fastforward") || message.contains("not present locally") {
    "The remote has changes that you do not have yet. Pull first, then push again.".into()
  } else if message.contains("not found") || message.contains("404") {
    format!("Could not {action}: the repository was not found (or your account has no access to it).")
  } else if error.class() == ErrorClass::Net || error.class() == ErrorClass::Http || error.class() == ErrorClass::Ssl {
    format!("Could not {action}: no connection to the remote ({}).", error.message())
  } else {
    format!("Could not {action}: {}", error.message())
  }
}

#[cfg(test)]
#[path = "git_tests.rs"]
mod tests;
