//! The `batch` tool: many tool calls in one request, read inline or from a JSON file, with labels
//! and references between the calls so that a client never has to copy ids by hand.
//!
//! Everything here works against the `Frontend` trait, so it is tested without the app.

use std::collections::{BTreeSet, HashMap, HashSet};
use std::io::Read;
use std::path::Path;
use std::time::{Duration, Instant};

use serde_json::{Map, Value, json};

use crate::bridge::{Frontend, Reply};
use crate::files;
use crate::jobs;
use crate::tools::{self, Image, ToolOutput, short};

/// Most commands one batch may contain.
pub const MAX_COMMANDS: usize = 200_000;
/// Largest commands file that is read (compressed size for .gz files).
pub const MAX_FILE_BYTES: u64 = 64 * 1024 * 1024;
/// Largest content of a .gz commands file once unpacked.
const MAX_UNPACKED_BYTES: u64 = 1024 * 1024 * 1024;
/// How often a running batch reports its progress to the activity list.
const PROGRESS_INTERVAL: Duration = Duration::from_millis(150);
/// A checkpoint (results so far, for resumeFrom) is written every this many commands.
const CHECKPOINT_EVERY: usize = 250;
/// Deepest nesting of arrays and objects inside the params of a command.
const MAX_DEPTH: usize = 64;
/// Longest reference string and most path segments in one.
const MAX_REFERENCE_LENGTH: usize = 512;
const MAX_LABEL_LENGTH: usize = 64;
/// Errors beyond this many are counted instead of listed.
const MAX_REPORTED_ERRORS: usize = 100;
/// What a reference is replaced by when params are only validated.
const PLACEHOLDER: &str = "reference";
const VALIDATE_TOOL: &str = "app_validate_commands";
/// Commands sent to the editor per validation call (it accepts at most 100,000 per call).
const VALIDATE_CHUNK: usize = 50_000;
/// A result is kept whole in the checkpoint (for `$label.path` references) up to this size ...
const MAX_SAVED_RESULT_BYTES: usize = 256 * 1024;
/// ... and until the whole checkpoint has grown to about this size.
const MAX_CHECKPOINT_BYTES: usize = 16 * 1024 * 1024;
/// The result in the end event of a job (what `job_status` shows) is cut down beyond this size.
const MAX_EVENT_RESULT_BYTES: usize = 256 * 1024;

const OPTIONS: [&str; 10] = [
  "commands",
  "file",
  "files",
  "resultMode",
  "continueOnError",
  "validateOnly",
  "documentId",
  "transaction",
  "resumeFrom",
  "jobId",
];
/// Fields of a result that identify what a command made or touched (`resultMode: "ids"`).
const ID_FIELDS: [&str; 10] =
  ["id", "name", "ids", "objectId", "objectIds", "groupId", "materialId", "textureId", "layerId", "modifierId"];
/// Lists that are reduced to `{ id, name }` per entry in `resultMode: "ids"`.
const ID_LISTS: [&str; 4] = ["objects", "groups", "materials", "textures"];

#[derive(Debug, Clone, Copy, PartialEq)]
enum ResultMode {
  Full,
  Ids,
  Summary,
}

impl ResultMode {
  fn name(self) -> &'static str {
    match self {
      Self::Full => "full",
      Self::Ids => "ids",
      Self::Summary => "summary",
    }
  }
}

struct Options {
  mode: ResultMode,
  continue_on_error: bool,
  validate_only: bool,
  document_id: Option<String>,
  /// All or nothing: on any failure every change of the batch is undone; on success it is one undo step.
  transaction: bool,
  /// Index of the first command to run; earlier ones count as done (their results come from the checkpoint).
  resume_from: usize,
  /// The activity list entry (given by the caller for async batches).
  job_id: String,
  /// Whether the caller chose the job id (async batches): then the result names it.
  job_id_given: bool,
  /// Names this batch's transaction in the editor (`transactionLabel`). Unique per batch, unlike the job id the caller may choose.
  transaction_tag: String,
}

enum Source {
  Inline(Vec<Value>),
  Files(Vec<String>),
}

struct Command {
  tool: String,
  params: Map<String, Value>,
  label: Option<String>,
}

/// Something wrong with the batch or with one of its commands.
struct Problem {
  index: Option<usize>,
  tool: Option<String>,
  label: Option<String>,
  message: String,
}

impl Problem {
  fn to_json(&self) -> Value {
    let mut entry = Map::new();
    if let Some(index) = self.index {
      entry.insert("index".into(), json!(index));
    }
    if let Some(tool) = &self.tool {
      entry.insert("tool".into(), json!(tool));
    }
    if let Some(label) = &self.label {
      entry.insert("as".into(), json!(label));
    }
    entry.insert("message".into(), json!(self.message));
    Value::Object(entry)
  }
}

/// Adds `errors` (at most `MAX_REPORTED_ERRORS`) and, if some were left out, `errorsOmitted`.
fn insert_errors(target: &mut Map<String, Value>, key: &str, problems: &[Problem]) {
  let listed: Vec<Value> = problems.iter().take(MAX_REPORTED_ERRORS).map(Problem::to_json).collect();
  target.insert(key.into(), Value::Array(listed));
  if problems.len() > MAX_REPORTED_ERRORS {
    target.insert(format!("{key}Omitted"), json!(problems.len() - MAX_REPORTED_ERRORS));
  }
}

fn type_name(value: &Value) -> &'static str {
  match value {
    Value::Null => "null",
    Value::Bool(_) => "a boolean",
    Value::Number(_) => "a number",
    Value::String(_) => "a string",
    Value::Array(_) => "an array",
    Value::Object(_) => "an object",
  }
}

// ---- arguments and the commands file ---------------------------------------------------------

