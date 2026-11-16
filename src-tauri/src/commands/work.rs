//! 创建作品的命令。文件操作由 storage 层负责。

use crate::error::{AppError, ErrorCode};
use serde::Deserialize;
use specta::Type;
use std::path::Path;
use zembla_core::work::LevelDef;

/// 创建作品时指定的大纲层级。
#[derive(Debug, Deserialize, Type)]
pub struct WorkLevelInput {
    pub key: String,
    pub name: String,
    pub numbering: String,
    pub style: String,
}

/// 在选定的父文件夹下创建作品；返回新作品目录。
#[tauri::command]
#[specta::specta]
pub async fn work_create(
    parent_dir: String,
    title: String,
    levels: Vec<WorkLevelInput>,
) -> Result<String, AppError> {
    if !Path::new(&parent_dir).is_absolute() {
        return Err(AppError::new(
            ErrorCode::InvalidPath,
            "请选择一个有效的作品保存位置。",
        ));
    }
    let levels = levels
        .into_iter()
        .map(|level| LevelDef {
            key: level.key,
            name: level.name,
            numbering: level.numbering,
            style: level.style,
            extra: Default::default(),
        })
        .collect();
    let result = tauri::async_runtime::spawn_blocking(move || {
        zembla_storage::work::create_work(Path::new(&parent_dir), &title, levels)
    })
    .await
    .map_err(|err| {
        AppError::new(ErrorCode::Internal, "创建作品时发生错误，请重试。")
            .with_detail(err.to_string())
    })?;
    let path = result.map_err(AppError::from)?;
    Ok(path.to_string_lossy().into_owned())
}
