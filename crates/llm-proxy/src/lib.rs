//! Zembla 的模型请求代理层。
//!
//! **本 crate 是唯一允许发外网请求的地方**（见 `AGENTS.md` 第 3 节）。
//! 它不依赖 `storage` —— 它不碰作品文件。API Key 只从 Windows 凭据管理器读取，
//! 不进前端、不进日志、不进作品文件夹（`AGENTS.md` 第 2 节规则 4）。

// 阶段 0 只建骨架，依赖等阶段 1 起逐个用上；功能写完后重新打开这个 lint。
#![allow(unused_crate_dependencies)]

pub mod error;

pub use error::{Error, Result};
