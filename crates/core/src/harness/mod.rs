//! 新一代编辑室 Harness 与 Runtime 核心领域模型（无 I/O，不依赖 Tauri）。
//!
//! 对象关系、状态机、能力交集与提示词数据契约严格对齐
//! `docs/redesign/architecture-review.md` 与 `docs/redesign/development-plan.md`。

pub mod capability;
pub mod compaction;
pub mod context;
pub mod editor_protocol;
pub mod forge_engine;
pub mod identity;
pub mod ids;
pub mod legacy_migration;
pub mod prompt_assembly;
pub mod runtime;
pub mod scheduler;
pub mod skills_memory;
