use super::*;
use crate::testing::TempDir;

const ME: (&str, &str) = ("Tester", "tester@example.com");

fn identity() -> Identity {
  (ME.0.to_string(), ME.1.to_string())
}

/// A bare "remote" and two clones of it, as two team members would have them.
struct Team {
  _dir: TempDir,
  remote: String,
  alice: std::path::PathBuf,
  bob: std::path::PathBuf,
}

fn team(name: &str) -> Team {
  let dir = TempDir::new(name);
  let remote = dir.0.join("remote.git");
  Repository::init_bare(&remote).unwrap();
  let remote = remote.to_string_lossy().into_owned();
  let alice = dir.0.join("alice");
  clone(&remote, &alice, None).unwrap();
  std::fs::write(alice.join("chair.tessel"), "{\"v\":1}").unwrap();
  commit(&alice, "Add chair", None, Some(&identity())).unwrap();
  push(&alice, None).unwrap();
  let bob = dir.0.join("bob");
  clone(&remote, &bob, None).unwrap();
  Team { _dir: dir, remote, alice, bob }
}

/// Both halves of a pull in one go: fetches `origin` and brings the branch up to date.
fn pull(path: &std::path::Path, token: Option<&str>, identity: Option<&Identity>) -> Result<PullResult, String> {
  let branch = fetch_branch(path, token)?;
  apply_fetched(path, &branch, identity)
}

fn write(path: &std::path::Path, name: &str, text: &str) {
  let file = path.join(name);
  std::fs::create_dir_all(file.parent().unwrap()).unwrap();
  std::fs::write(file, text).unwrap();
}

#[test]
fn status_reports_branch_and_changed_files() {
  let team = team("git-status");
  let status = status(&team.alice).unwrap();
  assert!(status.is_repo);
  assert!(status.branch.is_some());
  assert_eq!(status.state, "clean");
  assert_eq!((status.ahead, status.behind), (0, 0));
  assert!(status.files.is_empty());
  assert_eq!(origin_url(&team.alice).as_deref(), Some(team.remote.as_str()));

  write(&team.alice, "chair.tessel", "{\"v\":2}");
  write(&team.alice, "assets/survival/textures/oak.png", "png");
  let status = super::status(&team.alice).unwrap();
  let files: Vec<(&str, &str)> = status.files.iter().map(|f| (f.path.as_str(), f.status)).collect();
  assert_eq!(files, [("assets/survival/textures/oak.png", "new"), ("chair.tessel", "modified")]);

  let map = status_map(&team.alice);
  assert_eq!(map.get("chair.tessel").map(String::as_str), Some("modified"));
  assert_eq!(map.get("assets").map(String::as_str), Some("new"));
  assert_eq!(map.get("assets/survival/textures").map(String::as_str), Some("new"));

  let plain = TempDir::new("git-status-plain");
  assert!(!super::status(&plain.0).unwrap().is_repo);
  assert!(status_map(&plain.0).is_empty());
}

#[test]
fn reading_the_status_does_not_write_the_index() {
  let team = team("git-status-readonly");
  // Same content, newer time: the index entry is stale, which git2 0.22 would refresh and write back.
  let file = team.alice.join("chair.tessel");
  std::fs::write(&file, "{\"v\":1}").unwrap();
  let later = std::time::SystemTime::now() + std::time::Duration::from_secs(120);
  std::fs::File::options().write(true).open(&file).unwrap().set_modified(later).unwrap();
  let index = team.alice.join(".git").join("index");
  let before = std::fs::read(&index).unwrap();
  assert!(status(&team.alice).unwrap().files.is_empty());
  assert!(status_map(&team.alice).is_empty());
  assert_eq!(std::fs::read(&index).unwrap(), before);
}

#[test]
fn leftovers_of_saving_are_neither_listed_nor_committed() {
  let team = team("git-leftovers");
  write(&team.alice, ".0123456789abcdef.tessel-tmp", "half");
  write(&team.alice, "assets/.fedcba9876543210.tessel-tmp", "half");
  assert!(status(&team.alice).unwrap().files.is_empty());
  assert!(status_map(&team.alice).is_empty());
  assert!(commit(&team.alice, "Nothing", None, Some(&identity())).is_err());
  write(&team.alice, "a.tessel", "a");
  assert_eq!(commit(&team.alice, "Everything", None, Some(&identity())).unwrap().files, 1);
}

