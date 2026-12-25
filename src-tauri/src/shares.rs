//! The network shares the user has chosen a file from in this session. A path that stands in a file may only
//! lead to another machine when it is on exactly such a share (`is_remote_path` refuses the rest).
//!
//! Only Rust records a choice: what a native dialog returns (through the file system plugin's scope, see
//! `lib.rs`) and the files the system starts Tessel with. No command adds to the list, and it lives in memory
//! only. Files dropped on the window reach the webview without a path (`dragDropEnabled` is off), so they are
//! not a choice Rust sees.

use std::collections::HashSet;
use std::path::Path;
use std::sync::{LazyLock, Mutex};

use crate::files::is_remote_path;

/// The server and share of an ordinary UNC path (two separators, the server, the share), in ASCII lower case,
/// so that no two names Windows tells apart become equal. None for every other spelling: device and verbatim
/// prefixes, the WebDAV forms (`server@SSL`, `server@8080`), names Windows would trim (trailing dot or space),
/// the named pipe shares, control characters, and a `..` anywhere after the share.
fn share_of(path: &str) -> Option<(String, String)> {
  if path.chars().any(char::is_control) {
    return None;
  }
  let separator = |c| c == '\\' || c == '/';
  let mut parts = path.strip_prefix(separator)?.strip_prefix(separator)?.split(separator);
  let name = |part: &&str| !part.is_empty() && !part.ends_with(['.', ' ']) && !part.contains(['@', ':', '?', '*']);
  let server = parts.next().filter(name)?;
  let share = parts.next().filter(name)?.to_ascii_lowercase();
  let climbs = |part: &str| part.starts_with("..") && part.trim_end_matches(['.', ' ']).is_empty();
  if matches!(share.as_str(), "ipc$" | "pipe" | "mailslot") || parts.any(climbs) {
    return None;
  }
  Some((server.to_ascii_lowercase(), share))
}

/// The chosen shares as (server, share) in ASCII lower case.
#[derive(Debug, Default, Clone)]
pub struct Shares(HashSet<(String, String)>);

impl Shares {
  /// Remembers the share of a path the user chose; anything but a network share is ignored.
  pub fn record(&mut self, path: &Path) {
    let Some(path) = path.to_str() else { return };
    // Windows may hand out a network file in its verbatim form, which only counts here. There `/` is not a
    // separator but part of a name, so such a path is none of ours.
    if path.starts_with(r"\\?\") && path.contains('/') {
      return;
    }
    let plain = path.strip_prefix(r"\\?\UNC\").map(|rest| format!(r"\\{rest}"));
    self.0.extend(share_of(plain.as_deref().unwrap_or(path)));
  }

  /// Whether a path that stands in a file must not reach the file system.
  pub fn refuses(&self, path: &str) -> bool {
    is_remote_path(path) && !share_of(path).is_some_and(|share| self.0.contains(&share))
  }

  /// `refuses` with what to tell the user.
  pub fn check(&self, path: &str) -> Result<(), String> {
    if !self.refuses(path) {
      return Ok(());
    }
    // Choosing a file helps only where its share can count at all.
    let relink = match share_of(path) {
      Some(_) => " Tessel opens it from a file only after you have chosen a file from the same network share in a file dialog in this session; to relink it, choose that file again.",
      None => "",
    };
    Err(format!("\"{path}\" is a network or device path. Tessel does not open such paths when they come from a file.{relink}"))
  }
}

static CHOSEN: LazyLock<Mutex<Shares>> = LazyLock::new(Mutex::default);

/// Remembers a choice of the user for the rest of the session.
pub fn record(path: &Path) {
  CHOSEN.lock().unwrap().record(path);
}

/// The shares chosen so far.
pub fn chosen() -> Shares {
  CHOSEN.lock().unwrap().clone()
}

#[cfg(test)]
mod tests {
  use super::*;

  fn chosen_from(paths: &[&str]) -> Shares {
    let mut shares = Shares::default();
    for path in paths {
      shares.record(Path::new(path));
    }
    shares
  }

