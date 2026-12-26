//! File access for the UI's own open/save/import/export flows (`src/bridge/files.ts`) and the native MCP tools.

use std::path::Path;

use base64::Engine;

use crate::shares;

mod atomic;

/// The most text a project or other text file may hold, on disk and unpacked. Tessel cannot write
/// more: a project is saved from one JavaScript string, at most 2^29 characters (1.5 GB as UTF-8) in
/// WebView2 and 2^31 in WebKit, whose project files are nearly all one byte per character.
pub const MAX_TEXT_BYTES: u64 = 2 * 1024 * 1024 * 1024;

fn too_large(max: u64) -> String {
  format!("its content is larger than {} MB, the most Tessel can open", max / (1024 * 1024))
}

pub async fn read_text(path: &str) -> Result<String, String> {
  read_text_capped(path, MAX_TEXT_BYTES).await
}

async fn read_text_capped(path: &str, max: u64) -> Result<String, String> {
  let meta = tokio::fs::metadata(path)
    .await
    .map_err(|e| format!("Could not read \"{path}\": {e}"))?;
  if meta.len() > max {
    return Err(format!("Could not read \"{path}\": {}", too_large(max)));
  }
  let bytes = tokio::fs::read(path)
    .await
    .map_err(|e| format!("Could not read \"{path}\": {e}"))?;
  // Large project files are stored gzip-compressed (see `encode_project`).
  let bytes = gunzip_if_compressed(&bytes, max).map_err(|e| format!("Could not read \"{path}\": {e}"))?;
  String::from_utf8(bytes.into_owned()).map_err(|_| format!("Could not read \"{path}\": it is not valid UTF-8 text"))
}

/// Project files (.tessel) at least this large are written gzip-compressed; smaller ones stay plain JSON text.
pub const COMPRESS_PROJECT_BYTES: usize = 1024 * 1024;

/// The bytes a project file is written as: the JSON text, gzip-compressed when it is large.
pub fn encode_project(text: &str) -> Vec<u8> {
  if text.len() < COMPRESS_PROJECT_BYTES {
    return text.as_bytes().to_vec();
  }
  use std::io::Write;
  let mut encoder = flate2::write::GzEncoder::new(Vec::with_capacity(text.len() / 4), flate2::Compression::new(6));
  // Writing into a Vec cannot fail.
  encoder.write_all(text.as_bytes()).expect("gzip into memory");
  encoder.finish().expect("gzip into memory")
}

/// The bytes unpacked if they are gzip data (magic 1f 8b), else the bytes themselves. Unpacking stops
/// with an error above `max` bytes.
fn gunzip_if_compressed(bytes: &[u8], max: u64) -> Result<std::borrow::Cow<'_, [u8]>, String> {
  if bytes.len() < 2 || bytes[0] != 0x1f || bytes[1] != 0x8b {
    return Ok(std::borrow::Cow::Borrowed(bytes));
  }
  use std::io::Read;
  // A guess only; the buffer grows as needed.
  let mut out = Vec::with_capacity(bytes.len().saturating_mul(4).min(64 * 1024 * 1024));
  flate2::read::MultiGzDecoder::new(bytes)
    .take(max + 1)
    .read_to_end(&mut out)
    .map_err(|e| format!("the compressed data is damaged ({e})"))?;
  if out.len() as u64 > max {
    return Err(too_large(max));
  }
  Ok(std::borrow::Cow::Owned(out))
}

/// Writes a file, creating parent directories as needed. The file then holds the complete new content,
/// or still the old one if writing failed (see `atomic` for the exceptions). Dropping the future does
/// not stop a write that has started.
pub async fn write_bytes(path: &str, bytes: &[u8]) -> Result<(), String> {
  let (path, bytes) = (path.to_string(), bytes.to_vec());
  tokio::task::spawn_blocking(move || {
    write_bytes_blocking(Path::new(&path), &bytes)
  })
  .await
  .map_err(|e| format!("Could not write the file: {e}"))?
}

/// `write_bytes` for callers that are not async. Blocks.
pub fn write_bytes_blocking(path: &Path, bytes: &[u8]) -> Result<(), String> {
  if let Some(parent) = path.parent()
    && !parent.as_os_str().is_empty()
  {
    std::fs::create_dir_all(parent).map_err(|e| format!("Could not create folder \"{}\": {e}", parent.display()))?;
  }
  atomic::write(path, bytes).map_err(|e| format!("Could not write \"{}\": {e}", path.display()))
}

/// Like `write_bytes_blocking`, but never replaces a file: an existing one is an error of kind
/// `AlreadyExists`. The file appears complete or not at all.
pub fn write_new_bytes_blocking(path: &Path, bytes: &[u8]) -> std::io::Result<()> {
  if let Some(parent) = path.parent()
    && !parent.as_os_str().is_empty()
  {
    std::fs::create_dir_all(parent)?;
  }
  atomic::write_new(path, bytes)
}

/// Tries and pauses between them when a settings file cannot be read (a scanner or sync client holds it).
const READ_RETRY_DELAYS_MS: [u64; 5] = [100, 100, 100, 100, 100];

/// A settings file loaded at startup: its value, and why it must not be saved over.
pub struct LoadedJson<T> {
  pub value: T,
  /// Set if the file exists but could not be read. The value is then only a default, and a save would
  /// destroy the real file, so the owner must refuse to save.
  pub unreadable: Option<String>,
}

/// The error a save returns instead of overwriting a file that could not be read at startup.
pub fn refuse_if_unreadable(unreadable: &Option<String>, what: &str) -> Result<(), String> {
  match unreadable {
    Some(reason) => Err(format!("The {what} could not be read at startup ({reason}), so it is not overwritten. Restart Tessel once the file is readable.")),
    None => Ok(()),
  }
}

/// Loads a JSON settings file. Only a missing file (`NotFound`) means "nothing stored yet"; any other
/// read error is retried briefly and, if it stays, reported in `unreadable`. A file that is not valid
/// JSON of the expected shape is kept aside as `<name>.damaged` (see `keep_damaged`).
pub fn load_json<T: serde::de::DeserializeOwned + Default>(file: &Path) -> LoadedJson<T> {
  load_json_with(file, || std::fs::read(file), &READ_RETRY_DELAYS_MS)
}

