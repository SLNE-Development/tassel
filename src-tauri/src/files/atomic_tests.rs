use super::*;
use crate::files::write_bytes;

/// A fresh folder that is removed afterwards.
struct Folder(PathBuf);

impl Folder {
  fn new(name: &str) -> Self {
    let dir = std::env::temp_dir().join(format!("tessel-atomic-{name}-{}", std::process::id()));
    let _ = fs::remove_dir_all(&dir);
    fs::create_dir_all(&dir).unwrap();
    Self(dir)
  }

  /// A file in the folder with the content "old content".
  fn old(&self, name: &str) -> PathBuf {
    let path = self.0.join(name);
    fs::write(&path, b"old content").unwrap();
    path
  }

  fn names(&self) -> Vec<String> {
    let mut names: Vec<String> =
      fs::read_dir(&self.0).unwrap().map(|e| e.unwrap().file_name().to_string_lossy().into_owned()).collect();
    names.sort();
    names
  }
}

impl Drop for Folder {
  fn drop(&mut self) {
    let _ = fs::remove_dir_all(&self.0);
  }
}

fn save(path: &Path, bytes: &[u8]) -> Result<(), String> {
  let runtime = tokio::runtime::Builder::new_current_thread().build().unwrap();
  runtime.block_on(write_bytes(&path.to_string_lossy(), bytes))
}

#[test]
fn files_are_created_and_replaced_without_leftovers() {
  let dir = Folder::new("plain");
  let path = dir.0.join("sub").join("a.tessel");
  save(&path, b"first").unwrap();
  assert_eq!(fs::read(&path).unwrap(), b"first");
  save(&path, b"2").unwrap();
  assert_eq!(fs::read(&path).unwrap(), b"2");
  assert_eq!(fs::read_dir(dir.0.join("sub")).unwrap().count(), 1);
}

#[test]
fn a_write_that_fails_half_way_keeps_the_old_file() {
  let dir = Folder::new("half");
  let path = dir.old("a.tessel");
  let fail = |file: &mut File| {
    file.write_all(b"new")?;
    Err(io::Error::from(io::ErrorKind::StorageFull))
  };
  let error = write_with(&path, b"new content", fail).unwrap_err();
  assert_eq!(error.kind(), io::ErrorKind::StorageFull);
  assert_eq!(fs::read(&path).unwrap(), b"old content");
  assert_eq!(dir.names(), ["a.tessel"]);

  // A file that did not exist is not created half.
  assert!(write_with(&dir.0.join("b.tessel"), b"new content", fail).is_err());
  assert_eq!(dir.names(), ["a.tessel"]);
}

#[test]
fn read_only_files_and_folders_as_targets_are_refused() {
  let dir = Folder::new("refused");
  let path = dir.old("a.tessel");
  let mut permissions = fs::metadata(&path).unwrap().permissions();
  permissions.set_readonly(true);
  fs::set_permissions(&path, permissions.clone()).unwrap();
  let error = save(&path, b"new").unwrap_err();
  assert!(error.starts_with("Could not write") && error.contains("read-only"), "{error}");
  assert_eq!(fs::read(&path).unwrap(), b"old content");
  #[allow(clippy::permissions_set_readonly_false)]
  permissions.set_readonly(false);
  fs::set_permissions(&path, permissions).unwrap();

  fs::create_dir(dir.0.join("b.tessel")).unwrap();
  let error = save(&dir.0.join("b.tessel"), b"new").unwrap_err();
  assert!(error.contains("it is a folder"), "{error}");
  assert_eq!(dir.names(), ["a.tessel", "b.tessel"]);
}

