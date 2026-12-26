//! Native MCP tools for projects and git. They run in Rust like the file tools; the GitHub token is
//! used for pull and push but never appears in arguments or results.

use std::path::Path;
use std::time::Duration;

use serde_json::{Map, Value, json};

use crate::bridge::{Frontend, NO_ANSWER};
use crate::tools::{self, NativeTool, short};
use crate::workspace::{self, Workspace, to_json};

pub const NAMES: [&str; 10] = [
  "project_list",
  "project_files",
  "project_open",
  "project_save",
  "git_status",
  "git_branches",
  "git_switch_branch",
  "git_commit",
  "git_pull",
  "git_push",
];

pub fn is_workspace_tool(tool: &str) -> bool {
  NAMES.contains(&tool)
}

/// A pull or branch switch in the editor: fetching a large repository takes a while. The editor finishes
/// and looks after the open documents also when this runs out.
const GIT_TIMEOUT: Duration = Duration::from_secs(600);

fn unsaved_schema() -> Value {
  json!({
    "type": "boolean",
    "default": false,
    "description": "Go on although open documents of the project have unsaved changes. None of them are lost: one whose \
      file changes is detached from it and stays open with its changes. Ask the user before using it."
  })
}

fn project_schema() -> Value {
  json!({ "type": "string", "description": "The project: its id or its name (see project_list)." })
}