  #[test]
  fn files_on_a_chosen_share_are_allowed() {
    let shares = chosen_from(&[r"\\nas\models\chairs\a.tessel"]);
    let allowed = [
      r"\\nas\models\chairs\a.tessel",
      r"\\nas\models\other\b.png",
      r"\\NAS\Models\b.png",
      "//nas/models/b.png",
      r"\/nas/models\b.png",
      r"/\nas\models",
      r"\\nas\models\tex@2x.png",
      r"\\nas\models\a..b\...c.png",
    ];
    for path in allowed {
      assert!(!shares.refuses(path), "{path}");
    }
  }

  #[test]
  fn everything_else_that_is_remote_stays_refused() {
    let shares = chosen_from(&[r"\\nas\models\a.tessel"]);
    let refused = [
      r"\\other\models\a.tessel",
      r"\\nas\other\a.tessel",
      r"\\nas\models2\a",
      r"\\nas\model\a",
      r"\\nas.local\models\a",
      r"\\nas.\models\a",
      r"\\nas \models\a",
      r"\\ nas\models\a",
      r"\\nas\models.\a",
      r"\\nas\models \a",
      r"\\nas\models$\a",
      r"\\nas@SSL\models\a",
      r"\\nas@8080\models\a",
      r"\\nas@SSL@443\DavWWWRoot\a",
      r"\\nas:445\models\a",
      r"\\?\UNC\nas\models\a",
      r"\\?\unc\nas\models\a",
      r"\\.\UNC\nas\models\a",
      r"\??\UNC\nas\models\a",
      r"\\?\nas\models\a",
      r"\\\nas\models\a",
      r"\\nas\\models\a",
      r"\\nas",
      r"\\nas\",
      r"\\.\nas\models",
      r"\\..\models\a",
      r"\\nas\..\a",
      r"\\nas\.\a",
      r"\\nas\models\..\other\a",
      "//nas/models/x/../../other/a",
      r"\\nas\models\.. \other\a",
      r"\\nas\models\x\..",
      "\\\\nas\\models\\a\0",
      r"\\nas\IPC$\a",
      r"\\nas\pipe\a",
    ];
    for path in refused {
      assert!(shares.refuses(path), "{path}");
    }
  }

  #[test]
  fn an_address_and_a_name_are_different_servers() {
    let shares = chosen_from(&[r"\\192.168.0.2\models\a"]);
    assert!(!shares.refuses(r"\\192.168.0.2\models\b"));
    assert!(shares.refuses(r"\\nas\models\b"));
    assert!(shares.refuses(r"\\192.168.000.002\models\b"));
    assert!(shares.refuses(r"\\3232235522\models\b"));
  }

  #[test]
  fn admin_shares_count_only_as_themselves_and_pipes_never() {
    let shares = chosen_from(&[r"\\nas\C$\Users\a.tessel", r"\\nas\IPC$\x", r"\\nas\pipe\x"]);
    assert!(!shares.refuses(r"\\nas\c$\b.png"));
    for path in [r"\\nas\D$\b", r"\\nas\ADMIN$\b", r"\\nas\C\b", r"\\nas\IPC$\x", r"\\nas\pipe\x"] {
      assert!(shares.refuses(path), "{path}");
    }
  }

  #[test]
  fn only_a_choice_on_a_share_is_remembered() {
    let shares = chosen_from(&[r"\\?\UNC\nas\models\a.tessel"]);
    assert!(!shares.refuses(r"\\nas\models\b"));
    for path in [r"C:\a.tessel", r"\\?\C:\a.tessel", r"\\.\nas\models\a", r"\??\UNC\nas\models\a", r"\\nas@SSL\models\a", "/home/a", r"\\nas"] {
      assert!(chosen_from(&[path]).0.is_empty(), "{path}");
    }
  }

  #[test]
  fn choosing_a_file_is_only_advised_where_it_helps() {
    for path in [r"\\.\C:\a.tessel", r"\\?\UNC\nas\models\a.tessel", r"\\nas@SSL\models\a.tessel"] {
      let message = Shares::default().check(path).unwrap_err();
      assert!(message.contains("network or device path") && !message.contains("choose"), "{message}");
    }
  }

