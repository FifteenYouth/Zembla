//! Zembla 的存储层。
//!
//! **本 crate 是唯一允许写作品文件夹的地方**（见 `AGENTS.md` 第 2 节规则 1）。
//! 所有写入都必须经过 [`atomic`] 里的原子写入实现，禁止在别处调用
//! `std::fs::write` / `File::create` 写作品文件。
//! 按作品内路径读写时必须经过 [`work_fs::WorkRoot`]，由它负责路径安全边界。

// 阶段 0 只建骨架，依赖等阶段 1 起逐个用上；功能写完后重新打开这个 lint。
#![allow(unused_crate_dependencies)]

pub mod agent;
pub mod annotations;
pub mod atomic;
pub mod attachment;
pub mod context_pool;
pub mod db;
pub mod encoding;
pub mod error;
pub mod file_io;
pub mod forge;
pub mod forge_engine;
pub mod fs_ops;
pub mod harness_store;
pub mod index;
pub mod lock;
pub mod migration;
pub mod op_log;
pub mod path_inspection;
pub mod recent;
pub mod request_log;
pub mod skills;
pub mod snapshots;
pub mod studio_db;
pub mod watcher;
pub mod work;
pub mod work_folders;
pub mod work_session;

pub use atomic::atomic_write;
pub use error::{Error, Result};

pub mod work_manager;

pub mod work_access;

pub mod work_fs;

pub mod backup;
