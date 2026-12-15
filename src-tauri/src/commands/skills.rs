//! Skill 树、全书综述元数据与教程指南工作区 Tauri 命令。

use super::work::settings;
use crate::{
    error::{AppError, ErrorCode},
    state::WorkServices,
};
use serde::{Deserialize, Serialize};
use specta::Type;
use std::sync::Arc;
use tauri::{AppHandle, State};
use zembla_core::skill::{BookLength, BookMeta, SkillBranch, SkillTrigger};
use zembla_storage::{
    recent::RecentWork,
    skills::{
        CreateChildSkillInput, SaveRootSkillInput, SaveSkillNodeInput, SkillNode, SkillTree,
        create_child_skill, delete_skill_node, initialize_default_skills, load_skill_tree,
        save_root_skill, save_skill_node,
    },
    work_fs::WorkRoot,
};

#[derive(Debug, Clone, Copy, Serialize, Deserialize, Type)]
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

impl From<BookLengthDto> for BookLength {
    fn from(value: BookLengthDto) -> Self {
        match value {
            BookLengthDto::Short => Self::Short,
            BookLengthDto::Novella => Self::Novella,
            BookLengthDto::Long => Self::Long,
        }
    }
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, Type)]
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

impl From<SkillTriggerDto> for SkillTrigger {
    fn from(value: SkillTriggerDto) -> Self {
        match value {
            SkillTriggerDto::Always => Self::Always,
            SkillTriggerDto::Manual => Self::Manual,
        }
    }
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, Type)]
#[serde(rename_all = "snake_case")]
pub enum SkillBranchDto {
    Manuscript,
    Outline,
    Entry,
    Material,
    Board,
}

