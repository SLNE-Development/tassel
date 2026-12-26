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
/// Part of the error of a call that ran out of time; the editor may still finish it.
pub const NO_ANSWER: &str = "did not answer";
/// The "time limit" of a call that must never be given up on or withdrawn: the calls that open and close a
/// transaction (see `batch::transaction_call`).
pub const UNLIMITED: Duration = Duration::MAX;
/// What a call marked `UNLIMITED` waits at most, for an editor page that died without reloading.
const SAFETY_LIMIT: Duration = Duration::from_secs(4 * 3600);
/// The answer to calls the editor page was asked when it was reloaded.
const RELOADED: &str = "The editor window was reloaded before it answered. The command may not have run, and a transaction it was part of is gone: check the document.";

/// The error for a call the editor did not answer in time. The time counts from the request, also while it
/// waited behind other commands.
pub fn timeout_message(command: &str, timeout: Duration) -> String {
  format!(
    "The editor {NO_ANSWER} \"{command}\" within {} seconds. If the call was still waiting behind another command, it was withdrawn and will not run. If it had already started, it cannot be stopped and may still finish: check the document before repeating it.",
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

/// The calls sent to the editor that it has not answered yet, by request id.
#[derive(Default)]
struct Pending(Mutex<HashMap<String, oneshot::Sender<Reply>>>);

impl Pending {
  fn insert(&self, request_id: String, sender: oneshot::Sender<Reply>) {
    self.0.lock().unwrap().insert(request_id, sender);
  }

  fn take(&self, request_id: &str) -> Option<oneshot::Sender<Reply>> {
    self.0.lock().unwrap().remove(request_id)
  }

  /// Answers every waiting call with `message`: the page that would have answered them is gone.
  fn fail_all(&self, message: &str) {
    let all: Vec<_> = self.0.lock().unwrap().drain().collect();
    for (_, sender) in all {
      let _ = sender.send(Err(message.to_string()));
    }
  }
}

pub struct Bridge {
  app: AppHandle,
  commands: RwLock<Vec<FrontendCommand>>,
  pending: Pending,
  next_id: AtomicU64,
  status: RwLock<McpStatus>,
}

impl Bridge {
  pub fn new(app: AppHandle, token: String) -> Self {
    Self {
      app,
      commands: RwLock::new(Vec::new()),
      pending: Pending::default(),
      next_id: AtomicU64::new(1),
      status: RwLock::new(McpStatus { running: false, url: crate::mcp::url(), token, error: None }),
    }
  }

  /// The editor page is (re)loading or registered again: whatever it was asked before is lost with the old page.
  /// Fails the waiting calls (a call without a time limit would otherwise wait for good).
  pub fn fail_pending(&self) {
    self.pending.fail_all(RELOADED);
  }

  /// A page load started: nothing may be sent to the page until it registers its commands again.
  pub fn page_loading(&self) {
    self.commands.write().unwrap().clear();
    self.fail_pending();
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
    self.pending.insert(request_id.clone(), tx);

    let payload = json!({ "requestId": request_id, "command": command, "params": params });
    if let Err(e) = window.emit_to(MAIN_WINDOW, CALL_EVENT, payload) {
      self.pending.take(&request_id);
      return Err(format!("Could not reach the Tessel editor window: {e}"));
    }

    if timeout == UNLIMITED {
      // Never withdrawn (the commit or rollback of a transaction): the editor answers when the command has run,
      // however long it waited behind others. Only a reload of the page (see `fail_pending`) or the safety
      // limit, for a page that died without one, ends the wait early.
      return match tokio::time::timeout(SAFETY_LIMIT, rx).await {
        Ok(Ok(reply)) => reply,
        Ok(Err(_)) => Err(format!("The editor dropped the request for \"{command}\".")),
        Err(_) => {
          self.pending.take(&request_id);
          Err(format!(
            "The editor did not answer \"{command}\" within {} hours. The call was not withdrawn, so it may still run; the state of the transaction is unknown. Check the document.",
            SAFETY_LIMIT.as_secs() / 3600
          ))
        }
      };
    }
    match tokio::time::timeout(timeout, rx).await {
      Ok(Ok(reply)) => reply,
      Ok(Err(_)) => Err(format!("The editor dropped the request for \"{command}\".")),
      Err(_) => {
        self.pending.take(&request_id);
        // Tell the editor to drop the call if it is still waiting behind another command.
        if let Err(e) = window.emit_to(MAIN_WINDOW, CANCEL_EVENT, json!({ "requestId": request_id })) {
          log::warn!("Could not withdraw the timed-out call {request_id}: {e}");
        }
        Err(timeout_message(command, timeout))
      }
    }
  }

  fn respond(&self, request_id: &str, reply: Reply) -> Result<(), String> {
    match self.pending.take(request_id) {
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
  // A page that registers (again) has lost what it was asked before.
  bridge.fail_pending();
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

#[cfg(test)]
mod tests {
  use super::*;

  #[test]
  fn a_reloaded_editor_fails_the_calls_it_was_asked_before() {
    let pending = Pending::default();
    let (first, mut first_reply) = oneshot::channel();
    let (second, mut second_reply) = oneshot::channel();
    pending.insert("a".into(), first);
    pending.insert("b".into(), second);
    pending.fail_all(RELOADED);
    assert_eq!(first_reply.try_recv().unwrap(), Err(RELOADED.to_string()));
    assert_eq!(second_reply.try_recv().unwrap(), Err(RELOADED.to_string()));
    // Nothing is left to answer later.
    assert!(pending.take("a").is_none());
  }
}
