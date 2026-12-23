//! `llm-proxy` 的错误类型。

use thiserror::Error;

/// `llm-proxy` 层错误。
#[derive(Debug, Error)]
pub enum Error {
    #[error("模型配置无效：{0}")]
    Config(String),

    /// 网络请求失败。
    #[error("网络请求失败：{0}")]
    Network(String),

    /// 密钥无效或缺失。
    #[error("访问被拒绝或凭据不可用：{0}")]
    Auth(String),

    #[error("服务商不支持流式返回用量。")]
    UnsupportedStreamUsage,

    /// 被上游限流。
    #[error("请求过于频繁：{0}")]
    RateLimit(String),

    /// 凭据管理器操作失败。
    #[error("无法访问 Windows 凭据管理器：{0}")]
    Keyring(String),

    /// 请求被取消。
    #[error("请求已取消")]
    Cancelled,

    /// 上游返回了无法解析的响应。
    #[error("上游响应无法解析：{0}")]
    Parse(String),

    /// 对话上下文超出上游模型窗口上限。
    #[error("上下文超出模型上限：{0}")]
    ContextLength(String),
}

/// `llm-proxy` 层结果类型。
pub type Result<T> = std::result::Result<T, Error>;
