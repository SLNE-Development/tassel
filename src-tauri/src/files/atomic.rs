//! Writes a file so that it holds either the complete new or the complete old content.
//!
//! The bytes go to a temporary file in the same folder, are synced to the disk and renamed over the
//! target. **A file is replaced only if the new one gets the same protection** (encryption, access
//! list, Unix mode, owner and group, see `replacement`); else it is overwritten in place (see
//! `write_in_place`). The same happens where the folder does not allow new files, or the rename is
//! refused, e.g. on Windows because another program keeps the file open and shares writing but not
//! deleting, not even after a few retries.
//!
//! The replaced file is a new one. It also keeps, on Windows, the hidden, system and "not indexed"
//! attributes and the creation time. A file that only inherits its access rights gets what its folder
//! passes on now. The Windows owner, Unix extended access lists and attributes, alternate data streams
//! and other hard link names are not kept; those names go on showing the old content. `ReplaceFileW`
//! would keep more of that, but it has partial failures that can leave no file under the target name,
//! so the plain rename is used.

use std::fs::{self, File, Metadata, OpenOptions};
use std::io::{self, Read, Seek, SeekFrom, Write};
use std::path::{Path, PathBuf};
use std::time::Duration;

/// The extension of temporary files. Nothing in Tessel lists, opens or converts such files.
const TEMP_EXTENSION: &str = "tessel-tmp";

/// Waits between tries while another program holds the file (virus scanners, sync clients).
const RETRY_DELAYS_MS: [u64; 6] = [10, 20, 40, 80, 160, 320];

/// Writes `bytes` to `path`. Blocks.
pub fn write(path: &Path, bytes: &[u8]) -> io::Result<()> {
  write_with(path, bytes, |file| file.write_all(bytes))
}

/// `write`, with the step that fills the temporary file passed in.
fn write_with(path: &Path, bytes: &[u8], fill: impl FnOnce(&mut File) -> io::Result<()>) -> io::Result<()> {
  let target = follow_links(path)?;
  let old = match fs::metadata(&target) {
    Ok(meta) => Some(meta),
    Err(e) if e.kind() == io::ErrorKind::NotFound => None,
    Err(e) => return Err(e),
  };
  if let Some(meta) = &old {
    if meta.is_dir() {
      return Err(io::Error::new(io::ErrorKind::IsADirectory, "it is a folder"));
    }
    if meta.permissions().readonly() {
      return Err(io::Error::new(io::ErrorKind::PermissionDenied, "the file is read-only"));
    }
    // A rename needs no right to write the file itself, so ask for it: a file that may not be
    // written (permissions, or a program that does not share writing) is not replaced either.
    retry_while_held(|| OpenOptions::new().write(true).open(&target).map(drop))?;
  }

  let in_place = || write_in_place(&target, bytes).map_err(|failure| failure.error);
  // An error up to here or while filling leaves the target untouched; `temp` removes itself.
  let Some((mut temp, mut file)) = replacement(&target, old.as_ref())? else {
    return in_place();
  };
  fill(&mut file)?;
  keep_creation_time(&file, old.as_ref());
  sync(&file)?;
  drop(file);

  match retry_while_held(|| fs::rename(&temp.path, &target)) {
    Ok(()) => {
      temp.keep = true;
      Ok(())
    }
    // The kinds cover other systems than Windows, e.g. another user's file in a sticky folder, or a
    // file that is mounted on its own.
    Err(e)
      if old.is_some()
        && (is_held(&e) || matches!(e.kind(), io::ErrorKind::PermissionDenied | io::ErrorKind::ResourceBusy)) =>
    {
      write_in_place(&target, bytes).map_err(|failure| {
        if failure.old_content_intact {
          return failure.error;
        }
        temp.keep = true;
        io::Error::new(
          failure.error.kind(),
          format!("{}. The file may be incomplete; the complete new version is in \"{}\"", failure.error, temp.path.display()),
        )
      })
    }
    Err(e) => Err(e),
  }
}

