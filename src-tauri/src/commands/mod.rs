//! 命令层。
//!
//! 只做参数校验和转换，业务逻辑放进 `crates/` 下的 crate
//! （见 `AGENTS.md` 第 3 节）。

pub mod agent;
pub mod attachment;
pub mod file;
pub mod forge;
pub mod harness;
pub mod skills;
pub mod system;
pub mod work;
