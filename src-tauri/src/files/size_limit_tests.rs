use std::io::Write;

use super::*;

fn gzip(bytes: &[u8]) -> Vec<u8> {
  let mut encoder = flate2::write::GzEncoder::new(Vec::new(), flate2::Compression::new(6));
  encoder.write_all(bytes).unwrap();
  encoder.finish().unwrap()
}

#[test]
fn unpacking_stops_at_the_limit() {
  let limit = 1024 * 1024;
  let exact = vec![b' '; limit as usize];
  assert_eq!(gunzip_if_compressed(&gzip(&exact), limit).unwrap().len(), exact.len());
  let error = gunzip_if_compressed(&gzip(&vec![0; limit as usize + 1]), limit).unwrap_err();
  assert_eq!(error, "its content is larger than 1 MB, the most Tessel can open");
  // Several gzip members count together.
  let members = [gzip(&exact), gzip(b"x")].concat();
  assert!(gunzip_if_compressed(&members, limit).is_err());
}

#[test]
fn files_above_the_limit_are_not_loaded() {
  let path = std::env::temp_dir().join(format!("tessel-limit-{}.tessel", std::process::id()));
  let text = path.to_string_lossy().into_owned();
  let runtime = tokio::runtime::Builder::new_current_thread().build().unwrap();
  std::fs::write(&path, vec![b' '; 1024 * 1024 + 1]).unwrap();
  let error = runtime.block_on(read_text_capped(&text, 1024 * 1024)).unwrap_err();
  assert_eq!(error, format!("Could not read \"{text}\": its content is larger than 1 MB, the most Tessel can open"));
  assert!(runtime.block_on(read_text(&text)).is_ok());
  std::fs::remove_file(&path).unwrap();
}

#[test]
fn text_packed_twice_is_not_unpacked_without_end() {
  assert_eq!(decode_text(&gzip(b"{}")).unwrap(), "{}");
  assert_eq!(decode_text(&gzip(&gzip(b"{}"))).unwrap_err(), "it is not valid UTF-8 text");
}

#[test]
fn a_caller_with_a_smaller_limit_gets_it() {
  let packed = gzip(&vec![b' '; 1024 * 1024 + 1]);
  assert!(decode_text(&packed).is_ok());
  assert_eq!(decode_text_capped(&packed, 1024 * 1024).unwrap_err(), "its content is larger than 1 MB, the most Tessel can open");
}