#[test]
fn commit_takes_chosen_files_or_everything() {
  let team = team("git-commit");
  write(&team.alice, "a.tessel", "a");
  write(&team.alice, "b.tessel", "b");
  assert!(commit(&team.alice, "  ", None, None).is_err());
  let result = commit(&team.alice, "Add a", Some(&["a.tessel".to_string()]), Some(&identity())).unwrap();
  assert_eq!(result.files, 1);
  let left: Vec<String> = status(&team.alice).unwrap().files.into_iter().map(|f| f.path).collect();
  assert_eq!(left, ["b.tessel"]);
  assert!(commit(&team.alice, "x", Some(&["../escape.tessel".to_string()]), None).is_err());

  std::fs::remove_file(team.alice.join("chair.tessel")).unwrap();
  let result = commit(&team.alice, "Everything", None, Some(&identity())).unwrap();
  assert_eq!(result.files, 2, "b.tessel added, chair.tessel deleted");
  assert!(status(&team.alice).unwrap().files.is_empty());
  assert!(commit(&team.alice, "Nothing", None, None).unwrap_err().contains("nothing to commit"));
  assert_eq!(status(&team.alice).unwrap().ahead, 2);
}

#[test]
fn pull_fast_forwards_and_merges() {
  let team = team("git-pull");
  write(&team.alice, "table.tessel", "t");
  commit(&team.alice, "Add table", None, Some(&identity())).unwrap();
  push(&team.alice, None).unwrap();

  let pulled = pull(&team.bob, None, Some(&identity())).unwrap();
  assert_eq!(pulled.result, "fast-forward");
  assert!(team.bob.join("table.tessel").is_file());
  assert_eq!(pull(&team.bob, None, None).unwrap().result, "up-to-date");

  // Different files on both sides: merged without asking.
  write(&team.alice, "lamp.tessel", "l");
  commit(&team.alice, "Add lamp", None, Some(&identity())).unwrap();
  push(&team.alice, None).unwrap();
  write(&team.bob, "bed.tessel", "b");
  commit(&team.bob, "Add bed", None, Some(&identity())).unwrap();
  let rejected = push(&team.bob, None).unwrap_err();
  assert!(rejected.contains("Pull first"), "{rejected}");
  assert_eq!(pull(&team.bob, None, Some(&identity())).unwrap().result, "merged");
  assert!(team.bob.join("lamp.tessel").is_file() && team.bob.join("bed.tessel").is_file());
  push(&team.bob, None).unwrap();
  assert_eq!(pull(&team.alice, None, None).unwrap().result, "fast-forward");
}

#[test]
fn fetch_only_downloads_and_apply_needs_no_network() {
  let team = team("git-fetch-apply");
  write(&team.alice, "table.tessel", "t");
  commit(&team.alice, "Add table", None, Some(&identity())).unwrap();
  push(&team.alice, None).unwrap();

  // Fetching changes neither files nor the branch.
  let head_before = Repository::open(&team.bob).unwrap().head().unwrap().target();
  let branch = fetch_branch(&team.bob, None).unwrap();
  assert!(!team.bob.join("table.tessel").exists());
  assert_eq!(Repository::open(&team.bob).unwrap().head().unwrap().target(), head_before);
  assert_eq!(status(&team.bob).unwrap().behind, 1);

  // Applying uses the downloaded refs: it works with the remote gone.
  std::fs::remove_dir_all(&team.remote).unwrap();
  assert_eq!(apply_fetched(&team.bob, &branch, Some(&identity())).unwrap().result, "fast-forward");
  assert!(team.bob.join("table.tessel").is_file());
  assert_eq!(apply_fetched(&team.bob, &branch, None).unwrap().result, "up-to-date");
}

#[test]
fn a_file_changed_after_the_fetch_is_not_overwritten_by_apply() {
  let team = team("git-fetch-changed");
  write(&team.alice, "chair.tessel", "{\"v\":\"alice\"}");
  commit(&team.alice, "Alice's chair", None, Some(&identity())).unwrap();
  push(&team.alice, None).unwrap();

  let branch = fetch_branch(&team.bob, None).unwrap();
  write(&team.bob, "chair.tessel", "{\"v\":\"saved meanwhile\"}");
  let error = apply_fetched(&team.bob, &branch, Some(&identity())).unwrap_err();
  assert!(error.contains("uncommitted changes"), "{error}");
  assert_eq!(std::fs::read_to_string(team.bob.join("chair.tessel")).unwrap(), "{\"v\":\"saved meanwhile\"}");
}