pub fn tools() -> Vec<NativeTool> {
  let only_project = |extra: Value| {
    let mut properties = Map::new();
    properties.insert("project".into(), project_schema());
    if let Value::Object(extra) = extra {
      properties.extend(extra);
    }
    json!({ "type": "object", "properties": properties, "required": ["project"], "additionalProperties": false })
  };
  vec![
    NativeTool {
      name: "project_list",
      description: "List the projects Tessel knows: folders (usually git repositories, e.g. one per Minecraft server) \
        that the team keeps models in. The user adds projects and clones GitHub repositories in the Projects panel. \
        Returns { projects: [{ id, name, path (absolute folder), remote (origin URL), exists, isRepo, branch }] }. \
        Use the id or name as \"project\" in the other project_* and git_* tools.",
      input_schema: json!({ "type": "object", "properties": {}, "additionalProperties": false }),
    },
    NativeTool {
      name: "project_files",
      description: "List the model files of a project: .tessel documents, Minecraft model and resource-pack data \
        (.json, .mcmeta), images (.png, .jpg, .webp) and 3D files. Paths are relative to the project folder with / \
        as separator (resource packs keep textures as assets/<namespace>/textures/...). Hidden folders such as .git \
        are left out. recursive (default true) lists every file below dir; false lists dir's direct folders and \
        files. Each entry: { name, path, kind (file | dir), size, modified (ms since 1970), git? (new | modified | \
        deleted | renamed | conflicted; absent if unchanged) }. Returns { project, dir, entries, truncated }.",
      input_schema: only_project(json!({
        "dir": { "type": "string", "description": "Folder inside the project, relative. Default: the project folder." },
        "recursive": { "type": "boolean", "default": true }
      })),
    },
    NativeTool {
      name: "project_open",
      description: "Open a .tessel document of a project in a new editor tab (like file_open, but the path is relative \
        to the project and cannot leave it). Saving it later with file_save writes it back to the same place. \
        A file that is open in a tab already is not loaded again: that tab is shown (activated: true). \
        Returns what file_open returns, plus project.",
      input_schema: only_project(json!({
        "path": { "type": "string", "description": "Path of the .tessel file, relative to the project (or absolute inside it)." },
        "activate": { "type": "boolean", "description": "Switch the visible tab to it. Default true." }
      })),
    },
    NativeTool {
      name: "project_save",
      description: "Save a document into a project as a .tessel file (missing folders are created, an existing file is \
        overwritten); the document then belongs to that file, so file_save without a path writes there again. Other \
        open tabs of that file are detached from it, keeping their content as unsaved (listed in detached), and the \
        user is told. The path is relative to the project and cannot leave it. Commit and push it with git_commit and \
        git_push. Refused while git_pull or git_switch_branch is rewriting the project. Returns what file_save returns, \
        plus project.",
      input_schema: only_project(json!({
        "path": { "type": "string", "description": "Path relative to the project, ending in .tessel, e.g. models/chair.tessel." },
        "overwrite": { "type": "boolean", "description": "true: write even if the document's own file changed on disk since it was opened or last saved (refused otherwise, see file_save)." },
        "documentId": { "type": "string", "description": "Id of an open document (see document_list) instead of the active one." }
      })),
    },
    NativeTool {
      name: "git_status",
      description: "Git status of a project: { isRepo, branch, detached, upstream, ahead (commits not pushed), behind \
        (commits on the remote not pulled, as of the last pull), remote, state (clean, merge, ...), files: [{ path, \
        status (new | modified | deleted | renamed | conflicted), staged }] }.",
      input_schema: only_project(json!({})),
    },
    NativeTool {
      name: "git_branches",
      description: "Branches of a project: { current, local, remote (branches on origin without a local branch) }. \
        fetch true first downloads the branch list from the remote (GitHub repositories use the account signed in \
        to Tessel).",
      input_schema: only_project(json!({ "fetch": { "type": "boolean", "default": false } })),
    },
    NativeTool {
      name: "git_switch_branch",
      description: "Check out another branch of a project (a remote branch gets a local branch that tracks it). Refused \
        when uncommitted changes would be overwritten, and when open documents of the project have unsaved changes \
        (the error names them; save them first or pass continueWithUnsaved). Open documents follow the files as in \
        the Projects panel, and the user sees the same notices: saved .tessel documents are opened again under a NEW \
        id (documents.reloaded: [{ previousId, id, name }]); unsaved documents whose file changed or is gone, and \
        other documents whose changed file cannot be opened again, are detached from it and stay open \
        (documents.detached: [{ id, name }]). Returns \
        { branch, documents }.",
      input_schema: only_project(json!({ "branch": { "type": "string" }, "continueWithUnsaved": unsaved_schema() })),
    },
    NativeTool {
      name: "git_commit",
      description: "Commit changes of a project: the listed files (relative paths; deleted files are committed as \
        deletions) or, without files, every change. Write paths as git_status lists them. Save open documents first (file_save / project_save). Returns \
        { commit (sha), branch, files (number of files in the commit) }.",
      input_schema: only_project(json!({
        "message": { "type": "string", "description": "Commit message." },
        "files": { "type": "array", "items": { "type": "string" }, "description": "Files to commit. Default: all changes." }
      })),
    },
    NativeTool {
      name: "git_pull",
      description: "Get the changes of the team: fetch the current branch from origin and fast-forward, or merge when \
        both sides have new commits. If both sides changed the same files, or uncommitted changes would be overwritten, \
        nothing changes and the error names the files. Also refused when open documents of the project have unsaved \
        changes (the error names them; save them first or pass continueWithUnsaved). Open documents follow the files \
        as in the Projects panel, and the user sees the same notices: after new commits, saved .tessel documents are \
        opened again under a NEW id (documents.reloaded: [{ previousId, id, name }]); unsaved documents whose file \
        changed or is gone, and other documents whose changed file cannot be opened again, are detached from it and \
        stay open (documents.detached: [{ id, name }]). \
        Returns { result (up-to-date | fast-forward | merged), branch, commit, documents }.",
      input_schema: only_project(json!({ "continueWithUnsaved": unsaved_schema() })),
    },
    NativeTool {
      name: "git_push",
      description: "Upload the commits of the current branch to origin. Fails with a hint to pull first when the remote \
        has newer commits, or to sign in when GitHub refuses access. Returns { pushed: true, branch }.",
      input_schema: only_project(json!({})),
    },
  ]
}

fn args_object<'a>(args: &'a Value, tool: &str, allowed: &[&str]) -> Result<&'a Map<String, Value>, String> {
  let map = args.as_object().ok_or_else(|| format!("The arguments of {tool} must be an object"))?;
  match map.keys().find(|key| !allowed.contains(&key.as_str())) {
    Some(key) => Err(format!("Unknown parameter \"{}\" for {tool}. Parameters: {}.", short(key), allowed.join(", "))),
    None => Ok(map),
  }
}

