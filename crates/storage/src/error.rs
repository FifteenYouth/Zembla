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

    /// SQLite 操作失败。
    #[error("数据库操作失败：{0}")]
    Db(#[from] rusqlite::Error),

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
}

/// `storage` 层结果类型。
pub type Result<T> = std::result::Result<T, Error>;