#[test]
fn apply_refuses_when_the_branch_changed_after_the_fetch() {
  let team = team("git-fetch-branch");
  let branch = fetch_branch(&team.bob, None).unwrap();
  let repo = Repository::open(&team.bob).unwrap();
  let head = repo.head().unwrap().peel_to_commit().unwrap();
  repo.branch("other", &head, false).unwrap();
  switch_branch(&team.bob, "other").unwrap();
  let error = apply_fetched(&team.bob, &branch, None).unwrap_err();
  assert_eq!(error, "The branch changed during the pull. Pull again.");
}

#[test]
fn fetch_errors_surface_like_pull_errors() {
  let team = team("git-fetch-error");
  Repository::open(&team.bob).unwrap().remote_delete("origin").unwrap();
  let error = fetch_branch(&team.bob, None).unwrap_err();
  assert!(error.contains("no remote called"), "{error}");
}

#[test]
fn conflicts_and_uncommitted_changes_leave_everything_as_it_was() {
  let team = team("git-conflict");
  write(&team.alice, "chair.tessel", "{\"v\":\"alice\"}");
  commit(&team.alice, "Alice's chair", None, Some(&identity())).unwrap();
  push(&team.alice, None).unwrap();

  // Bob changed the same file without committing: the pull must not overwrite it.
  write(&team.bob, "chair.tessel", "{\"v\":\"bob\"}");
  let error = pull(&team.bob, None, Some(&identity())).unwrap_err();
  assert!(error.contains("uncommitted changes"), "{error}");
  assert_eq!(std::fs::read_to_string(team.bob.join("chair.tessel")).unwrap(), "{\"v\":\"bob\"}");

  // Bob commits: now both changed the file.
  commit(&team.bob, "Bob's chair", None, Some(&identity())).unwrap();
  let head_before = Repository::open(&team.bob).unwrap().head().unwrap().target();
  let error = pull(&team.bob, None, Some(&identity())).unwrap_err();
  assert!(error.contains("chair.tessel") && error.contains("Nothing was changed"), "{error}");
  let repo = Repository::open(&team.bob).unwrap();
  assert_eq!(repo.head().unwrap().target(), head_before);
  assert_eq!(repo.state(), RepositoryState::Clean);
  assert_eq!(std::fs::read_to_string(team.bob.join("chair.tessel")).unwrap(), "{\"v\":\"bob\"}");
  let status = status(&team.bob).unwrap();
  assert_eq!((status.ahead, status.behind), (1, 1));
}

#[test]
fn branches_are_listed_and_switched() {
  let team = team("git-branches");
  let repo = Repository::open(&team.alice).unwrap();
  let head = repo.head().unwrap().peel_to_commit().unwrap();
  repo.branch("textures", &head, false).unwrap();
  switch_branch(&team.alice, "textures").unwrap();
  write(&team.alice, "oak.png", "png");
  commit(&team.alice, "Oak", None, Some(&identity())).unwrap();
  push(&team.alice, None).unwrap();

  pull(&team.bob, None, None).unwrap();
  // Bob does not have the branch locally yet, only after a fetch; pull fetches the current branch only.
  let bob_repo = Repository::open(&team.bob).unwrap();
  let mut remote = bob_repo.find_remote("origin").unwrap();
  remote.fetch(&["+refs/heads/*:refs/remotes/origin/*"], None, None).unwrap();
  let listed = branches(&team.bob).unwrap();
  assert!(listed.remote.contains(&"textures".to_string()), "{listed:?}");
  switch_branch(&team.bob, "textures").unwrap();
  assert!(team.bob.join("oak.png").is_file());
  assert_eq!(status(&team.bob).unwrap().branch.as_deref(), Some("textures"));
  assert!(branches(&team.bob).unwrap().local.contains(&"textures".to_string()));
  assert!(switch_branch(&team.bob, "missing").unwrap_err().contains("no branch"));

  // Switching away with an uncommitted change to a file the other branch has differently is refused.
  write(&team.bob, "oak.png", "changed");
  let main = listed.current.unwrap();
  let error = switch_branch(&team.bob, &main).unwrap_err();
  assert!(error.contains("uncommitted"), "{error}");
}

#[test]
fn clone_refuses_a_folder_that_is_in_use() {
  let team = team("git-clone");
  assert!(clone(&team.remote, &team.alice, None).unwrap_err().contains("not empty"));
}