fn text<'a>(map: &'a Map<String, Value>, key: &str, required: bool) -> Result<Option<&'a str>, String> {
  match map.get(key) {
    None | Some(Value::Null) if required => Err(format!("\"{key}\" is required")),
    None | Some(Value::Null) => Ok(None),
    Some(Value::String(text)) if !text.trim().is_empty() => Ok(Some(text.trim())),
    Some(_) => Err(format!("\"{key}\" must be a non-empty string")),
  }
}

fn flag(map: &Map<String, Value>, key: &str) -> Result<Option<bool>, String> {
  match map.get(key) {
    None | Some(Value::Null) => Ok(None),
    Some(Value::Bool(flag)) => Ok(Some(*flag)),
    Some(_) => Err(format!("\"{key}\" must be true or false")),
  }
}

/// Checks the arguments without touching anything (for `batch { validateOnly }`).
pub fn check(tool: &str, args: &Value) -> Result<(), String> {
  let (allowed, required): (&[&str], &[&str]) = match tool {
    "project_list" => (&[], &[]),
    "project_files" => (&["project", "dir", "recursive"], &["project"]),
    "project_open" => (&["project", "path", "activate"], &["project", "path"]),
    "project_save" => (&["project", "path", "overwrite", "documentId"], &["project", "path"]),
    "git_branches" => (&["project", "fetch"], &["project"]),
    "git_pull" => (&["project", "continueWithUnsaved"], &["project"]),
    "git_switch_branch" => (&["project", "branch", "continueWithUnsaved"], &["project", "branch"]),
    "git_commit" => (&["project", "message", "files"], &["project", "message"]),
    _ => (&["project"], &["project"]),
  };
  let map = args_object(args, tool, allowed)?;
  for key in required {
    text(map, key, true)?;
  }
  for key in ["dir", "documentId"] {
    if allowed.contains(&key) {
      text(map, key, false)?;
    }
  }
  for key in ["recursive", "activate", "fetch", "continueWithUnsaved", "overwrite"] {
    if allowed.contains(&key) {
      flag(map, key)?;
    }
  }
  if let Some(files) = map.get("files")
    && !files.is_null()
    && !files.as_array().is_some_and(|items| items.iter().all(Value::is_string))
  {
    return Err("\"files\" must be an array of paths".into());
  }
  if matches!(tool, "project_open" | "project_save")
    && let Some(path) = text(map, "path", true)?
    && crate::files::extension(path) != "tessel"
  {
    return Err(format!("\"{}\" must end in .tessel", short(path)));
  }
  Ok(())
}

/// Runs a project or git tool against the running app's workspace.
pub async fn call<F: Frontend>(frontend: &F, tool: &str, args: Value) -> Result<Value, String> {
  let workspace = workspace::global().ok_or("Projects are not available (the app has not finished starting)")?;
  call_with(&workspace, frontend, tool, args).await
}

