//! The access list (DACL) of a file, for the new file that replaces it.

use std::fs::{File, OpenOptions};
use std::io;
use std::os::windows::fs::OpenOptionsExt;
use std::os::windows::io::AsRawHandle;
use std::path::Path;

/// The file at `path`, opened to read its access list, if it has a list of its own: entries set on
/// the file, or inheritance switched off. None if it only inherits from its folder.
pub fn own_list(path: &Path) -> io::Result<Option<File>> {
  // READ_CONTROL only, which no share mode of another program forbids.
  let file = OpenOptions::new().access_mode(0x0002_0000).open(path)?;
  Ok(if dacl(&file, None)? { Some(file) } else { None })
}

/// Gives `to`, opened with WRITE_DAC, the own access list of `from`.
pub fn copy(from: &File, to: &File) -> io::Result<()> {
  dacl(from, Some(to)).map(drop)
}

/// Whether `file` has an access list of its own; if so, it is also put on `copy_to`.
fn dacl(file: &File, copy_to: Option<&File>) -> io::Result<bool> {
  use windows_sys::Win32::Foundation::{ERROR_INVALID_FUNCTION, ERROR_NOT_SUPPORTED, LocalFree};
  use windows_sys::Win32::Security::Authorization::{GetSecurityInfo, SE_FILE_OBJECT, SetSecurityInfo};
  use windows_sys::Win32::Security::{
    ACE_HEADER, ACL, DACL_SECURITY_INFORMATION, GetAce, GetSecurityDescriptorControl, INHERITED_ACE,
    PROTECTED_DACL_SECURITY_INFORMATION, PSECURITY_DESCRIPTOR, SE_DACL_PROTECTED,
    UNPROTECTED_DACL_SECURITY_INFORMATION,
  };
  use std::ptr::{null, null_mut};

  let check = |status: u32| match status {
    0 => Ok(()),
    code => Err(io::Error::from_raw_os_error(code as i32)),
  };
  // SAFETY: the handles are those of open files. `list` and the entries point into `descriptor`,
  // which Windows allocates and which is freed once, after their last use.
  unsafe {
    let mut list: *mut ACL = null_mut();
    let mut descriptor: PSECURITY_DESCRIPTOR = null_mut();
    let status = GetSecurityInfo(
      file.as_raw_handle(),
      SE_FILE_OBJECT,
      DACL_SECURITY_INFORMATION,
      null_mut(),
      null_mut(),
      &mut list,
      null_mut(),
      &mut descriptor,
    );
    // A file system without access lists.
    if status == ERROR_INVALID_FUNCTION || status == ERROR_NOT_SUPPORTED {
      return Ok(false);
    }
    check(status)?;
    let (mut control, mut revision) = (0, 0);
    let result = if GetSecurityDescriptorControl(descriptor, &mut control, &mut revision) == 0 {
      Err(io::Error::last_os_error())
    } else {
      let protected = control & SE_DACL_PROTECTED != 0;
      // No list at all allows everyone everything; a new file can only be stricter.
      let own = !list.is_null()
        && (protected
          || (0..u32::from((*list).AceCount)).any(|index| {
            let mut entry = null_mut();
            GetAce(list, index, &mut entry) == 0
              || u32::from((*entry.cast::<ACE_HEADER>()).AceFlags) & INHERITED_ACE == 0
          }));
      match copy_to {
        Some(to) if own => {
          let protection =
            if protected { PROTECTED_DACL_SECURITY_INFORMATION } else { UNPROTECTED_DACL_SECURITY_INFORMATION };
          check(SetSecurityInfo(
            to.as_raw_handle(),
            SE_FILE_OBJECT,
            DACL_SECURITY_INFORMATION | protection,
            null_mut(),
            null_mut(),
            list,
            null(),
          ))
          .map(|()| own)
        }
        _ => Ok(own),
      }
    };
    LocalFree(descriptor);
    result
  }
}
