use super::*;
use crate::github::MemoryStore;
use crate::github::fake::{Server, run, user};
use crate::testing::TempDir;

/// A workspace with one project: a repository with one new file and, if `identity`, a git identity.
fn setup(name: &str, identity: bool) -> (TempDir, TempDir, Workspace) {
  let config = TempDir::new(&format!("{name}-config"));
  let project = TempDir::new(&format!("{name}-project"));
  let repo = git2::Repository::init(&project.0).unwrap();
  let mut git_config = repo.config().unwrap();
  let (user_name, email) = if identity { ("Tester", "tester@example.com") } else { ("", "") };
  git_config.set_str("user.name", user_name).unwrap();
  git_config.set_str("user.email", email).unwrap();
  std::fs::write(project.0.join("chair.tessel"), "{}").unwrap();
  let store = MemoryStore::default();
  store.set("gho_secret").unwrap();
  let ws = Workspace::new(&config.0, Box::new(store));
  ws.add(&project.0.to_string_lossy(), Some("Survival")).unwrap();
  (config, project, ws)
}

fn author(project: &TempDir) -> String {
  let repo = git2::Repository::open(&project.0).unwrap();
  let commit = repo.head().unwrap().peel_to_commit().unwrap();
  commit.author().email().unwrap().to_string()
}

#[test]
fn a_commit_loads_the_account_when_nothing_else_names_the_author() {
  let (_config, project, mut ws) = setup("ws-load-account", false);
  let server = Server::new(|_| (200, user()));
  server.serve(&mut ws.github);
  run(ws.git_commit("Survival", "Add chair", None)).unwrap();
  assert_eq!(author(&project), "7+steve@users.noreply.github.com");
  assert_eq!(server.requests(), ["/user"]);
}

#[test]
fn a_commit_with_a_git_identity_does_not_ask_github() {
  let (_config, project, mut ws) = setup("ws-own-identity", true);
  let server = Server::new(|_| (200, user()));
  server.serve(&mut ws.github);
  run(ws.git_commit("Survival", "Add chair", None)).unwrap();
  assert_eq!(author(&project), "tester@example.com");
  assert!(server.requests().is_empty());
}

#[test]
fn listing_projects_reads_the_branch_without_a_status_scan() {
  let (_config, project, ws) = setup("ws-info", true);
  // A status scan would have to read the index; a broken one shows that none happens.
  std::fs::write(project.0.join(".git/index"), "not an index").unwrap();
  let info = &ws.list()[0];
  assert!(info.is_repo);
  assert!(info.branch.is_some(), "a repository without commits has a branch already");
}

#[test]
fn the_panel_listing_has_no_git_status_and_the_tool_listing_has() {
  let (_config, _project, ws) = setup("ws-listing", true);
  assert_eq!(ws.entries("Survival", "").unwrap()[0].git, None);
  assert_eq!(ws.list_dir("Survival", "").unwrap()[0].git.as_deref(), Some("new"));
  assert_eq!(ws.list_files("Survival", "").unwrap().0[0].git.as_deref(), Some("new"));
}
