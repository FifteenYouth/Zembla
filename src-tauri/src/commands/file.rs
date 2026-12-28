//! 文件打开、保存、按需创建正文、编码转换与关闭确认命令（T3.1 / T3.2）。

use crate::error::{AppError, ErrorCode};
use serde::{Deserialize, Serialize};
use specta::Type;
use std::sync::{Arc, atomic::Ordering};
use tauri::Manager;
use zembla_core::path::WorkPath;
use zembla_core::work::FileKind;
use zembla_snapshot::{SnapshotSource, create_snapshot};
use zembla_storage::{
    db::WorkDb,
    encoding::LineEnding,
    file_io::{
        ConflictResolution, OpenedFile, convert_file_to_utf8, create_manuscript_for_outline,
        open_file, resolve_file_conflict, save_file,
    },
    work_folders,
    work_fs::{WorkEntry, WorkRoot},
};

#[derive(Debug, Clone, Copy, Serialize, Deserialize, Type)]
#[serde(rename_all = "snake_case")]
pub enum FileLineEnding {
    Lf,
    Crlf,
}

impl From<LineEnding> for FileLineEnding {
    fn from(value: LineEnding) -> Self {
        match value {
            LineEnding::Lf => Self::Lf,
            LineEnding::Crlf => Self::Crlf,
        }
    }
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, Type)]
#[serde(rename_all = "snake_case")]
pub enum SaveTrigger {
    Auto,
    Manual,
}

#[derive(Debug, Clone, Serialize, Type)]
pub struct FileOpenResult {
    pub file_id: String,
    pub path: String,
    pub content: Option<String>,
    pub base_hash: String,
    pub encoding: String,
    pub has_bom: bool,
    pub line_ending: FileLineEnding,
    pub read_only: bool,
}

impl From<OpenedFile> for FileOpenResult {
    fn from(value: OpenedFile) -> Self {
        Self {
            file_id: value.file_id,
            path: value.path.as_str().to_owned(),
            content: value.content,
            base_hash: value.base_hash,
            encoding: value.encoding,
            has_bom: value.has_bom,
            line_ending: value.line_ending.into(),
            read_only: value.read_only,
        }
    }
}

#[derive(Debug, Clone, Serialize, Type)]
pub struct FileSaveResult {
    pub path: String,
    pub new_hash: String,
    pub bytes_written: bool,
    pub snapshot_created: bool,
    pub saved_at: String,
}

fn active_work_context(
    services: &tauri::State<'_, crate::state::WorkServices>,
) -> Result<
    (
        std::path::PathBuf,
        Arc<WorkDb>,
        zembla_core::work::Manifest,
        bool,
    ),
    AppError,
> {
    let manager = services
        .manager
        .lock()
        .map_err(|_| AppError::new(ErrorCode::Internal, "作品状态暂时不可用。"))?;
    let Some(session) = manager.active() else {
        return Err(AppError::new(ErrorCode::NotFound, "请先打开一部作品。"));
    };
    let Some(path) = manager.active_path() else {
        return Err(AppError::new(ErrorCode::NotFound, "请先打开一部作品。"));
    };
    Ok((
        path.clone(),
        Arc::clone(session.db()),
        session.manifest().clone(),
        session.read_only(),
    ))
}

pub(crate) fn ensure_writable(read_only: bool) -> Result<(), AppError> {
    if read_only {
        return Err(AppError::new(
            ErrorCode::InvalidPath,
            "当前作品处于只读模式，不能修改文件。",
        ));
    }
    Ok(())
}

#[derive(Debug, Serialize, Type)]
pub struct WorkFolderInfo {
    pub id: String,
    pub directory: String,
    pub files: Vec<String>,
    pub directories: Vec<String>,
}

/// 列出作品索引内的分区外文本。
#[tauri::command]
#[specta::specta]
pub async fn file_list_loose_texts(
    services: tauri::State<'_, crate::state::WorkServices>,
) -> Result<Vec<String>, AppError> {
    let (_, db, manifest, _) = active_work_context(&services)?;
    tauri::async_runtime::spawn_blocking(move || {
        Ok(work_folders::list_loose_texts(&db, &manifest.groups)?
            .iter()
            .map(ToString::to_string)
            .collect())
    })
    .await
    .map_err(|err| {
        AppError::new(ErrorCode::Internal, "读取分区外文稿失败。").with_detail(err.to_string())
    })?
}

