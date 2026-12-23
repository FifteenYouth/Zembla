//! 命令层统一错误类型。
//!
//! 见 `docs/plan/02-架构与工程约定.md` 第 6 节：`message` 是给用户看的中文，
//! `detail` 是给日志看的技术细节。

use serde::{Deserialize, Serialize};
use specta::Type;

/// 错误码。
///
/// 第一版按需增加，**不要删除** —— 前端按 `code` 决定展示方式。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum ErrorCode {
    /// 读写失败。
    Io,
    /// 目标不存在。
    NotFound,
    /// 目标已存在。
    AlreadyExists,
    /// 路径不合法。
    InvalidPath,
    /// 名称不合法。
    InvalidName,
    /// 文件被其他程序占用（可能是网盘同步）。
    FileLocked,
    /// 作品已在另一个窗口打开。
    WorkLocked,
    /// 基准哈希不符。
    Conflict,
    /// 解析失败。
    Parse,
    /// 数据库失败。
    Db,
    /// 网络失败。
    Network,
    /// 密钥无效。
    Auth,
    /// 被限流。
    RateLimit,
    /// 需要先建立大纲。
    OutlineRequired,
    /// 用户取消。
    Cancelled,
    /// 内部错误。
    Internal,
}

/// 返回给前端的错误。
#[derive(Debug, Clone, Serialize, Deserialize, Type)]
pub struct AppError {
    /// 错误码，前端据此决定展示方式。
    pub code: ErrorCode,
    /// 给用户看的中文说明。
    pub message: String,
    /// 技术细节，只进日志和「详情」折叠区。
    pub detail: Option<String>,
}

impl AppError {
    /// 构造一个错误。
    pub fn new(code: ErrorCode, message: impl Into<String>) -> Self {
        Self {
            code,
            message: message.into(),
            detail: None,
        }
    }

    /// 附加技术细节。
    pub fn with_detail(mut self, detail: impl Into<String>) -> Self {
        self.detail = Some(detail.into());
        self
    }
}

impl std::fmt::Display for AppError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "{:?}: {}", self.code, self.message)
    }
}

impl std::error::Error for AppError {}

impl From<zembla_core::Error> for AppError {
    fn from(err: zembla_core::Error) -> Self {
        let code = match &err {
            zembla_core::Error::InvalidPath(_) => ErrorCode::InvalidPath,
            zembla_core::Error::InvalidName(_) => ErrorCode::InvalidName,
            zembla_core::Error::Frontmatter(_) | zembla_core::Error::Validate(_) => {
                ErrorCode::Parse
            }
        };
        Self::new(code, err.to_string()).with_detail(err.to_string())
    }
}

impl From<zembla_storage::Error> for AppError {
    fn from(err: zembla_storage::Error) -> Self {
        let code = match &err {
            zembla_storage::Error::Io(_)
            | zembla_storage::Error::DirectorySyncAfterReplace { .. }
            | zembla_storage::Error::DraftCreated { .. } => ErrorCode::Io,
            zembla_storage::Error::AlreadyExists => ErrorCode::AlreadyExists,
            zembla_storage::Error::Core(e) => match e {
                zembla_core::Error::InvalidPath(_) => ErrorCode::InvalidPath,
                zembla_core::Error::InvalidName(_) => ErrorCode::InvalidName,
                _ => ErrorCode::Parse,
            },
            zembla_storage::Error::Manifest(_) => ErrorCode::Parse,
            zembla_storage::Error::IncompleteWork { .. } => ErrorCode::Io,
            zembla_storage::Error::Db(_)
            | zembla_storage::Error::UnsupportedDbVersion { .. }
            | zembla_storage::Error::DbState(_) => ErrorCode::Db,
            zembla_storage::Error::FileLocked(_) => ErrorCode::FileLocked,
            zembla_storage::Error::WorkLocked { .. } => ErrorCode::WorkLocked,
            zembla_storage::Error::Conflict(_) => ErrorCode::Conflict,
            zembla_storage::Error::InvalidPath(_) => ErrorCode::InvalidPath,
            zembla_storage::Error::Attachment(_) => ErrorCode::Parse,
        };
        let message = match &err {
            zembla_storage::Error::DirectorySyncAfterReplace { .. } => {
                "保存结果暂时无法确认，请先备份当前内容。".to_owned()
            }
            zembla_storage::Error::IncompleteWork { path, .. } => format!(
                "作品没有创建完成，文件夹保留在 {}。请检查后删除或更换位置重试。",
                path.display()
            ),
            _ => err.to_string(),
        };
        Self::new(code, message).with_detail(err.to_string())
    }
}

impl From<zembla_snapshot::Error> for AppError {
    fn from(err: zembla_snapshot::Error) -> Self {
        let code = match &err {
            zembla_snapshot::Error::NotFound(_) => ErrorCode::NotFound,
            zembla_snapshot::Error::Conflict(_) => ErrorCode::Conflict,
            zembla_snapshot::Error::Corrupt(_) => ErrorCode::Parse,
            zembla_snapshot::Error::Storage(_) => ErrorCode::Io,
        };
        Self::new(code, err.to_string()).with_detail(err.to_string())
    }
}

impl From<zembla_llm_proxy::Error> for AppError {
    fn from(err: zembla_llm_proxy::Error) -> Self {
        let code = match &err {
            zembla_llm_proxy::Error::Config(_)
            | zembla_llm_proxy::Error::UnsupportedStreamUsage => ErrorCode::InvalidPath,
            zembla_llm_proxy::Error::Network(_) => ErrorCode::Network,
            zembla_llm_proxy::Error::Auth(_) | zembla_llm_proxy::Error::Keyring(_) => {
                ErrorCode::Auth
            }
            zembla_llm_proxy::Error::RateLimit(_) => ErrorCode::RateLimit,
            zembla_llm_proxy::Error::Cancelled => ErrorCode::Cancelled,
            zembla_llm_proxy::Error::Parse(_) => ErrorCode::Parse,
            zembla_llm_proxy::Error::ContextLength(_) => ErrorCode::InvalidPath,
        };
        Self::new(code, err.to_string()).with_detail(err.to_string())
    }
}