pub async fn call_with<F: Frontend>(ws: &Workspace, frontend: &F, tool: &str, args: Value) -> Result<Value, String> {
  check(tool, &args)?;
  let map = args.as_object().cloned().unwrap_or_default();
  if tool == "project_list" {
    return Ok(json!({ "projects": to_json(&ws.list()) }));
  }
  let key = text(&map, "project", true)?.unwrap_or_default();
  let project = ws.project(key)?;
  let named = json!({ "id": project.id, "name": project.name });
  let with_project = |value: Value| match value {
    Value::Object(mut object) => {
      object.insert("project".into(), named.clone());
      Value::Object(object)
    }
    other => json!({ "project": named.clone(), "result": other }),
  };
  match tool {
    "project_files" => {
      let dir = text(&map, "dir", false)?.unwrap_or("");
      let (_, _, dir) = ws.relative(&project.id, dir)?;
      let (entries, truncated) = if flag(&map, "recursive")?.unwrap_or(true) {
        ws.list_files(&project.id, &dir)?
      } else {
        (ws.list_dir(&project.id, &dir)?, false)
      };
      Ok(json!({ "project": named, "dir": dir, "entries": to_json(&entries), "truncated": truncated }))
    }
    "project_open" | "project_save" => {
      let path = text(&map, "path", true)?.unwrap_or_default();
      let (_, root, relative) = ws.relative(&project.id, path)?;
      let absolute = crate::projects::resolve(&root, &relative)?;
      let mut forwarded = map.clone();
      forwarded.remove("project");
      forwarded.insert("path".into(), json!(absolute.to_string_lossy()));
      let forwarded = Value::Object(forwarded);
      let mut result = if tool == "project_open" {
        tools::file_open(frontend, &forwarded).await?
      } else {
        tools::file_save(frontend, &forwarded).await?
      };
      if let Some(object) = result.as_object_mut() {
        object.insert("relativePath".into(), json!(relative));
      }
      Ok(with_project(result))
    }
    "git_status" => Ok(with_project(to_json(&ws.git_status(&project.id).await?))),
    "git_branches" => Ok(with_project(to_json(&ws.git_branches(&project.id, flag(&map, "fetch")?.unwrap_or(false)).await?))),
    // Both rewrite files under open documents, so the editor runs them, like for its Projects panel.
    "git_pull" | "git_switch_branch" => {
      let pull = tool == "git_pull";
      let params = json!({
        "project": { "id": project.id, "name": project.name, "path": project.path },
        "action": if pull { "pull" } else { "branch" },
        "branch": text(&map, "branch", false)?,
        "continueWithUnsaved": flag(&map, "continueWithUnsaved")?.unwrap_or(false),
      });
      let mut reply = frontend.call("projects.agent_git", params, GIT_TIMEOUT).await.map_err(|error| {
        if !error.contains(NO_ANSWER) {
          return error;
        }
        format!(
          "{tool} did not finish within {} minutes. It may still finish: the editor keeps working on it and then \
           updates the open documents. Check with git_status before trying again. A remote that stops answering keeps \
           Tessel busy with it until the app is restarted.",
          GIT_TIMEOUT.as_secs() / 60
        )
      })?;
      let mut result = if pull { reply["result"].take() } else { json!({ "branch": reply["result"].take() }) };
      result["documents"] = reply["documents"].take();
      Ok(with_project(result))
    }
    "git_commit" => {
      // A path git lists is taken as written: normalising trims spaces and the slash of a nested repository.
      let listed = ws.git_status(&project.id).await.map(|status| status.files).unwrap_or_default();
      let files = map.get("files").and_then(Value::as_array).map(|items| {
        items.iter().filter_map(Value::as_str).map(|path| {
          if listed.iter().any(|file| file.path == path) {
            return path.to_string();
          }
          crate::projects::to_relative(Path::new(&project.path), path).unwrap_or_else(|_| path.to_string())
        }).collect::<Vec<_>>()
      });
      let message = text(&map, "message", true)?.unwrap_or_default();
      Ok(with_project(to_json(&ws.git_commit(&project.id, message, files).await?)))
    }
    "git_push" => {
      let branch = ws.git_push(&project.id).await?;
      Ok(with_project(json!({ "pushed": true, "branch": branch })))
    }
    other => Err(format!("Unknown project tool \"{}\"", short(other))),
  }
}

#[cfg(test)]
mod tests {
  use super::*;
  use crate::github::MemoryStore;
  use crate::testing::{Mock, TempDir, block_on};

  fn setup(name: &str) -> (TempDir, TempDir, Workspace) {
    let config = TempDir::new(&format!("{name}-config"));
    let project = TempDir::new(&format!("{name}-project"));
    let ws = Workspace::new(&config.0, Box::new(MemoryStore::default()));
    ws.add(&project.0.to_string_lossy(), Some("Survival")).unwrap();
    (config, project, ws)
  }

  #[test]
  fn listed_tools_are_known_and_checked() {
    let listed: Vec<&str> = tools().iter().map(|t| t.name).collect();
    assert_eq!(listed, NAMES);
    assert!(check("project_open", &json!({ "project": "x", "path": "a.json" })).unwrap_err().contains(".tessel"));
    assert!(check("git_commit", &json!({ "project": "x" })).unwrap_err().contains("\"message\" is required"));
    assert!(check("git_commit", &json!({ "project": "x", "message": "m", "files": [1] })).is_err());
    assert!(check("git_push", &json!({ "project": "x", "token": "t" })).unwrap_err().contains("Unknown parameter"));
    assert!(check("project_list", &json!({})).is_ok());
  }