  #[test]
  fn a_verbatim_choice_counts_with_backslashes_only() {
    for path in [r"\\?\UNC\nas/models\a", r"\\?\UNC\nas\models/a", r"\\?\UNC\nas\x/..\models\a"] {
      assert!(chosen_from(&[path]).0.is_empty(), "{path}");
    }
  }

  /// Many spellings of server, share, prefix and rest: nothing but the chosen share gets through.
  #[test]
  fn no_spelling_reaches_another_share() {
    let shares = chosen_from(&[r"\\kiosk\models\a"]);
    let prefixes = [r"\\", "//", r"\/", r"/\", r"\", "/", "", r"\\\", "///", r" \\", r"\\?\", r"\\.\", "//?/", r"\??\", r"\\?\UNC\", r"\\.\UNC\", "\\\\\t", "\u{ff3c}\u{ff3c}"];
    // U+212A is the Kelvin sign, which Unicode lower-casing would turn into "k".
    let servers = [
      "kiosk", "KIOSK", "kIoSk", "\u{212a}iosk", "kiosk.", "kiosk ", " kiosk", "kiosk@SSL", "kiosk@8080", "kiosk\0", "kio\tsk",
      "kiosk\r\n", "kiosk.local", "10.0.0.1", "kios", "kiosks", "?", ".", "..", "", "xn--kiosk",
    ];
    let separators = [r"\", "/", r"\\", "//", "", "\u{2215}"];
    let share_names = [
      "models", "MODELS", "Models", "models.", "models ", " models", "models$", "models@SSL", "model", "models2", "IPC$", "..", ".", "", "models\0",
      "mode\u{17f}",
    ];
    let rests = [
      ("", true),
      (r"\a.png", true),
      ("/sub/a.png", true),
      (r"\sub\.\a.png", true),
      (r"\..", false),
      (r"\..\other\a", false),
      ("/sub/../../other/a", false),
      (r"\.. \other", false),
      (r"\... \other", false),
      ("\\a\0", false),
      ("\\a\n", false),
    ];
    let mut allowed = 0;
    for prefix in prefixes {
      for server in servers {
        for separator in separators {
          for share in share_names {
            for (rest, plain) in rests {
              let path = format!("{prefix}{server}{separator}{share}{rest}");
              if !is_remote_path(&path) {
                continue;
              }
              let expected = [r"\\", "//", r"\/", r"/\"].contains(&prefix)
                && ["kiosk", "KIOSK", "kIoSk"].contains(&server)
                && [r"\", "/"].contains(&separator)
                && ["models", "MODELS", "Models"].contains(&share)
                && plain;
              assert_eq!(!shares.refuses(&path), expected, "{path:?}");
              allowed += usize::from(expected);
            }
          }
        }
      }
    }
    assert_eq!(allowed, 4 * 3 * 2 * 3 * 4);
  }

  #[test]
  fn choices_are_not_persisted() {
    assert!(Shares::default().0.is_empty());
    let code = include_str!("shares.rs").split("#[cfg(test)]").next().unwrap();
    for name in ["fs::", "File::", "Serialize", "serde", "write"] {
      assert!(!code.contains(name), "{name}");
    }
  }

  #[test]
  fn the_webview_has_no_file_system_permission_to_widen_the_scope_with() {
    assert!(!include_str!("../capabilities/default.json").contains("fs:"));
  }

  /// The check of linked files, their polled times and `open_path`.
  #[test]
  fn linked_paths_pass_on_a_chosen_share_and_are_refused_elsewhere() {
    let shares = chosen_from(&[r"\\nas\models\a.tessel"]);
    assert_eq!(shares.check(r"\\nas\models\chair.tessel"), Ok(()));
    assert_eq!(shares.check("/home/me/chair.tessel"), Ok(()));
    let message = shares.check(r"\\other\share\a.tessel").unwrap_err();
    for part in [r"\\other\share\a.tessel", "network", "choose that file again"] {
      assert!(message.contains(part), "{part}: {message}");
    }
  }
}