fn parse_args(args: Value) -> Result<(Options, Source), String> {
  let Value::Object(mut args) = args else {
    return Err("The arguments of batch must be an object { commands | file, ... }".into());
  };
  if let Some(key) = args.keys().find(|key| !OPTIONS.contains(&key.as_str())) {
    return Err(format!("Unknown batch option \"{}\". Options: {}.", short(key), OPTIONS.join(", ")));
  }
  let mut take = |key: &str| args.remove(key).filter(|value| !value.is_null());

  let flag = |key: &str, value: Option<Value>| match value {
    None => Ok(false),
    Some(Value::Bool(flag)) => Ok(flag),
    Some(_) => Err(format!("\"{key}\" must be true or false")),
  };
  let continue_on_error = flag("continueOnError", take("continueOnError"))?;
  let validate_only = flag("validateOnly", take("validateOnly"))?;
  let transaction = flag("transaction", take("transaction"))?;
  let resume_from = match take("resumeFrom") {
    None => 0,
    Some(value) => match value.as_u64().and_then(|n| usize::try_from(n).ok()) {
      Some(index) => index,
      None => return Err("\"resumeFrom\" must be the index (0-based) of the first command to run, e.g. the \"resumeFrom\" of a stopped batch".into()),
    },
  };
  let (job_id, job_id_given) = match take("jobId") {
    None => (jobs::new_id(), false),
    Some(Value::String(id)) if !id.trim().is_empty() => (id, true),
    Some(_) => return Err("\"jobId\" must be a string".into()),
  };
  let document_id = match take("documentId") {
    None => None,
    Some(Value::String(id)) if !id.trim().is_empty() => Some(id),
    Some(_) => return Err("\"documentId\" must be the id of an open document (see document_list)".into()),
  };
  let mode = match take("resultMode") {
    None => None,
    Some(Value::String(mode)) => Some(match mode.as_str() {
      "full" => ResultMode::Full,
      "ids" => ResultMode::Ids,
      "summary" => ResultMode::Summary,
      _ => return Err(format!("Unknown resultMode \"{}\". Use \"full\", \"ids\" or \"summary\".", short(&mode))),
    }),
    Some(_) => return Err("\"resultMode\" must be \"full\", \"ids\" or \"summary\"".into()),
  };

  let given = [take("commands"), take("file"), take("files")];
  if given.iter().filter(|value| value.is_some()).count() > 1 {
    return Err("Pass only one of \"commands\", \"file\" and \"files\"".into());
  }
  let [commands, file, files] = given;
  let source = match (commands, file, files) {
    (Some(Value::Array(commands)), _, _) => Source::Inline(commands),
    (Some(other), _, _) => {
      return Err(format!("\"commands\" must be an array of {{ tool, params, as }}, not {}", type_name(&other)));
    }
    (_, Some(Value::String(path)), _) if !path.trim().is_empty() => Source::Files(vec![path.trim().to_string()]),
    (_, Some(_), _) => return Err("\"file\" must be the absolute path of a commands file (.json, .ndjson, .jsonl, optionally .gz)".into()),
    (_, _, Some(Value::Array(paths))) if !paths.is_empty() => {
      let mut list = Vec::with_capacity(paths.len());
      for path in paths {
        match path {
          Value::String(path) if !path.trim().is_empty() => list.push(path.trim().to_string()),
          _ => return Err("\"files\" must be an array of absolute paths of commands files".into()),
        }
      }
      Source::Files(list)
    }
    (_, _, Some(_)) => return Err("\"files\" must be a non-empty array of absolute paths of commands files".into()),
    (None, None, None) => {
      return Err(
        "Pass \"commands\" (an array of { tool, params, as }), \"file\" (absolute path of a .json / .ndjson file with those commands) or \"files\" (several such files, run in order as one batch)"
          .into(),
      );
    }
  };
  // A file is run for its effect, so only what identifies the results comes back by default.
  let default_mode = if matches!(source, Source::Files(_)) { ResultMode::Ids } else { ResultMode::Full };
  let options = Options {
    mode: mode.unwrap_or(default_mode),
    continue_on_error,
    validate_only,
    document_id,
    transaction,
    resume_from,
    job_id,
    job_id_given,
    transaction_tag: jobs::new_id(),
  };
  Ok((options, source))
}

/// The file the progress of a file batch is saved in, so that `resumeFrom` can pick up the results.
fn checkpoint_path(first_file: &str) -> String {
  format!("{first_file}.checkpoint.json")
}

/// Plain text of a commands file: .gz files are unpacked.
fn unpacked_text(path: &str, bytes: Vec<u8>) -> Result<String, String> {
  let shown = short(path);
  let bytes = if path.to_ascii_lowercase().ends_with(".gz") {
    let mut decoder = flate2::read::GzDecoder::new(bytes.as_slice()).take(MAX_UNPACKED_BYTES + 1);
    let mut out = Vec::new();
    decoder.read_to_end(&mut out).map_err(|e| format!("\"{shown}\" is not a valid .gz file: {e}"))?;
    if out.len() as u64 > MAX_UNPACKED_BYTES {
      return Err(format!("\"{shown}\" unpacks to more than {} MB", MAX_UNPACKED_BYTES / (1024 * 1024)));
    }
    out
  } else {
    bytes
  };
  files::decode_text_capped(&bytes, MAX_UNPACKED_BYTES).map_err(|problem| format!("\"{shown}\" cannot be read as text: {problem}"))
}

/// The kind of commands file by its name: JSON (array or { commands }) or NDJSON (one command per line).
fn file_kind(path: &str) -> Option<&'static str> {
  let lower = path.to_ascii_lowercase();
  let name = lower.strip_suffix(".gz").unwrap_or(&lower);
  if name.ends_with(".json") {
    Some("json")
  } else if name.ends_with(".ndjson") || name.ends_with(".jsonl") {
    Some("ndjson")
  } else {
    None
  }
}

/// Commands of an NDJSON file: one JSON command per line; empty lines and lines starting with // are skipped.
fn parse_ndjson(path: &str, text: &str) -> Result<Vec<Value>, String> {
  let shown = short(path);
  let mut commands = Vec::new();
  for (number, line) in text.lines().enumerate() {
    let line = line.trim();
    if line.is_empty() || line.starts_with("//") {
      continue;
    }
    let value: Value = serde_json::from_str(line).map_err(|e| format!("\"{shown}\" line {}: not valid JSON: {e}", number + 1))?;
    commands.push(value);
    if commands.len() > MAX_COMMANDS {
      break;
    }
  }
  Ok(commands)
}

/// Reads the commands array from a JSON file: either the array itself or `{ "commands": [...] }`.
async fn load_file(path: &str) -> Result<Vec<Value>, String> {
  let shown = short(path);
  if !Path::new(path).is_absolute() {
    return Err(format!("\"{shown}\" is not an absolute path. Pass a full path such as C:\\Models\\build.json."));
  }
  let Some(kind) = file_kind(path) else {
    return Err(format!(
      "\"{shown}\" is not a commands file: the path must end in .json, .ndjson or .jsonl (optionally followed by .gz)"
    ));
  };
  let bytes = files::read_bytes_capped(path, MAX_FILE_BYTES, "run as a batch").await?;
  let text = unpacked_text(path, bytes)?;
  if text.trim().is_empty() {
    return Err(format!("\"{shown}\" is empty"));
  }
  if kind == "ndjson" {
    return parse_ndjson(path, &text);
  }
  let value: Value = serde_json::from_str(&text).map_err(|e| format!("\"{shown}\" is not valid JSON: {e}"))?;
  let wrong_shape = |found: &Value| {
    format!(
      "\"{shown}\" must contain a JSON array of commands [{{ \"tool\": ..., \"params\": ..., \"as\": ... }}] or an \
       object {{ \"commands\": [...] }}; found {}",
      type_name(found)
    )
  };
  match value {
    Value::Array(commands) => Ok(commands),
    Value::Object(mut object) => match object.remove("commands") {
      Some(Value::Array(commands)) => Ok(commands),
      Some(other) => Err(format!("\"commands\" in \"{shown}\" must be an array, not {}", type_name(&other))),
      None => Err(format!("{} without \"commands\"", wrong_shape(&Value::Object(object)))),
    },
    other => Err(wrong_shape(&other)),
  }
}

// ---- references ------------------------------------------------------------------------------

#[derive(Debug, PartialEq)]
enum Target<'a> {
  Label(&'a str),
  Index(usize),
  Prev,
}

#[derive(Debug, PartialEq)]
enum Parsed<'a> {
  /// An ordinary string.
  Literal,
  /// `$$...`: the string without its first `$`.
  Escaped(&'a str),
  Reference { target: Target<'a>, path: Vec<&'a str> },
}

fn is_label_char(c: char) -> bool {
  c.is_ascii_alphanumeric() || c == '_' || c == '-'
}

/// Reads a string value of a command's params. Every string starting with `$` must be a reference
/// (or escaped with `$$`), so that a typo never ends up as text in the scene.
fn parse_reference(text: &str) -> Result<Parsed<'_>, String> {
  let Some(body) = text.strip_prefix('$') else {
    return Ok(Parsed::Literal);
  };
  if body.starts_with('$') {
    return Ok(Parsed::Escaped(body));
  }
  let invalid = || {
    format!(
      "\"{}\" is not a valid reference. A reference is \"$label\", \"$label.path.to.field\", \"$<index>\" or \
       \"$prev\"; write \"$$\" to start a literal string with $",
      short(text)
    )
  };
  if text.len() > MAX_REFERENCE_LENGTH {
    return Err(invalid());
  }
  let mut parts = body.split('.');
  let name = parts.next().unwrap_or_default();
  let path: Vec<&str> = parts.collect();
  if name.is_empty() || !name.chars().all(is_label_char) || path.iter().any(|segment| segment.is_empty()) {
    return Err(invalid());
  }
  let target = if name == "prev" {
    Target::Prev
  } else if name.bytes().all(|b| b.is_ascii_digit()) {
    Target::Index(name.parse().map_err(|_| invalid())?)
  } else {
    Target::Label(name)
  };
  Ok(Parsed::Reference { target, path })
}

