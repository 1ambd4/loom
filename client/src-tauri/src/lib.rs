//! Tauri 应用入口：builder 组装 + 命令注册。
//!
//! 这里只做**装配**，业务在 `commands/` 与 `crates/` 里。保持这个文件薄，
//! 是 tt-switch 那条路线里最值得抄的一条经验：`lib.rs` 一旦膨胀到千行，
//! 任何 `.plugin()` 的增删都要在噪声里找。

pub mod build_info;
pub mod commands;
pub mod error;
pub mod selfcheck;

/// 启动应用。
///
/// `#[cfg_attr(mobile, ...)]` 是 Tauri 2 的标准写法：移动端入口签名与桌面端不同，
/// loom 只做桌面，但保留它可以让 `tauri build --target` 不至于直接编译失败。
#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        // 自检诊断：页面到底有没有加载、URL 是什么。设置 LOOM_SELFCHECK_OUT
        // 时才会打印（正常的 stderr 里不该出现这些行）。
        .on_page_load(|_window, payload| {
            if std::env::var("LOOM_SELFCHECK_OUT").is_ok() {
                eprintln!(
                    "[selfcheck] page_load event={:?} url={:?}",
                    payload.event(),
                    payload.url()
                );
            }
        })
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .manage(commands::AppUpdateState::default())
        .manage(commands::ModelState::default())
        .invoke_handler(tauri::generate_handler![
            commands::get_build_info,
            commands::get_app_update_state,
            commands::check_app_update,
            commands::install_app_update,
            commands::open_model,
            commands::node_detail,
            commands::tensor_preview,
            commands::diff_models,
            commands::read_profile,
            selfcheck::selfcheck_report,
            selfcheck::selfcheck_stage,
        ])
        .setup(|app| {
            // 正常运行时是空操作：只有设置了 LOOM_SELFCHECK_OUT 才会注入脚本。
            selfcheck::install_if_enabled(app.handle());
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("error while running loom");
}