#[test]
fn remote_errors_are_explained() {
  let auth = git2::Error::new(ErrorCode::Auth, ErrorClass::Http, "authentication required");
  assert!(remote_error(auth, "push").contains("Sign in to GitHub"));
  let behind = git2::Error::new(ErrorCode::NotFastForward, ErrorClass::Reference, "cannot push non-fastforwardable reference");
  assert!(remote_error(behind, "push").contains("Pull first"));
  let offline = git2::Error::new(ErrorCode::GenericError, ErrorClass::Net, "failed to resolve address");
  assert!(remote_error(offline, "pull").contains("no connection"));
}

/// The paths of the last commit's tree, sorted.
fn committed(path: &std::path::Path) -> Vec<String> {
  let repo = Repository::open(path).unwrap();
  let tree = repo.head().unwrap().peel_to_tree().unwrap();
  let mut paths = Vec::new();
  tree
    .walk(git2::TreeWalkMode::PreOrder, |dir, entry| {
      if entry.kind() == Some(git2::ObjectType::Blob) {
        paths.push(format!("{dir}{}", entry.name().unwrap()));
      }
      git2::TreeWalkResult::Ok
    })
    .unwrap();
  paths.sort();
  paths
}

/// `git add` / `git rm --cached` from another tool.
fn stage(path: &std::path::Path, file: &str) {
  let repo = Repository::open(path).unwrap();
  let mut index = repo.index().unwrap();
  if path.join(file).exists() {
    index.add_path(std::path::Path::new(file)).unwrap();
  } else {
    index.remove_path(std::path::Path::new(file)).unwrap();
  }
  index.write().unwrap();
}

fn changes(path: &std::path::Path) -> Vec<(String, &'static str, bool)> {
  status(path).unwrap().files.into_iter().map(|f| (f.path, f.status, f.staged)).collect()
}

fn chosen(files: &[&str]) -> Vec<String> {
  files.iter().map(|f| f.to_string()).collect()
}

#[test]
fn a_commit_of_chosen_files_leaves_other_staged_files_staged() {
  let team = team("git-staged-outside");
  write(&team.alice, "secret.json", "{}");
  stage(&team.alice, "secret.json");
  write(&team.alice, "chair.tessel", "{\"v\":2}");
  let result = commit(&team.alice, "Chair", Some(&chosen(&["chair.tessel"])), Some(&identity())).unwrap();
  assert_eq!(result.files, 1);
  assert_eq!(committed(&team.alice), ["chair.tessel"]);
  assert_eq!(changes(&team.alice), [("secret.json".to_string(), "new", true)]);
}

#[test]
fn a_chosen_rename_is_committed_with_both_sides() {
  let team = team("git-staged-rename");
  std::fs::rename(team.alice.join("chair.tessel"), team.alice.join("stool.tessel")).unwrap();
  stage(&team.alice, "chair.tessel");
  stage(&team.alice, "stool.tessel");
  // libgit2 reports a staged rename once, under its old path.
  assert_eq!(changes(&team.alice), [("chair.tessel".to_string(), "renamed", true)]);
  commit(&team.alice, "Rename", Some(&chosen(&["chair.tessel"])), Some(&identity())).unwrap();
  assert_eq!(committed(&team.alice), ["stool.tessel"]);
  assert!(changes(&team.alice).is_empty());
}

#[test]
fn chosen_files_are_committed_as_they_are_on_disk() {
  let team = team("git-partly-staged");
  write(&team.alice, "chair.tessel", "staged");
  stage(&team.alice, "chair.tessel");
  write(&team.alice, "chair.tessel", "on disk");
  commit(&team.alice, "Chair", Some(&chosen(&["chair.tessel"])), Some(&identity())).unwrap();
  let repo = Repository::open(&team.alice).unwrap();
  let tree = repo.head().unwrap().peel_to_tree().unwrap();
  let blob = repo.find_blob(tree.get_path(std::path::Path::new("chair.tessel")).unwrap().id()).unwrap();
  assert_eq!(blob.content(), b"on disk");
  assert!(changes(&team.alice).is_empty());

  write(&team.alice, "secret.json", "{}");
  stage(&team.alice, "secret.json");
  std::fs::remove_file(team.alice.join("chair.tessel")).unwrap();
  commit(&team.alice, "Delete", Some(&chosen(&["chair.tessel"])), Some(&identity())).unwrap();
  assert!(committed(&team.alice).is_empty());
  assert_eq!(changes(&team.alice), [("secret.json".to_string(), "new", true)]);
}

