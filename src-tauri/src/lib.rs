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
            if let Some(win) = app.get_webview_window("main") {
                #[cfg(windows)]
                apply_windows_taskbar_icon(&win);
            }
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("启动 Tauri 应用失败");
}

/// 为主窗口显式设置 Windows `ICON_BIG` 与窗口类大图标，避免部分 Windows 11 环境下
/// 任务栏按钮因 `tao` 重置 `ICON_BIG` 而退回空白默认图标。
#[cfg(windows)]
fn apply_windows_taskbar_icon(win: &tauri::WebviewWindow) {
    use std::ffi::c_void;

    const IMAGE_ICON: u32 = 1;
    const LR_DEFAULTSIZE: u32 = 0x0000_0040;
    const LR_SHARED: u32 = 0x0000_8000;
    const WM_SETICON: u32 = 0x0080;
    const ICON_BIG: usize = 1;
    const GCLP_HICON: i32 = -14;

    #[link(name = "kernel32")]
    unsafe extern "system" {
        fn GetModuleHandleW(module_name: *const u16) -> *mut c_void;
    }

    #[link(name = "user32")]
    unsafe extern "system" {
        fn LoadImageW(
            inst: *mut c_void,
            name: *const u16,
            image_type: u32,
            cx: i32,
            cy: i32,
            flags: u32,
        ) -> *mut c_void;
        fn SendMessageW(hwnd: *mut c_void, msg: u32, wparam: usize, lparam: isize) -> isize;
        fn SetClassLongPtrW(hwnd: *mut c_void, index: i32, new_long: isize) -> usize;
    }

    let Ok(hwnd) = win.hwnd() else {
        return;
    };
    // SAFETY: 传入 NULL 获取当前进程可执行模块句柄。
    let hinst = unsafe { GetModuleHandleW(std::ptr::null()) };
    if hinst.is_null() {
        return;
    }
    let resource_id = tauri::utils::platform::WINDOWS_APP_ICON_RESOURCE_ID as usize as *const u16;
    // SAFETY: `resource_id` 符合 MAKEINTRESOURCE 约定，LR_SHARED 交由系统管理生命周期。
    let hicon = unsafe {
        LoadImageW(
            hinst,
            resource_id,
            IMAGE_ICON,
            0,
            0,
            LR_DEFAULTSIZE | LR_SHARED,
        )
    };
    if hicon.is_null() {
        tracing::warn!("未能从应用资源加载 Windows 任务栏大图标");
        return;
    }
    // SAFETY: `hwnd` 与 `hicon` 均已非空校验，在主窗口创建后设置窗口类与 ICON_BIG。
    unsafe {
        SetClassLongPtrW(hwnd.0, GCLP_HICON, hicon as isize);
        SendMessageW(hwnd.0, WM_SETICON, ICON_BIG, hicon as isize);
    }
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
            commands::work::work_recent,
            commands::tree::tree_list
        ])
        .events(tauri_specta::collect_events![])
}