#[test]
fn names_near_the_length_limit_and_long_paths_work() {
  let dir = Folder::new("long");
  let name = format!("{}.tessel", "n".repeat(248));
  let path = dir.0.join(&name);
  save(&path, b"first").unwrap();
  save(&path, b"second").unwrap();
  assert_eq!(fs::read(&path).unwrap(), b"second");
  assert_eq!(dir.names(), [name]);

  let deep = dir.0.join("d".repeat(120)).join("e".repeat(120)).join("a.tessel");
  save(&deep, b"first").unwrap();
  save(&deep, b"second").unwrap();
  assert_eq!(fs::read(&deep).unwrap(), b"second");
}

#[test]
fn writes_at_the_same_time_leave_one_complete_version() {
  let dir = Folder::new("parallel");
  let path = dir.old("a.tessel");
  std::thread::scope(|scope| {
    for byte in b'a'..=b'h' {
      let path = &path;
      scope.spawn(move || {
        for _ in 0..10 {
          write(path, &vec![byte; 100_000]).unwrap();
        }
      });
    }
  });
  let content = fs::read(&path).unwrap();
  assert!(content.len() == 100_000 && content.iter().all(|b| *b == content[0]));
  assert_eq!(dir.names(), ["a.tessel"]);
}

#[test]
fn a_dropped_future_still_finishes_the_write() {
  use std::future::Future;
  let dir = Folder::new("dropped");
  let path = dir.old("a.tessel");
  let text = path.to_string_lossy().into_owned();
  let bytes = vec![b'n'; 4 * 1024 * 1024];
  let runtime = tokio::runtime::Builder::new_current_thread().build().unwrap();
  runtime.block_on(async {
    let mut future = Box::pin(write_bytes(&text, &bytes));
    let mut context = std::task::Context::from_waker(std::task::Waker::noop());
    let _ = future.as_mut().poll(&mut context);
  });
  for _ in 0..500 {
    if dir.names() == ["a.tessel"] && fs::metadata(&path).unwrap().len() == bytes.len() as u64 {
      break;
    }
    std::thread::sleep(Duration::from_millis(10));
  }
  assert_eq!(fs::read(&path).unwrap(), bytes);
  assert_eq!(dir.names(), ["a.tessel"]);
}

#[test]
fn a_hard_link_keeps_the_old_content() {
  let dir = Folder::new("hardlink");
  let path = dir.old("a.tessel");
  fs::hard_link(&path, dir.0.join("b.tessel")).unwrap();
  save(&path, b"new").unwrap();
  assert_eq!(fs::read(&path).unwrap(), b"new");
  assert_eq!(fs::read(dir.0.join("b.tessel")).unwrap(), b"old content");
}

#[test]
fn a_write_in_place_that_fails_half_way_restores_the_old_file_or_says_so() {
  let dir = Folder::new("in-place-half");
  let path = dir.old("a.tessel");
  let half = |file: &mut File| {
    file.rewind()?;
    file.write_all(b"a longer")?;
    Err(io::Error::from(io::ErrorKind::StorageFull))
  };

  // Writing the old content back works.
  let mut calls = 0;
  let failure = write_in_place_with(&path, b"a longer new content", |file, bytes| {
    calls += 1;
    if calls == 1 { half(file) } else { overwrite(file, bytes) }
  })
  .unwrap_err();
  assert!(failure.old_content_intact);
  assert_eq!(fs::read(&path).unwrap(), b"old content");

  // It fails too: the length is restored all the same, and the error says what is left.
  let failure = write_in_place_with(&path, b"a longer new content", |file, _| half(file)).unwrap_err();
  assert!(!failure.old_content_intact);
  // The eight bytes written, then the rest of the old content.
  assert_eq!(fs::read(&path).unwrap(), b"a longerent");
  let message = failure.report(None).to_string();
  assert!(message.ends_with("The file may be incomplete"), "{message}");

  let failure = InPlaceError { error: io::Error::from(io::ErrorKind::StorageFull), old_content_intact: false };
  let message = failure.report(Some(Path::new("kept.tessel-tmp"))).to_string();
  assert!(message.ends_with("may be incomplete; the complete new version is in \"kept.tessel-tmp\""), "{message}");
}

