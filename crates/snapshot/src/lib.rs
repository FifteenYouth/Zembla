//! Zembla 的快照与 diff 层。
//!
//! 依赖 `storage`：快照内容要写进 `.zembla/`，同样必须走原子写入。
//! 详见 `docs/plan/04-存储与快照.md` 第 5 节。

// 阶段 0 只建骨架，依赖等阶段 1 起逐个用上；功能写完后重新打开这个 lint。
#![allow(unused_crate_dependencies)]

pub mod error;

pub use error::{Error, Result};