  #[test]
  fn project_tools_work_inside_the_project_only() {
    let (_config, project, ws) = setup("ws-tools");
    let mock = Mock::new();
    std::fs::create_dir_all(project.0.join("models")).unwrap();
    std::fs::write(project.0.join("models/chair.tessel"), "{}").unwrap();

    let list = block_on(call_with(&ws, &mock, "project_list", json!({}))).unwrap();
    assert_eq!(list["projects"][0]["name"], "Survival");
    assert_eq!(list["projects"][0]["isRepo"], false);

    let files = block_on(call_with(&ws, &mock, "project_files", json!({ "project": "survival" }))).unwrap();
    assert_eq!(files["entries"][0]["path"], "models/chair.tessel");

    let saved = block_on(call_with(&ws, &mock, "project_save", json!({ "project": "Survival", "path": "props/lamp.tessel" }))).unwrap();
    assert_eq!(saved["relativePath"], "props/lamp.tessel");
    assert_eq!(std::fs::read_to_string(project.0.join("props/lamp.tessel")).unwrap(), "{\"tessel\":1}");
    let escape = block_on(call_with(&ws, &mock, "project_save", json!({ "project": "Survival", "path": "../evil.tessel" }))).unwrap_err();
    assert!(escape.contains("leads out"), "{escape}");

    let opened = block_on(call_with(&ws, &mock, "project_open", json!({ "project": "Survival", "path": "models/chair.tessel" }))).unwrap();
    assert_eq!(opened["opened"], true);
    let load = &mock.calls_of("files.open_project")[0];
    assert!(load["path"].as_str().unwrap().ends_with("chair.tessel"));

    assert!(block_on(call_with(&ws, &mock, "git_status", json!({ "project": "Nope" }))).unwrap_err().contains("Survival"));
    let status = block_on(call_with(&ws, &mock, "git_status", json!({ "project": "Survival" }))).unwrap();
    assert_eq!(status["isRepo"], false);
  }

  #[test]
  fn git_tools_commit_and_push_without_exposing_anything() {
    let (_config, project, ws) = setup("ws-git");
    let mock = Mock::with(|command, _| {
      (command == "projects.agent_git").then(|| Ok(json!({ "result": { "result": "up-to-date" }, "documents": {} })))
    });
    let remote = project.0.join("..").join(format!("tessel-test-{}-ws-git-remote.git", std::process::id()));
    git2::Repository::init_bare(&remote).unwrap();
    let repo = git2::Repository::init(&project.0).unwrap();
    repo.remote("origin", &remote.to_string_lossy()).unwrap();
    let mut config = repo.config().unwrap();
    config.set_str("user.name", "Tester").unwrap();
    config.set_str("user.email", "tester@example.com").unwrap();
    std::fs::write(project.0.join("chair.tessel"), "{}").unwrap();

    let status = block_on(call_with(&ws, &mock, "git_status", json!({ "project": "Survival" }))).unwrap();
    assert_eq!(status["files"][0]["status"], "new");
    let committed = block_on(call_with(&ws, &mock, "git_commit", json!({ "project": "Survival", "message": "Add chair" }))).unwrap();
    assert_eq!(committed["files"], 1);
    let pushed = block_on(call_with(&ws, &mock, "git_push", json!({ "project": "Survival" }))).unwrap();
    assert_eq!(pushed["pushed"], true);
    let pulled = block_on(call_with(&ws, &mock, "git_pull", json!({ "project": "Survival" }))).unwrap();
    assert_eq!(pulled["result"], "up-to-date");
    let _ = std::fs::remove_dir_all(&remote);
  }

  /// A project with `chair.tessel` committed on `main` and a branch `other` with another version of it.
  fn two_branches(name: &str) -> (TempDir, TempDir, Workspace) {
    let (config, project, ws) = setup(name);
    let repo = git2::Repository::init(&project.0).unwrap();
    let mut settings = repo.config().unwrap();
    settings.set_str("user.name", "Tester").unwrap();
    settings.set_str("user.email", "tester@example.com").unwrap();
    repo.set_head("refs/heads/main").unwrap();
    std::fs::write(project.0.join("chair.tessel"), "main").unwrap();
    block_on(ws.git_commit("Survival", "Chair", None)).unwrap();
    let head = repo.head().unwrap().peel_to_commit().unwrap();
    repo.branch("other", &head, false).unwrap();
    block_on(ws.git_switch_branch("Survival", "other")).unwrap();
    std::fs::write(project.0.join("chair.tessel"), "other").unwrap();
    block_on(ws.git_commit("Survival", "Other chair", None)).unwrap();
    block_on(ws.git_switch_branch("Survival", "main")).unwrap();
    (config, project, ws)
  }