impl From<SkillBranch> for SkillBranchDto {
    fn from(value: SkillBranch) -> Self {
        match value {
            SkillBranch::Manuscript => Self::Manuscript,
            SkillBranch::Outline => Self::Outline,
            SkillBranch::Entry => Self::Entry,
            SkillBranch::Material => Self::Material,
            SkillBranch::Board => Self::Board,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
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

impl From<BookMetaDto> for BookMeta {
    fn from(value: BookMetaDto) -> Self {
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

#[derive(Debug, Clone, Deserialize, Type)]
pub struct SaveRootSkillDtoInput {
    pub name: String,
    pub description: String,
    pub command: String,
    pub trigger: SkillTriggerDto,
    pub enabled: bool,
    pub scope_paths: Vec<String>,
    pub body: String,
    pub book_meta: BookMetaDto,
}

#[derive(Debug, Clone, Serialize, Type)]
pub struct SaveRootSkillResult {
    pub root: SkillNodeDto,
    pub work_title: String,
}

#[derive(Debug, Clone, Deserialize, Type)]
pub struct SaveSkillNodeDtoInput {
    pub file_path: String,
    pub name: String,
    pub description: String,
    pub command: String,
    pub trigger: SkillTriggerDto,
    pub enabled: bool,
    pub scope_paths: Vec<String>,
    pub body: String,
}

#[derive(Debug, Clone, Deserialize, Type)]
pub struct CreateChildSkillDtoInput {
    pub parent_dir: String,
    pub name: String,
    pub description: String,
    pub command: String,
    pub trigger: SkillTriggerDto,
    pub enabled: bool,
    pub scope_paths: Vec<String>,
    pub body: String,
}

fn busy() -> AppError {
    AppError::new(ErrorCode::Internal, "作品状态暂时不可用，请稍后重试。")
}

fn active_paths(
    manager: &zembla_storage::work_manager::WorkManager,
    work_id: &str,
) -> Result<(WorkRoot, std::path::PathBuf), AppError> {
    let not_found = || AppError::new(ErrorCode::NotFound, "当前作品已切换，请重新操作。");
    let session = manager
        .active()
        .filter(|session| session.manifest().id == work_id)
        .ok_or_else(not_found)?;
    let _ = session;
    let active_path = manager.active_path().ok_or_else(not_found)?.clone();
    Ok((WorkRoot::new(&active_path)?, active_path))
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
        let (root, _) = active_paths(&manager, &work_id)?;
        let session = manager
            .active()
            .ok_or_else(|| AppError::new(ErrorCode::NotFound, "当前作品已关闭。"))?;
        Ok(load_skill_tree(&root, session.manifest())?.into())
    })
    .await
}

#[tauri::command]
#[specta::specta]
pub async fn skill_save_root(
    app: AppHandle,
    services: State<'_, WorkServices>,
    work_id: String,
    input: SaveRootSkillDtoInput,
) -> Result<SaveRootSkillResult, AppError> {
    let store = settings(&app, &services)?;
    let manager = Arc::clone(&services.manager);
    blocking(move || {
        let mut manager = manager.lock().map_err(|_| busy())?;
        let (root, active_path) = active_paths(&manager, &work_id)?;
        let session = manager
            .active_mut()
            .ok_or_else(|| AppError::new(ErrorCode::NotFound, "当前作品已关闭。"))?;
        super::file::ensure_writable(session.read_only())?;
        let db = Arc::clone(session.db());
        let mut manifest = session.manifest().clone();
        let saved = save_root_skill(
            &root,
            &db,
            &mut manifest,
            SaveRootSkillInput {
                name: input.name,
                description: input.description,
                command: input.command,
                trigger: input.trigger.into(),
                enabled: input.enabled,
                scope_paths: input.scope_paths,
                body: input.body,
                book_meta: input.book_meta.into(),
            },
        )?;
        let work_title = manifest.title.clone();
        let work_id = manifest.id.clone();
        session.set_manifest(manifest);
        let _ = store.record_opened(RecentWork {
            id: work_id,
            title: work_title.clone(),
            path: active_path.to_string_lossy().into_owned(),
            extra: Default::default(),
        });
        Ok(SaveRootSkillResult {
            root: saved.into(),
            work_title,
        })
    })
    .await
}

#[tauri::command]
#[specta::specta]
pub async fn skill_save_node(
    services: State<'_, WorkServices>,
    work_id: String,
    input: SaveSkillNodeDtoInput,
) -> Result<SkillNodeDto, AppError> {
    let manager = Arc::clone(&services.manager);
    blocking(move || {
        let manager = manager.lock().map_err(|_| busy())?;
        let (root, _) = active_paths(&manager, &work_id)?;
        let session = manager
            .active()
            .ok_or_else(|| AppError::new(ErrorCode::NotFound, "当前作品已关闭。"))?;
        super::file::ensure_writable(session.read_only())?;
        let saved = save_skill_node(
            &root,
            session.db(),
            session.manifest(),
            SaveSkillNodeInput {
                file_path: input.file_path,
                name: input.name,
                description: input.description,
                command: input.command,
                trigger: input.trigger.into(),
                enabled: input.enabled,
                scope_paths: input.scope_paths,
                body: input.body,
            },
        )?;
        Ok(saved.into())
    })
    .await
}

#[tauri::command]
#[specta::specta]
pub async fn skill_create_child(
    services: State<'_, WorkServices>,
    work_id: String,
    input: CreateChildSkillDtoInput,
) -> Result<SkillNodeDto, AppError> {
    let manager = Arc::clone(&services.manager);
    blocking(move || {
        let manager = manager.lock().map_err(|_| busy())?;
        let (root, _) = active_paths(&manager, &work_id)?;
        let session = manager
            .active()
            .ok_or_else(|| AppError::new(ErrorCode::NotFound, "当前作品已关闭。"))?;
        super::file::ensure_writable(session.read_only())?;
        let created = create_child_skill(
            &root,
            session.db(),
            session.manifest(),
            CreateChildSkillInput {
                parent_dir: input.parent_dir,
                name: input.name,
                description: input.description,
                command: input.command,
                trigger: input.trigger.into(),
                enabled: input.enabled,
                scope_paths: input.scope_paths,
                body: input.body,
            },
        )?;
        Ok(created.into())
    })
    .await
}

#[tauri::command]
#[specta::specta]
pub async fn skill_delete_node(
    services: State<'_, WorkServices>,
    work_id: String,
    dir_path: String,
) -> Result<(), AppError> {
    let manager = Arc::clone(&services.manager);
    blocking(move || {
        let manager = manager.lock().map_err(|_| busy())?;
        let (root, _) = active_paths(&manager, &work_id)?;
        let session = manager
            .active()
            .ok_or_else(|| AppError::new(ErrorCode::NotFound, "当前作品已关闭。"))?;
        super::file::ensure_writable(session.read_only())?;
        delete_skill_node(&root, session.db(), session.manifest(), &dir_path)?;
        Ok(())
    })
    .await
}

#[tauri::command]
#[specta::specta]
pub async fn skill_init_defaults(
    services: State<'_, WorkServices>,
    work_id: String,
) -> Result<SkillTreeDto, AppError> {
    let manager = Arc::clone(&services.manager);
    blocking(move || {
        let manager = manager.lock().map_err(|_| busy())?;
        let (root, _) = active_paths(&manager, &work_id)?;
        let session = manager
            .active()
            .ok_or_else(|| AppError::new(ErrorCode::NotFound, "当前作品已关闭。"))?;
        super::file::ensure_writable(session.read_only())?;
        Ok(initialize_default_skills(&root, session.db(), session.manifest())?.into())
    })
    .await
}