#[test]
fn the_first_commit_takes_chosen_files_only() {
  let dir = TempDir::new("git-first-commit");
  Repository::init(&dir.0).unwrap();
  write(&dir.0, "secret.json", "{}");
  stage(&dir.0, "secret.json");
  write(&dir.0, "chair.tessel", "{}");
  commit(&dir.0, "First", Some(&chosen(&["chair.tessel"])), Some(&identity())).unwrap();
  assert_eq!(committed(&dir.0), ["chair.tessel"]);
  assert_eq!(changes(&dir.0), [("secret.json".to_string(), "new", true)]);
}

#[test]
fn a_failed_commit_leaves_the_index_as_it_was() {
  let team = team("git-commit-fails");
  write(&team.alice, "secret.json", "{}");
  stage(&team.alice, "secret.json");
  write(&team.alice, "chair.tessel", "{\"v\":2}");
  write(&team.alice, "lamp.tessel", "l");
  let repo = Repository::open(&team.alice).unwrap();
  let branch = repo.head().unwrap().name().unwrap().to_string();
  // Another program holds the branch: the commit cannot move it.
  let lock = repo.path().join(format!("{branch}.lock"));
  std::fs::write(&lock, "").unwrap();
  let index = std::fs::read(repo.path().join("index")).unwrap();
  for files in [Some(chosen(&["chair.tessel", "lamp.tessel"])), None] {
    assert!(commit(&team.alice, "Fails", files.as_deref(), Some(&identity())).is_err());
    assert_eq!(std::fs::read(repo.path().join("index")).unwrap(), index);
  }
  // With the index locked nothing may be committed: the index could not follow.
  std::fs::remove_file(&lock).unwrap();
  std::fs::write(repo.path().join("index.lock"), "").unwrap();
  let head = repo.head().unwrap().target();
  assert!(commit(&team.alice, "Locked", Some(&chosen(&["chair.tessel"])), Some(&identity())).is_err());
  assert_eq!(repo.head().unwrap().target(), head);
}

const POINTER: &str = "version https://git-lfs.github.com/spec/v1\noid sha256:4d7a214614ab2935c943f9e0ff69d22eadbb8f32b1258daaa5e2ca24d17e2393\nsize 12345\n";

/// A repository that stores the images under `textures/` with LFS, one of them as its pointer.
fn lfs_repository(name: &str) -> TempDir {
  let dir = TempDir::new(name);
  Repository::init(&dir.0).unwrap();
  write(&dir.0, "textures/.gitattributes", "*.png filter=lfs diff=lfs merge=lfs -text\n");
  write(&dir.0, "textures/oak.png", POINTER);
  write(&dir.0, "chair.tessel", "{}");
  commit(&dir.0, "Start", None, Some(&identity())).unwrap();
  dir
}

#[test]
fn files_that_belong_into_lfs_are_not_committed() {
  let dir = lfs_repository("git-lfs-commit");
  let repo = Repository::open(&dir.0).unwrap();
  let head = repo.head().unwrap().target();
  write(&dir.0, "textures/oak.png", "real image");
  write(&dir.0, "textures/birch.png", "another image");
  write(&dir.0, "chair.tessel", "{\"v\":2}");
  let index = std::fs::read(repo.path().join("index")).unwrap();
  for files in [None, Some(chosen(&["chair.tessel", "textures/oak.png", "textures/birch.png"]))] {
    let error = commit(&dir.0, "Images", files.as_deref(), Some(&identity())).unwrap_err();
    assert!(error.contains("textures/oak.png") && error.contains("textures/birch.png") && error.contains("git-lfs"), "{error}");
    assert!(!error.contains("chair.tessel"), "{error}");
    assert_eq!(repo.head().unwrap().target(), head);
    assert_eq!(std::fs::read(repo.path().join("index")).unwrap(), index);
  }
  // Other files can still be committed, and LFS files can be deleted.
  commit(&dir.0, "Chair", Some(&chosen(&["chair.tessel"])), Some(&identity())).unwrap();
  std::fs::remove_file(dir.0.join("textures/oak.png")).unwrap();
  std::fs::remove_file(dir.0.join("textures/birch.png")).unwrap();
  commit(&dir.0, "Delete", None, Some(&identity())).unwrap();
  assert_eq!(committed(&dir.0), ["chair.tessel", "textures/.gitattributes"]);
}