fn check_label(label: &str) -> Result<(), String> {
  let shown = short(label);
  if label.is_empty() || label.len() > MAX_LABEL_LENGTH || !label.chars().all(is_label_char) {
    Err(format!(
      "the label \"{shown}\" is not valid: use 1 to {MAX_LABEL_LENGTH} letters, digits, \"_\" or \"-\""
    ))
  } else if label == "prev" || label.bytes().all(|b| b.is_ascii_digit()) {
    Err(format!(
      "the label \"{shown}\" is reserved: \"$prev\" and \"$<number>\" already refer to commands by position"
    ))
  } else {
    Ok(())
  }
}

/// Index of the command a reference in command `index` points to, which must be an earlier one.
fn target_index(target: &Target, index: usize, total: usize, labels: &HashMap<String, usize>) -> Result<usize, String> {
  let found = match target {
    Target::Prev => match index.checked_sub(1) {
      Some(previous) => return Ok(previous),
      None => return Err("there is no previous command: this is the first one".into()),
    },
    Target::Index(position) if *position >= total => {
      return Err(format!(
        "there is no command {position}: the batch has {total} commands (indices start at 0)"
      ));
    }
    Target::Index(position) => *position,
    Target::Label(label) => match labels.get(*label) {
      Some(position) => *position,
      None => {
        let mut known: Vec<&str> = labels.keys().map(String::as_str).collect();
        known.sort_unstable();
        let known = match known.len() {
          0 => "no command has a label (\"as\")".to_string(),
          1..=12 => format!("labels are: {}", known.join(", ")),
          count => format!("labels are: {}, ... ({count} in total)", known[..12].join(", ")),
        };
        return Err(format!("there is no label \"{label}\"; {known}"));
      }
    },
  };
  if found == index {
    Err("it refers to this command itself; a reference can only use the result of an earlier command".into())
  } else if found > index {
    Err(format!(
      "it refers to command {found}, which runs later; a reference can only use the result of an earlier command"
    ))
  } else {
    Ok(found)
  }
}

/// Calls `visit` for every string value inside `value`, however deeply nested.
fn visit_strings(value: &Value, depth: usize, visit: &mut dyn FnMut(&str) -> Result<(), String>) -> Result<(), String> {
  if depth > MAX_DEPTH {
    return Err(format!("the params are nested deeper than {MAX_DEPTH} levels"));
  }
  match value {
    Value::String(text) => visit(text),
    Value::Array(items) => items.iter().try_for_each(|item| visit_strings(item, depth + 1, visit)),
    Value::Object(fields) => fields.values().try_for_each(|item| visit_strings(item, depth + 1, visit)),
    _ => Ok(()),
  }
}

/// Replaces every string value inside `value` for which `replace` returns a value.
fn substitute(
  value: &mut Value,
  depth: usize,
  replace: &mut dyn FnMut(&str) -> Result<Option<Value>, String>,
) -> Result<(), String> {
  if depth > MAX_DEPTH {
    return Err(format!("the params are nested deeper than {MAX_DEPTH} levels"));
  }
  match value {
    Value::String(text) => {
      if let Some(replacement) = replace(text)? {
        *value = replacement;
      }
      Ok(())
    }
    Value::Array(items) => items.iter_mut().try_for_each(|item| substitute(item, depth + 1, replace)),
    Value::Object(fields) => fields.values_mut().try_for_each(|item| substitute(item, depth + 1, replace)),
    _ => Ok(()),
  }
}

fn field_names(fields: &Map<String, Value>) -> String {
  if fields.is_empty() {
    return "it has no fields".into();
  }
  let names: Vec<String> = fields.keys().take(12).map(|key| short(key)).collect();
  let more = if fields.len() > 12 { ", ..." } else { "" };
  format!("it has: {}{more}", names.join(", "))
}

/// Reads what a reference points to out of the result of an earlier command.
fn read_path(result: &Value, path: &[&str], source: &str) -> Result<Value, String> {
  if path.is_empty() {
    return match result {
      Value::Object(fields) => match fields.get("id") {
        Some(id) if !id.is_null() => Ok(id.clone()),
        _ => Err(format!("the result of {source} has no \"id\" ({})", field_names(fields))),
      },
      other => Err(format!("the result of {source} is {}, so it has no \"id\"", type_name(other))),
    };
  }
  let mut current = result;
  for (position, segment) in path.iter().enumerate() {
    let at = if position == 0 { "the result".to_string() } else { format!("\"{}\"", path[..position].join(".")) };
    current = match current {
      Value::Object(fields) => fields
        .get(*segment)
        .ok_or_else(|| format!("{at} of {source} has no field \"{segment}\" ({})", field_names(fields)))?,
      Value::Array(items) => {
        let index: usize = segment
          .parse()
          .map_err(|_| format!("{at} of {source} is an array, so \"{segment}\" must be a number (0-based index)"))?;
        items
          .get(index)
          .ok_or_else(|| format!("{at} of {source} has {} items, so there is no index {index}", items.len()))?
      }
      other => {
        return Err(format!("{at} of {source} is {}, so \"{segment}\" cannot be read from it", type_name(other)));
      }
    };
  }
  Ok(current.clone())
}

// ---- checking a batch before it runs ---------------------------------------------------------

/// "Command 5 (scene_transform, as "leg")"
fn describe(index: usize, tool: &str, label: Option<&str>) -> String {
  match label {
    Some(label) => format!("command {index} ({}, as \"{label}\")", short(tool)),
    None => format!("command {index} ({})", short(tool)),
  }
}

fn capitalized(text: String) -> String {
  let mut chars = text.chars();
  match chars.next() {
    Some(first) => first.to_uppercase().chain(chars).collect(),
    None => text,
  }
}

struct Checked {
  /// One entry per command of the batch; None where the command has a problem.
  commands: Vec<Option<Command>>,
  labels: HashMap<String, usize>,
  problems: Vec<Problem>,
}

/// Checks everything that can be checked without running anything: the shape of every command,
/// that its tool exists (`tool_problem`), labels, and the syntax and order of references.
fn check_commands(raw: Vec<Value>, tool_problem: &dyn Fn(&str) -> Option<String>) -> Checked {
  let total = raw.len();
  let mut labels: HashMap<String, usize> = HashMap::new();
  let mut problems = Vec::new();

  let mut commands: Vec<Option<Command>> = raw
    .into_iter()
    .enumerate()
    .map(|(index, entry)| match parse_command(index, entry, &mut labels, tool_problem) {
      Ok(command) => Some(command),
      Err(problem) => {
        problems.push(problem);
        None
      }
    })
    .collect();

  // References need every label, so they are checked once all commands are read.
  for (index, slot) in commands.iter_mut().enumerate() {
    let Some(command) = slot else { continue };
    let mut check = |text: &str| match parse_reference(text)? {
      Parsed::Reference { target, .. } => target_index(&target, index, total, &labels)
        .map(drop)
        .map_err(|reason| format!("reference \"{}\": {reason}", short(text))),
      _ => Ok(()),
    };
    let checked = command.params.values().try_for_each(|value| visit_strings(value, 1, &mut check));
    if let Err(reason) = checked {
      let message = format!("{}: {reason}", capitalized(describe(index, &command.tool, command.label.as_deref())));
      problems.push(Problem { index: Some(index), tool: Some(command.tool.clone()), label: command.label.clone(), message });
      *slot = None;
    }
  }
  problems.sort_by_key(|problem| problem.index);
  Checked { commands, labels, problems }
}

