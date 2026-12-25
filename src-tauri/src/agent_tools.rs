//! Backend parts of the agent tools (`src/agentTools` in the frontend): app facts for `app_capabilities`,
//! regenerating the MCP token, reading script files, running Python scripts as subprocesses that print
//! NDJSON command lines, and longer MCP timeouts for the agent tools that take a while.

use std::io::{BufRead, BufReader, Read};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use serde_json::{Value, json};
use tauri::{AppHandle, Emitter, Manager, State};

use crate::bridge::{Bridge, CALL_TIMEOUT, MAIN_WINDOW};
use crate::{files, mcp, tools};

/// Event with one stdout line of a running Python script: `{ runId, line }`.
pub const SCRIPT_LINE_EVENT: &str = "script://line";
/// Largest script file that is read.
const MAX_SCRIPT_BYTES: u64 = 5 * 1024 * 1024;
/// Most stderr text kept of a script.
const MAX_STDERR: usize = 64 * 1024;
/// Executables tried for Python, in order.
const PYTHON_CANDIDATES: [&str; 3] = ["python", "python3", "py"];

/// Frontend tools that can take longer than the usual 30 s (many pictures, scripts, whole-scene checks).
const SLOW_TOOLS: [&str; 8] =
  ["script_run", "view_survey", "view_visible_objects", "scene_check", "view_screenshot", "group_sync", "scene_add_meshes", "scene_query"];

/// How long an MCP call of a frontend tool may take.
pub fn frontend_timeout(tool: &str) -> Duration {
  if SLOW_TOOLS.contains(&tool) { tools::FILE_TIMEOUT } else { CALL_TIMEOUT }
}

/// Version of the app and the names of the tools implemented here in the backend.
#[tauri::command]
pub fn app_info(app: AppHandle) -> Value {
  let native: Vec<&str> = tools::native_tools().iter().map(|tool| tool.name).collect();
  json!({ "version": app.package_info().version.to_string(), "nativeTools": native })
}

/// Creates a new MCP access token, stores it and uses it from now on. Returns the new token.
#[tauri::command]
pub fn mcp_regenerate_token(app: AppHandle, bridge: State<'_, Arc<Bridge>>) -> Result<String, String> {
  let dir = app.path().app_config_dir().map_err(|e| format!("Could not find the settings folder: {e}"))?;
  let token = mcp::create_token(&dir.join("mcp-token")).map_err(|e| format!("Could not store the new token: {e}"))?;
  bridge.set_token(token.clone());
  Ok(token)
}

/// Whether the path names a script file (`.js`, `.mjs`, `.py`).
pub fn is_script_file(path: &str) -> bool {
  matches!(files::extension(path).as_str(), "js" | "mjs" | "py")
}

/// Reads a script file (.js, .mjs, .py) as text.
#[tauri::command]
pub async fn script_read_file(path: String) -> Result<String, String> {
  if !is_script_file(&path) {
    return Err(format!("\"{path}\" is not a script file: it must end in .js, .mjs or .py"));
  }
  let bytes = files::read_bytes_capped(&path, MAX_SCRIPT_BYTES, "run as a script").await?;
  files::decode_text_capped(&bytes, MAX_SCRIPT_BYTES).map_err(|e| format!("\"{path}\" cannot be read: {e}"))
}

fn hidden(command: &mut Command) -> &mut Command {
  #[cfg(windows)]
  {
    use std::os::windows::process::CommandExt;
    // CREATE_NO_WINDOW: no console window flashes up for the subprocess.
    command.creation_flags(0x0800_0000);
  }
  command
}

/// The version text if `executable --version` is a Python 3.
fn python_version(executable: &str) -> Option<String> {
  let output = hidden(Command::new(executable).arg("--version")).stdin(Stdio::null()).output().ok()?;
  if !output.status.success() {
    return None;
  }
  let text = format!("{}{}", String::from_utf8_lossy(&output.stdout), String::from_utf8_lossy(&output.stderr));
  let text = text.trim();
  text.starts_with("Python 3").then(|| text.to_string())
}

fn find_python() -> Option<(String, String)> {
  PYTHON_CANDIDATES.iter().find_map(|exe| python_version(exe).map(|version| (exe.to_string(), version)))
}

