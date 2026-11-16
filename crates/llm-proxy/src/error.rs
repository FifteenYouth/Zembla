//! `llm-proxy` 的错误类型。

use thiserror::Error;

/// `llm-proxy` 层错误。
#[derive(Debug, Error)]
pub enum Error {
    /// 网络请求失败。
    #[error("网络请求失败：{0}")]
    Network(String),

    /// 密钥无效或缺失。
    #[error("密钥无效或未配置：{0}")]
    Auth(String),

    /// 被上游限流。
    #[error("请求过于频繁，请稍后再试")]
    RateLimit,

    /// 凭据管理器操作失败。
    #[error("读取凭据失败：{0}")]
    Keyring(String),

    /// 请求被取消。
    #[error("请求已取消")]
    Cancelled,

    /// 上游返回了无法解析的响应。
    #[error("上游响应无法解析：{0}")]
    Parse(String),
}

/// `llm-proxy` 层结果类型。
pub type Result<T> = std::result::Result<T, Error>;
