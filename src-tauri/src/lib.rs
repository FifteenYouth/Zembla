//! 应用入口：注册插件、命令、状态，导出 IPC 类型绑定。
//!
//! 结构约定见 `docs/plan/02-架构与工程约定.md` 第 5 节。

// 阶段 0 只有骨架，crate 里的依赖要等阶段 1 起才逐个用上。
// 这个 lint 在「已声明但暂未使用」时会误报，故在 crate 级关掉；
// 真正写完功能后应重新打开，见 docs/spec/阶段0-工程骨架落地记录.md。
#![allow(unused_crate_dependencies)]

pub mod commands;
pub mod error;
pub mod events;
pub mod state;

use tauri::Manager;

/// 构建并运行 Tauri 应用。
///
/// `export-bindings` 二进制也复用这里的 [`build_bindings`]，保证导出的
/// `src/ipc/bindings.ts` 与实际注册的命令永远一致。
pub fn run() {
    tracing_subscriber::fmt()
        .with_env_filter(
            tracing_subscriber::EnvFilter::try_from_default_env()
                .unwrap_or_else(|_| tracing_subscriber::EnvFilter::new("info")),
        )
        .init();

    let specta_builder = build_bindings();

    let builder = tauri::Builder::default()
        .plugin(tauri_plugin_window_state::Builder::default().build())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .manage(state::AppState::default())
        .manage(state::WorkServices::default())
        .invoke_handler(specta_builder.invoke_handler());

    builder
        .setup(move |app| {
            specta_builder.mount_events(app);
            // debug 构建启动时导出绑定，保证前端类型与后端同步。
            #[cfg(debug_assertions)]
            {
                let out =
                    std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../src/ipc/bindings.ts");
                if let Err(err) =
                    specta_builder.export(specta_typescript::Typescript::default(), &out)
                {
                    tracing::error!(?err, "导出 IPC 绑定失败");
                }
            }
            let _ = app.get_webview_window("main");
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("启动 Tauri 应用失败");
}

/// 收集全部命令，生成 tauri-specta 的绑定构建器。
///
/// 新增命令时**只改这里一处**：命令函数、注册、类型导出三者由它统一。
pub fn build_bindings() -> tauri_specta::Builder<tauri::Wry> {
    tauri_specta::Builder::<tauri::Wry>::new()
        .commands(tauri_specta::collect_commands![
            commands::system::ping,
            commands::work::work_create,
            commands::work::work_open,
            commands::work::work_import,
            commands::work::work_close,
            commands::work::work_recent
        ])
        .events(tauri_specta::collect_events![])
}