/// Whether a Python 3 executable is on the PATH: `{ available, executable?, version? }`.
#[tauri::command]
pub async fn script_python_info() -> Value {
  match tauri::async_runtime::spawn_blocking(find_python).await.ok().flatten() {
    Some((executable, version)) => json!({ "available": true, "executable": executable, "version": version }),
    None => json!({ "available": false }),
  }
}

/// A folder of its own for one run: the `tessel` helper module and, for inline code, the script.
fn run_dir(run_id: &str) -> PathBuf {
  let safe: String = run_id.chars().filter(|c| c.is_ascii_alphanumeric() || *c == '-').take(40).collect();
  std::env::temp_dir().join("tessel-scripts").join(format!("{}-{safe}", std::process::id()))
}

/// What a finished Python run reports.
#[derive(Debug, serde::Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct PythonRun {
  pub exit_code: Option<i32>,
  pub stderr: String,
  pub timed_out: bool,
  /// Number of stdout lines sent as events (the frontend waits until it has them all).
  pub lines: u64,
}

/// Runs `python -u <script>` with the helper module importable, hands every stdout line to `on_line` as it
/// arrives, and kills the process after `timeout`.
pub fn run_python(
  executable: &str,
  dir: &Path,
  script: &Path,
  args_json: &str,
  timeout: Duration,
  mut on_line: impl FnMut(String),
) -> Result<PythonRun, String> {
  let python_path = match std::env::var_os("PYTHONPATH") {
    Some(existing) if !existing.is_empty() => {
      let mut paths = vec![dir.to_path_buf()];
      paths.extend(std::env::split_paths(&existing));
      std::env::join_paths(paths).map_err(|e| e.to_string())?
    }
    _ => dir.as_os_str().to_os_string(),
  };
  let child: Child = hidden(
    Command::new(executable)
      .arg("-u")
      .arg(script)
      .current_dir(script.parent().unwrap_or(dir))
      .env("PYTHONPATH", python_path)
      .env("PYTHONIOENCODING", "utf-8")
      .env("TESSEL_ARGS", args_json)
      .stdin(Stdio::null())
      .stdout(Stdio::piped())
      .stderr(Stdio::piped()),
  )
  .spawn()
  .map_err(|e| format!("Could not start {executable}: {e}"))?;
  let child = Arc::new(Mutex::new(child));
  let stdout = child.lock().unwrap().stdout.take().ok_or("no stdout")?;
  let mut stderr_pipe = child.lock().unwrap().stderr.take().ok_or("no stderr")?;

  let stderr_thread = std::thread::spawn(move || {
    let mut buffer = Vec::new();
    let _ = stderr_pipe.read_to_end(&mut buffer);
    let text = String::from_utf8_lossy(&buffer).into_owned();
    if text.len() <= MAX_STDERR {
      return text;
    }
    let mut start = text.len() - MAX_STDERR;
    while !text.is_char_boundary(start) {
      start += 1;
    }
    text[start..].to_string()
  });

  let done = Arc::new(AtomicBool::new(false));
  let timed_out = Arc::new(AtomicBool::new(false));
  let watchdog = {
    let (child, done, timed_out) = (child.clone(), done.clone(), timed_out.clone());
    std::thread::spawn(move || {
      let deadline = Instant::now() + timeout;
      while !done.load(Ordering::Relaxed) {
        if Instant::now() >= deadline {
          timed_out.store(true, Ordering::Relaxed);
          let _ = child.lock().unwrap().kill();
          return;
        }
        std::thread::sleep(Duration::from_millis(50));
      }
    })
  };

  let mut lines = 0;
  for line in BufReader::new(stdout).lines() {
    match line {
      Ok(line) => {
        lines += 1;
        on_line(line);
      }
      Err(_) => break,
    }
  }
  let status = child.lock().unwrap().wait().map_err(|e| e.to_string())?;
  done.store(true, Ordering::Relaxed);
  let _ = watchdog.join();
  let stderr = stderr_thread.join().unwrap_or_default();
  Ok(PythonRun { exit_code: status.code(), stderr, timed_out: timed_out.load(Ordering::Relaxed), lines })
}

