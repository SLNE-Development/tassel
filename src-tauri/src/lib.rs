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
use tauri::Manager;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
  let startup = updater::file_arguments(&std::env::args().collect::<Vec<_>>(), &std::env::current_dir().unwrap_or_default());
  let startup_files = updater::StartupFiles::default();
  startup_files.add(startup);
  tauri::Builder::default()
    // A second start (double-click on a .tessel file while Tessel runs) hands its files to the running editor.
    .plugin(tauri_plugin_single_instance::init(|app, args, cwd| {
      updater::open_files(app, updater::file_arguments(&args, std::path::Path::new(&cwd)));
    }))
    .plugin(tauri_plugin_dialog::init())
    .plugin(tauri_plugin_opener::init())
    .plugin(tauri_plugin_updater::Builder::new().build())
    .manage(mcassets::McAssetsState::default())
    .manage(updater::UpdaterState::default())
    .manage(startup_files)
    .setup(|app| {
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
      updater::update_rollback_prepare,
      updater::update_rollback_start,
      updater::startup_files,
      files::read_text_file,
      files::read_java_model_file,
      files::read_binary_file,
      files::write_text_file,
      files::project_file_times,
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
    .build(tauri::generate_context!())
    .expect("error while running Tessel")
    .run(|_app, _event| {
      // macOS does not pass opened files as arguments but as an event.
      #[cfg(target_os = "macos")]
      if let tauri::RunEvent::Opened { urls } = _event {
        updater::open_files(_app, updater::file_urls(&urls));
      }
    });
}