fn load_json_with<T: serde::de::DeserializeOwned + Default>(
  file: &Path,
  read: impl FnMut() -> std::io::Result<Vec<u8>>,
  delays_ms: &[u64],
) -> LoadedJson<T> {
  match read_with_retry(read, delays_ms) {
    Ok(bytes) => match serde_json::from_slice(&bytes) {
      Ok(value) => LoadedJson { value, unreadable: None },
      Err(error) => {
        // If it cannot be moved aside either, a save would destroy it: refuse like for an unreadable file.
        let unreadable = keep_damaged(file, &error)
          .err()
          .map(|e| format!("it is damaged and could not be kept aside: {e}"));
        LoadedJson { value: T::default(), unreadable }
      }
    },
    Err(e) if e.kind() == std::io::ErrorKind::NotFound => LoadedJson { value: T::default(), unreadable: None },
    Err(e) => {
      log::warn!("\"{}\" could not be read and is left alone: {e}", file.display());
      LoadedJson { value: T::default(), unreadable: Some(e.to_string()) }
    }
  }
}

/// Runs `read` again after each pause while it fails with anything but `NotFound`.
fn read_with_retry(mut read: impl FnMut() -> std::io::Result<Vec<u8>>, delays_ms: &[u64]) -> std::io::Result<Vec<u8>> {
  for delay in delays_ms {
    match read() {
      Err(e) if e.kind() != std::io::ErrorKind::NotFound => std::thread::sleep(std::time::Duration::from_millis(*delay)),
      result => return result,
    }
  }
  read()
}

/// How many `.damaged.<n>` copies of one file `keep_damaged` keeps before it gives up.
const MAX_DAMAGED_COPIES: u32 = 100;

/// Renames a file whose content cannot be understood to `<name>.damaged`, so that the next save does
/// not overwrite it. An earlier `.damaged` file is kept: the first free of `.damaged.1`, `.damaged.2`, ...
/// is used then. An error means the file is still there.
pub fn keep_damaged(file: &Path, error: &dyn std::fmt::Display) -> std::io::Result<()> {
  let with_suffix = |suffix: &str| {
    let mut name = file.as_os_str().to_owned();
    name.push(suffix);
    std::path::PathBuf::from(name)
  };
  log::warn!("\"{}\" is damaged: {error}", file.display());
  // Anything in the way (also a folder) counts as taken, so it is never renamed over.
  let aside = std::iter::once(with_suffix(".damaged"))
    .chain((1..=MAX_DAMAGED_COPIES).map(|number| with_suffix(&format!(".damaged.{number}"))))
    .find(|candidate| candidate.symlink_metadata().is_err());
  let Some(aside) = aside else {
    let error = std::io::Error::new(std::io::ErrorKind::AlreadyExists, "too many damaged copies are already kept");
    log::warn!("It could not be kept aside: {error}");
    return Err(error);
  };
  std::fs::rename(file, &aside).inspect_err(|error| log::warn!("It could not be kept aside: {error}"))
}

/// Whether `name` is that of a temporary file of `write_bytes`.
pub fn is_temporary_file(name: &str) -> bool {
  atomic::is_temp(name)
}

pub fn decode_base64(data: &str) -> Result<Vec<u8>, String> {
  base64::engine::general_purpose::STANDARD
    .decode(data.trim())
    .map_err(|e| format!("Invalid base64 data: {e}"))
}

pub fn encode_base64(bytes: &[u8]) -> String {
  base64::engine::general_purpose::STANDARD.encode(bytes)
}