/// What `git add` with git-lfs leaves behind: the pointer in the index, the image itself on disk.
fn stage_pointer(path: &std::path::Path, file: &str, content: &str) {
  write(path, file, content);
  let repo = Repository::open(path).unwrap();
  let mut index = repo.index().unwrap();
  let mut entry = index.get_path(std::path::Path::new("textures/oak.png"), 0).unwrap();
  entry.path = file.as_bytes().to_vec();
  index.add_frombuffer(&entry, POINTER.as_bytes()).unwrap();
  index.write().unwrap();
}

#[test]
fn a_pointer_staged_by_git_lfs_that_cannot_be_checked_is_refused() {
  let dir = lfs_repository("git-lfs-staged");
  let repo = Repository::open(&dir.0).unwrap();
  let head = repo.head().unwrap().target();
  stage_pointer(&dir.0, "textures/birch.png", "the real image");
  let index = std::fs::read(repo.path().join("index")).unwrap();
  for files in [Some(chosen(&["textures/birch.png"])), None] {
    let error = commit(&dir.0, "Birch", files.as_deref(), Some(&identity())).unwrap_err();
    assert!(error.contains("textures/birch.png") && error.contains("git-lfs has already staged"), "{error}");
    assert_eq!(repo.head().unwrap().target(), head);
    assert_eq!(std::fs::read(repo.path().join("index")).unwrap(), index);
  }
}

#[test]
fn an_lfs_pointer_file_can_be_committed() {
  let dir = lfs_repository("git-lfs-pointer");
  // A clone without git-lfs has the pointers on disk; a copy of one is committed as it is.
  write(&dir.0, "textures/birch.png", POINTER);
  commit(&dir.0, "Birch", Some(&chosen(&["textures/birch.png"])), Some(&identity())).unwrap();
  assert!(committed(&dir.0).contains(&"textures/birch.png".to_string()));
}

#[test]
fn clone_tells_whether_files_are_lfs_pointers() {
  let dir = lfs_repository("git-lfs-clone");
  let copy = TempDir::new("git-lfs-clone-copy");
  assert!(clone(&dir.0.to_string_lossy(), &copy.0.join("a"), None).unwrap());
  let plain = team("git-lfs-clone-plain");
  assert!(!clone(&plain.remote, &copy.0.join("b"), None).unwrap());
}

/// Leaves the repository without an identity, whatever the git config of this machine says.
pub(crate) fn forget_identity(path: &std::path::Path) {
  let repo = Repository::open(path).unwrap();
  let mut config = repo.config().unwrap();
  config.set_str("user.name", "").unwrap();
  config.set_str("user.email", "").unwrap();
  assert!(repo.signature().is_err());
}

#[test]
fn nothing_is_committed_without_an_identity() {
  let team = team("git-no-identity");
  forget_identity(&team.bob);
  write(&team.alice, "table.tessel", "t");
  commit(&team.alice, "Add table", None, Some(&identity())).unwrap();
  push(&team.alice, None).unwrap();
  // A fast-forward creates no commit.
  assert_eq!(pull(&team.bob, None, None).unwrap().result, "fast-forward");

  write(&team.bob, "bed.tessel", "b");
  let head = Repository::open(&team.bob).unwrap().head().unwrap().target();
  let error = commit(&team.bob, "Add bed", None, None).unwrap_err();
  assert!(error.contains("Sign in to GitHub") && error.contains("user.email"), "{error}");
  assert_eq!(Repository::open(&team.bob).unwrap().head().unwrap().target(), head);
  assert_eq!(changes(&team.bob), [("bed.tessel".to_string(), "new", false)]);

  commit(&team.bob, "Add bed", None, Some(&identity())).unwrap();
  write(&team.alice, "lamp.tessel", "l");
  commit(&team.alice, "Add lamp", None, Some(&identity())).unwrap();
  push(&team.alice, None).unwrap();
  let error = pull(&team.bob, None, None).unwrap_err();
  assert!(error.contains("Sign in to GitHub"), "{error}");
  assert!(!team.bob.join("lamp.tessel").exists());
}

/// A repository with a committed `secret.txt` that was then taken out with `git rm --cached`.
fn untracked_secret(name: &str) -> Team {
  let team = team(name);
  write(&team.alice, "secret.txt", "s");
  commit(&team.alice, "Oops", None, Some(&identity())).unwrap();
  let repo = Repository::open(&team.alice).unwrap();
  let mut index = repo.index().unwrap();
  index.remove_path(std::path::Path::new("secret.txt")).unwrap();
  index.write().unwrap();
  team
}