/// 列出作品一级内容目录及其中的文件。
#[tauri::command]
#[specta::specta]
pub async fn file_list_folders(
    services: tauri::State<'_, crate::state::WorkServices>,
) -> Result<Vec<WorkFolderInfo>, AppError> {
    let (work_path, db, manifest, _) = active_work_context(&services)?;
    tauri::async_runtime::spawn_blocking(move || {
        let root = WorkRoot::new(&work_path)?;
        let folders = work_folders::list_folders(&root, &db, &manifest.groups)?;
        Ok(folders
            .into_iter()
            .map(|folder| WorkFolderInfo {
                id: folder.kind.as_str().to_owned(),
                directory: folder.directory,
                files: folder
                    .files
                    .into_iter()
                    .map(|path| path.to_string())
                    .collect(),
                directories: folder.directories.iter().map(ToString::to_string).collect(),
            })
            .collect())
    })
    .await
    .map_err(|err| {
        AppError::new(ErrorCode::Internal, "读取作品目录时发生错误。").with_detail(err.to_string())
    })?
}

fn parse_work_folder(folder: &str) -> Result<FileKind, AppError> {
    FileKind::parse(folder)
        .ok_or_else(|| AppError::new(ErrorCode::InvalidPath, "请选择作品内容目录。"))
}

fn parse_work_path(path: String) -> Result<WorkPath, AppError> {
    WorkPath::new(path).map_err(|err| AppError::from(zembla_storage::Error::from(err)))
}

#[derive(Debug, Serialize, Type)]
pub struct EntryCard {
    pub path: String,
    pub title: Option<String>,
    pub summary: Option<String>,
}

#[tauri::command]
#[specta::specta]
pub async fn file_list_entry_cards(
    services: tauri::State<'_, crate::state::WorkServices>,
    directory: Option<String>,
) -> Result<Vec<EntryCard>, AppError> {
    let (work_path, db, manifest, _) = active_work_context(&services)?;
    let directory = directory.map(parse_work_path).transpose()?;
    tauri::async_runtime::spawn_blocking(move || {
        let root = WorkRoot::new(&work_path)?;
        Ok(
            work_folders::list_entry_cards(&root, &db, &manifest.groups, directory.as_ref())?
                .into_iter()
                .map(|(path, info)| EntryCard {
                    path: path.to_string(),
                    title: info.title,
                    summary: info.summary,
                })
                .collect(),
        )
    })
    .await
    .map_err(|err| {
        AppError::new(ErrorCode::Internal, "读取设定目录时发生错误。").with_detail(err.to_string())
    })?
}

#[tauri::command]
#[specta::specta]
pub async fn file_create_entry(
    services: tauri::State<'_, crate::state::WorkServices>,
    parent: Option<String>,
    content: String,
) -> Result<FileOpenResult, AppError> {
    let (work_path, db, manifest, read_only) = active_work_context(&services)?;
    ensure_writable(read_only)?;
    let parent = parent.map(parse_work_path).transpose()?;
    tauri::async_runtime::spawn_blocking(move || {
        let root = WorkRoot::new(&work_path)?;
        Ok(work_folders::create_entry(&root, &db, &manifest, parent.as_ref(), &content)?.into())
    })
    .await
    .map_err(|err| {
        AppError::new(ErrorCode::Internal, "创建设定时发生错误。").with_detail(err.to_string())
    })?
}

/// 在大纲或正文中创建空白 Markdown 文稿。
#[tauri::command]
#[specta::specta]
pub async fn file_create_draft(
    services: tauri::State<'_, crate::state::WorkServices>,
    folder: String,
    title: String,
    parent: Option<String>,
) -> Result<FileOpenResult, AppError> {
    let (work_path, db, manifest, read_only) = active_work_context(&services)?;
    ensure_writable(read_only)?;
    let kind = parse_work_folder(&folder)?;
    let parent = parent.map(parse_work_path).transpose()?;
    let opened = tauri::async_runtime::spawn_blocking(move || {
        let root = WorkRoot::new(&work_path)?;
        work_folders::create_draft(&root, &db, &manifest, kind, &title, parent.as_ref())
    })
    .await
    .map_err(|err| {
        AppError::new(ErrorCode::Internal, "新建文稿时发生错误。").with_detail(err.to_string())
    })?
    .map_err(|err| match err {
        zembla_storage::Error::AlreadyExists => AppError::new(
            ErrorCode::AlreadyExists,
            "当前目录已有同名文件，请换一个名字。",
        ),
        other => AppError::from(other),
    })?;
    Ok(opened.into())
}