  #[test]
  fn rewriting_git_tools_leave_the_files_to_the_editor() {
    let (_config, project, ws) = two_branches("ws-editor");
    let mock = Mock::with(|command, _| (command == "projects.agent_git").then(|| Err("Unsaved changes: chair".into())));
    for (tool, args) in [
      ("git_pull", json!({ "project": "Survival" })),
      ("git_switch_branch", json!({ "project": "Survival", "branch": "other" })),
    ] {
      assert_eq!(block_on(call_with(&ws, &mock, tool, args)).unwrap_err(), "Unsaved changes: chair", "{tool}");
    }
    assert_eq!(std::fs::read_to_string(project.0.join("chair.tessel")).unwrap(), "main");

    let calls = mock.calls_of("projects.agent_git");
    let stored = ws.project("Survival").unwrap();
    assert_eq!(calls[0]["project"], json!({ "id": stored.id, "name": stored.name, "path": stored.path }));
    assert_eq!((&calls[0]["action"], &calls[0]["continueWithUnsaved"]), (&json!("pull"), &json!(false)));
    assert_eq!((&calls[1]["action"], &calls[1]["branch"]), (&json!("branch"), &json!("other")));
  }

  #[test]
  fn rewriting_git_tools_report_the_open_documents() {
    let (_config, _project, ws) = setup("ws-report");
    let mock = Mock::with(|command, params| {
      let result = if params["action"] == "pull" { json!({ "result": "fast-forward", "branch": "main", "commit": "abc" }) } else { json!("other") };
      let documents = json!({ "reloaded": [], "detached": [{ "id": "d1", "name": "chair" }] });
      (command == "projects.agent_git").then(|| Ok(json!({ "result": result, "documents": documents })))
    });
    let pulled = block_on(call_with(&ws, &mock, "git_pull", json!({ "project": "Survival", "continueWithUnsaved": true }))).unwrap();
    assert_eq!(pulled["result"], "fast-forward");
    assert_eq!(pulled["documents"]["detached"][0]["name"], "chair");
    assert_eq!(pulled["project"]["name"], "Survival");
    assert_eq!(mock.calls_of("projects.agent_git")[0]["continueWithUnsaved"], true);
    let switched = block_on(call_with(&ws, &mock, "git_switch_branch", json!({ "project": "Survival", "branch": "other" }))).unwrap();
    assert_eq!(switched["branch"], "other");
    assert_eq!(switched["documents"]["detached"][0]["id"], "d1");
  }

  fn committed_files(root: &Path) -> Vec<String> {
    let repo = git2::Repository::open(root).unwrap();
    let tree = repo.head().unwrap().peel_to_tree().unwrap();
    tree.iter().map(|entry| entry.name().unwrap().to_string()).collect()
  }

  #[test]
  fn commit_takes_listed_paths_exactly_as_git_writes_them() {
    let (_config, project, ws) = setup("ws-commit-paths");
    let mock = Mock::new();
    let repo = git2::Repository::init(&project.0).unwrap();
    let mut settings = repo.config().unwrap();
    settings.set_str("user.name", "Tester").unwrap();
    settings.set_str("user.email", "tester@example.com").unwrap();
    let commit = |files: &[&str]| block_on(call_with(&ws, &mock, "git_commit", json!({ "project": "Survival", "message": "m", "files": files })));
    std::fs::write(project.0.join(" lead.txt"), "a").unwrap();
    std::fs::write(project.0.join("lead.txt"), "b").unwrap();
    assert_eq!(commit(&[" lead.txt"]).unwrap()["files"], 1);
    assert_eq!(committed_files(&project.0), [" lead.txt"]);

    let nested = git2::Repository::init(project.0.join("nested")).unwrap();
    std::fs::write(project.0.join("nested/a.txt"), "a").unwrap();
    crate::git::commit(&project.0.join("nested"), "Inside", None, Some(&("Tester".into(), "tester@example.com".into()))).unwrap();
    drop(nested);
    assert_eq!(commit(&["nested/"]).unwrap()["files"], 1);
    assert!(committed_files(&project.0).contains(&"nested".to_string()));

    // Other spellings are still normalised, and nothing outside the project can be named.
    assert_eq!(commit(&["./lead.txt"]).unwrap()["files"], 1);
    let outside = project.0.join("..").join("evil.txt").to_string_lossy().into_owned();
    for path in ["../evil.txt", " ../evil.txt", outside.as_str()] {
      assert!(commit(&[path]).unwrap_err().contains("not among the changes"), "{path}");
    }
  }