/// Runs a Python script (inline `code` or a `.py` file) for `script.run`. Every stdout line is emitted as
/// `script://line` `{ runId, line }` to the editor window while the script runs.
#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn script_run_python(
  app: AppHandle,
  run_id: String,
  code: Option<String>,
  file: Option<String>,
  args: Value,
  module: String,
  timeout_ms: u64,
) -> Result<PythonRun, String> {
  let (executable, _) = tauri::async_runtime::spawn_blocking(find_python)
    .await
    .map_err(|e| e.to_string())?
    .ok_or("No Python 3 found on the PATH (tried python, python3 and py)")?;
  let dir = run_dir(&run_id);
  std::fs::create_dir_all(&dir).map_err(|e| format!("Could not create \"{}\": {e}", dir.display()))?;
  std::fs::write(dir.join("tessel.py"), module).map_err(|e| e.to_string())?;
  let script = match (code, file) {
    (Some(code), None) => {
      let path = dir.join("script.py");
      std::fs::write(&path, code).map_err(|e| e.to_string())?;
      path
    }
    (None, Some(file)) => {
      if files::extension(&file) != "py" {
        return Err(format!("\"{file}\" is not a Python file (.py)"));
      }
      PathBuf::from(file)
    }
    _ => return Err("Give exactly one of code or file".into()),
  };
  let args_json = args.to_string();
  let timeout = Duration::from_millis(timeout_ms.clamp(100, 600_000));
  let result = tauri::async_runtime::spawn_blocking(move || {
    run_python(&executable, &dir, &script, &args_json, timeout, |line| {
      let _ = app.emit_to(MAIN_WINDOW, SCRIPT_LINE_EVENT, json!({ "runId": run_id, "line": line }));
    })
    .inspect(|_| {
      let _ = std::fs::remove_dir_all(&dir);
    })
  })
  .await
  .map_err(|e| e.to_string())?;
  result
}

#[cfg(test)]
mod tests {
  use super::*;

  #[test]
  fn slow_agent_tools_get_the_long_timeout() {
    assert_eq!(frontend_timeout("view_survey"), tools::FILE_TIMEOUT);
    assert_eq!(frontend_timeout("script_run"), tools::FILE_TIMEOUT);
    assert_eq!(frontend_timeout("scene_add_primitive"), CALL_TIMEOUT);
  }

  #[test]
  fn only_script_files_are_read() {
    assert!(is_script_file("C:\\scripts\\houses.js"));
    assert!(is_script_file("/a/b.PY"));
    assert!(is_script_file("x.mjs"));
    assert!(!is_script_file("x.exe"));
    assert!(!is_script_file("x.tessel"));
  }

  #[test]
  fn run_folders_are_safe_names() {
    let dir = run_dir("../../evil run");
    let name = dir.file_name().unwrap().to_string_lossy().into_owned();
    assert!(!name.contains(".."));
    assert!(!name.contains(' '));
  }

  #[test]
  fn python_lines_stream_and_timeouts_kill() {
    let Some((python, _)) = find_python() else {
      return; // No Python on this machine: nothing to run.
    };
    let dir = std::env::temp_dir().join(format!("tessel-python-test-{}", std::process::id()));
    std::fs::create_dir_all(&dir).unwrap();
    std::fs::write(dir.join("tessel.py"), "import os\nargs = os.environ.get('TESSEL_ARGS')\n").unwrap();
    let script = dir.join("ok.py");
    std::fs::write(&script, "import tessel\nprint('{\"tool\": \"x\"}')\nprint(tessel.args)\n").unwrap();
    let mut lines = Vec::new();
    let run = run_python(&python, &dir, &script, "[1,2]", Duration::from_secs(30), |line| lines.push(line)).unwrap();
    assert_eq!(run.exit_code, Some(0));
    assert!(!run.timed_out);
    assert_eq!(lines, ["{\"tool\": \"x\"}", "[1,2]"]);
    assert_eq!(run.lines, 2);

    let slow = dir.join("slow.py");
    std::fs::write(&slow, "import time\ntime.sleep(20)\n").unwrap();
    let run = run_python(&python, &dir, &slow, "null", Duration::from_millis(300), |_| {}).unwrap();
    assert!(run.timed_out);
    std::fs::remove_dir_all(&dir).unwrap();
  }
}