#[tauri::command]
#[specta::specta]
pub async fn file_create_folder(
    services: tauri::State<'_, crate::state::WorkServices>,
    folder: String,
    title: String,
    parent: Option<String>,
) -> Result<(), AppError> {
    let (work_path, _, manifest, read_only) = active_work_context(&services)?;
    ensure_writable(read_only)?;
    let kind = parse_work_folder(&folder)?;
    let parent = parent.map(parse_work_path).transpose()?;
    tauri::async_runtime::spawn_blocking(move || {
        let root = WorkRoot::new(&work_path)?;
        work_folders::create_folder(&root, &manifest.groups, kind, &title, parent.as_ref()).map_err(
            |err| match err {
                zembla_storage::Error::AlreadyExists => AppError::new(
                    ErrorCode::AlreadyExists,
                    "当前目录已有同名条目，请换一个名字。",
                ),
                other => other.into(),
            },
        )
    })
    .await
    .map_err(|err| {
        AppError::new(ErrorCode::Internal, "新建文件夹时发生错误。").with_detail(err.to_string())
    })?
}

#[derive(Debug, Serialize, Deserialize, Type)]
pub struct WorkFileEntryInfo {
    pub path: String,
    pub is_dir: bool,
}

#[tauri::command]
#[specta::specta]
pub async fn file_preview_trash(
    services: tauri::State<'_, crate::state::WorkServices>,
    folder: String,
    path: String,
) -> Result<Vec<WorkFileEntryInfo>, AppError> {
    let (work_path, _, manifest, read_only) = active_work_context(&services)?;
    ensure_writable(read_only)?;
    let kind = parse_work_folder(&folder)?;
    let target = parse_work_path(path)?;
    tauri::async_runtime::spawn_blocking(move || {
        let root = WorkRoot::new(&work_path)?;
        Ok(
            work_folders::preview_trash(&root, &manifest.groups, kind, &target)?
                .into_iter()
                .map(|entry| WorkFileEntryInfo {
                    path: entry.path.to_string(),
                    is_dir: entry.is_dir,
                })
                .collect(),
        )
    })
    .await
    .map_err(|err| {
        AppError::new(ErrorCode::Internal, "读取删除范围时发生错误。").with_detail(err.to_string())
    })?
}

#[tauri::command]
#[specta::specta]
pub async fn file_trash_entry(
    services: tauri::State<'_, crate::state::WorkServices>,
    folder: String,
    path: String,
    confirmed: Vec<WorkFileEntryInfo>,
) -> Result<(), AppError> {
    let (work_path, db, manifest, read_only) = active_work_context(&services)?;
    ensure_writable(read_only)?;
    let kind = parse_work_folder(&folder)?;
    let target = parse_work_path(path)?;
    let confirmed = confirmed
        .into_iter()
        .map(|entry| {
            Ok(WorkEntry {
                path: parse_work_path(entry.path)?,
                is_dir: entry.is_dir,
            })
        })
        .collect::<Result<Vec<_>, AppError>>()?;
    tauri::async_runtime::spawn_blocking(move || {
        let root = WorkRoot::new(&work_path)?;
        work_folders::trash_confirmed(&root, &db, &manifest, kind, &target, &confirmed)?;
        Ok(())
    })
    .await
    .map_err(|err| {
        AppError::new(ErrorCode::Internal, "移入回收站时发生错误。").with_detail(err.to_string())
    })?
}

/// 打开受管文本文件（含编码/BOM/换行检测与 `base_hash`）。
#[tauri::command]
#[specta::specta]
pub async fn file_open(
    services: tauri::State<'_, crate::state::WorkServices>,
    path: String,
) -> Result<FileOpenResult, AppError> {
    let (work_path, db, manifest, _) = active_work_context(&services)?;
    let target = WorkPath::new(path).map_err(|e| AppError::from(zembla_storage::Error::from(e)))?;

    let opened = tauri::async_runtime::spawn_blocking(move || {
        let root = WorkRoot::new(&work_path)?;
        open_file(&root, &db, &manifest, &target)
    })
    .await
    .map_err(|e| {
        AppError::new(ErrorCode::Internal, "打开文件时发生错误。").with_detail(e.to_string())
    })?
    .map_err(AppError::from)?;

    tracing::info!(
        file_id = %opened.file_id,
        path = %opened.path.as_str(),
        hash = %&opened.base_hash[..opened.base_hash.len().min(8)],
        read_only = opened.read_only,
        "打开文件"
    );
    Ok(opened.into())
}