fn parse_command(
  index: usize,
  entry: Value,
  labels: &mut HashMap<String, usize>,
  tool_problem: &dyn Fn(&str) -> Option<String>,
) -> Result<Command, Problem> {
  let problem = |tool: Option<&str>, label: Option<&str>, message: String| Problem {
    index: Some(index),
    tool: tool.map(short),
    label: label.map(short),
    message: format!("Command {index}: {message}"),
  };
  let Value::Object(mut entry) = entry else {
    return Err(problem(
      None,
      None,
      format!("must be an object {{ \"tool\": ..., \"params\": ..., \"as\": ... }}, not {}", type_name(&entry)),
    ));
  };
  let tool = match entry.remove("tool") {
    Some(Value::String(tool)) if !tool.trim().is_empty() => tool.trim().to_string(),
    Some(Value::String(_)) | None => return Err(problem(None, None, "needs a \"tool\" name".into())),
    Some(other) => return Err(problem(None, None, format!("\"tool\" must be a tool name, not {}", type_name(&other)))),
  };
  let label = match entry.remove("as") {
    None | Some(Value::Null) => None,
    Some(Value::String(label)) => Some(label),
    Some(other) => {
      return Err(problem(Some(&tool), None, format!("\"as\" must be a label string, not {}", type_name(&other))));
    }
  };
  let params = match entry.remove("params") {
    None | Some(Value::Null) => Map::new(),
    Some(Value::Object(params)) => params,
    Some(other) => {
      return Err(problem(Some(&tool), label.as_deref(), format!("\"params\" must be an object, not {}", type_name(&other))));
    }
  };
  if let Some(key) = entry.keys().next() {
    return Err(problem(
      Some(&tool),
      label.as_deref(),
      format!("unknown field \"{}\"; a command has \"tool\", \"params\" and \"as\"", short(key)),
    ));
  }
  if let Some(label) = &label {
    check_label(label).map_err(|reason| problem(Some(&tool), None, reason))?;
    if let Some(first) = labels.get(label) {
      return Err(problem(
        Some(&tool),
        Some(label),
        format!("the label \"{label}\" is already used by command {first}; labels must be unique"),
      ));
    }
    labels.insert(label.clone(), index);
  }
  if tool == "batch" {
    return Err(problem(Some(&tool), label.as_deref(), tools::NESTED_BATCH.into()));
  }
  if TRANSACTION_TOOLS.contains(&tool.as_str()) {
    return Err(problem(Some(&tool), label.as_deref(), TRANSACTION_TOOL_IN_BATCH.into()));
  }
  if let Some(reason) = tool_problem(&tool) {
    return Err(problem(Some(&tool), label.as_deref(), reason));
  }
  Ok(Command { tool, params, label })
}

// ---- running ---------------------------------------------------------------------------------

/// A batch that was read and checked and is ready to execute.
pub struct Plan {
  options: Options,
  commands: Vec<Command>,
  labels: HashMap<String, usize>,
  checkpoint: Option<String>,
  /// Commands whose result is read by a later `$label.path` reference.
  path_referenced: HashSet<usize>,
}

/// The `batch` tool.
pub async fn run<F: Frontend>(frontend: &F, args: Value) -> ToolOutput {
  match prepare(frontend, args).await {
    Ok(plan) => run_plan(frontend, plan).await,
    Err(output) => output,
  }
}

/// Executes a prepared batch.
pub async fn run_plan<F: Frontend>(frontend: &F, plan: Plan) -> ToolOutput {
  let Plan { options, commands, labels, checkpoint, path_referenced } = plan;
  execute(frontend, &options, commands, &labels, checkpoint.as_deref(), &path_referenced).await
}

/// Everything that can go wrong before the first command: arguments, files, the checks of
/// `check_commands`. `Err` is the finished answer (also for `validateOnly`); nothing has run then.
/// Async batches call this before they start in the background, so such problems reach the caller.
pub async fn prepare<F: Frontend>(frontend: &F, args: Value) -> Result<Plan, ToolOutput> {
  let (options, source) = match parse_args(args) {
    Ok(parsed) => parsed,
    Err(message) => return Err(ToolOutput::error(message)),
  };
  let first_file = match &source {
    Source::Files(paths) => paths.first().cloned(),
    Source::Inline(_) => None,
  };
  let loaded = match source {
    Source::Inline(commands) => Ok(commands),
    Source::Files(paths) => {
      let mut all = Vec::new();
      let mut failure = None;
      for path in &paths {
        match load_file(path).await {
          Ok(mut commands) => all.append(&mut commands),
          Err(message) => {
            failure = Some(message);
            break;
          }
        }
        if all.len() > MAX_COMMANDS {
          break;
        }
      }
      failure.map_or(Ok(all), Err)
    }
  };
  let raw = loaded.and_then(|commands| match commands.len() {
    0 => Err("The batch contains no commands".to_string()),
    count if count > MAX_COMMANDS => Err(format!(
      "The batch has {count} commands; the limit is {MAX_COMMANDS}. Split it into several batches."
    )),
    _ => Ok(commands),
  });
  let raw = match raw {
    Ok(raw) => raw,
    Err(message) if options.validate_only => {
      let value = json!({ "valid": false, "commands": 0, "errors": [{ "message": message }], "paramsValidated": false });
      return Err(ToolOutput { value, is_error: true, images: Vec::new() });
    }
    Err(message) => return Err(ToolOutput::error(message)),
  };

  let total = raw.len();
  let tool_problem = |tool: &str| {
    let known = tools::is_native(tool) || frontend.command_id(tool).is_some();
    (!known).then(|| tools::unknown_tool(frontend, tool))
  };
  let mut checked = check_commands(raw, &tool_problem);
  // Only the batch itself may label commands as its own (see TRANSACTION_FIELD): a client's own value is dropped.
  for command in checked.commands.iter_mut().flatten() {
    command.params.remove(TRANSACTION_FIELD);
  }

  if options.validate_only {
    return Err(validate(frontend, total, checked, options.document_id.as_deref()).await);
  }
  if !checked.problems.is_empty() {
    let count = checked.problems.len();
    let mut value = Map::new();
    value.insert("executed".into(), json!(false));
    value.insert(
      "message".into(),
      json!(format!(
        "Nothing was executed: {count} of {total} commands have a problem that was found before running. Fix them and run the batch again."
      )),
    );
    value.insert("total".into(), json!(total));
    value.insert("completed".into(), json!(0));
    value.insert("failed".into(), json!(count));
    insert_errors(&mut value, "errors", &checked.problems);
    return Err(ToolOutput { value: Value::Object(value), is_error: true, images: Vec::new() });
  }
  if options.resume_from >= total {
    return Err(ToolOutput::error(format!(
      "\"resumeFrom\" is {} but the batch has only {total} commands (0 .. {})",
      options.resume_from,
      total - 1
    )));
  }
  let path_referenced = path_referenced(&checked);
  let commands: Vec<Command> = checked.commands.into_iter().flatten().collect();
  let checkpoint = first_file.as_deref().map(checkpoint_path);
  Ok(Plan { options, commands, labels: checked.labels, checkpoint, path_referenced })
}

