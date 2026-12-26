//! Backend parts of the agent tools (`src/agentTools` in the frontend): app facts for `app_capabilities`,
//! regenerating the MCP token, reading script files, running Python scripts as subprocesses that print
//! NDJSON command lines, and longer MCP timeouts for the agent tools that take a while.

use std::io::{BufRead, BufReader, Read};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::{Arc, Mutex, mpsc};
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

/// Time limits of the frontend tools that can take longer than the usual 30 s: (tool names, limit).
/// Add a tool here when it works on whole scenes, many pictures or many files. Anything not listed gets `CALL_TIMEOUT`.
const TOOL_LIMITS: [(&[&str], Duration); 3] = [
  // The calls of a transaction are never withdrawn (a batch sends them the same way): see `bridge::UNLIMITED`.
  (&["history_begin_transaction", "history_commit_transaction", "history_rollback_transaction"], crate::bridge::UNLIMITED),
  (
    &[
      "script_run",
      "view_survey",
      "view_visible_objects",
      "scene_check",
      "view_screenshot",
      "group_sync",
      "scene_add_meshes",
      "scene_query",
      "scene_boolean",
      "modifier_apply",
      "uv_unwrap",
      "uv_pack",
      "skin_auto_weights",
      "skin_bind",
      "texture_normal_from_height",
      "texture_export",
      "asset_generate",
      "asset_reload",
      "library_import",
      "library_save_textures",
      "library_link_all",
      "library_refresh",
      "document_import_java",
      "document_import_bbmodel",
      "document_open_model_file",
      "export_file",
      "export_gltf",
      "import_file",
    ],
    tools::FILE_TIMEOUT,
  ),
  // Baking and converting whole folders of models run for minutes on dense scenes.
  (&["bake_ao", "bake_normal", "document_convert_models"], Duration::from_secs(600)),
];