/// 校验 `base_hash` 后保存文件（未改动不重写磁盘，保留 BOM 与换行风格，并按策略建立快照）。
#[tauri::command]
#[specta::specta]
pub async fn file_save(
    app: tauri::AppHandle,
    services: tauri::State<'_, crate::state::WorkServices>,
    path: String,
    content: String,
    base_hash: String,
    trigger: SaveTrigger,
) -> Result<FileSaveResult, AppError> {
    let (work_path, db, manifest, read_only) = active_work_context(&services)?;
    ensure_writable(read_only)?;
    let target = WorkPath::new(path).map_err(|e| AppError::from(zembla_storage::Error::from(e)))?;
    let content_len = content.len();
    let store = super::work::settings(&app, &services)?;

    let (outcome, snapshot_created) =
        tauri::async_runtime::spawn_blocking(move || -> Result<_, AppError> {
            let root = WorkRoot::new(&work_path)?;
            let outcome = save_file(&root, &db, &manifest, &target, &content, &base_hash)
                .map_err(AppError::from)?;
            let snap_source = match trigger {
                SaveTrigger::Auto => SnapshotSource::Auto,
                SaveTrigger::Manual => SnapshotSource::Manual,
            };
            let snapshot_created =
                if outcome.bytes_written || matches!(trigger, SaveTrigger::Manual) {
                    if matches!(trigger, SaveTrigger::Auto) {
                        let minutes = store
                            .desktop::<super::system::DesktopPreferences>()
                            .unwrap_or_default()
                            .snapshot_minutes;
                        zembla_snapshot::create_auto_snapshot(
                            &db,
                            &outcome.file_id,
                            &outcome.written_bytes,
                            &base_hash,
                            minutes,
                        )
                    } else {
                        create_snapshot(
                            &db,
                            &outcome.file_id,
                            &outcome.written_bytes,
                            snap_source,
                            None,
                            Some(&base_hash),
                        )
                    }
                    .map_err(|e| {
                        AppError::new(ErrorCode::Db, "保存成功，但创建历史快照失败。")
                            .with_detail(e.to_string())
                    })?
                    .is_some()
                } else {
                    false
                };
            Ok((outcome, snapshot_created))
        })
        .await
        .map_err(|e| {
            AppError::new(ErrorCode::Internal, "保存文件时发生错误。").with_detail(e.to_string())
        })??;

    tracing::info!(
        file_id = %outcome.file_id,
        path = %outcome.path.as_str(),
        content_len,
        bytes_written = outcome.bytes_written,
        snapshot_created,
        hash = %&outcome.new_hash[..outcome.new_hash.len().min(8)],
        "保存文件"
    );

    Ok(FileSaveResult {
        path: outcome.path.as_str().to_owned(),
        new_hash: outcome.new_hash,
        bytes_written: outcome.bytes_written,
        snapshot_created,
        saved_at: outcome.saved_at,
    })
}

/// 首次打开尚未建正文文件的章节时，按大纲路径创建初始正文文件并打开。
#[tauri::command]
#[specta::specta]
pub async fn file_create_manuscript(
    services: tauri::State<'_, crate::state::WorkServices>,
    outline_path: String,
) -> Result<FileOpenResult, AppError> {
    let (work_path, db, manifest, read_only) = active_work_context(&services)?;
    ensure_writable(read_only)?;
    let target =
        WorkPath::new(outline_path).map_err(|e| AppError::from(zembla_storage::Error::from(e)))?;

    let opened = tauri::async_runtime::spawn_blocking(move || {
        let root = WorkRoot::new(&work_path)?;
        create_manuscript_for_outline(&root, &db, &manifest, &target)
    })
    .await
    .map_err(|e| {
        AppError::new(ErrorCode::Internal, "创建正文文件时发生错误。").with_detail(e.to_string())
    })?
    .map_err(AppError::from)?;

    Ok(opened.into())
}

