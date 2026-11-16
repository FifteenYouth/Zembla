//! `core` 的错误类型。
//!
//! 每个 crate 一个 `Error` 枚举（见 `AGENTS.md` 第 5 节），命令层统一转换为
//! `AppError { code, message, detail }` 返回前端。

use thiserror::Error;

/// `core` 层错误。
///
/// 这里的错误全部是「输入不合法」这一类，不涉及 I/O —— 一旦需要读写磁盘，
/// 说明逻辑放错了 crate。
#[derive(Debug, Error)]
pub enum Error {
    /// 作品内部路径不合法：包含 `..`、以 `/` 或盘符开头、指向 `.zembla/` 内部。
    #[error("作品路径不合法：{0}")]
    InvalidPath(String),

    /// 文件名不合法：含 Windows 保留字符、保留设备名、结尾是空格或点、超长。
    #[error("文件名不合法：{0}")]
    InvalidName(String),

    /// frontmatter 解析失败。
    #[error("frontmatter 解析失败：{0}")]
    Frontmatter(String),

    /// 作品结构校验失败。
    #[error("作品结构校验失败：{0}")]
    Validate(String),
}

/// `core` 层结果类型。
pub type Result<T> = std::result::Result<T, Error>;
