//! Forge 工作台视图列表、读取、模板创建、数据/源码保存与安全回收命令。

use super::agent::{active, blocking, busy};
use crate::{error::AppError, state::WorkServices};
use serde::{Deserialize, Serialize};
use specta::Type;
use tauri::State;
use zembla_core::{forge::ForgeTemplateKind, path::WorkPath};
use zembla_snapshot::{SnapshotSource, create_snapshot};
use zembla_storage::{
    agent,
    forge::{
        ForgeViewDetail, ForgeViewKind, ForgeViewSummary, create_forge_view, list_forge_views,
        load_forge_view, read_forge_snapshot_target, resolve_forge_data_write_path,
        save_forge_data, save_forge_source, trash_forge_view,
    },
};

#[derive(Debug, Clone, Copy, Serialize, Deserialize, Type)]
#[serde(rename_all = "snake_case")]
pub enum ForgeViewKindDto {
    File,
    Bundle,
}

impl From<ForgeViewKind> for ForgeViewKindDto {
    fn from(value: ForgeViewKind) -> Self {
        match value {
            ForgeViewKind::File => Self::File,
            ForgeViewKind::Bundle => Self::Bundle,
        }
    }
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, Type)]
#[serde(rename_all = "snake_case")]
pub enum ForgeTemplateKindDto {
    Graph,
    Timeline,
    Matrix,
    SandboxHtml,
}

impl From<ForgeTemplateKindDto> for ForgeTemplateKind {
    fn from(value: ForgeTemplateKindDto) -> Self {
        match value {
            ForgeTemplateKindDto::Graph => Self::Graph,
            ForgeTemplateKindDto::Timeline => Self::Timeline,
            ForgeTemplateKindDto::Matrix => Self::Matrix,
            ForgeTemplateKindDto::SandboxHtml => Self::SandboxHtml,
        }
    }
}

#[derive(Debug, Clone, Serialize, Type)]
pub struct ForgeViewSummaryDto {
    pub id: String,
    pub title: String,
    pub description: String,
    pub renderer: String,
    pub kind: ForgeViewKindDto,
    pub manifest_path: String,
    pub data_path: Option<String>,
    pub html_path: Option<String>,
    pub valid: bool,
    pub error: Option<String>,
}

impl From<ForgeViewSummary> for ForgeViewSummaryDto {
    fn from(value: ForgeViewSummary) -> Self {
        Self {
            id: value.id,
            title: value.title,
            description: value.description,
            renderer: value.renderer,
            kind: value.kind.into(),
            manifest_path: value.manifest_path,
            data_path: value.data_path,
            html_path: value.html_path,
            valid: value.valid,
            error: value.error,
        }
    }
}

#[derive(Debug, Clone, Serialize, Type)]
pub struct ForgeViewDetailDto {
    pub summary: ForgeViewSummaryDto,
    pub manifest_raw: String,
    pub manifest_hash: String,
    pub data_raw: String,
    pub data_hash: String,
    pub html_raw: Option<String>,
    pub html_hash: Option<String>,
}

impl From<ForgeViewDetail> for ForgeViewDetailDto {
    fn from(value: ForgeViewDetail) -> Self {
        Self {
            summary: value.summary.into(),
            manifest_raw: value.manifest_raw,
            manifest_hash: value.manifest_hash,
            data_raw: value.data_raw,
            data_hash: value.data_hash,
            html_raw: value.html_raw,
            html_hash: value.html_hash,
        }
    }
}

#[tauri::command]
#[specta::specta]
pub async fn forge_list_views(
    services: State<'_, WorkServices>,
    work_id: String,
) -> Result<Vec<ForgeViewSummaryDto>, AppError> {
    let manager = services.manager.clone();
    blocking(move || {
        let manager = manager.lock().map_err(|_| busy())?;
        let (work, root) = active(&manager, &work_id)?;
        let views = list_forge_views(&root, work.manifest())?;
        Ok(views.into_iter().map(Into::into).collect())
    })
    .await
}