#[test]
fn a_file_untracked_on_purpose_is_removed_by_the_commit() {
  let team = untracked_secret("git-untracked");
  write(&team.alice, ".gitignore", "secret.txt\n");
  assert!(changes(&team.alice).contains(&("secret.txt".to_string(), "deleted", true)));
  commit(&team.alice, "Untrack", Some(&chosen(&["secret.txt", ".gitignore"])), Some(&identity())).unwrap();
  // As `git commit` does after `git rm --cached`: gone from commit and index, still on disk.
  assert_eq!(committed(&team.alice), [".gitignore", "chair.tessel"]);
  let repo = Repository::open(&team.alice).unwrap();
  assert!(repo.index().unwrap().get_path(std::path::Path::new("secret.txt"), 0).is_none());
  assert!(changes(&team.alice).is_empty());
  assert!(team.alice.join("secret.txt").is_file());
}

#[test]
fn a_file_taken_out_of_the_index_but_not_ignored_is_committed_from_disk() {
  let team = untracked_secret("git-unstaged-removal");
  write(&team.alice, "secret.txt", "changed");
  commit(&team.alice, "Change", Some(&chosen(&["secret.txt"])), Some(&identity())).unwrap();
  assert_eq!(committed(&team.alice), ["chair.tessel", "secret.txt"]);
  assert!(changes(&team.alice).is_empty());
}

#[test]
fn an_index_left_behind_is_explained() {
  let message = index_behind("1a2b3c", "the index is locked", None);
  for part in ["1a2b3c was made", "the index is locked", "Run `git reset` ", "keeps your files"] {
    assert!(message.contains(part), "{message}");
  }
}

#[test]
fn repairing_the_index_after_chosen_files_keeps_other_staged_files() {
  // A plain `git reset` would unstage what was never part of the commit.
  let changes = [("chair.tessel".to_string(), false), ("models/old stool.tessel".to_string(), true)];
  let message = index_behind("1a2b3c", "locked", Some(&changes));
  assert!(message.contains("`git reset -- chair.tessel \"models/old stool.tessel\"`"), "{message}");
  assert!(!message.contains("`git reset`"), "{message}");

  let many: Vec<(String, bool)> = (0..200).map(|n| (format!("models/{n}.tessel"), true)).collect();
  let message = index_behind("1a2b3c", "locked", Some(&many));
  assert!(message.len() < 500, "{message}");
  assert!(message.contains("git show --name-only --no-renames 1a2b3c") && message.contains("`git reset -- <paths>`"), "{message}");
  assert!(!message.contains("`git reset`"), "{message}");
}

#[test]
fn files_in_conflict_are_not_committed() {
  let team = team("git-conflicted");
  write(&team.alice, "secret.txt", "base");
  commit(&team.alice, "Secret", None, Some(&identity())).unwrap();
  // Ignored but tracked, so that it is not mistaken for a file untracked on purpose either.
  write(&team.alice, ".gitignore", "secret.txt\n");
  // What `git stash pop` leaves after a conflict: stages 1 to 3 and no stage 0, in a clean repository.
  let repo = Repository::open(&team.alice).unwrap();
  let mut index = repo.index().unwrap();
  let entry = index.get_path(std::path::Path::new("secret.txt"), 0).unwrap();
  index.remove_path(std::path::Path::new("secret.txt")).unwrap();
  for stage in 1..=3 {
    let mut side = git2::IndexEntry { path: entry.path.clone(), ..entry };
    side.flags = (side.flags & !0x3000) | (stage << 12);
    index.add(&side).unwrap();
  }
  index.write().unwrap();
  write(&team.alice, "secret.txt", "<<<<<<< Updated upstream\nours\n=======\ntheirs\n>>>>>>> Stashed changes\n");
  assert!(changes(&team.alice).contains(&("secret.txt".to_string(), "conflicted", false)));

  let head = repo.head().unwrap().target();
  for files in [Some(chosen(&["secret.txt", ".gitignore"])), None] {
    let error = commit(&team.alice, "Markers", files.as_deref(), Some(&identity())).unwrap_err();
    assert!(error.contains("secret.txt is still in conflict") && error.contains("`git add`"), "{error}");
    assert_eq!(repo.head().unwrap().target(), head);
  }
  // Without the file the commit works and the conflict stays.
  commit(&team.alice, "Ignore", Some(&chosen(&[".gitignore"])), Some(&identity())).unwrap();
  assert!(Repository::open(&team.alice).unwrap().index().unwrap().has_conflicts());

  write(&team.alice, "secret.txt", "resolved");
  stage(&team.alice, "secret.txt");
  commit(&team.alice, "Resolve", Some(&chosen(&["secret.txt"])), Some(&identity())).unwrap();
  assert_eq!(committed(&team.alice), [".gitignore", "chair.tessel", "secret.txt"]);
  assert!(changes(&team.alice).is_empty());
}