/// Whether the path leads, or may lead, to another machine or to a device: two separators in front (UNC,
/// `\\.\`, `\\?\UNC\`) or the NT prefix `\??\`; only a verbatim local drive (`\\?\C:\`) is excepted. On
/// Windows merely looking up such a path can send the user's NTLM hash to the server, so a path that comes
/// from the contents of a file must pass this check before the file system sees it. It only looks at the
/// text, the same way on every system (a mapped drive letter counts as local).
pub fn is_remote_path(path: &str) -> bool {
  let bytes = path.as_bytes();
  let separator = |i: usize| matches!(bytes.get(i), Some(b'/' | b'\\'));
  if separator(0) && bytes.get(1..3) == Some(b"??".as_slice()) && separator(3) {
    return true;
  }
  if !(separator(0) && separator(1)) {
    return false;
  }
  !matches!(path.strip_prefix(r"\\?\").map(str::as_bytes), Some([drive, b':', b'\\', ..]) if drive.is_ascii_alphabetic())
}

/// Lower-case file extension without the dot, or an empty string.
pub fn extension(path: &str) -> String {
  Path::new(path)
    .extension()
    .map(|e| e.to_string_lossy().to_ascii_lowercase())
    .unwrap_or_default()
}

/// 3D formats `import.file` reads, by extension.
pub const IMPORT_EXTENSIONS: [&str; 6] = ["glb", "gltf", "obj", "stl", "ply", "fbx"];
/// 3D formats `export.file` writes, by extension.
/// `json` is a Minecraft Java block/item model (Minecraft documents only).
pub const EXPORT_EXTENSIONS: [&str; 7] = ["glb", "gltf", "obj", "stl", "ply", "usdz", "json"];
/// Images that can become textures.
pub const IMAGE_EXTENSIONS: [&str; 4] = ["png", "jpg", "jpeg", "webp"];
/// Largest file that is read for import: 192 MB, which is 256 MB as base64 (the limit of `import.file`).
pub const MAX_IMPORT_BYTES: u64 = 192 * 1024 * 1024;

/// Reads a file for import, refusing files above the import limit before loading them.
pub async fn read_bytes_limited(path: &str) -> Result<Vec<u8>, String> {
  read_bytes_capped(path, MAX_IMPORT_BYTES, "import").await
}

/// Reads a file of at most `max` bytes; the size is checked before anything is loaded.
pub async fn read_bytes_capped(path: &str, max: u64, purpose: &str) -> Result<Vec<u8>, String> {
  let meta = tokio::fs::metadata(path)
    .await
    .map_err(|e| format!("Could not read \"{path}\": {e}"))?;
  if !meta.is_file() {
    return Err(format!("\"{path}\" is not a file"));
  }
  if meta.len() > max {
    const MB: f64 = 1024.0 * 1024.0;
    return Err(format!(
      "\"{path}\" is too large to {purpose}: {:.1} MB, the limit is {} MB.",
      meta.len() as f64 / MB,
      max / (1024 * 1024)
    ));
  }
  tokio::fs::read(path)
    .await
    .map_err(|e| format!("Could not read \"{path}\": {e}"))
}

/// Text of a file an AI client or a script wrote: UTF-8 with or without a byte order mark, or
/// UTF-16 with one (what Windows PowerShell 5 writes by default).
pub fn decode_text(bytes: &[u8]) -> Result<String, String> {
  decode_text_capped(bytes, MAX_TEXT_BYTES)
}

/// `decode_text` for a caller with its own limit: compressed data is unpacked up to `max` bytes.
pub fn decode_text_capped(bytes: &[u8], max: u64) -> Result<String, String> {
  // A compressed project file (see `encode_project`).
  // Unpacked once only, so data packed over and over cannot recurse without end.
  if bytes.starts_with(&[0x1f, 0x8b]) {
    return decode_plain_text(&gunzip_if_compressed(bytes, max)?);
  }
  decode_plain_text(bytes)
}

fn decode_plain_text(bytes: &[u8]) -> Result<String, String> {
  let utf16 = |bytes: &[u8], unit: fn([u8; 2]) -> u16| {
    let (pairs, rest) = bytes.as_chunks::<2>();
    if !rest.is_empty() {
      return Err("it is not valid UTF-16 text".to_string());
    }
    let units: Vec<u16> = pairs.iter().map(|pair| unit(*pair)).collect();
    String::from_utf16(&units).map_err(|_| "it is not valid UTF-16 text".to_string())
  };
  match bytes {
    [0xef, 0xbb, 0xbf, rest @ ..] => std::str::from_utf8(rest).map(str::to_string).map_err(|_| "it is not valid UTF-8 text".into()),
    [0xff, 0xfe, rest @ ..] => utf16(rest, u16::from_le_bytes),
    [0xfe, 0xff, rest @ ..] => utf16(rest, u16::from_be_bytes),
    _ => std::str::from_utf8(bytes).map(str::to_string).map_err(|_| "it is not valid UTF-8 text".into()),
  }
}

/// A file name that came from the document (or from the webview) as a plain name inside one folder:
/// no path separators or drive letters, no characters Windows forbids, no leading or trailing dots.
/// None if nothing usable is left.
pub fn safe_file_name(name: &str) -> Option<String> {
  const FORBIDDEN: &str = "<>:\"/\\|?*";
  let cleaned: String = name
    .chars()
    .map(|c| if c.is_control() || c.is_whitespace() || FORBIDDEN.contains(c) { '_' } else { c })
    .collect();
  let cleaned = cleaned.trim_matches(|c| c == '.' || c == '_');
  let stem = cleaned.split('.').next().unwrap_or_default().to_ascii_lowercase();
  let reserved = matches!(stem.as_str(), "con" | "prn" | "aux" | "nul")
    || (stem.len() == 4
      && (stem.starts_with("com") || stem.starts_with("lpt"))
      && stem.ends_with(|c: char| c.is_ascii_digit()));
  if cleaned.is_empty() || reserved { None } else { Some(cleaned.to_string()) }
}

/// One side file of an OBJ export (a texture image).
#[derive(Debug, Clone, serde::Deserialize)]
pub struct SideFile {
  pub name: String,
  pub base64: String,
}

/// Writes an OBJ export: the .obj at `path`, and next to it the material library and the texture
/// images. Side file names are sanitised and must be an .mtl or an image, so nothing can be written
/// outside the folder of the .obj or over other kinds of files. Returns the names written, .obj first.
pub async fn write_obj_bundle(
  path: &str,
  text: &str,
  mtl_name: &str,
  mtl: &str,
  images: &[SideFile],
) -> Result<Vec<String>, String> {
  let folder = Path::new(path).parent().unwrap_or(Path::new(""));
  let obj_name = Path::new(path)
    .file_name()
    .map(|n| n.to_string_lossy().into_owned())
    .unwrap_or_default();

  let side_path = |name: &str, allowed: &[&str]| -> Result<(String, String), String> {
    let safe = safe_file_name(name).ok_or_else(|| format!("\"{name}\" is not a usable file name"))?;
    if !allowed.contains(&extension(&safe).as_str()) {
      return Err(format!("The side file \"{name}\" must end in .{}", allowed.join(" or .")));
    }
    Ok((folder.join(&safe).to_string_lossy().into_owned(), safe))
  };

  // Validate everything before the first write.
  let (mtl_path, mtl_file) = side_path(mtl_name, &["mtl"])?;
  let mut decoded = Vec::with_capacity(images.len());
  for image in images {
    let (image_path, image_file) = side_path(&image.name, &IMAGE_EXTENSIONS)?;
    decoded.push((image_path, image_file, decode_base64(&image.base64)?));
  }

  write_bytes(path, text.as_bytes()).await?;
  write_bytes(&mtl_path, mtl.as_bytes()).await?;
  let mut written = vec![obj_name, mtl_file];
  for (image_path, image_file, bytes) in decoded {
    write_bytes(&image_path, &bytes).await?;
    written.push(image_file);
  }
  Ok(written)
}

/// MIME type and pixel size of a PNG, JPEG or WebP file, read from its header.
pub fn image_info(b: &[u8]) -> Option<(&'static str, u32, u32)> {
  let be16 = |i: usize| b.get(i..i + 2).map(|s| u32::from(u16::from_be_bytes([s[0], s[1]])));
  let be32 = |i: usize| b.get(i..i + 4).map(|s| u32::from_be_bytes([s[0], s[1], s[2], s[3]]));
  let le16 = |i: usize| b.get(i..i + 2).map(|s| u32::from(u16::from_le_bytes([s[0], s[1]])));
  let le24 = |i: usize| b.get(i..i + 3).map(|s| u32::from(s[0]) | u32::from(s[1]) << 8 | u32::from(s[2]) << 16);

  if b.starts_with(&[0x89, b'P', b'N', b'G', 0x0d, 0x0a, 0x1a, 0x0a]) {
    return Some(("image/png", be32(16)?, be32(20)?));
  }
  if b.starts_with(&[0xff, 0xd8, 0xff]) {
    let mut i = 2;
    while i + 4 <= b.len() {
      if b[i] != 0xff {
        return None;
      }
      let marker = b[i + 1];
      match marker {
        0xff => i += 1,
        // SOF0..SOF15 except DHT, JPG and DAC carry the frame size.
        0xc0..=0xcf if !matches!(marker, 0xc4 | 0xc8 | 0xcc) => return Some(("image/jpeg", be16(i + 7)?, be16(i + 5)?)),
        // Markers without a length field.
        0x01 | 0xd0..=0xd8 => i += 2,
        _ => i += 2 + be16(i + 2)? as usize,
      }
    }
    return None;
  }
  if b.starts_with(b"RIFF") && b.get(8..12) == Some(b"WEBP".as_slice()) {
    return match b.get(12..16)? {
      b"VP8X" => Some(("image/webp", le24(24)? + 1, le24(27)? + 1)),
      b"VP8 " => Some(("image/webp", le16(26)? & 0x3fff, le16(28)? & 0x3fff)),
      b"VP8L" => {
        let bits = b.get(21..25).map(|s| u32::from_le_bytes([s[0], s[1], s[2], s[3]]))?;
        Some(("image/webp", (bits & 0x3fff) + 1, ((bits >> 14) & 0x3fff) + 1))
      }
      _ => None,
    };
  }
  None
}

/// The webview may only touch the file types the editor works with, whatever path it is handed
/// (a document's file path can be set through MCP).
/// Text files the save dialogs write: projects, glTF, Minecraft models and texture `.mcmeta` files.
pub const TEXT_EXPORT_EXTENSIONS: [&str; 4] = ["tessel", "gltf", "json", "mcmeta"];

fn require_extension(path: &str, allowed: &[&str]) -> Result<(), String> {
  if allowed.contains(&extension(path).as_str()) {
    Ok(())
  } else {
    Err(format!("\"{path}\" must end in .{}", allowed.join(" or .")))
  }
}

/// Largest Minecraft model file that is read (models are small text files).
pub const MAX_JAVA_MODEL_BYTES: u64 = 16 * 1024 * 1024;
/// Largest texture image of a Minecraft model that is read.
pub const MAX_JAVA_TEXTURE_BYTES: u64 = 16 * 1024 * 1024;

/// Splits `namespace:path` (namespace minecraft when absent); None for ids that try to leave their folder or
/// whose namespace has other characters than Minecraft allows (`a-z 0-9 _ . -`).
pub fn split_location(location: &str) -> Option<(&str, &str)> {
  let (namespace, path) = match location.split_once(':') {
    Some((ns, rest)) => (if ns.is_empty() { "minecraft" } else { ns }, rest),
    None => ("minecraft", location),
  };
  let safe = |part: &str| !part.is_empty() && part != "." && part != ".." && !part.contains(['\\', ':']);
  let named = namespace.bytes().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b"_.-".contains(&b));
  (named && safe(namespace) && path.split('/').all(safe)).then_some((namespace, path))
}

/// Where the image of a texture location (`namespace:folder/name`) of a model at `model_path` may be:
/// in the resource pack the model is part of (`.../assets/<namespace>/textures/<folder>/<name>.png`),
/// else next to the model (`<name>.png`, then `<folder>/<name>.png`). Locations that try to leave
/// those folders (`..`, absolute paths, drive letters) have no candidates.
pub fn java_texture_candidates(model_path: &Path, location: &str) -> Vec<std::path::PathBuf> {
  let Some((namespace, texture_path)) = split_location(location) else {
    return Vec::new();
  };
  let file = format!("{texture_path}.png");
  let mut candidates = Vec::new();
  if let Some(assets) = model_path.ancestors().find(|dir| dir.file_name().is_some_and(|n| n.eq_ignore_ascii_case("assets"))) {
    candidates.push(assets.join(namespace).join("textures").join(&file));
  }
  if let Some(dir) = model_path.parent() {
    let name = texture_path.rsplit('/').next().unwrap_or(texture_path);
    candidates.push(dir.join(format!("{name}.png")));
    if texture_path.contains('/') {
      candidates.push(dir.join(&file));
    }
  }
  candidates
}

/// For a `<model>.factory.json` path (any case): the file name of the model it belongs to, `<model>.json`.
/// Such files hold machine data that Tessel does not support; they are neither opened nor written.
pub fn factory_model_name(path: &str) -> Option<String> {
  const SUFFIX: &str = ".factory.json";
  if !path.to_ascii_lowercase().ends_with(SUFFIX) {
    return None;
  }
  let name = Path::new(path).file_name()?.to_string_lossy();
  Some(format!("{}.json", &name[..name.len() - SUFFIX.len()]))
}

/// Reads a Minecraft Java model and the PNG images of its textures that can be found (see
/// `java_texture_candidates`). Returns `{ json, images: { location: { data, width, height } }, missing }`.
pub async fn read_java_model(path: &str) -> Result<serde_json::Value, String> {
  if let Some(model) = factory_model_name(path) {
    return Err(format!("\"{path}\" is the machine data of a factory model, which Tessel no longer supports. Open the model \"{model}\" instead."));
  }
  let bytes = read_bytes_capped(path, MAX_JAVA_MODEL_BYTES, "open").await?;
  let json = decode_text_capped(&bytes, MAX_JAVA_MODEL_BYTES).map_err(|e| format!("\"{path}\" cannot be read: {e}"))?;
  let model: serde_json::Value =
    serde_json::from_str(json.trim_start_matches('\u{feff}')).map_err(|e| format!("\"{path}\" is not valid JSON: {e}"))?;
  let mut images = serde_json::Map::new();
  let mut missing: Vec<String> = Vec::new();
  if let Some(textures) = model.get("textures").and_then(serde_json::Value::as_object) {
    // An entry is a location or an object with the location as "sprite".
    for location in textures.values().filter_map(|entry| entry.get("sprite").unwrap_or(entry).as_str()) {
      if location.starts_with('#') || images.contains_key(location) || missing.iter().any(|m| m == location) {
        continue;
      }
      let mut found = None;
      for candidate in java_texture_candidates(Path::new(path), location) {
        let Ok(bytes) = read_bytes_capped(&candidate.to_string_lossy(), MAX_JAVA_TEXTURE_BYTES, "open").await else {
          continue;
        };
        if let Some(("image/png", width, height)) = image_info(&bytes) {
          found = Some(serde_json::json!({ "data": encode_base64(&bytes), "width": width, "height": height }));
          break;
        }
      }
      match found {
        Some(image) => {
          images.insert(location.to_string(), image);
        }
        None => missing.push(location.to_string()),
      }
    }
  }
  Ok(serde_json::json!({ "json": json, "images": images, "missing": missing }))
}

/// Reads a Minecraft Java model (.json) with the texture images found in its resource pack.
#[tauri::command]
pub async fn read_java_model_file(path: String) -> Result<serde_json::Value, String> {
  require_extension(&path, &["json"])?;
  read_java_model(&path).await
}

/// Text files the frontend reads itself: projects and .json models.
pub const TEXT_READ_EXTENSIONS: [&str; 2] = ["tessel", "json"];

#[tauri::command]
pub async fn read_text_file(path: String) -> Result<String, String> {
  require_extension(&path, &TEXT_READ_EXTENSIONS)?;
  read_text(&path).await
}

/// `read_text_file` for a path the user did not pick but that stands in a file (linked assets): it
/// refuses network and device paths (`is_remote_path`) outside the shares the user chose (`shares`).
#[tauri::command]
pub async fn read_linked_text_file(path: String) -> Result<String, String> {
  require_extension(&path, &TEXT_READ_EXTENSIONS)?;
  shares::chosen().check(&path)?;
  read_text(&path).await
}

/// Reads a 3D file for the UI's import flow and returns it as base64.
#[tauri::command]
pub async fn read_binary_file(path: String) -> Result<String, String> {
  require_extension(&path, &IMPORT_EXTENSIONS)?;
  Ok(encode_base64(&read_bytes_limited(&path).await?))
}

#[tauri::command]
pub async fn write_text_file(path: String, contents: String) -> Result<(), String> {
  // .mcmeta: the animation file Minecraft reads next to an exported texture (`name.png.mcmeta`).
  require_extension(&path, &TEXT_EXPORT_EXTENSIONS)?;
  if extension(&path) == "tessel" {
    return write_bytes(&path, &encode_project(&contents)).await;
  }
  write_bytes(&path, contents.as_bytes()).await
}

/// Colour palettes: `.gpl` GIMP, `.txt` Paint.NET, `.hex` hex list. A list and a command of their own, so that
/// saving a project (whose path MCP can set) can never overwrite a `.txt` file.
const PALETTE_EXTENSIONS: [&str; 3] = ["gpl", "txt", "hex"];

#[tauri::command]
pub async fn write_palette_file(path: String, contents: String) -> Result<(), String> {
  require_extension(&path, &PALETTE_EXTENSIONS)?;
  write_bytes(&path, contents.as_bytes()).await
}

/// Which of these linked paths `read_linked_text_file` and `project_file_times` leave alone, so that the editor
/// can say why an asset does not reload. Looks at the text only.
#[tauri::command]
pub fn refused_paths(paths: Vec<String>) -> Vec<bool> {
  let shares = shares::chosen();
  paths.iter().map(|path| shares.refuses(path)).collect()
}

/// Modification times (ms since 1970) of .tessel files, null for a file that is missing or unreadable, or on a
/// refused network or device path (not looked at, see `refused_paths`). The editor polls them to reload linked
/// assets when their file changes.
#[tauri::command]
pub async fn project_file_times(paths: Vec<String>) -> Result<Vec<Option<u64>>, String> {
  let shares = shares::chosen();
  let mut times = Vec::with_capacity(paths.len());
  for path in &paths {
    require_extension(path, &["tessel"])?;
    if shares.refuses(path) {
      times.push(None);
      continue;
    }
    let time = tokio::fs::metadata(path)
      .await
      .ok()
      .and_then(|meta| meta.modified().ok())
      .and_then(|modified| modified.duration_since(std::time::UNIX_EPOCH).ok())
      .map(|duration| duration.as_millis() as u64);
    times.push(time);
  }
  Ok(times)
}

#[tauri::command]
pub async fn write_binary_file(path: String, base64: String) -> Result<(), String> {
  // 3D exports and rendered images (the save dialogs of `src/bridge/files.ts`).
  require_extension(&path, &["glb", "stl", "ply", "usdz", "png", "jpg", "jpeg", "webp"])?;
  write_bytes(&path, &decode_base64(&base64)?).await
}

/// Writes an OBJ export with its material library and texture images next to it.
#[tauri::command]
pub async fn write_obj_export(
  path: String,
  text: String,
  mtl_name: String,
  mtl: String,
  files: Vec<SideFile>,
) -> Result<Vec<String>, String> {
  require_extension(&path, &["obj"])?;
  write_obj_bundle(&path, &text, &mtl_name, &mtl, &files).await
}

#[cfg(test)]
mod size_limit_tests;

#[cfg(test)]
mod tests {
  use super::*;
  use crate::testing::{TempDir, refused_spelling};

  #[derive(Debug, Default, PartialEq, serde::Deserialize)]
  struct Sample {
    #[serde(default)]
    value: u32,
  }

  #[test]
  fn a_missing_settings_file_loads_as_the_default() {
    let dir = TempDir::new("load-json-missing");
    let loaded = load_json::<Sample>(&dir.0.join("none.json"));
    assert_eq!(loaded.value, Sample::default());
    assert_eq!(loaded.unreadable, None);
  }

  #[test]
  fn a_readable_settings_file_is_loaded() {
    let dir = TempDir::new("load-json-ok");
    let file = dir.0.join("s.json");
    std::fs::write(&file, br#"{ "value": 7 }"#).unwrap();
    assert_eq!(load_json::<Sample>(&file).value, Sample { value: 7 });
  }

  #[test]
  fn a_file_that_cannot_be_read_is_not_an_empty_one() {
    let dir = TempDir::new("load-json-unreadable");
    // A folder in place of the file: reading fails with something other than NotFound.
    let file = dir.0.join("s.json");
    std::fs::create_dir(&file).unwrap();
    let loaded = load_json_with::<Sample>(&file, || std::fs::read(&file), &[1, 1]);
    assert!(loaded.unreadable.is_some());
    assert!(refuse_if_unreadable(&loaded.unreadable, "settings file").unwrap_err().contains("not overwritten"));
    assert!(refuse_if_unreadable(&None, "settings file").is_ok());
    assert!(file.is_dir(), "the unreadable file is left alone");
  }

  #[test]
  fn a_damaged_file_that_cannot_be_kept_aside_is_not_overwritten() {
    let dir = TempDir::new("load-json-damaged-stuck");
    let file = dir.0.join("s.json");
    std::fs::write(&file, b"{ not json").unwrap();
    // Every name for a damaged copy is taken: it cannot be moved aside.
    std::fs::create_dir(dir.0.join("s.json.damaged")).unwrap();
    for number in 1..=MAX_DAMAGED_COPIES {
      std::fs::create_dir(dir.0.join(format!("s.json.damaged.{number}"))).unwrap();
    }
    let loaded = load_json::<Sample>(&file);
    assert!(loaded.unreadable.is_some_and(|reason| reason.contains("could not be kept aside")));
    assert_eq!(std::fs::read(&file).unwrap(), b"{ not json");
  }

  #[test]
  fn a_second_damaged_file_does_not_replace_the_first() {
    let dir = TempDir::new("load-json-damaged-twice");
    let file = dir.0.join("s.json");
    std::fs::write(&file, b"{ first").unwrap();
    assert_eq!(load_json::<Sample>(&file).unreadable, None);
    std::fs::write(&file, b"{ second").unwrap();
    assert_eq!(load_json::<Sample>(&file).unreadable, None);
    std::fs::write(&file, b"{ third").unwrap();
    assert_eq!(load_json::<Sample>(&file).unreadable, None);
    assert!(!file.exists());
    assert_eq!(std::fs::read(dir.0.join("s.json.damaged")).unwrap(), b"{ first");
    assert_eq!(std::fs::read(dir.0.join("s.json.damaged.1")).unwrap(), b"{ second");
    assert_eq!(std::fs::read(dir.0.join("s.json.damaged.2")).unwrap(), b"{ third");
  }

  #[test]
  fn a_transient_read_error_is_retried() {
    let dir = TempDir::new("load-json-retry");
    let file = dir.0.join("s.json");
    let mut failures = 2;
    let read = || {
      if failures > 0 {
        failures -= 1;
        return Err(std::io::Error::from(std::io::ErrorKind::PermissionDenied));
      }
      Ok(br#"{ "value": 3 }"#.to_vec())
    };
    let loaded = load_json_with::<Sample>(&file, read, &[1, 1, 1]);
    assert_eq!((loaded.value, loaded.unreadable), (Sample { value: 3 }, None));
  }

  #[test]
  fn a_missing_file_is_not_retried() {
    let dir = TempDir::new("load-json-no-retry");
    let mut calls = 0;
    let read = || {
      calls += 1;
      Err::<Vec<u8>, _>(std::io::Error::from(std::io::ErrorKind::NotFound))
    };
    let loaded = load_json_with::<Sample>(&dir.0.join("s.json"), read, &[1, 1, 1]);
    assert_eq!(loaded.unreadable, None);
    assert_eq!(calls, 1);
  }

  #[test]
  fn new_bytes_are_written_without_replacing() {
    let dir = TempDir::new("write-new-blocking");
    let path = dir.0.join("sub").join("a.bin");
    write_new_bytes_blocking(&path, b"one").unwrap();
    assert_eq!(write_new_bytes_blocking(&path, b"two").unwrap_err().kind(), std::io::ErrorKind::AlreadyExists);
    assert_eq!(std::fs::read(&path).unwrap(), b"one");
  }

  #[test]
  fn large_project_files_are_gzipped_and_read_back() {
    // Small files stay plain text.
    assert_eq!(encode_project("{\"a\":1}"), b"{\"a\":1}");
    // Large ones are gzip data that every reader unpacks again.
    let big = format!("{{\"objects\":[{}]}}", vec!["{\"x\":1.25}"; 200_000].join(","));
    let packed = encode_project(&big);
    assert_eq!(&packed[..2], &[0x1f, 0x8b]);
    assert!(packed.len() < big.len() / 10, "{} of {}", packed.len(), big.len());
    assert_eq!(decode_text(&packed).unwrap(), big);
    let dir = std::env::temp_dir().join(format!("tessel-gzip-{}", std::process::id()));
    std::fs::create_dir_all(&dir).unwrap();
    let path = dir.join("big.tessel").to_string_lossy().into_owned();
    std::fs::write(&path, &packed).unwrap();
    let rt = tokio::runtime::Builder::new_current_thread().enable_all().build().unwrap();
    assert_eq!(rt.block_on(read_text(&path)).unwrap(), big);
    let times = rt.block_on(project_file_times(vec![path.clone(), dir.join("missing.tessel").to_string_lossy().into_owned()])).unwrap();
    assert!(times[0].is_some() && times[1].is_none());
    assert!(rt.block_on(project_file_times(vec![dir.join("x.png").to_string_lossy().into_owned()])).is_err());
    let _ = std::fs::remove_dir_all(&dir);
    // Damaged gzip data is an error, not garbage text.
    assert!(decode_text(&[0x1f, 0x8b, 1, 2, 3]).is_err());
  }

  #[test]
  fn file_names_from_the_document_are_made_safe() {
    assert_eq!(safe_file_name("scene_wood.png").as_deref(), Some("scene_wood.png"));
    assert_eq!(safe_file_name("..\\..\\Windows\\evil.png").as_deref(), Some("Windows_evil.png"));
    assert_eq!(safe_file_name("../../etc/passwd").as_deref(), Some("etc_passwd"));
    assert_eq!(safe_file_name("C:\\boot.mtl").as_deref(), Some("C__boot.mtl"));
    assert_eq!(safe_file_name("a b\tc.mtl").as_deref(), Some("a_b_c.mtl"));
    assert_eq!(safe_file_name("Größe.png").as_deref(), Some("Größe.png"));
    assert_eq!(safe_file_name(".."), None);
    assert_eq!(safe_file_name(""), None);
    assert_eq!(safe_file_name("con.png"), None);
    assert_eq!(safe_file_name("LPT1.mtl"), None);
    assert_eq!(safe_file_name("compost.png").as_deref(), Some("compost.png"));
  }

  #[test]
  fn extensions_are_checked_case_insensitively() {
    assert!(require_extension("C:\\a\\b.GLB", &IMPORT_EXTENSIONS).is_ok());
    assert!(require_extension("C:\\a\\b.exe", &IMPORT_EXTENSIONS).is_err());
    assert!(require_extension("C:\\a\\glb", &IMPORT_EXTENSIONS).is_err());
    assert!(require_extension("C:\\pack\\fire.png.mcmeta", &TEXT_EXPORT_EXTENSIONS).is_ok());
    assert!(require_extension("C:\\pack\\fire.png", &TEXT_EXPORT_EXTENSIONS).is_err());
    assert!(require_extension("C:\\a\\b.usdz", &EXPORT_EXTENSIONS).is_ok());
    assert!(require_extension("C:\\a\\b.TESSEL", &TEXT_READ_EXTENSIONS).is_ok());
    assert!(require_extension("C:\\a\\b.exe", &TEXT_READ_EXTENSIONS).is_err());
  }

  #[test]
  fn palettes_have_extensions_of_their_own() {
    for palette in ["C:\\a\\palette.gpl", "C:\\a\\palette.TXT", "/home/a/palette.hex"] {
      assert!(require_extension(palette, &PALETTE_EXTENSIONS).is_ok());
      assert!(require_extension(palette, &TEXT_EXPORT_EXTENSIONS).is_err());
    }
    for other in ["a.tessel", "a.json", "a.exe"] {
      assert!(require_extension(other, &PALETTE_EXTENSIONS).is_err());
    }
  }

  #[test]
  fn palette_files_are_written_and_other_files_refused() {
    let runtime = tokio::runtime::Builder::new_current_thread().build().unwrap();
    runtime.block_on(async {
      let dir = std::env::temp_dir().join(format!("tessel-palette-{}", std::process::id()));
      let path = |name: &str| dir.join(name).to_string_lossy().into_owned();

      write_palette_file(path("a.gpl"), "GIMP Palette\n".into()).await.unwrap();
      assert_eq!(std::fs::read_to_string(dir.join("a.gpl")).unwrap(), "GIMP Palette\n");
      assert!(write_palette_file(path("a.tessel"), "x".into()).await.is_err());
      assert!(!dir.join("a.tessel").exists());
      std::fs::remove_dir_all(&dir).unwrap();
    });
  }

  #[test]
  fn network_and_device_paths_are_recognised_on_every_system() {
    let remote = [
      r"\\server\share\a.png",
      "//server/share/a.png",
      r"\/server\share",
      r"/\server/share",
      r"\\\server\share",
      "///server/share",
      r"\\server",
      r"\\.\pipe\x",
      r"\\.\C:\a.png",
      "//./C:/a.png",
      r"\\?\UNC\server\share",
      r"\\?\unc\server\share",
      r"\\?\GLOBALROOT\Device\Mup\server\share",
      r"\\?\Volume{0}\a.png",
      r"\\?\C:a.png",
      "//?/C:/a.png",
      r"\??\C:\a.png",
      r"\??\UNC\server\share",
      "/??/UNC/server/share",
    ];
    for path in remote {
      assert!(is_remote_path(path), "{path}");
    }
    let local = [
      "",
      "a.png",
      "../x.png",
      r"..\textures\x.png",
      "a//b.png",
      "/home/me/a.png",
      r"\Users\me\a.png",
      r"C:\textures\a.png",
      "C:/textures/a.png",
      r"Z:\mapped\a.png",
      r"\\?\C:\textures\a.png",
      r"\\?\d:\a.png",
      "??/a.png",
    ];
    for path in local {
      assert!(!is_remote_path(path), "{path}");
    }
  }

  #[test]
  fn linked_files_are_not_read_from_remote_paths() {
    let runtime = tokio::runtime::Builder::new_current_thread().enable_all().build().unwrap();
    runtime.block_on(async {
      let dir = std::env::temp_dir().join(format!("tessel-linked-{}", std::process::id()));
      std::fs::create_dir_all(&dir).unwrap();
      let path = dir.join("a.tessel").to_string_lossy().into_owned();
      std::fs::write(&path, "{}").unwrap();
      assert_eq!(read_linked_text_file(path.clone()).await.unwrap(), "{}");
      assert!(read_linked_text_file(dir.join("a.exe").to_string_lossy().into_owned()).await.unwrap_err().contains("must end in"));

      let refused = refused_spelling(&path);
      assert!(read_linked_text_file(refused.clone()).await.unwrap_err().contains("network"));
      assert_eq!(project_file_times(vec![refused.clone()]).await.unwrap(), [None]);
      assert_eq!(refused_paths(vec![refused.clone(), path.clone()]), [true, false]);
      // A file the user picked is read as before.
      assert_eq!(read_text_file(refused).await.unwrap(), "{}");
      std::fs::remove_dir_all(&dir).unwrap();
    });
  }

  #[test]
  fn java_locations_stay_inside_the_pack() {
    assert_eq!(split_location("block/stone"), Some(("minecraft", "block/stone")));
    assert_eq!(split_location(":block/stone"), Some(("minecraft", "block/stone")));
    assert_eq!(split_location("my_mod.a-1:gear"), Some(("my_mod.a-1", "gear")));
    let refused = [
      "//server/share:block/x",
      "a/b:x",
      r"a\b:x",
      "..:x",
      ".:x",
      "Mod:x",
      "a b:x",
      "??:x",
      "mod:../x",
      "mod://server/share",
      r"mod:\\server\share",
      "mod:C:/x",
      "mod:a//b",
      "mod:",
    ];
    for location in refused {
      assert_eq!(split_location(location), None, "{location}");
      assert!(java_texture_candidates(Path::new("/p/assets/minecraft/models/a.json"), location).is_empty(), "{location}");
    }
  }

  #[test]
  fn java_textures_are_looked_up_in_the_resource_pack() {
    let model = Path::new("/packs/p/assets/mymod/models/block/gear.json");
    assert_eq!(
      java_texture_candidates(model, "mymod:block/gear"),
      [
        Path::new("/packs/p/assets/mymod/textures/block/gear.png").to_path_buf(),
        Path::new("/packs/p/assets/mymod/models/block/gear.png").to_path_buf(),
        Path::new("/packs/p/assets/mymod/models/block/block/gear.png").to_path_buf(),
      ]
    );
    assert_eq!(java_texture_candidates(model, "block/stone")[0], Path::new("/packs/p/assets/minecraft/textures/block/stone.png"));
    let loose = Path::new("/models/gear.json");
    assert_eq!(java_texture_candidates(loose, "item/gear"), [Path::new("/models/gear.png"), Path::new("/models/item/gear.png")]);
    assert!(java_texture_candidates(model, "../../secret").is_empty());
    assert!(java_texture_candidates(model, "mymod:block/../../x").is_empty());
    assert!(java_texture_candidates(model, "..:block/x").is_empty());
    assert!(java_texture_candidates(model, "block/C:\\x").is_empty());
  }

  #[test]
  fn java_models_are_read_with_their_textures() {
    let runtime = tokio::runtime::Builder::new_current_thread().build().unwrap();
    runtime.block_on(async {
      let dir = std::env::temp_dir().join(format!("tessel-java-{}", std::process::id()));
      let models = dir.join("assets").join("minecraft").join("models").join("block");
      let textures = dir.join("assets").join("minecraft").join("textures").join("block");
      std::fs::create_dir_all(&models).unwrap();
      std::fs::create_dir_all(&textures).unwrap();
      let mut png = vec![0x89, b'P', b'N', b'G', 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, b'I', b'H', b'D', b'R'];
      png.extend([0, 0, 0, 16, 0, 0, 0, 32, 8, 6, 0, 0, 0]);
      std::fs::write(textures.join("stone.png"), &png).unwrap();
      let model = models.join("thing.json");
      std::fs::write(&model, r##"{"textures": {"0": "block/stone", "1": "block/nope", "particle": "#0"}}"##).unwrap();
      let objects = models.join("objects.json");
      let entries = r##"{"textures": {"a": {"sprite": "block/stone", "force_translucent": true}, "b": {"sprite": "#a"}, "c": 5}}"##;
      std::fs::write(&objects, entries).unwrap();
      let read_objects = read_java_model(&objects.to_string_lossy()).await.unwrap();
      assert_eq!(read_objects["images"]["block/stone"]["width"], 16);
      assert_eq!(read_objects["missing"], serde_json::json!([]));
      let read = read_java_model(&model.to_string_lossy()).await.unwrap();
      assert_eq!(read["images"]["block/stone"]["width"], 16);
      assert_eq!(read["images"]["block/stone"]["height"], 32);
      assert_eq!(read["missing"], serde_json::json!(["block/nope"]));
      assert!(read["json"].as_str().unwrap().contains("block/nope"));
      std::fs::remove_dir_all(&dir).unwrap();
    });
  }

  #[test]
  fn factory_sidecars_are_refused_as_models() {
    let runtime = tokio::runtime::Builder::new_current_thread().build().unwrap();
    runtime.block_on(async {
      let dir = std::env::temp_dir().join(format!("tessel-sidecar-{}", std::process::id()));
      std::fs::create_dir_all(&dir).unwrap();
      std::fs::write(dir.join("gear.json"), "{}").unwrap();
      std::fs::write(dir.join("gear.factory.json"), r#"{"schema_version":1}"#).unwrap();

      let sidecar = dir.join("gear.factory.json").to_string_lossy().into_owned();
      let message = read_java_model_file(sidecar.clone()).await.unwrap_err();
      assert_eq!(
        message,
        format!("\"{sidecar}\" is the machine data of a factory model, which Tessel no longer supports. Open the model \"gear.json\" instead.")
      );

      // The model next to it is read as a plain model.
      let read = read_java_model_file(dir.join("gear.json").to_string_lossy().into_owned()).await.unwrap();
      assert_eq!(read, serde_json::json!({ "json": "{}", "images": {}, "missing": [] }));
      std::fs::remove_dir_all(&dir).unwrap();
    });
    assert_eq!(factory_model_name("/x/Gear.Factory.JSON").as_deref(), Some("Gear.json"));
    assert_eq!(factory_model_name("/x/factory.json"), None);
  }

  #[test]
  fn image_sizes_come_from_the_headers() {
    let mut png = vec![0x89, b'P', b'N', b'G', 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, b'I', b'H', b'D', b'R'];
    png.extend([0, 0, 1, 0, 0, 0, 0, 64, 8, 2, 0, 0, 0]);
    assert_eq!(image_info(&png), Some(("image/png", 256, 64)));
    let jpeg = [0xff, 0xd8, 0xff, 0xe0, 0, 4, 0, 0, 0xff, 0xc0, 0, 11, 8, 0, 3, 0, 5, 3, 0, 0, 0];
    assert_eq!(image_info(&jpeg), Some(("image/jpeg", 5, 3)));
    let mut webp = b"RIFF\0\0\0\0WEBPVP8X\x0a\0\0\0\0\0\0\0".to_vec();
    webp.extend([9, 0, 0, 4, 0, 0]);
    assert_eq!(image_info(&webp), Some(("image/webp", 10, 5)));
    assert_eq!(image_info(b"GIF89a"), None);
    assert_eq!(image_info(&png[..12]), None);
  }

  #[test]
  fn obj_side_files_stay_in_the_folder() {
    let runtime = tokio::runtime::Builder::new_current_thread().build().unwrap();
    runtime.block_on(async {
      let dir = std::env::temp_dir().join(format!("tessel-test-{}", std::process::id()));
      let obj = dir.join("out").join("model.obj").to_string_lossy().into_owned();
      let image = |name: &str| SideFile { name: name.into(), base64: "AQID".into() };

      let written = write_obj_bundle(&obj, "o a\n", "model.mtl", "newmtl a\n", &[image("..\\..\\escape.png")])
        .await
        .unwrap();
      assert_eq!(written, ["model.obj", "model.mtl", "escape.png"]);
      assert_eq!(std::fs::read(dir.join("out").join("escape.png")).unwrap(), [1, 2, 3]);
      assert!(!dir.join("escape.png").exists());

      // Wrong kinds of side files are refused before anything is written.
      let other = dir.join("other").join("model.obj").to_string_lossy().into_owned();
      assert!(write_obj_bundle(&other, "", "model.mtl", "", &[image("run.exe")]).await.is_err());
      assert!(write_obj_bundle(&other, "", "model.txt", "", &[]).await.is_err());
      assert!(write_obj_bundle(&other, "", "model.obj", "", &[]).await.is_err());
      assert!(write_obj_bundle(&other, "", "..", "", &[]).await.is_err());
      let broken = SideFile { name: "a.png".into(), base64: "!".into() };
      assert!(write_obj_bundle(&other, "", "model.mtl", "", &[broken]).await.is_err());
      assert!(!dir.join("other").exists());
      std::fs::remove_dir_all(&dir).unwrap();
    });
  }
}