  #[test]
  fn a_git_call_without_an_answer_says_it_may_still_finish() {
    let (_config, _project, ws) = setup("ws-timeout");
    let mock = Mock::with(|command, _| {
      (command == "projects.agent_git").then(|| Err(format!("The editor {} \"projects.agent_git\" within 600 seconds.", NO_ANSWER)))
    });
    let error = block_on(call_with(&ws, &mock, "git_pull", json!({ "project": "Survival" }))).unwrap_err();
    assert!(error.contains("may still finish") && error.contains("git_status"), "{error}");
    assert!(!error.contains("agent_git"), "{error}");
  }

  #[test]
  fn a_write_without_an_answer_from_the_editor_does_not_name_internal_calls() {
    let (_config, _project, ws) = setup("ws-silent");
    for silent in ["projects.before_write", "projects.files_replaced"] {
      let mock = Mock::with(move |command, _| {
        (command == silent).then(|| Err(format!("The editor {NO_ANSWER} \"{command}\" within 30 seconds.")))
      });
      let saved = block_on(call_with(&ws, &mock, "project_save", json!({ "project": "Survival", "path": "lamp.tessel" })));
      let message = match saved {
        Ok(value) => value["warning"].as_str().unwrap().to_string(),
        Err(error) => error,
      };
      assert!(message.contains("did not respond") && !message.contains("projects."), "{message}");
    }
  }

  #[test]
  fn writing_tools_ask_before_they_write() {
    let (_config, project, ws) = setup("ws-busy");
    let mock = Mock::with(|command, _| (command == "projects.before_write").then(|| Err("A pull is running".into())));
    let saved = block_on(call_with(&ws, &mock, "project_save", json!({ "project": "Survival", "path": "lamp.tessel" })));
    assert_eq!(saved.unwrap_err(), "A pull is running");
    let path = project.0.join("item.json").to_string_lossy().into_owned();
    assert_eq!(block_on(tools::call_single(&mock, "file_export", json!({ "path": path }))).unwrap_err(), "A pull is running");
    assert!(!project.0.join("lamp.tessel").exists() && !project.0.join("item.json").exists());
  }

  #[test]
  fn an_export_without_document_id_names_the_document_it_started_with() {
    let (_config, project, _ws) = setup("ws-writer");
    let mock = Mock::new();
    let path = project.0.join("item.json").to_string_lossy().into_owned();
    block_on(tools::call_single(&mock, "file_export", json!({ "path": path }))).unwrap();
    assert_eq!(mock.calls_of("export.file")[0]["documentId"], "doc1");
    assert_eq!(mock.calls_of("projects.files_replaced")[0]["writerId"], "doc1");
  }

  #[test]
  fn writing_tools_detach_other_tabs_of_the_file() {
    let (_config, project, ws) = setup("ws-write");
    let mock = Mock::with(|command, _| {
      (command == "projects.files_replaced").then(|| Ok(json!({ "detached": [{ "id": "d2", "name": "lamp" }] })))
    });
    let saved = block_on(call_with(&ws, &mock, "project_save", json!({ "project": "Survival", "path": "lamp.tessel" }))).unwrap();
    assert_eq!(saved["detached"][0]["id"], "d2");
    let told = &mock.calls_of("projects.files_replaced")[0];
    assert_eq!(told["writerId"], "doc1");
    assert!(told["paths"][0].as_str().unwrap().ends_with("lamp.tessel"));

    let path = project.0.join("item.json").to_string_lossy().into_owned();
    let exported = block_on(tools::call_single(&mock, "file_export", json!({ "path": path, "documentId": "doc2" }))).unwrap();
    assert_eq!(exported["detached"][0]["id"], "d2");
    assert_eq!(mock.calls_of("projects.files_replaced")[1], json!({ "paths": [path], "writerId": "doc2" }));
  }
}