/// Indices of the commands whose result a later command reads by path (`$label.path`): their
/// results are kept whole in the checkpoint, the others only by their identifying fields.
fn path_referenced(checked: &Checked) -> HashSet<usize> {
  let total = checked.commands.len();
  let mut found = HashSet::new();
  for (index, command) in checked.commands.iter().enumerate() {
    let Some(command) = command else { continue };
    let mut note = |text: &str| {
      if let Ok(Parsed::Reference { target, path }) = parse_reference(text)
        && !path.is_empty()
        && let Ok(target) = target_index(&target, index, total, &checked.labels)
      {
        found.insert(target);
      }
      Ok(())
    };
    let _ = command.params.values().try_for_each(|value| visit_strings(value, 1, &mut note));
  }
  found
}

enum Slot {
  NotRun,
  Done(Value),
  Failed(String),
  /// Done in an earlier run and not in the checkpoint (or before `resumeFrom`): result unknown.
  Skipped,
  /// Done in an earlier run; the result comes from the checkpoint, which may keep less than the original.
  Restored(Value),
}

/// What an earlier run of the same batch file left behind (written as the batch goes).
#[derive(Default)]
struct Checkpoint {
  /// Results by command index.
  results: HashMap<usize, Value>,
  /// Every command before this index has been tried ...
  reached: usize,
  /// ... and these of them failed; all others before `reached` are done.
  failed: BTreeSet<usize>,
}

async fn read_checkpoint(path: &str) -> Checkpoint {
  let Ok(text) = files::read_text(path).await else { return Checkpoint::default() };
  let Ok(Value::Object(mut root)) = serde_json::from_str::<Value>(&text) else { return Checkpoint::default() };
  let indices = |value: Option<Value>| -> BTreeSet<usize> {
    value
      .and_then(|value| match value {
        Value::Array(items) => Some(items.iter().filter_map(|item| item.as_u64().and_then(|n| usize::try_from(n).ok())).collect()),
        _ => None,
      })
      .unwrap_or_default()
  };
  let results = match root.remove("results") {
    Some(Value::Object(results)) => {
      results.into_iter().filter_map(|(index, result)| index.parse::<usize>().ok().map(|index| (index, result))).collect()
    }
    _ => HashMap::new(),
  };
  // A checkpoint without them (partly written or hand-made) has neither: it only knows what ran before "resumeFrom".
  let reached = root
    .remove("reached")
    .and_then(|value| value.as_u64())
    .and_then(|n| usize::try_from(n).ok())
    .unwrap_or(0);
  Checkpoint { results, reached, failed: indices(root.remove("failed")) }
}

/// What is kept of a result for later `$label.path` references.
fn saved_result(result: &Value, whole: bool, budget: &mut usize) -> Option<Value> {
  if whole {
    let size = result.to_string().len();
    if size <= MAX_SAVED_RESULT_BYTES && size <= *budget {
      *budget -= size;
      return Some(result.clone());
    }
  }
  let identifying = identifying_fields(result);
  (!identifying.is_empty()).then(|| Value::Object(identifying))
}

async fn write_checkpoint(path: &str, total: usize, next: usize, reached: usize, failed: &BTreeSet<usize>, results: &Map<String, Value>) {
  let content = json!({
    "note": "Written by Tessel while a batch runs. Run the batch again with resumeFrom to continue; commands that succeeded are not repeated, and references to earlier commands use these results.",
    "total": total,
    "resumeFrom": next,
    "reached": reached,
    "failed": failed,
    "results": results,
  });
  if let Err(e) = files::write_bytes(path, content.to_string().as_bytes()).await {
    log::warn!("Could not write the batch checkpoint {path}: {e}");
  }
}

/// The undo brackets of a transaction batch: the batch runs them itself, a command of the batch must not.
const TRANSACTION_TOOLS: [&str; 3] = ["history_begin_transaction", "history_commit_transaction", "history_rollback_transaction"];
const TRANSACTION_TOOL_IN_BATCH: &str =
  "the transaction tools cannot be commands of a batch: set \"transaction\": true on the batch instead, it begins, commits or rolls back by itself";

/// Reserved field the frontend takes out of the params of a command (src/bridge/mcp.ts): it names the
/// transaction the command belongs to, so the editor tells the batch's own commands from the user's edits
/// and from the calls of another MCP client while the transaction is open.
pub const TRANSACTION_FIELD: &str = "transactionLabel";

/// The editor as seen by the commands of a transaction batch: every command it forwards carries the label.
/// Native tools that make several frontend calls (file_open, ...) tag all of them.
struct Tagged<'a, F> {
  inner: &'a F,
  label: &'a str,
}

impl<F: Frontend> Frontend for Tagged<'_, F> {
  fn command_id(&self, tool: &str) -> Option<String> {
    self.inner.command_id(tool)
  }

  fn is_ready(&self) -> bool {
    self.inner.is_ready()
  }

  fn call(&self, command: &str, mut params: Value, timeout: Duration) -> impl Future<Output = Reply> + Send {
    if let Value::Object(map) = &mut params {
      map.insert(TRANSACTION_FIELD.into(), json!(self.label));
    }
    self.inner.call(command, params, timeout)
  }

  fn notify(&self, event: &str, payload: Value) {
    self.inner.notify(event, payload);
  }
}

/// Sorted indexes as ranges: `[1, 2, 3, 7]` -> `"1-3, 7"` (both ends included).
fn index_ranges(indexes: &[usize]) -> String {
  let mut parts: Vec<String> = Vec::new();
  let mut start = 0;
  while start < indexes.len() {
    let mut end = start;
    while end + 1 < indexes.len() && indexes[end + 1] == indexes[end] + 1 {
      end += 1;
    }
    parts.push(if end == start { indexes[start].to_string() } else { format!("{}-{}", indexes[start], indexes[end]) });
    start = end + 1;
  }
  parts.join(", ")
}

/// Undo bracket around a transaction batch (history.begin_transaction / commit / rollback in the frontend).
/// Without a time limit, so that it is never withdrawn from the editor's queue: a begin that was withdrawn on
/// our side but ran leaves the transaction open for good, and a rollback or commit that never runs leaves the
/// batch's changes in place with the transaction still open. It may wait long behind a bake, so a batch can
/// take that long to report.
async fn transaction_call<F: Frontend>(frontend: &F, command: &str, options: &Options) -> Result<Value, String> {
  let mut params = Map::new();
  if let Some(id) = &options.document_id {
    params.insert("documentId".into(), json!(id));
  }
  params.insert("label".into(), json!(options.job_id));
  params.insert(TRANSACTION_FIELD.into(), json!(options.transaction_tag));
  frontend.call(command, Value::Object(params), crate::bridge::UNLIMITED).await
}

/// The documents a rollback could not put back because they were closed, by the batch or by somebody else (`notRestored` of its reply, each with `closedBy`), if any.
fn not_restored_of(reply: &Value) -> Option<Value> {
  reply.get("notRestored").filter(|list| list.as_array().is_some_and(|list| !list.is_empty())).cloned()
}