#[test]
fn chosen_names_are_taken_exactly_as_git_lists_them() {
  let team = team("git-leading-space");
  write(&team.alice, " lead.txt", "with space");
  write(&team.alice, "lead.txt", "without");
  let listed: Vec<String> = changes(&team.alice).into_iter().map(|(path, ..)| path).collect();
  assert_eq!(listed, [" lead.txt", "lead.txt"]);
  commit(&team.alice, "Space", Some(&chosen(&[" lead.txt"])), Some(&identity())).unwrap();
  assert_eq!(committed(&team.alice), [" lead.txt", "chair.tessel"]);
  assert_eq!(changes(&team.alice), [("lead.txt".to_string(), "new", false)]);
}

#[cfg(unix)]
#[test]
fn names_that_windows_does_not_allow_can_be_committed() {
  let team = team("git-unix-names");
  let names = ["aux.png", "co:lon.txt", "dot.", "what?.txt"];
  names.iter().for_each(|name| write(&team.alice, name, name));
  commit(&team.alice, "Names", Some(&chosen(&names)), Some(&identity())).unwrap();
  assert!(changes(&team.alice).is_empty());
}

#[test]
fn only_listed_changes_can_be_chosen() {
  let team = team("git-not-listed");
  write(&team.alice, "table.tessel", "t");
  let outside = team.alice.parent().unwrap().join("outside.txt");
  std::fs::write(&outside, "o").unwrap();
  let absolute = outside.to_str().unwrap();
  let head = Repository::open(&team.alice).unwrap().head().unwrap().target();
  // The last ones: a file without changes, another spelling of a listed one, and a missing file.
  for path in ["../outside.txt", absolute, ".git/config", "", "chair.tessel", "./table.tessel", "gone.tessel"] {
    let error = commit(&team.alice, "Outside", Some(&chosen(&["table.tessel", path])), Some(&identity())).unwrap_err();
    assert!(error.contains(&format!("\"{path}\" is not among the changes")), "{error}");
  }
  assert_eq!(Repository::open(&team.alice).unwrap().head().unwrap().target(), head);
}

#[test]
fn a_repository_inside_is_listed_as_a_folder_and_can_be_left_out() {
  let team = team("git-nested");
  let nested = Repository::init(team.alice.join("nested")).unwrap();
  write(&team.alice, "nested/a.txt", "a");
  write(&team.alice, "table.tessel", "t");
  drop(nested);
  // The dialog leaves paths with a slash at the end unticked (`filesForCommit`).
  assert_eq!(changes(&team.alice), [("nested/".to_string(), "new", false), ("table.tessel".to_string(), "new", false)]);
  commit(&team.alice, "Table", Some(&chosen(&["table.tessel"])), Some(&identity())).unwrap();
  assert_eq!(changes(&team.alice), [("nested/".to_string(), "new", false)]);
  // Chosen explicitly it is a link to its commit, as with `git add`.
  commit(&team.alice.join("nested"), "Inside", None, Some(&identity())).unwrap();
  commit(&team.alice, "Nested", Some(&chosen(&["nested/"])), Some(&identity())).unwrap();
  let repo = Repository::open(&team.alice).unwrap();
  let tree = repo.head().unwrap().peel_to_tree().unwrap();
  assert_eq!(tree.get_name("nested").unwrap().kind(), Some(git2::ObjectType::Commit));
}

#[test]
fn a_file_replaced_by_a_folder_can_be_chosen() {
  let team = team("git-file-to-folder");
  std::fs::remove_file(team.alice.join("chair.tessel")).unwrap();
  std::fs::create_dir(team.alice.join("chair.tessel")).unwrap();
  write(&team.alice, "chair.tessel/leg.tessel", "leg");
  let listed: Vec<String> = changes(&team.alice).into_iter().map(|(path, ..)| path).collect();
  commit(&team.alice, "Split", Some(&listed), Some(&identity())).unwrap();
  assert_eq!(committed(&team.alice), ["chair.tessel/leg.tessel"]);
  assert!(changes(&team.alice).is_empty());
}
