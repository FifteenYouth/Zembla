//! 应用状态。
//!
//! 见 `docs/plan/02-架构与工程约定.md` 第 4 节。第一版一个应用实例只开一个
//! 窗口、一个作品。

use std::sync::RwLock;

/// 全局设置（阶段 5 起填充字段）。
#[derive(Debug, Default)]
pub struct GlobalSettings {
    /// 日志级别是否为 debug。
    pub debug_logging: bool,
}

/// 应用状态，通过 `tauri::Manager::manage` 注入。
#[derive(Debug, Default)]
pub struct AppState {
    /// 全局设置。
    pub settings: RwLock<GlobalSettings>,
    /// 当前打开的作品。阶段 1 起为 `Some`。
    pub work: RwLock<Option<OpenWork>>,
}

/// 已打开的作品。
///
/// 字段在阶段 1（作品文件夹）逐个填上；现在先占位，避免之后改签名。
#[derive(Debug)]
pub struct OpenWork {
    /// 作品根目录的绝对路径。
    pub root: std::path::PathBuf,
}

/// 阶段 1 的作品会话及最近作品存储实例。
#[derive(Debug, Default)]
pub struct WorkServices {
    pub manager: std::sync::Arc<std::sync::Mutex<zembla_storage::work_manager::WorkManager>>,
    pub settings: std::sync::OnceLock<std::sync::Arc<zembla_storage::recent::SettingsStore>>,
    pub allow_close: std::sync::atomic::AtomicBool,
}