#[test]
fn only_a_file_system_without_flushing_is_tolerated() {
  assert!(cannot_sync(&io::Error::from(io::ErrorKind::Unsupported)));
  assert!(!cannot_sync(&io::Error::from(io::ErrorKind::StorageFull)));
  #[cfg(windows)]
  {
    let of = |code| cannot_sync(&io::Error::from_raw_os_error(code));
    assert!(of(1) && of(50));
    // Access denied, disk full, I/O device error.
    assert!(!of(5) && !of(112) && !of(1117));
  }
}

#[cfg(windows)]
mod windows {
  use super::*;
  use std::os::windows::fs::{MetadataExt, OpenOptionsExt};

  const SHARE_READ: u32 = 1;
  const SHARE_WRITE: u32 = 2;
  const SHARE_DELETE: u32 = 4;

  fn hold(path: &Path, share: u32) -> File {
    OpenOptions::new().read(true).share_mode(share).open(path).unwrap()
  }

  #[test]
  fn a_file_shared_for_deleting_is_replaced() {
    let dir = Folder::new("share-all");
    let path = dir.old("a.tessel");
    let mut holder = hold(&path, SHARE_READ | SHARE_WRITE | SHARE_DELETE);
    save(&path, b"new").unwrap();
    assert_eq!(fs::read(&path).unwrap(), b"new");
    // The holder still has the replaced file: the content was not overwritten in place.
    let mut seen = String::new();
    holder.read_to_string(&mut seen).unwrap();
    assert_eq!(seen, "old content");
    assert_eq!(dir.names(), ["a.tessel"]);
  }

  #[test]
  fn a_file_that_is_let_go_soon_is_replaced() {
    let dir = Folder::new("share-short");
    let path = dir.old("a.tessel");
    let holder = hold(&path, SHARE_READ);
    let release = std::thread::spawn(move || {
      std::thread::sleep(Duration::from_millis(100));
      drop(holder);
    });
    save(&path, b"new").unwrap();
    release.join().unwrap();
    assert_eq!(fs::read(&path).unwrap(), b"new");
    assert_eq!(dir.names(), ["a.tessel"]);
  }

  #[test]
  fn a_file_held_without_delete_sharing_is_overwritten_in_place() {
    for (share, content) in [(SHARE_READ | SHARE_WRITE, &b"new"[..]), (SHARE_WRITE, b"a longer new content")] {
      let dir = Folder::new(&format!("share-{share}"));
      let path = dir.old("a.tessel");
      let holder = hold(&path, share);
      save(&path, content).unwrap();
      drop(holder);
      assert_eq!(fs::read(&path).unwrap(), content);
      assert_eq!(dir.names(), ["a.tessel"]);
    }
  }

  #[test]
  fn a_file_held_without_write_sharing_is_an_error_and_stays() {
    for share in [0, SHARE_READ, SHARE_READ | SHARE_DELETE] {
      let dir = Folder::new(&format!("locked-{share}"));
      let path = dir.old("a.tessel");
      let holder = hold(&path, share);
      let error = save(&path, b"new").unwrap_err();
      assert!(error.starts_with("Could not write"), "{error}");
      drop(holder);
      assert_eq!(fs::read(&path).unwrap(), b"old content");
      assert_eq!(dir.names(), ["a.tessel"]);
    }
  }

  #[test]
  fn a_write_in_place_that_cannot_start_keeps_the_old_length() {
    let dir = Folder::new("locked-range");
    let path = dir.old("a.tessel");
    // Cannot be replaced, and its bytes are locked: neither writing in place nor restoring works.
    let holder = hold(&path, SHARE_READ | SHARE_WRITE);
    holder.lock().unwrap();
    // Longer than the old content: the file is extended before the write fails.
    let error = save(&path, b"a longer new content").unwrap_err();
    holder.unlock().unwrap();
    drop(holder);
    // Nothing was written, so the old content is intact and no second version is kept.
    assert!(!error.contains("incomplete"), "{error}");
    assert_eq!(fs::read(&path).unwrap(), b"old content");
    assert_eq!(dir.names(), ["a.tessel"]);
  }