async fn execute<F: Frontend>(
  frontend: &F,
  options: &Options,
  mut commands: Vec<Command>,
  labels: &HashMap<String, usize>,
  checkpoint: Option<&str>,
  path_referenced: &HashSet<usize>,
) -> ToolOutput {
  let total = commands.len();
  let job_id = options.job_id.as_str();
  let started = Instant::now();
  frontend.notify(
    jobs::JOB_EVENT,
    json!({
      "jobId": job_id, "phase": "start", "kind": "batch", "title": "batch", "detail": checkpoint.map(|c| c.trim_end_matches(".checkpoint.json")),
      "documentId": options.document_id, "total": total, "done": options.resume_from, "origin": "agent",
    }),
  );

  let mut slots: Vec<Slot> = Vec::with_capacity(total);
  // Results so far by index (what later references need), for the checkpoint file.
  let mut saved: Map<String, Value> = Map::new();
  let mut saved_budget = MAX_CHECKPOINT_BYTES;
  let earlier = match checkpoint {
    Some(path) if options.resume_from > 0 => read_checkpoint(path).await,
    _ => Checkpoint::default(),
  };
  // Commands that failed (or are still to be retried) in this and the earlier runs.
  let mut failed: BTreeSet<usize> = earlier.failed.range(options.resume_from..).copied().collect();
  // Everything before this index has been tried, in this or an earlier run.
  let mut reached = earlier.reached;
  for index in 0..options.resume_from {
    match earlier.results.get(&index) {
      Some(result) => {
        saved.insert(index.to_string(), result.clone());
        slots.push(Slot::Restored(result.clone()));
      }
      None => slots.push(Slot::Skipped),
    }
  }

  if options.transaction
    && let Err(message) = transaction_call(frontend, "history.begin_transaction", options).await
  {
    frontend.notify(jobs::JOB_EVENT, json!({ "jobId": job_id, "phase": "end", "status": "failed", "error": message }));
    return ToolOutput::error(format!("The transaction could not be started: {message}"));
  }

  // (command index, image), in order.
  let mut images: Vec<(usize, Image)> = Vec::new();
  let mut stopped_at = None;
  let mut cancelled: Option<String> = None;
  // Where the batch was cancelled.
  let mut cancelled_at: Option<usize> = None;
  let mut last_report = Instant::now();
  let mut executed = 0usize;
  // Commands at or after resumeFrom that the checkpoint says succeeded before: not run again.
  let mut not_repeated: Vec<usize> = Vec::new();

  for index in options.resume_from..total {
    // Done by an earlier run (resumeFrom after continueOnError): not repeated.
    if index < earlier.reached && !earlier.failed.contains(&index) {
      not_repeated.push(index);
      match earlier.results.get(&index) {
        Some(result) => {
          saved.insert(index.to_string(), result.clone());
          slots.push(Slot::Restored(result.clone()));
        }
        None => slots.push(Slot::Skipped),
      }
      continue;
    }
    if let Some(reason) = jobs::cancel_reason(job_id) {
      cancelled = Some(reason);
      cancelled_at = Some(index);
      break;
    }
    if last_report.elapsed() >= PROGRESS_INTERVAL {
      last_report = Instant::now();
      frontend.notify(
        jobs::JOB_EVENT,
        json!({ "jobId": job_id, "phase": "progress", "done": index, "total": total, "current": format!("#{index} {}", commands[index].tool) }),
      );
    }
    if let Some(path) = checkpoint
      && executed > 0
      && executed.is_multiple_of(CHECKPOINT_EVERY)
    {
      let next = failed.first().map_or(index, |first| (*first).min(index));
      write_checkpoint(path, total, next, reached, &failed, &saved).await;
    }
    executed += 1;
    let mut params = Value::Object(std::mem::take(&mut commands[index].params));
    let resolved = {
      let mut resolve = |text: &str| match parse_reference(text)? {
        Parsed::Literal => Ok(None),
        Parsed::Escaped(literal) => Ok(Some(json!(literal))),
        Parsed::Reference { target, path } => lookup(&target, &path, index, &commands, labels, &slots)
          .map(Some)
          .map_err(|reason| format!("reference \"{}\": {reason}", short(text))),
      };
      substitute(&mut params, 0, &mut resolve)
    };
    let command = &commands[index];
    let outcome = match resolved {
      Err(reason) => Err(format!("{}: {reason}", capitalized(describe(index, &command.tool, command.label.as_deref())))),
      Ok(()) => {
        if let Some(id) = &options.document_id {
          add_document_id(&command.tool, &mut params, id);
        }
        if options.transaction {
          tools::call_single(&Tagged { inner: frontend, label: &options.transaction_tag }, &command.tool, params).await
        } else {
          tools::call_single(frontend, &command.tool, params).await
        }
      }
    };
    match outcome {
      Ok(mut result) => {
        if let Some(image) = tools::take_image(&mut result) {
          // A summary only shows the last picture.
          if options.mode == ResultMode::Summary {
            images.clear();
          }
          images.push((index, image));
        }
        if checkpoint.is_some()
          && let Some(kept) = saved_result(&result, path_referenced.contains(&index), &mut saved_budget)
        {
          saved.insert(index.to_string(), kept);
        }
        failed.remove(&index);
        reached = reached.max(index + 1);
        slots.push(Slot::Done(result));
      }
      Err(message) => {
        slots.push(Slot::Failed(message));
        failed.insert(index);
        reached = reached.max(index + 1);
        if !options.continue_on_error {
          stopped_at = Some(index);
          break;
        }
      }
    }
  }
  slots.resize_with(total, || Slot::NotRun);

  // All or nothing: a transaction with any failure (or a cancellation) is undone completely.
  let failed_any = cancelled.is_some() || slots.iter().any(|slot| matches!(slot, Slot::Failed(_)));
  // Documents the batch changed that someone closed before the rollback: whatever was done to them is not undone.
  let mut not_restored: Option<Value> = None;
  let transaction_outcome = if options.transaction {
    let command = if failed_any { "history.rollback_transaction" } else { "history.commit_transaction" };
    Some(match transaction_call(frontend, command, options).await {
      // The documents may be gone, e.g. reloaded by a pull or closed by the user: then nothing was undone or recorded.
      Ok(reply) if reply["rolledBack"] == false || reply["committed"] == false => {
        let done = if failed_any { "not rolled back" } else { "not committed" };
        not_restored = not_restored_of(&reply);
        json!(format!("{done}: {}", reply["reason"].as_str().unwrap_or("no reason given")))
      }
      // Rolled back, but not every document: the closed ones are named.
      Ok(reply) if failed_any => {
        not_restored = not_restored_of(&reply);
        json!("rolledBack")
      }
      Ok(_) => json!("committed"),
      Err(message) => json!(format!("error: {message}")),
    })
  } else {
    None
  };

  // The checkpoint stays while there is something left to resume; a complete run removes it.
  // The first command that did not succeed: where a rerun with resumeFrom starts.
  let resume_at = failed.first().copied().into_iter().chain(cancelled_at).min();
  if let Some(path) = checkpoint {
    match resume_at {
      Some(next) if !options.transaction => write_checkpoint(path, total, next, reached, &failed, &saved).await,
      _ => {
        let _ = tokio::fs::remove_file(path).await;
      }
    }
  }

  let mut errors = Vec::new();
  let mut completed = 0;
  for (index, slot) in slots.iter().enumerate() {
    match slot {
      Slot::Done(_) | Slot::Skipped | Slot::Restored(_) => completed += 1,
      Slot::Failed(message) => errors.push(Problem {
        index: Some(index),
        tool: Some(commands[index].tool.clone()),
        label: commands[index].label.clone(),
        message: message.clone(),
      }),
      Slot::NotRun => {}
    }
  }

  let mut value = Map::new();
  value.insert("resultMode".into(), json!(options.mode.name()));
  value.insert("total".into(), json!(total));
  value.insert("completed".into(), json!(completed));
  value.insert("failed".into(), json!(errors.len()));
  if let Some(index) = stopped_at.filter(|index| index + 1 < total) {
    value.insert("stoppedAt".into(), json!(index));
    value.insert("notExecuted".into(), json!(total - index - 1));
  }
  if !errors.is_empty() {
    insert_errors(&mut value, "errors", &errors);
  }
  if options.job_id_given {
    value.insert("jobId".into(), json!(job_id));
  }
  if options.resume_from > 0 {
    value.insert("resumedFrom".into(), json!(options.resume_from));
  }
  if !not_repeated.is_empty() {
    let ranges = index_ranges(&not_repeated);
    value.insert("notRepeated".into(), json!(ranges));
    let how = checkpoint.map_or(String::new(), |path| format!(" To run them again, delete the checkpoint file {path} and run the batch from the start (without resumeFrom): resuming without the checkpoint loses the earlier results that $label references use."));
    value.insert(
      "notRepeatedNote".into(),
      json!(format!("Commands {ranges} succeeded in an earlier run (they are in the checkpoint) and were not run again.{how}")),
    );
  }
  if let Some(reason) = &cancelled {
    value.insert("cancelled".into(), json!(reason));
  }
  if let Some(outcome) = &transaction_outcome {
    value.insert("transaction".into(), outcome.clone());
  }
  if let Some(documents) = not_restored {
    value.insert("transactionNotRestored".into(), documents);
  }
  if let Some(next) = resume_at.filter(|_| !options.transaction) {
    // Without a checkpoint nothing says which later commands succeeded, so resuming would repeat them.
    let would_repeat = checkpoint.is_none()
      && slots.iter().enumerate().any(|(index, slot)| index > next && matches!(slot, Slot::Done(_)));
    if would_repeat {
      value.insert(
        "resumeHint".into(),
        json!("Fix the failed commands and run only those again. \"resumeFrom\" is not offered: this batch has no checkpoint file (only file batches have one), so it would also repeat the later commands that succeeded."),
      );
    } else {
      value.insert("resumeFrom".into(), json!(next));
      if let Some(path) = checkpoint {
        value.insert("checkpoint".into(), json!(path));
      }
      value.insert(
        "resumeHint".into(),
        json!(format!("Fix the problem and run the same batch again with \"resumeFrom\": {next} to continue where it stopped; results of earlier commands (for $label references) are read from the checkpoint. Commands the checkpoint lists as succeeded are not run again; to repeat them, delete the checkpoint file and run the batch from the start, without resumeFrom.")),
      );
    }
  }

  let label_ids: Map<String, Value> = labels
    .iter()
    .map(|(label, index)| {
      let id = match &slots[*index] {
        Slot::Done(result) | Slot::Restored(result) => result.get("id").cloned().unwrap_or(Value::Null),
        _ => Value::Null,
      };
      (label.clone(), id)
    })
    .collect();
  value.insert("labels".into(), Value::Object(label_ids));

  let image_number: HashMap<usize, usize> =
    images.iter().enumerate().map(|(position, (index, _))| (*index, position + 1)).collect();
  let image_note = |index: usize| image_number.get(&index).map(|number| json!(format!("returned as image content #{number}")));
  if options.mode != ResultMode::Summary {
    let mut results = Vec::new();
    for (index, (slot, command)) in slots.into_iter().zip(&commands).enumerate() {
      let mut entry = Map::new();
      entry.insert("index".into(), json!(index));
      if let Some(label) = &command.label {
        entry.insert("as".into(), json!(label));
      }
      match (slot, options.mode) {
        (Slot::NotRun | Slot::Skipped, _) => continue,
        (Slot::Done(mut result) | Slot::Restored(mut result), ResultMode::Full) => {
          if let (Some(note), Some(fields)) = (image_note(index), result.as_object_mut()) {
            fields.insert("image".into(), note);
          }
          entry.insert("tool".into(), json!(command.tool));
          entry.insert("result".into(), result);
        }
        (Slot::Failed(message), ResultMode::Full) => {
          entry.insert("tool".into(), json!(command.tool));
          entry.insert("error".into(), json!(message));
        }
        (Slot::Done(result) | Slot::Restored(result), _) => {
          let mut identifying = identifying_fields(&result);
          if let Some(note) = image_note(index) {
            identifying.insert("image".into(), note);
          }
          // Commands that made nothing to refer to are only counted.
          if identifying.is_empty() {
            continue;
          }
          entry.insert("result".into(), Value::Object(identifying));
        }
        // In "ids" mode a failure is reported in `errors` only.
        (Slot::Failed(_), _) => continue,
      }
      results.push(Value::Object(entry));
    }
    value.insert("results".into(), Value::Array(results));
  }

  // What the document looks like now, so the client does not have to ask.
  match tools::document_info(frontend, options.document_id.as_deref()).await {
    Some(info) => {
      value.insert("objectCount".into(), info.object_count);
      value.insert("document".into(), json!({ "id": info.id, "name": info.name }));
    }
    None => {
      value.insert("objectCount".into(), Value::Null);
      value.insert("document".into(), Value::Null);
    }
  }

  let is_error = !errors.is_empty() || cancelled.is_some();
  let status = if cancelled.is_some() {
    "cancelled"
  } else if is_error {
    "failed"
  } else {
    "done"
  };
  let listed: Vec<Value> = errors.iter().take(MAX_REPORTED_ERRORS).map(Problem::to_json).collect();
  frontend.notify(
    jobs::JOB_EVENT,
    json!({
      "jobId": job_id, "phase": "end", "status": status, "done": completed, "total": total,
      "errors": listed, "error": cancelled, "seconds": started.elapsed().as_secs_f64(),
      "result": event_result(&value),
    }),
  );
  jobs::forget(job_id);

  ToolOutput { value: Value::Object(value), is_error, images: images.into_iter().map(|(_, image)| image).collect() }
}

