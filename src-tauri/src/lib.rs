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

use std::sync::atomic::Ordering;
use tauri::{Emitter, Manager};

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

    #[cfg(windows)]
    apply_windows_app_user_model_id("com.fifteen.zembla");

    let specta_builder = build_bindings();

    let builder = tauri::Builder::default()
        .plugin(windows_taskbar_icon_plugin())
        .plugin(tauri_plugin_window_state::Builder::default().build())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .manage(state::AppState::default())
        .manage(state::WorkServices::default())
        .on_window_event(|window, event| {
            if window.label() == "main"
                && let tauri::WindowEvent::CloseRequested { api, .. } = event
            {
                let services = window.state::<state::WorkServices>();
                if !services.allow_close.load(Ordering::SeqCst) {
                    api.prevent_close();
                    let _ = window.emit(events::APP_CLOSE_REQUESTED, ());
                }
            }
        })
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
                if let Ok(hwnd) = win.hwnd() {
                    apply_windows_taskbar_icon_to_hwnd(hwnd.0);
                }
                if !win.is_visible().unwrap_or(false) {
                    let _ = win.show();
                }
            }
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("启动 Tauri 应用失败");
}

/// 在 `window-state` 插件恢复显示窗口之前先写入窗口大小图标，确保任务栏首次注册按钮时即为真实图标。
fn windows_taskbar_icon_plugin() -> tauri::plugin::TauriPlugin<tauri::Wry> {
    tauri::plugin::Builder::new("zembla-taskbar-icon")
        .on_window_ready(|window| {
            #[cfg(windows)]
            if let Ok(hwnd) = window.hwnd() {
                apply_windows_taskbar_icon_to_hwnd(hwnd.0);
            }
            #[cfg(not(windows))]
            let _ = window;
        })
        .build()
}

/// 为进程设置固定的 Windows AppUserModelID，避免开发模式下任务栏沿用旧缓存的通用可执行文件图标。
#[cfg(windows)]
fn apply_windows_app_user_model_id(app_id: &str) {
    #[link(name = "shell32")]
    unsafe extern "system" {
        fn SetCurrentProcessExplicitAppUserModelID(app_id: *const u16) -> i32;
    }

    let wide: Vec<u16> = app_id.encode_utf16().chain(std::iter::once(0)).collect();
    // SAFETY: `wide` 是以 NUL 结尾的 UTF-16 字符串并在调用期间保持有效。
    let hr = unsafe { SetCurrentProcessExplicitAppUserModelID(wide.as_ptr()) };
    if hr < 0 {
        tracing::warn!(hresult = hr, "设置 Windows AppUserModelID 失败");
    }
}

