//! `snapshot` 的错误类型。

use thiserror::Error;

/// `snapshot` 层错误。
#[derive(Debug, Error)]
pub enum Error {
    /// 底层存储失败。
    #[error("存储操作失败：{0}")]
    Storage(#[from] zembla_storage::Error),

    /// 快照不存在。
    #[error("快照不存在：{0}")]
    NotFound(String),

    /// 快照内容损坏（zstd 解压失败或哈希不符）。
    #[error("快照内容损坏：{0}")]
    Corrupt(String),

    /// 恢复时基准哈希不符。
    #[error("文件在恢复过程中被改动：{0}")]
    Conflict(String),
}

/// `snapshot` 层结果类型。
pub type Result<T> = std::result::Result<T, Error>;