/// The file a write to `path` ends up in: symbolic links are followed, so the link itself stays.
fn follow_links(path: &Path) -> io::Result<PathBuf> {
  let mut target = path.to_path_buf();
  for _ in 0..40 {
    match fs::symlink_metadata(&target) {
      Ok(meta) if meta.file_type().is_symlink() => {
        let link = fs::read_link(&target)?;
        target = target.parent().unwrap_or(Path::new("")).join(link);
      }
      _ => return Ok(target),
    }
  }
  Err(io::Error::other("too many symbolic links"))
}

/// The empty temporary file that is to replace `target`, protected like the old file before any
/// content is in it. None if it cannot be protected the same way (or the folder allows no new files):
/// then the existing file has to be written in place.
fn replacement(target: &Path, old: Option<&Metadata>) -> io::Result<Option<(TempFile, File)>> {
  // Windows: the old file, opened for its access list, if the new one has to be given that list.
  #[cfg(windows)]
  let list = match old {
    Some(meta) => {
      use std::os::windows::fs::MetadataExt;
      // The new file would hold the content unencrypted.
      if is_encrypted(meta.file_attributes()) {
        return Ok(None);
      }
      match access::own_list(target) {
        Ok(list) => list,
        Err(_) => return Ok(None),
      }
    }
    None => None,
  };
  #[cfg(not(windows))]
  let (list, _) = (None::<File>, target);

  let folder = match target.parent() {
    Some(folder) if !folder.as_os_str().is_empty() => folder,
    _ => Path::new("."),
  };
  let (temp, file) = match TempFile::create(folder, old, list.is_some()) {
    Ok(created) => created,
    Err(e) if old.is_some() && e.kind() == io::ErrorKind::PermissionDenied => return Ok(None),
    Err(e) => return Err(e),
  };
  let Some(meta) = old else {
    return Ok(Some((temp, file)));
  };
  #[cfg(windows)]
  let same_list = list.is_none_or(|list| access::copy(&list, &file).is_ok());
  #[cfg(not(windows))]
  let same_list = true;
  // Owner and group first: the old mode would give the group bits to another group.
  if same_list && same_owner(&file, meta) && file.set_permissions(meta.permissions()).is_ok() {
    return Ok(Some((temp, file)));
  }
  // Closed first, so that `temp` can remove it.
  drop(file);
  drop(temp);
  Ok(None)
}

/// FILE_ATTRIBUTE_ENCRYPTED (EFS).
#[cfg(windows)]
fn is_encrypted(attributes: u32) -> bool {
  attributes & 0x4000 != 0
}

/// Whether the new file belongs to the same user and group as the old one. Always true where there is
/// no Unix mode.
fn same_owner(file: &File, old: &Metadata) -> bool {
  #[cfg(unix)]
  {
    use std::os::unix::fs::MetadataExt;
    file.metadata().is_ok_and(|new| new.uid() == old.uid() && new.gid() == old.gid())
  }
  #[cfg(not(unix))]
  {
    let _ = (file, old);
    true
  }
}

/// A temporary file that is removed on drop unless `keep` is set.
struct TempFile {
  path: PathBuf,
  keep: bool,
}

impl TempFile {
  /// A new file in `folder` with a short random name, so that any target name fits next to it. With
  /// `old` it is only for the current user until it gets the old file's rights (Unix); `restricted`
  /// asks for the right to set its access list (Windows).
  fn create(folder: &Path, old: Option<&Metadata>, restricted: bool) -> io::Result<(Self, File)> {
    let mut options = OpenOptions::new();
    options.write(true).create_new(true);
    #[cfg(unix)]
    if old.is_some() {
      use std::os::unix::fs::OpenOptionsExt;
      options.mode(0o600);
    }
    #[cfg(windows)]
    if let Some(meta) = old {
      use std::os::windows::fs::{MetadataExt, OpenOptionsExt};
      // FILE_ATTRIBUTE_HIDDEN, _SYSTEM and _NOT_CONTENT_INDEXED.
      options.attributes(meta.file_attributes() & (0x2 | 0x4 | 0x2000));
    }
    #[cfg(windows)]
    if restricted {
      use std::os::windows::fs::OpenOptionsExt;
      // GENERIC_WRITE and WRITE_DAC. Nobody else may open the file while the list is not set yet.
      options.access_mode(0x4000_0000 | 0x0004_0000).share_mode(0);
    }
    #[cfg(not(windows))]
    let _ = (old, restricted);
    let mut random = [0u8; 8];
    getrandom::fill(&mut random).map_err(|e| io::Error::other(e.to_string()))?;
    let path = folder.join(format!(".{:016x}.{TEMP_EXTENSION}", u64::from_le_bytes(random)));
    let file = options.open(&path)?;
    Ok((Self { path, keep: false }, file))
  }
}

