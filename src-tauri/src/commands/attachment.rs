//! 助手输入框附件导入与图片读取命令。

use super::agent::{active, blocking, busy};
use crate::{error::AppError, state::WorkServices};
use serde::Serialize;
use specta::Type;
use std::path::PathBuf;
use tauri::State;
use zembla_core::path::WorkPath;
use zembla_storage::attachment;

#[derive(Debug, Serialize, Type)]
pub struct AgentAttachmentInfo {
    pub path: String,
    pub name: String,
    pub kind: String,
    pub extension: String,
    pub size_bytes: u32,
    pub hash: String,
}

#[derive(Debug, Serialize, Type)]
pub struct AgentAttachmentRejected {
    pub name: String,
    pub message: String,
}

#[derive(Debug, Serialize, Type)]
pub struct AgentAttachmentImportResult {
    pub imported: Vec<AgentAttachmentInfo>,
    pub rejected: Vec<AgentAttachmentRejected>,
}

#[derive(Debug, Serialize, Type)]
pub struct AgentAttachmentImageData {
    pub data_url: String,
    pub mime: String,
    pub width: u32,
    pub height: u32,
}

impl From<attachment::AttachmentInfo> for AgentAttachmentInfo {
    fn from(item: attachment::AttachmentInfo) -> Self {
        Self {
            path: item.path.to_string(),
            name: item.name,
            kind: match item.kind {
                attachment::AttachmentKind::Image => "image".to_owned(),
                attachment::AttachmentKind::Document => "document".to_owned(),
            },
            extension: item.extension,
            size_bytes: u32::try_from(item.size_bytes).unwrap_or(u32::MAX),
            hash: item.hash,
        }
    }
}

#[tauri::command]
#[specta::specta]
pub async fn attachment_paste(
    services: State<'_, WorkServices>,
    work_id: String,
    name: String,
    encoded: String,
) -> Result<AgentAttachmentInfo, AppError> {
    let manager = services.manager.clone();
    blocking(move || {
        let manager = manager.lock().map_err(|_| busy())?;
        let (work, root) = active(&manager, &work_id)?;
        super::file::ensure_writable(work.read_only())?;
        Ok(
            attachment::paste_attachment(&root, work.db(), work.manifest(), &name, &encoded)?
                .into(),
        )
    })
    .await
}

#[tauri::command]
#[specta::specta]
pub async fn attachment_import(
    services: State<'_, WorkServices>,
    work_id: String,
    paths: Vec<String>,
) -> Result<AgentAttachmentImportResult, AppError> {
    let manager = services.manager.clone();
    blocking(move || {
        let manager = manager.lock().map_err(|_| busy())?;
        let (work, root) = active(&manager, &work_id)?;
        super::file::ensure_writable(work.read_only())?;
        let sources: Vec<PathBuf> = paths.into_iter().map(PathBuf::from).collect();
        let outcome =
            attachment::import_attachments_into_work(&root, work.db(), work.manifest(), &sources)?;
        Ok(AgentAttachmentImportResult {
            imported: outcome.imported.into_iter().map(Into::into).collect(),
            rejected: outcome
                .rejected
                .into_iter()
                .map(|item| AgentAttachmentRejected {
                    name: item.name,
                    message: item.message,
                })
                .collect(),
        })
    })
    .await
}

#[tauri::command]
#[specta::specta]
pub async fn attachment_image_data(
    services: State<'_, WorkServices>,
    work_id: String,
    path: String,
) -> Result<AgentAttachmentImageData, AppError> {
    let manager = services.manager.clone();
    let target =
        WorkPath::new(path).map_err(|err| AppError::from(zembla_storage::Error::from(err)))?;
    blocking(move || {
        let manager = manager.lock().map_err(|_| busy())?;
        let (work, root) = active(&manager, &work_id)?;
        let image = attachment::read_image_data(&root, work.manifest(), &target)?;
        Ok(AgentAttachmentImageData {
            data_url: image.data_url,
            mime: image.mime,
            width: image.width,
            height: image.height,
        })
    })
    .await
}