  #[test]
  fn a_folder_that_allows_no_new_files_still_saves_existing_ones() {
    let dir = Folder::new("no-new-files");
    let path = dir.old("a.tessel");
    let user = std::env::var("USERNAME").unwrap();
    let icacls = |args: &[&str]| {
      let output = std::process::Command::new("icacls").arg(&dir.0).args(args).output().unwrap();
      assert!(output.status.success(), "{}", String::from_utf8_lossy(&output.stdout));
    };
    // WD on a folder: creating files in it.
    icacls(&["/deny", &format!("{user}:(WD)")]);
    let created = fs::write(dir.0.join("b.tessel"), b"x");
    let saved = save(&path, b"new");
    icacls(&["/remove:d", &user]);
    assert!(created.is_err(), "the folder still allows new files");
    saved.unwrap();
    assert_eq!(fs::read(&path).unwrap(), b"new");
    assert_eq!(dir.names(), ["a.tessel"]);
  }

  /// Restricts a folder or file to the given rights of the current user, until dropped.
  struct Rights(PathBuf);

  impl Rights {
    fn only(path: &Path, rights: &str) -> Self {
      let user = std::env::var("USERNAME").unwrap();
      icacls(path, &["/inheritance:r", "/grant:r", &format!("{user}:{rights}")]);
      Self(path.to_path_buf())
    }
  }

  impl Drop for Rights {
    fn drop(&mut self) {
      icacls(&self.0, &["/reset", "/T"]);
    }
  }

  #[test]
  fn a_folder_that_allows_creating_but_not_deleting_gets_no_leftovers() {
    let dir = Folder::new("no-delete");
    let path = dir.old("a.tessel");
    let _rights = Rights::only(&dir.0, "(OI)(CI)(RX,W)");
    assert!(fs::remove_file(&path).is_err(), "the folder still allows deleting");
    save(&path, b"a longer new content").unwrap();
    assert_eq!(fs::read(&path).unwrap(), b"a longer new content");
    save(&path, b"new").unwrap();
    assert_eq!(fs::read(&path).unwrap(), b"new");
    assert_eq!(dir.names(), ["a.tessel"]);

    let created = dir.0.join("b.tessel");
    save(&created, b"first").unwrap();
    save(&created, b"second").unwrap();
    assert_eq!(fs::read(&created).unwrap(), b"second");
    assert_eq!(dir.names(), ["a.tessel", "b.tessel"]);

    // A new file that cannot be filled is not left behind half.
    let fail = |file: &mut File| {
      file.write_all(b"ne")?;
      Err(io::Error::from(io::ErrorKind::StorageFull))
    };
    let error = write_with(&dir.0.join("c.tessel"), b"new", fail).unwrap_err();
    assert_eq!(error.kind(), io::ErrorKind::StorageFull);
    assert_eq!(dir.names(), ["a.tessel", "b.tessel"]);
  }

  #[test]
  fn a_file_whose_own_list_forbids_deleting_is_written_in_place() {
    // Modify on the folder: files may be deleted only if their own list allows it.
    let dir = Folder::new("file-no-delete");
    let path = dir.old("a.tessel");
    let _folder = Rights::only(&dir.0, "(OI)(CI)(M)");
    let _file = Rights::only(&path, "(R,W)");
    let before = access_list(&path);
    save(&path, b"new").unwrap();
    assert_eq!(fs::read(&path).unwrap(), b"new");
    assert_eq!(access_list(&path), before);
    assert_eq!(dir.names(), ["a.tessel"]);
  }

