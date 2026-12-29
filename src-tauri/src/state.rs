//! 运行时共享状态。
//!
//! 阶段 0 先保留类型骨架，避免后面改命令签名。第一版保持单窗口、一个
//! 窗口、一个作品。

use std::{
    collections::HashMap,
    sync::{Arc, Mutex, RwLock},
};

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
#[derive(Debug)]
pub struct OpenWork {
    /// 作品根目录的绝对路径。
    pub root: std::path::PathBuf,
}

/// 作品会话、最近作品存储、文件监听及窗口关闭放行标志。
#[derive(Default)]
pub struct WorkServices {
    pub(crate) agent_changes: Arc<Mutex<HashMap<String, crate::commands::agent::PendingChange>>>,
    pub(crate) agent_commands: Arc<Mutex<HashMap<String, Arc<std::sync::atomic::AtomicBool>>>>,
    pub(crate) agent_log_slots: Arc<std::sync::atomic::AtomicUsize>,
    pub(crate) agent_requests: Arc<Mutex<HashMap<String, zembla_llm_proxy::CancelToken>>>,
    pub(crate) staged_update: Mutex<Option<zembla_llm_proxy::StagedUpdate>>,
    pub manager: Arc<Mutex<zembla_storage::work_manager::WorkManager>>,
    pub settings: std::sync::OnceLock<Arc<zembla_storage::recent::SettingsStore>>,
    pub studio_db: std::sync::OnceLock<Arc<zembla_storage::studio_db::StudioDb>>,
    pub process_instance_id: std::sync::OnceLock<String>,
    pub watcher: Mutex<Option<zembla_storage::watcher::WorkWatcher>>,
    pub allow_close: std::sync::atomic::AtomicBool,
}