/// How long an MCP call of a frontend tool may take.
pub fn frontend_timeout(tool: &str) -> Duration {
  TOOL_LIMITS.iter().find(|(names, _)| names.contains(&tool)).map_or(CALL_TIMEOUT, |(_, limit)| *limit)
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
  #[cfg(unix)]
  {
    use std::os::unix::process::CommandExt;
    // A process group of its own, so that a timeout can kill what the process started as well.
    command.process_group(0);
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
  let mut child: Child = hidden(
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
  let deadline = Instant::now() + timeout;
  let stdout = child.stdout.take().ok_or("no stdout")?;
  let mut stderr_pipe = child.stderr.take().ok_or("no stderr")?;

  // Both pipes are read in threads of their own and the waiting happens here, with the deadline in sight:
  // a pipe that stays open (a grandchild holds it) or a read that fails must never keep us from killing.
  // stderr is kept as it arrives, so a traceback is not lost when a grandchild keeps the pipe open.
  let stderr_buffer = Arc::new(Mutex::new(Vec::<u8>::new()));
  let (stderr_done_tx, stderr_done_rx) = mpsc::channel::<()>();
  {
    let stderr_buffer = stderr_buffer.clone();
    std::thread::spawn(move || {
      let mut chunk = [0u8; 8192];
      while let Ok(n) = stderr_pipe.read(&mut chunk) {
        if n == 0 {
          break;
        }
        let mut buffer = stderr_buffer.lock().unwrap();
        buffer.extend_from_slice(&chunk[..n]);
        if buffer.len() > 2 * MAX_STDERR {
          let cut = buffer.len() - MAX_STDERR;
          buffer.drain(..cut);
        }
      }
      let _ = stderr_done_tx.send(());
    });
  }
  // Bounded: a script that prints faster than the lines are handled makes the reader wait, and the pipe (so the
  // script) with it, instead of growing memory without limit. A reader waiting to send ends when this function
  // returns (the receiver is dropped); one blocked in `read` (a grandchild holding the pipe open) only ends when
  // the pipe closes, as before.
  let (line_tx, line_rx) = mpsc::sync_channel::<String>(STDOUT_LINES_BUFFERED);
  std::thread::spawn(move || {
    let mut reader = BufReader::new(stdout);
    let mut buffer = Vec::new();
    loop {
      buffer.clear();
      match reader.read_until(b'\n', &mut buffer) {
        Ok(0) | Err(_) => break,
        Ok(_) => {
          let line = String::from_utf8_lossy(&buffer);
          if line_tx.send(line.trim_end_matches(['\n', '\r']).to_string()).is_err() {
            break;
          }
        }
      }
    }
  });

  let mut lines = 0;
  let mut timed_out = false;
  let mut status = None;
  // After the process has ended, lines still in the pipe are collected for this long at most.
  let mut drain_until: Option<Instant> = None;
  // Output is never collected longer than this after the process ended, however steadily it keeps coming.
  let mut hard_end: Option<Instant> = None;
  let mut stdout_open = true;
  loop {
    let now = Instant::now();
    if status.is_none() {
      if let Some(exit) = child.try_wait().map_err(|e| e.to_string())? {
        status = Some(exit);
        drain_until = Some(now + DRAIN_GRACE);
        hard_end = Some(now + DRAIN_MAX);
      } else if now >= deadline {
        timed_out = true;
        kill_tree(&mut child);
        status = child.wait().ok();
        drain_until = Some(now + DRAIN_GRACE);
        hard_end = Some(now + DRAIN_MAX);
      }
    }
    if let (Some(end), Some(hard)) = (drain_until, hard_end)
      && (!stdout_open || now >= end.min(hard))
    {
      // Lines that already arrived are handed over (a process that escaped and keeps printing is cut off at `hard`);
      // the grace only limits waiting for new ones.
      while Instant::now() < hard
        && let Ok(line) = line_rx.try_recv()
      {
        lines += 1;
        on_line(line);
      }
      break;
    }
    if !stdout_open {
      // stdout is closed but the process may still run: only the deadline or its end matters.
      std::thread::sleep(POLL);
      continue;
    }
    match line_rx.recv_timeout(POLL) {
      Ok(line) => {
        lines += 1;
        on_line(line);
        // Output still flowing after the end of the process: keep collecting while it does.
        if drain_until.is_some() {
          drain_until = Some(Instant::now() + DRAIN_GRACE);
        }
      }
      Err(mpsc::RecvTimeoutError::Timeout) => {}
      Err(mpsc::RecvTimeoutError::Disconnected) => stdout_open = false,
    }
  }
  // A grandchild may still hold stderr open: do not wait for it for long.
  let _ = stderr_done_rx.recv_timeout(DRAIN_GRACE);
  let stderr = tail_text(&String::from_utf8_lossy(&stderr_buffer.lock().unwrap()));
  Ok(PythonRun { exit_code: status.and_then(|s| s.code()), stderr, timed_out, lines })
}

/// How many stdout lines may wait to be handed over before the reader stops reading the pipe.
const STDOUT_LINES_BUFFERED: usize = 4096;
/// How often the run is checked for its end or its deadline.
const POLL: Duration = Duration::from_millis(20);
/// How long output is still collected after the process ended (a grandchild may keep the pipes open).
const DRAIN_GRACE: Duration = Duration::from_millis(500);
/// The most time output is collected after the process ended.
const DRAIN_MAX: Duration = Duration::from_secs(5);

/// The last `MAX_STDERR` bytes of `text`, cut at a character boundary.
fn tail_text(text: &str) -> String {
  if text.len() <= MAX_STDERR {
    return text.to_string();
  }
  let mut start = text.len() - MAX_STDERR;
  while !text.is_char_boundary(start) {
    start += 1;
  }
  text[start..].to_string()
}

/// Kills the process and, where the system allows, the processes it started.
fn kill_tree(child: &mut Child) {
  #[cfg(windows)]
  {
    let _ = hidden(Command::new("taskkill").args(["/T", "/F", "/PID", &child.id().to_string()]))
      .stdin(Stdio::null())
      .stdout(Stdio::null())
      .stderr(Stdio::null())
      .status();
  }
  #[cfg(unix)]
  {
    // The child leads a process group of its own (see `hidden`).
    let _ = Command::new("kill")
      .args(["-s", "KILL", "--", &format!("-{}", child.id())])
      .stdin(Stdio::null())
      .stdout(Stdio::null())
      .stderr(Stdio::null())
      .status();
  }
  let _ = child.kill();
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
    assert!(frontend_timeout("bake_ao") > tools::FILE_TIMEOUT);
    assert!(frontend_timeout("document_convert_models") > tools::FILE_TIMEOUT);
    assert_eq!(frontend_timeout("uv_unwrap"), tools::FILE_TIMEOUT);
    // Computed in the call inside scripts and transactions.
    assert_eq!(frontend_timeout("skin_auto_weights"), tools::FILE_TIMEOUT);
    assert_eq!(frontend_timeout("skin_bind"), tools::FILE_TIMEOUT);
    // Called directly they are never withdrawn either, as in a transaction batch.
    for tool in ["history_begin_transaction", "history_commit_transaction", "history_rollback_transaction"] {
      assert_eq!(frontend_timeout(tool), crate::bridge::UNLIMITED, "{tool}");
    }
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
  fn python_timeout_holds_when_stdout_misbehaves() {
    let Some((python, _)) = find_python() else {
      return;
    };
    let dir = std::env::temp_dir().join(format!("tessel-python-test-stdout-{}", std::process::id()));
    std::fs::create_dir_all(&dir).unwrap();
    std::fs::write(dir.join("tessel.py"), "").unwrap();
    let cases = [
      // A byte that is not UTF-8, then a long sleep.
      ("bad.py", "import sys, time\nsys.stdout.buffer.write(b'\\xff\\n')\nsys.stdout.flush()\ntime.sleep(30)\n"),
      // stdout closed, process keeps running.
      ("closed.py", "import os, time\nos.close(1)\ntime.sleep(30)\n"),
    ];
    for (name, code) in cases {
      let script = dir.join(name);
      std::fs::write(&script, code).unwrap();
      let started = Instant::now();
      let run = run_python(&python, &dir, &script, "null", Duration::from_millis(500), |_| {}).unwrap();
      assert!(run.timed_out, "{name}");
      assert!(started.elapsed() < Duration::from_secs(10), "{name} took {:?}", started.elapsed());
    }

    // Many lines printed at once all arrive, also though the process has ended before they are handed over.
    let script = dir.join("many.py");
    std::fs::write(&script, "import sys\nsys.stdout.write('x\\n' * 50000)\nsys.stdout.flush()\n").unwrap();
    let mut count = 0u64;
    let run = run_python(&python, &dir, &script, "null", Duration::from_secs(20), |_| count += 1).unwrap();
    assert_eq!(count, 50_000);
    assert_eq!(run.lines, 50_000);

    // Stderr written before a timeout is kept.
    let script = dir.join("err.py");
    std::fs::write(&script, "import sys, time\nsys.stderr.write('Traceback marker\\n')\nsys.stderr.flush()\ntime.sleep(30)\n").unwrap();
    let run = run_python(&python, &dir, &script, "null", Duration::from_millis(1500), |_| {}).unwrap();
    assert!(run.timed_out);
    assert!(run.stderr.contains("Traceback marker"));

    // A child that outlives the script and keeps stdout open must not hold the run up.
    let script = dir.join("grandchild.py");
    std::fs::write(
      &script,
      "import subprocess, sys\nsubprocess.Popen([sys.executable, '-c', 'import time; time.sleep(30)'])\nprint('hi')\n",
    )
    .unwrap();
    let started = Instant::now();
    let mut lines = Vec::new();
    let run = run_python(&python, &dir, &script, "null", Duration::from_secs(20), |line| lines.push(line)).unwrap();
    assert_eq!(lines, ["hi"]);
    assert!(!run.timed_out);
    assert!(started.elapsed() < Duration::from_secs(10), "took {:?}", started.elapsed());

    // A descendant that keeps printing steadily cannot keep the run from returning.
    let script = dir.join("chatty.py");
    std::fs::write(
      &script,
      "import subprocess, sys\nsubprocess.Popen([sys.executable, '-c', 'import time\\nfor _ in range(1200):\\n print(1, flush=True)\\n time.sleep(0.01)'])\nprint('hi')\n",
    )
    .unwrap();
    let started = Instant::now();
    let run = run_python(&python, &dir, &script, "null", Duration::from_secs(20), |_| {}).unwrap();
    assert!(!run.timed_out);
    assert!(started.elapsed() < Duration::from_secs(8), "took {:?}", started.elapsed());
    let _ = std::fs::remove_dir_all(&dir);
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
