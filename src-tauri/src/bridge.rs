//! The link between the MCP server and the frontend's command system.
//!
//! The frontend registers its commands once at startup (`mcp_register_commands`). To run one,
//! we emit `mcp://call` to the main webview and wait for `mcp_respond` with the same request id.

use std::collections::HashMap;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex, RwLock};
use std::time::Duration;

use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use tauri::{AppHandle, Emitter, Manager, State};
use tokio::sync::oneshot;

pub const MAIN_WINDOW: &str = "main";
pub const CALL_EVENT: &str = "mcp://call";
/// Sent when a call timed out, so the editor can drop it if it has not started yet: `{ requestId }`.
pub const CANCEL_EVENT: &str = "mcp://cancel";
pub const CALL_TIMEOUT: Duration = Duration::from_secs(30);
/// The "time limit" of a call that must never be given up on or withdrawn: the calls that open and close a
/// transaction (see `batch::transaction_call`).
pub const UNLIMITED: Duration = Duration::MAX;

/// The error for a call the editor did not answer in time. The time counts from the request, also while it
/// waited behind other commands.
pub fn timeout_message(command: &str, timeout: Duration) -> String {
  format!(
    "The editor did not answer \"{command}\" within {} seconds. If the call was still waiting behind another command, it was withdrawn and will not run. If it had already started, it cannot be stopped and may still finish: check the document before repeating it.",
    timeout.as_secs()
  )
}

pub type Reply = Result<Value, String>;

/// What the MCP tools need from the editor window. A trait so that the tools (and the batch engine
/// in particular) can be tested without the app.
pub trait Frontend: Sync {
  /// Dotted command id of a registered frontend tool, by its MCP tool name.
  fn command_id(&self, tool: &str) -> Option<String>;
  /// False until the frontend has registered its commands.
  fn is_ready(&self) -> bool;
  /// Runs a frontend command by its dotted id and waits for the result.
  fn call(&self, command: &str, params: Value, timeout: Duration) -> impl Future<Output = Reply> + Send;
  /// Sends an event to the editor window without waiting (progress of long work for the activity list).
  fn notify(&self, _event: &str, _payload: Value) {}
}

/// A frontend command as exposed to MCP clients.
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FrontendCommand {
  /// MCP tool name, e.g. `scene_add_primitive`.
  pub name: String,
  /// Command id in the frontend, e.g. `scene.add_primitive`.
  pub id: Option<String>,
  #[serde(default)]
  pub description: String,
  /// JSON Schema of the parameters.
  #[serde(default)]
  pub input_schema: Value,
}

impl FrontendCommand {
  pub fn command_id(&self) -> String {
    self.id.clone().unwrap_or_else(|| self.name.replacen('_', ".", 1))
  }
}

#[derive(Debug, Clone, Serialize)]
pub struct McpStatus {
  pub running: bool,
  pub url: String,
  /// Access token MCP clients must send as `Authorization: Bearer <token>`. Shown in the UI.
  pub token: String,
  pub error: Option<String>,
}

pub struct Bridge {
  app: AppHandle,
  commands: RwLock<Vec<FrontendCommand>>,
  pending: Mutex<HashMap<String, oneshot::Sender<Reply>>>,
  next_id: AtomicU64,
  status: RwLock<McpStatus>,
}

impl Bridge {
  pub fn new(app: AppHandle, token: String) -> Self {
    Self {
      app,
      commands: RwLock::new(Vec::new()),
      pending: Mutex::new(HashMap::new()),
      next_id: AtomicU64::new(1),
      status: RwLock::new(McpStatus { running: false, url: crate::mcp::url(), token, error: None }),
    }
  }

  pub fn commands(&self) -> Vec<FrontendCommand> {
    self.commands.read().unwrap().clone()
  }

  fn find_command(&self, tool: &str) -> Option<FrontendCommand> {
    self.commands.read().unwrap().iter().find(|c| c.name == tool).cloned()
  }

  /// The access token MCP clients must send.
  pub fn token(&self) -> String {
    self.status.read().unwrap().token.clone()
  }

  /// Replaces the access token (requests are checked against it from now on).
  pub fn set_token(&self, token: String) {
    self.status.write().unwrap().token = token;
  }

