//! Skill 树只读加载命令（供前端快捷 `/指令` 与助手上下文读取）。

use crate::{
    error::{AppError, ErrorCode},
    state::WorkServices,
};
use serde::Serialize;
use specta::Type;
use std::sync::Arc;
use tauri::State;
use zembla_core::skill::{BookLength, BookMeta, SkillBranch, SkillTrigger};
use zembla_storage::{
    skills::{SkillNode, SkillTree, load_skill_tree},
    work_fs::WorkRoot,
};

#[derive(Debug, Clone, Copy, Serialize, Type)]
#[serde(rename_all = "snake_case")]
pub enum BookLengthDto {
    Short,
    Novella,
    Long,
}

impl From<BookLength> for BookLengthDto {
    fn from(value: BookLength) -> Self {
        match value {
            BookLength::Short => Self::Short,
            BookLength::Novella => Self::Novella,
            BookLength::Long => Self::Long,
        }
    }
}

#[derive(Debug, Clone, Copy, Serialize, Type)]
#[serde(rename_all = "snake_case")]
pub enum SkillTriggerDto {
    Always,
    Manual,
}

impl From<SkillTrigger> for SkillTriggerDto {
    fn from(value: SkillTrigger) -> Self {
        match value {
            SkillTrigger::Always => Self::Always,
            SkillTrigger::Manual => Self::Manual,
        }
    }
}

#[derive(Debug, Clone, Copy, Serialize, Type)]
#[serde(rename_all = "snake_case")]
pub enum SkillBranchDto {
    Manuscript,
    Outline,
    Entry,
    Board,
}

impl From<SkillBranch> for SkillBranchDto {
    fn from(value: SkillBranch) -> Self {
        match value {
            SkillBranch::Manuscript => Self::Manuscript,
            SkillBranch::Outline => Self::Outline,
            SkillBranch::Entry => Self::Entry,
            SkillBranch::Board => Self::Board,
        }
    }
}

#[derive(Debug, Clone, Serialize, Type)]
pub struct BookMetaDto {
    pub title: String,
    pub genre: String,
    pub style: String,
    pub length: BookLengthDto,
    pub summary: String,
    pub audience: String,
}

impl From<BookMeta> for BookMetaDto {
    fn from(value: BookMeta) -> Self {
        Self {
            title: value.title,
            genre: value.genre,
            style: value.style,
            length: value.length.into(),
            summary: value.summary,
            audience: value.audience,
        }
    }
}

#[derive(Debug, Clone, Serialize, Type)]
pub struct SkillNodeDto {
    pub id: String,
    pub parent_id: Option<String>,
    pub dir_path: String,
    pub file_path: String,
    pub depth: u32,
    pub branch: Option<SkillBranchDto>,
    pub is_root: bool,
    pub is_builtin_branch: bool,
    pub on_disk: bool,
    pub name: String,
    pub description: String,
    pub command: String,
    pub trigger: SkillTriggerDto,
    pub enabled: bool,
    pub scope_paths: Vec<String>,
    pub body: String,
    pub book_meta: Option<BookMetaDto>,
    pub children: Vec<SkillNodeDto>,
}

impl From<SkillNode> for SkillNodeDto {
    fn from(value: SkillNode) -> Self {
        Self {
            id: value.id,
            parent_id: value.parent_id,
            dir_path: value.dir_path,
            file_path: value.file_path,
            depth: value.depth,
            branch: value.branch.map(Into::into),
            is_root: value.is_root,
            is_builtin_branch: value.is_builtin_branch,
            on_disk: value.on_disk,
            name: value.name,
            description: value.description,
            command: value.command,
            trigger: value.trigger.into(),
            enabled: value.enabled,
            scope_paths: value.scope_paths,
            body: value.body,
            book_meta: value.book_meta.map(Into::into),
            children: value.children.into_iter().map(Into::into).collect(),
        }
    }
}

#[derive(Debug, Clone, Serialize, Type)]
pub struct SkillTreeDto {
    pub work_id: String,
    pub guides_dir: String,
    pub root: SkillNodeDto,
}

impl From<SkillTree> for SkillTreeDto {
    fn from(value: SkillTree) -> Self {
        Self {
            work_id: value.work_id,
            guides_dir: value.guides_dir,
            root: value.root.into(),
        }
    }
}

fn busy() -> AppError {
    AppError::new(ErrorCode::Internal, "作品状态暂时不可用，请稍后重试。")
}

fn active_root(
    manager: &zembla_storage::work_manager::WorkManager,
    work_id: &str,
) -> Result<WorkRoot, AppError> {
    let not_found = || AppError::new(ErrorCode::NotFound, "当前作品已切换，请重新操作。");
    manager
        .active()
        .filter(|session| session.manifest().id == work_id)
        .ok_or_else(not_found)?;
    let active_path = manager.active_path().ok_or_else(not_found)?;
    Ok(WorkRoot::new(active_path)?)
}

async fn blocking<T: Send + 'static>(
    task: impl FnOnce() -> Result<T, AppError> + Send + 'static,
) -> Result<T, AppError> {
    tauri::async_runtime::spawn_blocking(task)
        .await
        .map_err(|err| {
            AppError::new(ErrorCode::Internal, "处理指南树时发生错误。")
                .with_detail(err.to_string())
        })?
}

#[tauri::command]
#[specta::specta]
pub async fn skill_tree_get(
    services: State<'_, WorkServices>,
    work_id: String,
) -> Result<SkillTreeDto, AppError> {
    let manager = Arc::clone(&services.manager);
    blocking(move || {
        let manager = manager.lock().map_err(|_| busy())?;
        let root = active_root(&manager, &work_id)?;
        let session = manager
            .active()
            .ok_or_else(|| AppError::new(ErrorCode::NotFound, "当前作品已关闭。"))?;
        Ok(load_skill_tree(&root, session.manifest())?.into())
    })
    .await
}
