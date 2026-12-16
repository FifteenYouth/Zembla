//! `storage` 的错误类型。

use thiserror::Error;

/// `storage` 层错误。
#[derive(Debug, Error)]
pub enum Error {
    /// 底层 I/O 失败。
    #[error("读写失败：{0}")]
    Io(#[from] std::io::Error),

    /// 文件已替换，但替换后的目录同步没有成功；调用方不得当作原文件未变化。
    #[error("文件替换后的目录同步失败：{source}")]
    DirectorySyncAfterReplace {
        /// 用于排查的底层错误。
        #[source]
        source: std::io::Error,
    },

    /// 同名作品或文件已存在。
    #[error("该位置已经有同名作品，请换一个名字或位置。")]
    AlreadyExists,

    /// 文稿已落盘，后续索引或读取失败。
    #[error("文稿已创建在 {path}，暂时无法打开。请重新打开作品后在目录中选择它。")]
    DraftCreated {
        path: zembla_core::path::WorkPath,
        #[source]
        source: Box<Error>,
    },

    /// 创建中断；不完整的目录已保留供检查。
    #[error("创建未完成，文件夹已保留在 {path}，请检查后处理：{source}")]
    IncompleteWork {
        path: std::path::PathBuf,
        #[source]
        source: Box<Error>,
    },

    /// 作品模型或名称校验失败。
    #[error("{0}")]
    Core(#[from] zembla_core::Error),

    /// 清单解析或序列化失败。
    #[error("作品清单格式有误：{0}")]
    Manifest(#[from] serde_json::Error),

    /// SQLite 操作失败。
    #[error("数据库操作失败：{0}")]
    Db(#[from] rusqlite::Error),

    /// 数据库架构版本高于当前程序支持的版本。
    #[error("作品数据库版本（{current}）高于当前应用支持的版本（{supported}），请升级应用后重试。")]
    UnsupportedDbVersion { current: i32, supported: i32 },

    /// 数据库连接状态异常（如锁中毒）。
    #[error("数据库状态异常：{0}")]
    DbState(String),

    /// 文件被其他程序占用（常见于网盘同步）。
    #[error("文件被其他程序占用：{0}")]
    FileLocked(String),

    /// 作品已在另一个窗口打开。
    #[error("该作品已在另一个窗口打开（进程 {pid}，开始于 {started_at}）")]
    WorkLocked {
        /// 持有锁的进程 ID。
        pid: u32,
        /// 开始时间，ISO 8601 字符串。
        started_at: String,
    },

    /// 基准哈希不符，文件已被改动。
    #[error("文件内容已变化，基准哈希不符：{0}")]
    Conflict(String),

    /// 上层传入的作品路径不合法。
    #[error("作品路径不合法：{0}")]
    InvalidPath(String),

    /// 附件导入或图片读取校验失败。
    #[error("{0}")]
    Attachment(String),
}

/// `storage` 层结果类型。
pub type Result<T> = std::result::Result<T, Error>;