/// The value a reference stands for, from the result of an earlier command.
fn lookup(
  target: &Target,
  path: &[&str],
  index: usize,
  commands: &[Command],
  labels: &HashMap<String, usize>,
  slots: &[Slot],
) -> Result<Value, String> {
  let found = target_index(target, index, commands.len(), labels)?;
  let source = describe(found, &commands[found].tool, commands[found].label.as_deref());
  match slots.get(found) {
    Some(Slot::Done(result)) => read_path(result, path, &source),
    Some(Slot::Restored(result)) => read_path(result, path, &source).map_err(|reason| {
      format!("{reason} (the result comes from the checkpoint of an earlier run, which keeps only ids and small results; run from an earlier command or give the value directly)")
    }),
    Some(Slot::Failed(_)) => Err(format!("{source} failed, so it has no result")),
    Some(Slot::Skipped) => Err(format!(
      "{source} was skipped by resumeFrom and the checkpoint file has no result for it; resume from an earlier command or give the value directly"
    )),
    _ => Err(format!("{source} was not executed")),
  }
}

/// Whether a tool takes a `documentId`: the editor's tools and the native file tools do; project and
/// git tools work on the workspace and reject it (except `project_save`, which saves a document).
fn accepts_document_id(tool: &str) -> bool {
  !crate::workspace_tools::is_workspace_tool(tool) || tool == "project_save"
}

/// Adds the batch's `documentId` to the params of a command that targets a document; a command may
/// still name its own. Used by the run and by validation alike.
fn add_document_id(tool: &str, params: &mut Value, id: &str) {
  if !accepts_document_id(tool) {
    return;
  }
  if let Some(params) = params.as_object_mut() {
    params.entry("documentId").or_insert_with(|| json!(id));
  }
}

/// The batch result as the job list keeps it (`job_status`): the whole result unless it is large,
/// then the per-command results go first, and the labels if even those are too many.
fn event_result(value: &Map<String, Value>) -> Value {
  let size = |map: &Map<String, Value>| Value::Object(map.clone()).to_string().len();
  let mut result = value.clone();
  if size(&result) <= MAX_EVENT_RESULT_BYTES {
    return Value::Object(result);
  }
  if result.remove("results").is_some() {
    result.insert("resultsOmitted".into(), json!("too large for the job list; run the batch with resultMode \"summary\" or read the checkpoint"));
  }
  if size(&result) > MAX_EVENT_RESULT_BYTES && result.remove("labels").is_some() {
    result.insert("labelsOmitted".into(), json!(true));
  }
  Value::Object(result)
}

