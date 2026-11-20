//! 后端主动通知的事件名常量。
//!
//! 见 `docs/plan/02-架构与工程约定.md` 第 5.3 节。事件名集中在这里，
//! 前端通过 tauri-specta 导出的类型拿到载荷定义。

/// 文件被外部修改（已过滤自身写入）。
pub const FS_CHANGED: &str = "fs:changed";

/// 文件被外部重命名。
pub const FS_RENAMED: &str = "fs:renamed";

/// 打开作品后的一致性检查完成。
pub const WORK_VALIDATED: &str = "work:validated";

/// 索引进度变化。
pub const INDEX_PROGRESS: &str = "index:progress";

/// 用户请求关闭窗口，通知前端先保存未落盘内容。
pub const APP_CLOSE_REQUESTED: &str = "app:close-requested";
