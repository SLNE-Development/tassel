//! Long-running native work (batches) as entries of the editor's activity list: ids,
//! cancellation requests and the events that keep the list up to date. The list itself lives in the
//! frontend (src/app/jobs.ts); the backend only reports.

use std::collections::HashMap;
use std::path::Path;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, LazyLock, Mutex};

use serde_json::{Value, json};
use tauri::AppHandle;
use tauri_plugin_opener::OpenerExt;

use crate::batch;
use crate::bridge::Bridge;
use crate::shares;
use crate::tools::{self, ToolOutput};

/// Event the frontend listens to for native jobs: `{ jobId, phase: "start" | "progress" | "end", ... }`.
pub const JOB_EVENT: &str = "jobs://native";

static NEXT: AtomicU64 = AtomicU64::new(1);
/// Job id -> why it was cancelled.
static CANCELLED: LazyLock<Mutex<HashMap<String, String>>> = LazyLock::new(|| Mutex::new(HashMap::new()));

/// A new batch job id; unique for this run of the app.
pub fn new_id() -> String {
  let millis = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_millis()).unwrap_or(0);
  format!("batch-{millis:x}-{}", NEXT.fetch_add(1, Ordering::Relaxed))
}

/// Asks a running native job to stop.
pub fn request_cancel(job_id: &str, reason: &str) {
  CANCELLED.lock().unwrap().insert(job_id.to_string(), reason.to_string());
}

/// The reason, if the job was asked to stop.
pub fn cancel_reason(job_id: &str) -> Option<String> {
  CANCELLED.lock().unwrap().get(job_id).cloned()
}

/// Forgets a finished job's cancellation request.
pub fn forget(job_id: &str) {
  CANCELLED.lock().unwrap().remove(job_id);
}

#[tauri::command]
pub fn job_cancel_native(job_id: String, reason: Option<String>) {
  request_cancel(&job_id, reason.as_deref().unwrap_or("Cancelled by the user"));
}

/// Shows a file or folder in the system file manager.
#[tauri::command]
pub fn reveal_path(app: AppHandle, path: String) -> Result<(), String> {
  if !Path::new(&path).is_absolute() {
    return Err(format!("\"{}\" is not an absolute path", tools::short(&path)));
  }
  app.opener().reveal_item_in_dir(&path).map_err(|e| format!("Could not show the file: {e}"))
}

/// `open_path` leaves a network location alone unless the user chose a file from its share.
fn openable(path: &str, shares: &shares::Shares) -> Result<(), String> {
  if !shares.refuses(path) {
    return Ok(());
  }
  Err(format!("\"{path}\" is on a network location Tessel does not open files from. Open it from your file manager."))
}

/// Opens a file with the program the system uses for it. Not on a refused network path: that program may be
/// Tessel itself, which takes what it is started with as the user's choice (`shares`).
#[tauri::command]
pub fn open_path(app: AppHandle, path: String) -> Result<(), String> {
  if !Path::new(&path).is_absolute() {
    return Err(format!("\"{}\" is not an absolute path", tools::short(&path)));
  }
  openable(&path, &shares::chosen())?;
  app.opener().open_path(&path, None::<&str>).map_err(|e| format!("Could not open the file: {e}"))
}

/// Takes `async` out of the arguments; true when the call should run in the background.
pub fn take_async(args: &mut Value) -> Result<bool, String> {
  let Some(map) = args.as_object_mut() else { return Ok(false) };
  match map.remove("async") {
    None | Some(Value::Null) => Ok(false),
    Some(Value::Bool(flag)) => Ok(flag),
    Some(_) => Err("\"async\" must be true or false".into()),
  }
}

/// Starts a batch in the background and answers with its job id. The activity list shows its progress and
/// `job_status` reports it, with the batch result once it has ended. The batch is read and checked
/// first: a problem with the arguments, the file or the commands (and the answer of `validateOnly`)
/// is the answer of this call, as without `async`, because no job exists for it.
pub async fn spawn(bridge: Arc<Bridge>, mut args: Value) -> ToolOutput {
  let job_id = new_id();
  if let Some(map) = args.as_object_mut() {
    map.insert("jobId".into(), json!(job_id));
  }
  let plan = match batch::prepare(bridge.as_ref(), args).await {
    Ok(plan) => plan,
    Err(output) => return output,
  };
  let id = job_id.clone();
  tauri::async_runtime::spawn(async move {
    // The batch reports its own end.
    batch::run_plan(bridge.as_ref(), plan).await;
    forget(&id);
  });
  let value = json!({
    "jobId": job_id,
    "async": true,
    "message": "Started in the background. Poll job_status { jobId } (or jobs_list) for progress and the result; job_cancel { jobId } stops it."
  });
  ToolOutput { value, is_error: false, images: Vec::new() }
}

/// Runs `future` on the runtime on its own and waits for its output. When the caller is dropped meanwhile (the MCP
/// client went away or cancelled its request), `future` still runs to its end: a batch that is stopped between
/// `begin_transaction` and the commit or rollback would leave the transaction open.
pub async fn detached<T: Send + 'static>(future: impl Future<Output = T> + Send + 'static) -> Option<T> {
  tauri::async_runtime::spawn(future).await.ok()
}

#[cfg(test)]
mod tests {
  use super::*;

  #[test]
  fn a_dropped_caller_does_not_stop_the_detached_work() {
    let (sender, receiver) = std::sync::mpsc::channel();
    tauri::async_runtime::block_on(async {
      let waiting = detached(async move {
        tokio::time::sleep(std::time::Duration::from_millis(100)).await;
        sender.send("rolled back").unwrap();
      });
      // The caller gives up after a moment, as when the MCP request is cancelled.
      let _ = tokio::time::timeout(std::time::Duration::from_millis(10), waiting).await;
      assert_eq!(receiver.recv_timeout(std::time::Duration::from_secs(5)), Ok("rolled back"));
    });
  }

  #[test]
  fn a_refused_output_file_says_how_to_open_it() {
    let mut shares = shares::Shares::default();
    shares.record(Path::new(r"\\nas\renders\a.png"));
    assert_eq!(openable(r"\\nas\renders\b.png", &shares), Ok(()));
    let message = openable(r"\\other\renders\b.png", &shares).unwrap_err();
    assert!(message.contains(r"\\other\renders\b.png") && message.contains("file manager"), "{message}");
    assert!(!message.contains("relink"), "{message}");
  }
}