/// The fields of a result that say what was made or touched.
fn identifying_fields(result: &Value) -> Map<String, Value> {
  let mut kept = Map::new();
  let Some(fields) = result.as_object() else {
    return kept;
  };
  for key in ID_FIELDS {
    if let Some(value) = fields.get(key).filter(|value| !value.is_null()) {
      kept.insert(key.into(), value.clone());
    }
  }
  for key in ID_LISTS {
    let Some(items) = fields.get(key).and_then(Value::as_array) else { continue };
    let reduced: Vec<Value> = items
      .iter()
      .filter_map(|item| match item {
        Value::Object(item) => {
          let brief: Map<String, Value> =
            ["id", "name"].iter().filter_map(|k| item.get(*k).map(|v| (k.to_string(), v.clone()))).collect();
          (!brief.is_empty()).then_some(Value::Object(brief))
        }
        Value::String(_) | Value::Number(_) => Some(item.clone()),
        _ => None,
      })
      .collect();
    if !reduced.is_empty() {
      kept.insert(key.into(), Value::Array(reduced));
    }
  }
  kept
}

// ---- validateOnly ----------------------------------------------------------------------------

/// Runs nothing: reports the problems found by `check_commands` and has the params of every other
/// command validated - by the native tools' own checks and by the frontend's schemas.
/// Params of app_validate_commands: the commands, and the document the batch runs against (for reference checks).
fn validate_params(commands: Vec<Value>, document_id: Option<&str>) -> Value {
  match document_id {
    Some(id) => json!({ "commands": commands, "documentId": id }),
    None => json!({ "commands": commands }),
  }
}

async fn validate<F: Frontend>(frontend: &F, total: usize, checked: Checked, document_id: Option<&str>) -> ToolOutput {
  let Checked { commands, mut problems, .. } = checked;
  // Problems with a command whose params contain a "$label.path" reference are only warnings: the
  // placeholder that stands in for the reference is a string, whatever the real value will be.
  let mut warnings = Vec::new();
  let mut frontend_commands = Vec::new();
  // Batch index and "has a path reference" for every entry of `frontend_commands`.
  let mut frontend_indices = Vec::new();
  let mut identities: Vec<(String, Option<String>)> = Vec::with_capacity(total);

  for (index, command) in commands.into_iter().enumerate() {
    let Some(Command { tool, params, label }) = command else {
      identities.push((String::new(), None));
      continue;
    };
    let mut params = Value::Object(params);
    let mut typed_reference = false;
    let mut placeholder = |text: &str| {
      Ok(match parse_reference(text)? {
        Parsed::Literal => None,
        Parsed::Escaped(literal) => Some(json!(literal)),
        Parsed::Reference { path, .. } => {
          typed_reference |= !path.is_empty();
          Some(json!(PLACEHOLDER))
        }
      })
    };
    // Cannot fail: check_commands has read every string already.
    let _ = substitute(&mut params, 0, &mut placeholder);

    if tools::is_native(&tool) {
      // The same params the run will pass on.
      if let Some(id) = document_id {
        add_document_id(&tool, &mut params, id);
      }
      if let Err(message) = tools::check_native(&tool, &params) {
        let problem = Problem { index: Some(index), tool: Some(tool.clone()), label: label.clone(), message };
        if typed_reference { warnings.push(problem) } else { problems.push(problem) }
      }
    } else if let Some(command) = frontend.command_id(&tool) {
      frontend_commands.push(json!({ "command": command, "params": params }));
      frontend_indices.push((index, typed_reference));
    }
    identities.push((tool, label));
  }

  let mut note = None;
  let mut params_validated = false;
  if !frontend_commands.is_empty() {
    match frontend.command_id(VALIDATE_TOOL) {
      None => {
        note = Some(
          "The params of the commands were NOT validated against their schemas: this version of the editor has no \
           app_validate_commands. Shape, tool names, labels and references were checked."
            .to_string(),
        );
      }
      // The editor takes a limited number of commands per call, so large batches go in chunks.
      Some(command) => {
        params_validated = true;
        for (chunk_number, chunk) in frontend_commands.chunks(VALIDATE_CHUNK).enumerate() {
          let offset = chunk_number * VALIDATE_CHUNK;
          match frontend.call(&command, validate_params(chunk.to_vec(), document_id), tools::FILE_TIMEOUT).await {
        Err(message) => {
          params_validated = false;
          note = Some(format!(
            "The params of the commands were NOT validated against their schemas: {message}. Shape, tool names, \
             labels and references were checked."
          ));
          break;
        }
        Ok(report) => {
          let reported = report.get("errors").and_then(Value::as_array).map(Vec::as_slice).unwrap_or_default();
          let mut understood = 0;
          for error in reported {
            let position = error.get("index").and_then(Value::as_u64).and_then(|i| usize::try_from(i).ok());
            let Some(&(index, typed_reference)) = position.and_then(|position| frontend_indices.get(offset + position)) else {
              continue;
            };
            understood += 1;
            let (tool, label) = &identities[index];
            let message = match error.get("message") {
              Some(Value::String(message)) => message.clone(),
              Some(other) => other.to_string(),
              None => "invalid params".into(),
            };
            let problem = Problem { index: Some(index), tool: Some(tool.clone()), label: label.clone(), message };
            if typed_reference { warnings.push(problem) } else { problems.push(problem) }
          }
          // Uncertain findings of the editor (e.g. a name that may come from a later reference) are warnings.
          for warning in report.get("warnings").and_then(Value::as_array).map(Vec::as_slice).unwrap_or_default() {
            let position = warning.get("index").and_then(Value::as_u64).and_then(|i| usize::try_from(i).ok());
            let Some(&(index, _)) = position.and_then(|position| frontend_indices.get(offset + position)) else { continue };
            let (tool, label) = &identities[index];
            let message = warning.get("message").and_then(Value::as_str).unwrap_or("check this command").to_string();
            warnings.push(Problem { index: Some(index), tool: Some(tool.clone()), label: label.clone(), message });
          }
          if report.get("valid").and_then(Value::as_bool) == Some(false) && understood == 0 {
            problems.push(Problem {
              index: None,
              tool: None,
              label: None,
              message: "The editor reported invalid commands without saying which".into(),
            });
          }
        }
          }
        }
      }
    }
  } else {
    // Nothing for the frontend to look at.
    params_validated = true;
  }
  problems.sort_by_key(|problem| problem.index);
  warnings.sort_by_key(|problem| problem.index);

  // Params that could not be checked are no verdict: the batch is not reported as valid.
  let valid = problems.is_empty() && params_validated;
  let mut value = Map::new();
  value.insert("valid".into(), json!(valid));
  value.insert("commands".into(), json!(total));
  insert_errors(&mut value, "errors", &problems);
  if !warnings.is_empty() {
    insert_errors(&mut value, "warnings", &warnings);
    value.insert(
      "warningsNote".into(),
      json!("These commands take a value from a \"$label.path\" reference, which was checked as a placeholder string; the message may not apply to the real value."),
    );
  }
  value.insert("paramsValidated".into(), json!(params_validated));
  if let Some(note) = note {
    value.insert("note".into(), json!(note));
  }
  ToolOutput { value: Value::Object(value), is_error: !valid, images: Vec::new() }
}

#[cfg(test)]
#[path = "batch_tests.rs"]
mod tests;