  pub fn set_status(&self, running: bool, error: Option<String>) {
    let mut status = self.status.write().unwrap();
    status.running = running;
    status.error = error;
  }

  /// Runs a frontend command by its dotted id and waits up to `timeout` for the result.
  async fn call_with_timeout(&self, command: &str, params: Value, timeout: Duration) -> Reply {
    if self.commands.read().unwrap().is_empty() {
      return Err(
        "The Tessel editor window has not finished starting (no commands registered yet). Try again in a moment."
          .into(),
      );
    }
    let Some(window) = self.app.get_webview_window(MAIN_WINDOW) else {
      return Err("The Tessel editor window is not open.".into());
    };

    let request_id = format!("mcp-{}", self.next_id.fetch_add(1, Ordering::Relaxed));
    let (tx, rx) = oneshot::channel();
    self.pending.lock().unwrap().insert(request_id.clone(), tx);

    let payload = json!({ "requestId": request_id, "command": command, "params": params });
    if let Err(e) = window.emit_to(MAIN_WINDOW, CALL_EVENT, payload) {
      self.pending.lock().unwrap().remove(&request_id);
      return Err(format!("Could not reach the Tessel editor window: {e}"));
    }

    if timeout == UNLIMITED {
      // Never given up on and never withdrawn (the commit or rollback of a transaction): the editor answers when
      // the command has run, however long it waited behind others.
      return match rx.await {
        Ok(reply) => reply,
        Err(_) => Err(format!("The editor dropped the request for \"{command}\".")),
      };
    }
    match tokio::time::timeout(timeout, rx).await {
      Ok(Ok(reply)) => reply,
      Ok(Err(_)) => Err(format!("The editor dropped the request for \"{command}\".")),
      Err(_) => {
        self.pending.lock().unwrap().remove(&request_id);
        // Tell the editor to drop the call if it is still waiting behind another command.
        if let Err(e) = window.emit_to(MAIN_WINDOW, CANCEL_EVENT, json!({ "requestId": request_id })) {
          log::warn!("Could not withdraw the timed-out call {request_id}: {e}");
        }
        Err(timeout_message(command, timeout))
      }
    }
  }

  fn respond(&self, request_id: &str, reply: Reply) -> Result<(), String> {
    let sender = self.pending.lock().unwrap().remove(request_id);
    match sender {
      // A send error only means the MCP request was cancelled in the meantime.
      Some(tx) => {
        let _ = tx.send(reply);
        Ok(())
      }
      None => Err(format!("No pending MCP request \"{request_id}\" (it may have timed out)")),
    }
  }
}

impl Frontend for Bridge {
  fn command_id(&self, tool: &str) -> Option<String> {
    self.find_command(tool).map(|command| command.command_id())
  }

  fn is_ready(&self) -> bool {
    !self.commands.read().unwrap().is_empty()
  }

  async fn call(&self, command: &str, params: Value, timeout: Duration) -> Reply {
    self.call_with_timeout(command, params, timeout).await
  }

  fn notify(&self, event: &str, payload: Value) {
    if let Some(window) = self.app.get_webview_window(MAIN_WINDOW)
      && let Err(e) = window.emit_to(MAIN_WINDOW, event, payload)
    {
      log::warn!("Could not send {event} to the editor window: {e}");
    }
  }
}

#[tauri::command]
pub fn mcp_register_commands(bridge: State<'_, Arc<Bridge>>, commands: Vec<FrontendCommand>) -> usize {
  let count = commands.len();
  *bridge.commands.write().unwrap() = commands;
  log::info!("MCP: {count} frontend commands registered");
  count
}

#[tauri::command]
pub fn mcp_respond(
  bridge: State<'_, Arc<Bridge>>,
  request_id: String,
  ok: bool,
  result: Option<Value>,
  error: Option<String>,
) -> Result<(), String> {
  let reply = if ok {
    Ok(result.unwrap_or(Value::Null))
  } else {
    Err(error.unwrap_or_else(|| "Unknown error".into()))
  };
  bridge.respond(&request_id, reply)
}

#[tauri::command]
pub fn mcp_status(bridge: State<'_, Arc<Bridge>>) -> McpStatus {
  bridge.status.read().unwrap().clone()
}