impl Drop for TempFile {
  fn drop(&mut self) {
    if !self.keep {
      let _ = fs::remove_file(&self.path);
    }
  }
}

#[cfg(windows)]
mod access;

/// Windows lets a program keep its creation time; elsewhere a replaced file has a new one.
fn keep_creation_time(file: &File, old: Option<&Metadata>) {
  #[cfg(windows)]
  if let Some(created) = old.and_then(|meta| meta.created().ok()) {
    use std::os::windows::fs::FileTimesExt;
    let _ = file.set_times(fs::FileTimes::new().set_created(created));
  }
  #[cfg(not(windows))]
  let _ = (file, old);
}

/// `sync_all`, accepting file systems that cannot do it (some network shares).
fn sync(file: &File) -> io::Result<()> {
  match file.sync_all() {
    Err(e) if e.kind() == io::ErrorKind::Unsupported => Ok(()),
    result => result,
  }
}

/// Access denied, sharing or lock violation, mapped by another program. Windows only: elsewhere an
/// open file never blocks writing or renaming.
fn is_held(error: &io::Error) -> bool {
  cfg!(windows) && matches!(error.raw_os_error(), Some(5 | 32 | 33 | 1224))
}

fn retry_while_held<T>(mut operation: impl FnMut() -> io::Result<T>) -> io::Result<T> {
  for delay in RETRY_DELAYS_MS {
    match operation() {
      Err(e) if is_held(&e) => std::thread::sleep(Duration::from_millis(delay)),
      result => return result,
    }
  }
  operation()
}

struct InPlaceError {
  error: io::Error,
  old_content_intact: bool,
}

/// Overwrites an existing file. Not atomic: the space is reserved first, so that a full disk fails
/// before the old content is touched, and the old content is written back if writing fails. A crash
/// in the middle can still leave a damaged file.
fn write_in_place(target: &Path, bytes: &[u8]) -> Result<(), InPlaceError> {
  log::warn!("Writing \"{}\" in place, not atomically", target.display());
  let untouched = |error| InPlaceError { error, old_content_intact: true };
  // Reading is only needed to restore the old content; a program may share writing but not reading.
  let mut old = Vec::new();
  let (mut file, readable) = match OpenOptions::new().read(true).write(true).open(target) {
    Ok(mut file) => {
      let readable = file.read_to_end(&mut old).is_ok();
      (file, readable)
    }
    Err(_) => (retry_while_held(|| OpenOptions::new().write(true).open(target)).map_err(untouched)?, false),
  };
  let old_length = file.metadata().map_err(untouched)?.len();
  if bytes.len() as u64 > old_length
    && let Err(error) = file.set_len(bytes.len() as u64)
  {
    let _ = file.set_len(old_length);
    return Err(untouched(error));
  }
  overwrite(&mut file, bytes).map_err(|error| InPlaceError {
    error,
    old_content_intact: readable && overwrite(&mut file, &old).is_ok(),
  })
}

fn overwrite(file: &mut File, bytes: &[u8]) -> io::Result<()> {
  file.seek(SeekFrom::Start(0))?;
  file.write_all(bytes)?;
  file.set_len(bytes.len() as u64)?;
  sync(file)
}

#[cfg(test)]
#[path = "atomic_tests.rs"]
mod tests;