/// 用户确认后将非 UTF-8 编码文件转为 UTF-8（转换前先保存原始字节快照）。
#[tauri::command]
#[specta::specta]
pub async fn file_convert_to_utf8(
    services: tauri::State<'_, crate::state::WorkServices>,
    path: String,
) -> Result<FileOpenResult, AppError> {
    let (work_path, db, manifest, read_only) = active_work_context(&services)?;
    ensure_writable(read_only)?;
    let target = WorkPath::new(path).map_err(|e| AppError::from(zembla_storage::Error::from(e)))?;

    let opened = tauri::async_runtime::spawn_blocking(move || {
        let root = WorkRoot::new(&work_path)?;
        convert_file_to_utf8(&root, &db, &manifest, &target)
    })
    .await
    .map_err(|e| {
        AppError::new(ErrorCode::Internal, "转换文件编码时发生错误。").with_detail(e.to_string())
    })?
    .map_err(AppError::from)?;

    Ok(opened.into())
}

/// 前端完成关闭前保存（或用户确认放弃保存）后放行关闭主窗口。
#[tauri::command]
#[specta::specta]
pub async fn app_confirm_close(
    app: tauri::AppHandle,
    services: tauri::State<'_, crate::state::WorkServices>,
) -> Result<(), AppError> {
    services.allow_close.store(true, Ordering::SeqCst);
    if let Some(staged) = services
        .staged_update
        .lock()
        .ok()
        .and_then(|mut g| g.take())
        && let Err(err) = super::system::launch_staged_update(&staged, false)
    {
        tracing::warn!(code = ?err.code, "退出静默更新启动失败");
    }
    if let Some(win) = app.get_webview_window("main") {
        win.close().map_err(|e| {
            services.allow_close.store(false, Ordering::SeqCst);
            AppError::new(ErrorCode::Internal, "关闭窗口失败。").with_detail(e.to_string())
        })?;
    }
    Ok(())
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, Type)]
#[serde(rename_all = "snake_case")]
pub enum ConflictResolutionChoice {
    KeepEditor,
    UseDisk,
    KeepBoth,
}

impl From<ConflictResolutionChoice> for ConflictResolution {
    fn from(value: ConflictResolutionChoice) -> Self {
        match value {
            ConflictResolutionChoice::KeepEditor => Self::KeepEditor,
            ConflictResolutionChoice::UseDisk => Self::UseDisk,
            ConflictResolutionChoice::KeepBoth => Self::KeepBoth,
        }
    }
}

#[derive(Debug, Clone, Serialize, Type)]
pub struct FileConflictResolveResult {
    pub file: FileOpenResult,
    pub saved_copy_path: Option<String>,
    pub saved_at: String,
}

/// 解决外部修改冲突（保留编辑器内容 / 采用磁盘内容 / 两边都保留）。
#[tauri::command]
#[specta::specta]
pub async fn file_resolve_conflict(
    services: tauri::State<'_, crate::state::WorkServices>,
    path: String,
    content: String,
    resolution: ConflictResolutionChoice,
) -> Result<FileConflictResolveResult, AppError> {
    let (work_path, db, manifest, read_only) = active_work_context(&services)?;
    if !matches!(resolution, ConflictResolutionChoice::UseDisk) {
        ensure_writable(read_only)?;
    }
    let target = WorkPath::new(path).map_err(|e| AppError::from(zembla_storage::Error::from(e)))?;

    let outcome = tauri::async_runtime::spawn_blocking(move || {
        let root = WorkRoot::new(&work_path)?;
        resolve_file_conflict(&root, &db, &manifest, &target, &content, resolution.into())
    })
    .await
    .map_err(|e| {
        AppError::new(ErrorCode::Internal, "处理外部修改冲突时发生错误。")
            .with_detail(e.to_string())
    })?
    .map_err(AppError::from)?;

    tracing::info!(
        file_id = %outcome.opened.file_id,
        path = %outcome.opened.path.as_str(),
        ?resolution,
        copy = ?outcome.saved_copy_path.as_ref().map(|p| p.as_str()),
        "已解决外部修改冲突"
    );

    Ok(FileConflictResolveResult {
        file: outcome.opened.into(),
        saved_copy_path: outcome.saved_copy_path.map(|p| p.as_str().to_owned()),
        saved_at: outcome.saved_at,
    })
}