  #[test]
  fn a_plain_file_in_an_encrypted_folder_stays_plain() {
    let dir = Folder::new("efs-folder");
    let path = dir.old("a.tessel");
    let cipher = std::process::Command::new("cipher").arg("/e").arg(&dir.0).output();
    // Not every Windows edition and file system has EFS.
    if !cipher.is_ok_and(|output| output.status.success()) || fs::metadata(&dir.0).unwrap().file_attributes() & 0x4000 == 0 {
      return;
    }
    assert_eq!(fs::metadata(&path).unwrap().file_attributes() & 0x4000, 0);
    save(&path, b"new").unwrap();
    assert_eq!(fs::read(&path).unwrap(), b"new");
    assert_eq!(fs::metadata(&path).unwrap().file_attributes() & 0x4000, 0);
    assert_eq!(dir.names(), ["a.tessel"]);
  }

  #[test]
  fn hidden_files_stay_hidden_and_keep_their_creation_time() {
    let dir = Folder::new("hidden");
    let path = dir.0.join("a.tessel");
    let mut file = OpenOptions::new().write(true).create_new(true).attributes(0x2).open(&path).unwrap();
    file.write_all(b"old content").unwrap();
    drop(file);
    let created = fs::metadata(&path).unwrap().created().unwrap();
    std::thread::sleep(Duration::from_millis(20));
    save(&path, b"new").unwrap();
    let meta = fs::metadata(&path).unwrap();
    assert_eq!(meta.file_attributes() & 0x2, 0x2);
    assert_eq!(meta.created().unwrap(), created);
  }

  fn icacls(path: &Path, args: &[&str]) -> String {
    let output = std::process::Command::new("icacls").arg(path).args(args).output().unwrap();
    assert!(output.status.success(), "{}", String::from_utf8_lossy(&output.stdout));
    String::from_utf8_lossy(&output.stdout).into_owned()
  }

  /// The access list as icacls prints it: one entry per line, inherited ones marked "(I)".
  fn access_list(path: &Path) -> String {
    icacls(path, &[])
  }

  #[test]
  fn an_own_access_list_is_kept() {
    let user = std::env::var("USERNAME").unwrap();
    // Protected (inheritance off, only the current user), and inherited plus an entry of its own.
    let cases = [
      ("protected", vec!["/inheritance:r".to_string(), "/grant:r".to_string(), format!("{user}:(F)")]),
      ("modify", vec!["/inheritance:r".to_string(), "/grant:r".to_string(), format!("{user}:(M)")]),
      // S-1-1-0: Everyone.
      ("added", vec!["/grant".to_string(), "*S-1-1-0:(R)".to_string()]),
    ];
    for (name, args) in cases {
      let dir = Folder::new(&format!("acl-{name}"));
      let path = dir.old("a.tessel");
      let inherited = access_list(&path);
      icacls(&path, &args.iter().map(String::as_str).collect::<Vec<_>>());
      let before = access_list(&path);
      assert_ne!(before, inherited, "{name}");
      let mut holder = hold(&path, SHARE_READ | SHARE_WRITE | SHARE_DELETE);
      save(&path, b"new").unwrap();
      assert_eq!(access_list(&path), before, "{name}");
      // Replaced, not written in place.
      let mut seen = String::new();
      holder.read_to_string(&mut seen).unwrap();
      assert_eq!(seen, "old content", "{name}");
      assert_eq!(fs::read(&path).unwrap(), b"new");
      assert_eq!(dir.names(), ["a.tessel"]);
    }
  }

  #[test]
  fn the_new_file_is_restricted_before_it_has_content() {
    let user = std::env::var("USERNAME").unwrap();
    let dir = Folder::new("acl-early");
    let path = dir.old("a.tessel");
    icacls(&path, &["/inheritance:r", "/grant:r", &format!("{user}:(F)")]);
    // "name entries" without the path, which differs.
    let entries = |path: &Path| access_list(path).replace(&*path.to_string_lossy(), "").split_whitespace().collect::<Vec<_>>().join(" ");
    let wanted = entries(&path);
    let folder = dir.0.clone();
    write_with(&path, b"new", |file| {
      let temp = fs::read_dir(&folder)?.map(|e| e.unwrap().path()).find(|p| p.extension().is_some_and(|e| e == TEMP_EXTENSION));
      assert_eq!(entries(&temp.unwrap()), wanted);
      file.write_all(b"new")
    })
    .unwrap();
  }