/// 为主窗口显式设置 Windows 大/小图标（`GCLP_HICON`、`GCLP_HICONSM`、`ICON_BIG`、`ICON_SMALL`），
/// 避免 Windows 11 任务栏因 `tao` 置空 `ICON_BIG` 或在显示前无类图标而退回通用窗口图标。
#[cfg(windows)]
fn apply_windows_taskbar_icon_to_hwnd(hwnd: *mut std::ffi::c_void) {
    use std::ffi::c_void;

    const IMAGE_ICON: u32 = 1;
    const LR_DEFAULTSIZE: u32 = 0x0000_0040;
    const LR_SHARED: u32 = 0x0000_8000;
    const WM_SETICON: u32 = 0x0080;
    const ICON_SMALL: usize = 0;
    const ICON_BIG: usize = 1;
    const GCLP_HICON: i32 = -14;
    const GCLP_HICONSM: i32 = -34;
    const SM_CXICON: i32 = 11;
    const SM_CYICON: i32 = 12;
    const SM_CXSMICON: i32 = 49;
    const SM_CYSMICON: i32 = 50;

    #[link(name = "kernel32")]
    unsafe extern "system" {
        fn GetModuleHandleW(module_name: *const u16) -> *mut c_void;
    }

    #[link(name = "user32")]
    unsafe extern "system" {
        fn GetSystemMetrics(index: i32) -> i32;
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

    if hwnd.is_null() {
        return;
    }
    // SAFETY: 传入 NULL 获取当前进程可执行模块句柄。
    let hinst = unsafe { GetModuleHandleW(std::ptr::null()) };
    if hinst.is_null() {
        return;
    }
    let resource_id = tauri::utils::platform::WINDOWS_APP_ICON_RESOURCE_ID as usize as *const u16;

    // SAFETY: GetSystemMetrics 与 LoadImageW 均只读系统指标与进程只读图标资源，LR_SHARED 由系统管理生命周期。
    let (hicon_big, hicon_small) = unsafe {
        let big_w = GetSystemMetrics(SM_CXICON).max(32);
        let big_h = GetSystemMetrics(SM_CYICON).max(32);
        let small_w = GetSystemMetrics(SM_CXSMICON).max(16);
        let small_h = GetSystemMetrics(SM_CYSMICON).max(16);

        let mut big = LoadImageW(hinst, resource_id, IMAGE_ICON, big_w, big_h, LR_SHARED);
        if big.is_null() {
            big = LoadImageW(
                hinst,
                resource_id,
                IMAGE_ICON,
                0,
                0,
                LR_DEFAULTSIZE | LR_SHARED,
            );
        }
        let mut small = LoadImageW(hinst, resource_id, IMAGE_ICON, small_w, small_h, LR_SHARED);
        if small.is_null() {
            small = big;
        }
        (big, small)
    };

    if hicon_big.is_null() {
        tracing::warn!("未能从应用资源加载 Windows 任务栏大图标");
        return;
    }
    // SAFETY: `hwnd` 与 `hicon_big` / `hicon_small` 均已非空校验，在窗口显示前同时写入类图标与实例图标。
    unsafe {
        SetClassLongPtrW(hwnd, GCLP_HICON, hicon_big as isize);
        SetClassLongPtrW(hwnd, GCLP_HICONSM, hicon_small as isize);
        SendMessageW(hwnd, WM_SETICON, ICON_BIG, hicon_big as isize);
        SendMessageW(hwnd, WM_SETICON, ICON_SMALL, hicon_small as isize);
    }
}

/// 收集全部命令，生成 tauri-specta 的绑定构建器。
///
/// 新增命令时**只改这里一处**：命令函数、注册、类型导出三者由它统一。
pub fn build_bindings() -> tauri_specta::Builder<tauri::Wry> {
    tauri_specta::Builder::<tauri::Wry>::new()
        .commands(tauri_specta::collect_commands![
            commands::system::app_get_version,
            commands::system::app_check_update,
            commands::system::app_download_update,
            commands::system::app_apply_update_now,
            commands::system::settings_get_preferences,
            commands::system::settings_save_preferences,
            commands::system::settings_open_agent_request_logs,
            commands::system::settings_position,
            commands::system::work_backup,
            commands::system::snapshot_usage,
            commands::system::snapshot_restore,
            commands::system::settings_get_theme,
            commands::system::settings_set_theme,
            commands::system::settings_get_agent_permissions,
            commands::system::settings_set_agent_permission,
            commands::system::settings_get_agent_names,
            commands::system::settings_save_agent_names,
            commands::system::work_get_agent_names,
            commands::system::work_save_agent_names,
            commands::system::settings_get_agent_profiles,
            commands::system::settings_save_agent_memory_mode,
            commands::system::settings_save_agent_profile,
            commands::system::settings_update_agent_memory,
            commands::agent::agent_get_settings,
            commands::agent::agent_manage_provider,
            commands::agent::agent_clear_key,
            commands::agent::agent_clear_web_search_key,
            commands::agent::agent_save_settings,
            commands::agent::agent_save_effort_override,
            commands::agent::agent_save_key,
            commands::agent::agent_discover_models,
            commands::agent::agent_test_connection,
            commands::agent::agent_complete,
            commands::agent::agent_cancel_complete,
            commands::agent::agent_list_sessions,
            commands::agent::agent_manage_session,
            commands::agent::agent_load_session,
            commands::agent::agent_load_session_messages,
            commands::agent::agent_create_session,
            commands::agent::agent_update_session,
            commands::agent::agent_list_files,
            commands::agent::agent_organize_inventory,
            commands::agent::agent_organize_read,
            commands::agent::agent_organize_apply,
            commands::agent::agent_list_directory,
            commands::agent::agent_search_text,
            commands::agent::agent_get_shell_info,
            commands::agent::agent_run_command,
            commands::agent::agent_cancel_command,
            commands::agent::agent_read_file,
            commands::agent::agent_propose_change,
            commands::agent::agent_apply_change,
            commands::agent::agent_discard_change,
            commands::agent::agent_search_work_decisions,
            commands::agent::agent_project_memory,
            commands::agent::agent_project_memory_notes,
            commands::agent::agent_papyrus,
            commands::agent::agent_get_work_overview,
            commands::agent::agent_search_entries,
            commands::agent::agent_find_backlinks,
            commands::agent::agent_check_links,
            commands::agent::agent_count_words,
            commands::agent::agent_list_guides,
            commands::agent::agent_read_guide,
            commands::agent::agent_list_snapshots,
            commands::agent::agent_read_snapshot,
            commands::agent::agent_diff_snapshots,
            commands::agent::agent_create_work_checkpoint,
            commands::agent::agent_list_annotations,
            commands::agent::agent_add_annotation,
            commands::agent::agent_resolve_annotation,
            commands::agent::agent_get_web_search_settings,
            commands::agent::agent_save_web_search_settings,
            commands::agent::agent_save_web_search_key,
            commands::agent::agent_web_search,
            commands::agent::agent_web_fetch,
            commands::agent::agent_list_materials,
            commands::agent::agent_extract_material,
            commands::attachment::attachment_import,
            commands::attachment::attachment_paste,
            commands::attachment::attachment_image_data,
            commands::skills::skill_tree_get,
            commands::work::work_create,
            commands::work::work_open,
            commands::work::work_import,
            commands::work::work_close,
            commands::work::work_recent,
            commands::work::work_trash_recent,
            commands::file::file_list_folders,
            commands::file::file_list_loose_texts,
            commands::file::file_create_draft,
            commands::file::file_create_folder,
            commands::file::file_preview_trash,
            commands::file::file_trash_entry,
            commands::file::file_open,
            commands::file::file_save,
            commands::file::file_convert_to_utf8,
            commands::file::file_resolve_conflict,
            commands::file::app_confirm_close,
            commands::forge::forge_list_views,
            commands::forge::forge_load_view,
            commands::harness::harness_studio_overview,
            commands::harness::harness_create_assistant,
            commands::harness::harness_update_assistant,
            commands::harness::harness_save_studio_skill,
            commands::harness::harness_save_studio_memory,
            commands::harness::harness_forget_studio_memory,
            commands::harness::harness_get_preferences,
            commands::harness::harness_save_studio_preferences,
            commands::harness::harness_save_book_preferences,
            commands::harness::harness_work_overview,
            commands::harness::harness_create_work_role,
            commands::harness::harness_update_work_role,
            commands::harness::harness_create_assignment,
            commands::harness::harness_create_workflow_run,
            commands::harness::harness_control_run,
            commands::harness::harness_revise_goal,
            commands::harness::harness_answer_question,
            commands::harness::harness_desk_threads,
            commands::harness::harness_save_desk_thread,
            commands::harness::harness_studio_skill_body,
            commands::harness::harness_preview_migration,
            commands::harness::harness_install_official_forge,
            commands::harness::harness_list_forge_items,
            commands::harness::harness_save_forge_event,
            commands::harness::harness_forge_sources,
            commands::harness::harness_forge_reverse_lookup,
            commands::harness::harness_reconcile_runs,
            commands::harness::harness_start_step_attempt,
            commands::harness::harness_finish_step_attempt,
            commands::harness::harness_reassign_step,
            commands::harness::harness_record_approval,
            commands::harness::harness_decide_approval,
            commands::harness::harness_record_change_set,
            commands::harness::harness_update_change_set,
            commands::harness::harness_list_run_records,
            commands::harness::harness_save_work_memory,
            commands::harness::harness_update_memory_status,
            commands::harness::harness_toggle_studio_skill,
            commands::harness::harness_upsert_work_skill_binding,
            commands::harness::harness_search_context_pool,
            commands::harness::harness_staff_role_idempotent,
            commands::harness::harness_create_open_question,
            commands::harness::harness_list_role_templates,
            commands::harness::harness_create_role_template,
            commands::harness::harness_execute_migration,
            commands::harness::harness_rollback_migration,
            commands::harness::harness_list_migration_runs
        ])
        .events(tauri_specta::collect_events![])
}
