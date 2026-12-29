//! Forge 工作台视图列表与只读加载命令。

use super::agent::{active, blocking, busy};
use crate::{error::AppError, state::WorkServices};
use serde::Serialize;
use specta::Type;
use tauri::State;
use zembla_storage::forge::{
    ForgeViewDetail, ForgeViewKind, ForgeViewSummary, list_forge_views, load_forge_view,
};

#[derive(Debug, Clone, Copy, Serialize, Type)]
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