  #[test]
  fn inherited_access_stays_inherited() {
    let dir = Folder::new("acl-inherited");
    let path = dir.old("a.tessel");
    let before = access_list(&path);
    assert!(before.contains("(I)"), "{before}");
    assert!(super::super::access::own_list(&path).unwrap().is_none());
    save(&path, b"new").unwrap();
    assert_eq!(access_list(&path), before);
  }

  #[test]
  fn an_encrypted_file_is_written_in_place() {
    assert!(super::super::is_encrypted(0x4020) && !super::super::is_encrypted(0x20));
    let dir = Folder::new("efs");
    let path = dir.old("a.tessel");
    let cipher = std::process::Command::new("cipher").arg("/e").arg(&path).output();
    // Not every Windows edition and file system has EFS.
    if !cipher.is_ok_and(|output| output.status.success()) || fs::metadata(&path).unwrap().file_attributes() & 0x4000 == 0 {
      return;
    }
    // No temporary file may be written, so the step that fills one must not run.
    write_with(&path, b"new", |_| panic!("a plain temporary file was written")).unwrap();
    assert_eq!(fs::read(&path).unwrap(), b"new");
    assert_eq!(fs::metadata(&path).unwrap().file_attributes() & 0x4000, 0x4000);
    assert_eq!(dir.names(), ["a.tessel"]);
  }

  #[test]
  fn a_symbolic_link_stays_and_its_file_is_replaced() {
    let dir = Folder::new("symlink");
    let path = dir.old("real.tessel");
    let link = dir.0.join("link.tessel");
    // Needs developer mode or administrator rights.
    if std::os::windows::fs::symlink_file("real.tessel", &link).is_err() {
      return;
    }
    save(&link, b"new").unwrap();
    assert!(fs::symlink_metadata(&link).unwrap().file_type().is_symlink());
    assert_eq!(fs::read(&path).unwrap(), b"new");
    assert_eq!(dir.names(), ["link.tessel", "real.tessel"]);
  }
}

#[cfg(windows)]
#[test]
fn verbatim_and_device_spellings_of_a_path_can_be_written() {
  let dir = Folder::new("spellings");
  let path = dir.old("a.tessel");
  let verbatim = fs::canonicalize(&path).unwrap();
  save(&verbatim, b"verbatim").unwrap();
  assert_eq!(fs::read(&path).unwrap(), b"verbatim");
  let device = crate::testing::refused_spelling(&path.to_string_lossy());
  save(Path::new(&device), b"device").unwrap();
  assert_eq!(fs::read(&path).unwrap(), b"device");
  assert_eq!(dir.names(), ["a.tessel"]);
}

#[test]
fn a_new_file_is_written_complete_and_leaves_no_temporary_file() {
  let dir = Folder::new("new-file");
  let path = dir.0.join("new.tessel");
  write_new(&path, b"first").unwrap();
  assert_eq!(fs::read(&path).unwrap(), b"first");
  assert_eq!(dir.names(), ["new.tessel"]);
}

#[test]
fn a_new_file_never_replaces_an_existing_one() {
  let dir = Folder::new("new-file-exists");
  let path = dir.old("a.tessel");
  let error = write_new(&path, b"new").unwrap_err();
  assert_eq!(error.kind(), io::ErrorKind::AlreadyExists);
  assert_eq!(fs::read(&path).unwrap(), b"old content");
  assert_eq!(dir.names(), ["a.tessel"]);
}

