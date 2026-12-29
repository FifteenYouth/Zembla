//! Zembla 的核心领域模型。
//!
//! 本 crate 只放纯逻辑：作品格式、路径规则、命名规则、frontmatter 解析、
//! 大纲、链接、字数统计、校验。**不做任何 I/O，不依赖 Tauri。**
//!
//! 依赖方向见 `docs/plan/02-架构与工程约定.md` 第 3 节：`core` 不依赖任何
//! 其他内部 crate，所有格式逻辑在这里，用单元测试覆盖。

// 阶段 0 只建骨架，依赖等阶段 1 起逐个用上；功能写完后重新打开这个 lint。
#![allow(unused_crate_dependencies)]

pub mod agent_profile;
pub mod entry;
pub mod error;
pub mod forge;
pub mod harness;
pub mod links;
pub mod naming;
pub mod outline;
pub mod path;
pub mod skill;
pub mod tree;
pub mod wordcount;
pub mod work;

pub use error::{Error, Result};