#[tauri::command]
#[specta::specta]
pub async fn forge_load_view(
    services: State<'_, WorkServices>,
    work_id: String,
    view_id: String,
) -> Result<ForgeViewDetailDto, AppError> {
    let manager = services.manager.clone();
    blocking(move || {
        let manager = manager.lock().map_err(|_| busy())?;
        let (work, root) = active(&manager, &work_id)?;
        let detail = load_forge_view(&root, work.manifest(), &view_id)?;
        Ok(detail.into())
    })
    .await
}

#[tauri::command]
#[specta::specta]
pub async fn forge_create_view(
    services: State<'_, WorkServices>,
    work_id: String,
    title: String,
    template: ForgeTemplateKindDto,
    description: Option<String>,
) -> Result<ForgeViewDetailDto, AppError> {
    let manager = services.manager.clone();
    blocking(move || {
        let manager = manager.lock().map_err(|_| busy())?;
        let (work, root) = active(&manager, &work_id)?;
        super::file::ensure_writable(work.read_only())?;
        let detail = create_forge_view(
            &root,
            work.db(),
            work.manifest(),
            &title,
            template.into(),
            description.as_deref().unwrap_or(""),
        )?;
        Ok(detail.into())
    })
    .await
}

#[tauri::command]
#[specta::specta]
pub async fn forge_save_data(
    services: State<'_, WorkServices>,
    work_id: String,
    view_id: String,
    data_json: String,
    base_hash: String,
) -> Result<ForgeViewDetailDto, AppError> {
    let manager = services.manager.clone();
    blocking(move || {
        let manager = manager.lock().map_err(|_| busy())?;
        let (work, root) = active(&manager, &work_id)?;
        super::file::ensure_writable(work.read_only())?;
        let manifest = work.manifest();
        let db = work.db();
        let target_wp = resolve_forge_data_write_path(&root, manifest, &view_id)?;
        if let Some((bytes, current_hash)) =
            read_forge_snapshot_target(&root, manifest, &target_wp)?
            && current_hash == base_hash
        {
            let file_id = agent::document_id(&root, db, manifest, &target_wp)?;
            create_snapshot(
                db,
                &file_id,
                &bytes,
                SnapshotSource::Manual,
                None,
                Some(&base_hash),
            )?;
        }
        let detail = save_forge_data(&root, db, manifest, &view_id, &data_json, &base_hash)?;
        Ok(detail.into())
    })
    .await
}

#[tauri::command]
#[specta::specta]
pub async fn forge_save_source(
    services: State<'_, WorkServices>,
    work_id: String,
    path: String,
    content: String,
    base_hash: String,
) -> Result<String, AppError> {
    let manager = services.manager.clone();
    blocking(move || {
        let manager = manager.lock().map_err(|_| busy())?;
        let (work, root) = active(&manager, &work_id)?;
        super::file::ensure_writable(work.read_only())?;
        let manifest = work.manifest();
        let db = work.db();
        let target_wp = WorkPath::new(path)?;
        if let Some((bytes, current_hash)) =
            read_forge_snapshot_target(&root, manifest, &target_wp)?
            && current_hash == base_hash
        {
            let file_id = agent::document_id(&root, db, manifest, &target_wp)?;
            create_snapshot(
                db,
                &file_id,
                &bytes,
                SnapshotSource::Manual,
                None,
                Some(&base_hash),
            )?;
        }
        let next_hash = save_forge_source(&root, db, manifest, &target_wp, &content, &base_hash)?;
        Ok(next_hash)
    })
    .await
}

#[tauri::command]
#[specta::specta]
pub async fn forge_trash_view(
    services: State<'_, WorkServices>,
    work_id: String,
    view_id: String,
) -> Result<(), AppError> {
    let manager = services.manager.clone();
    blocking(move || {
        let manager = manager.lock().map_err(|_| busy())?;
        let (work, root) = active(&manager, &work_id)?;
        super::file::ensure_writable(work.read_only())?;
        trash_forge_view(&root, work.db(), work.manifest(), &view_id)?;
        Ok(())
    })
    .await
}
