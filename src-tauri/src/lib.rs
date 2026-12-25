mod agent_tools;
mod batch;
mod bridge;
mod files;
mod fonts;
mod git;
mod jobs;
mod mcassets;
mod mcp;
mod model_files;
mod projects;
mod shares;
#[cfg(test)]
mod testing;
mod texlib;
mod tools;
mod updater;
mod workspace;
mod workspace_tools;
mod github;

use std::sync::Arc;

use bridge::Bridge;
use tauri::{Emitter, Manager};
use tauri_plugin_fs::FsExt;

/// The files the system starts Tessel with (a double-click). The user chose them, so their shares count.
fn started_with(args: &[String]) -> Vec<String> {
  let files = updater::file_arguments(args);
  files.iter().for_each(|file| shares::record(file.as_ref()));
  files
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
  let startup = started_with(&std::env::args().collect::<Vec<_>>());
  tauri::Builder::default()
    // A second start (double-click on a .tessel file while Tessel runs) hands its files to the running editor.
    .plugin(tauri_plugin_single_instance::init(|app, args, _cwd| {
      let files = started_with(&args);
      if let Some(window) = app.get_webview_window(bridge::MAIN_WINDOW) {
        let _ = window.unminimize();
        let _ = window.set_focus();
        if !files.is_empty() {
          let _ = window.emit("app://open-files", files);
        }
      }
    }))
    .plugin(tauri_plugin_dialog::init())
    // Only for its scope, to which the dialog plugin adds what the user picked. It gets no `fs:`
    // permission in `capabilities`, so the webview can call none of its commands.
    .plugin(tauri_plugin_fs::init())
    .plugin(tauri_plugin_opener::init())
    .plugin(tauri_plugin_updater::Builder::new().build())
    .manage(mcassets::McAssetsState::default())
    .manage(updater::UpdaterState::default())
    .manage(updater::StartupFiles(std::sync::Mutex::new(startup)))
    .setup(|app| {
      let picked = app.try_fs_scope().ok_or("The file system plugin is not set up")?;
      picked.listen(|event| {
        if let tauri::scope::fs::Event::PathAllowed(path) = event {
          shares::record(path);
        }
      });
      updater::record_start(app.handle());
      if cfg!(debug_assertions) {
        app.handle().plugin(
          tauri_plugin_log::Builder::default()
            .level(log::LevelFilter::Info)
            .build(),
        )?;
      }
      app.manage(workspace::init(&app.path().app_config_dir()?));
      app.manage(texlib::init(&app.path().app_config_dir()?));
      let token = mcp::load_or_create_token(&app.path().app_config_dir()?.join("mcp-token"))?;
      let bridge = Arc::new(Bridge::new(app.handle().clone(), token));
      app.manage(bridge.clone());
      mcp::start(bridge);
      Ok(())
    })
    .invoke_handler(tauri::generate_handler![
      bridge::mcp_register_commands,
      bridge::mcp_respond,
      bridge::mcp_status,
      jobs::job_cancel_native,
      jobs::reveal_path,
      jobs::open_path,
      updater::update_check,
      updater::update_download,
      updater::update_install,
      updater::update_health,
      updater::update_confirm_started,
      updater::update_rollback,
      updater::startup_files,
      files::read_text_file,
      files::read_linked_text_file,
      files::read_java_model_file,
      files::read_binary_file,
      files::write_text_file,
      files::write_palette_file,
      files::project_file_times,
      files::refused_paths,
      files::write_binary_file,
      files::write_obj_export,
      model_files::read_java_asset_file,
      model_files::read_bbmodel_file,
      model_files::list_model_files_in,
      model_files::write_converted_model,
      fonts::fonts_list,
      fonts::fonts_outline,
      workspace::project_list,
      workspace::project_add,
      workspace::project_remove,
      workspace::project_rename,
      workspace::project_list_dir,
      workspace::project_read_text,
      workspace::project_read_binary,
      workspace::project_write_text,
      workspace::project_write_binary,
      workspace::project_create_dir,
      workspace::project_move,
      workspace::project_trash,
      workspace::project_reveal,
      workspace::git_status,
      workspace::git_branches,
      workspace::git_switch_branch,
      workspace::git_commit,
      workspace::git_pull,
      workspace::git_push,
      workspace::github_account,
      workspace::github_set_client_id,
      workspace::github_login_start,
      workspace::github_login_wait,
      workspace::github_login_token,
      workspace::github_login_cancel,
      workspace::github_logout,
      workspace::github_repos,
      workspace::github_owners,
      workspace::github_create_repo,
      workspace::github_clone,
      mcassets::mc_assets_detect,
      mcassets::mc_assets_open,
      mcassets::mc_assets_close,
      mcassets::mc_assets_info,
      mcassets::mc_assets_read,
      mcassets::mc_assets_list,
      mcassets::mc_assets_read_skin,
      texlib::texlib_folders,
      texlib::texlib_add_folder,
      texlib::texlib_remove_folder,
      texlib::texlib_scan,
      texlib::texlib_read,
      texlib::texlib_read_text,
      texlib::texlib_write,
      texlib::texlib_trash,
      texlib::texlib_move,
      texlib::texlib_stat,
      texlib::texlib_list_files,
      texlib::texlib_reveal,
      agent_tools::app_info,
      agent_tools::mcp_regenerate_token,
      agent_tools::script_read_file,
      agent_tools::script_python_info,
      agent_tools::script_run_python,
    ])
    .run(tauri::generate_context!())
    .expect("error while running Tessel");
}
