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

use serde::Serialize;
use std::sync::Arc;
use tauri::{Emitter, Manager};
use zembla_storage::watcher::{FsChangeKind, FsWatchEvent, WorkWatcher};
use zembla_storage::{recent::SettingsStore, work_access::AccessError, work_manager::OpenedWork};

#[derive(Debug, Serialize, Type)]
pub struct WorkInfo {
    pub id: String,
    pub title: String,
    pub path: String,
    pub read_only: bool,
    pub recent_saved: bool,
}
impl From<OpenedWork> for WorkInfo {
    fn from(work: OpenedWork) -> Self {
        Self {
            id: work.id,
            title: work.title,
            path: work.path,
            read_only: work.read_only,
            recent_saved: work.recent_saved,
        }
    }
}
#[derive(Debug, Serialize, Type)]
pub struct RecentWorkInfo {
    pub id: String,
    pub title: String,
    pub path: String,
}

#[tauri::command]
#[specta::specta]
pub async fn work_trash_recent(
    app: tauri::AppHandle,
    services: tauri::State<'_, crate::state::WorkServices>,
    id: String,
    path: String,
) -> Result<bool, AppError> {
    checked_path(&path)?;
    let settings = settings(&app, &services)?;
    let manager = Arc::clone(&services.manager);
    tauri::async_runtime::spawn_blocking(move || {
        let manager = manager
            .lock()
            .map_err(|_| AppError::new(ErrorCode::Internal, "作品状态暂时不可用。"))?;
        zembla_storage::work_access::trash_recent(&manager, &settings, &id, &path)
            .map_err(access_error)
    })
    .await
    .map_err(|err| {
        AppError::new(ErrorCode::Internal, "回收作品时发生错误。").with_detail(err.to_string())
    })?
}

pub(crate) fn settings(
    app: &tauri::AppHandle,
    services: &crate::state::WorkServices,
) -> Result<Arc<SettingsStore>, AppError> {
    if let Some(store) = services.settings.get() {
        return Ok(Arc::clone(store));
    }
    let dir = app
        .path()
        .config_dir()
        .map(|p| p.join("Zembla"))
        .map_err(|e| {
            AppError::new(ErrorCode::Io, "无法找到设置目录。").with_detail(e.to_string())
        })?;
    std::fs::create_dir_all(&dir).map_err(|e| {
        AppError::new(ErrorCode::Io, "无法创建设置目录。").with_detail(e.to_string())
    })?;
    let store = Arc::new(SettingsStore::new(dir.join("settings.json")));
    let _ = services.settings.set(store);
    Ok(Arc::clone(
        services.settings.get().expect("设置存储已初始化"),
    ))
}
fn access_error(error: AccessError) -> AppError {
    let code = match error {
        AccessError::Locked => ErrorCode::WorkLocked,
        AccessError::AlreadyExists => ErrorCode::AlreadyExists,
        AccessError::ImportRequired => ErrorCode::NotFound,
        AccessError::InvalidManifest | AccessError::OlderVersion => ErrorCode::Parse,
        AccessError::RecycleDenied(ref source) | AccessError::RecycleFailed(ref source) => {
            return AppError::new(ErrorCode::Io, error.to_string()).with_detail(source.to_string());
        }
        AccessError::RecycleInUse(ref source) => {
            return AppError::new(ErrorCode::FileLocked, error.to_string())
                .with_detail(source.to_string());
        }
        AccessError::Storage(e) => return e.into(),
        AccessError::Io(_) | AccessError::RecycleUnavailable | AccessError::RecycleUnconfirmed => {
            ErrorCode::Io
        }
    };
    AppError::new(code, error.to_string()).with_detail(error.to_string())
}
fn checked_path(path: &str) -> Result<(), AppError> {
    if !Path::new(path).is_absolute() {
        return Err(AppError::new(
            ErrorCode::InvalidPath,
            "请选择一个有效的作品文件夹。",
        ));
    }
    Ok(())
}

#[derive(Debug, Clone, Serialize)]
struct FsChangedPayload {
    path: String,
    kind: FsChangeKind,
}

#[derive(Debug, Clone, Serialize)]
struct FsRenamedPayload {
    from: String,
    to: String,
}

fn stop_work_watcher(services: &crate::state::WorkServices) {
    if let Ok(mut guard) = services.watcher.lock() {
        *guard = None;
    }
}

fn restart_work_watcher(app: &tauri::AppHandle, services: &crate::state::WorkServices) {
    stop_work_watcher(services);
    let active_ctx = services.manager.lock().ok().and_then(|mgr| {
        let session = mgr.active()?;
        let root = mgr.active_path()?.clone();
        Some((root, Arc::clone(session.db()), session.manifest().clone()))
    });
    let Some((root_path, db, manifest)) = active_ctx else {
        return;
    };

    let app_handle = app.clone();
    let manifest_arc = Arc::new(std::sync::Mutex::new(manifest));
    match WorkWatcher::start(root_path, db, manifest_arc, move |events| {
        for ev in events {
            match ev {
                FsWatchEvent::Changed { path, kind } => {
                    let _ =
                        app_handle.emit(crate::events::FS_CHANGED, FsChangedPayload { path, kind });
                }
                FsWatchEvent::Renamed { from, to } => {
                    let _ =
                        app_handle.emit(crate::events::FS_RENAMED, FsRenamedPayload { from, to });
                }
            }
        }
    }) {
        Ok(watcher) => {
            if let Ok(mut guard) = services.watcher.lock() {
                *guard = Some(watcher);
            }
        }
        Err(err) => {
            tracing::warn!(error = %err, "启动作品文件监听失败");
        }
    }
}

/// 打开已有作品。缺少清单时返回 NotFound，由界面询问是否导入。
#[tauri::command]
#[specta::specta]
pub async fn work_open(
    app: tauri::AppHandle,
    services: tauri::State<'_, crate::state::WorkServices>,
    path: String,
) -> Result<WorkInfo, AppError> {
    checked_path(&path)?;
    let store = settings(&app, &services)?;
    let manager = Arc::clone(&services.manager);
    let info = tauri::async_runtime::spawn_blocking(move || {
        let mut manager = manager
            .lock()
            .map_err(|_| AppError::new(ErrorCode::Internal, "作品状态暂时不可用。"))?;
        zembla_storage::work_access::open_work(&mut manager, Path::new(&path), &store)
            .map(WorkInfo::from)
            .map_err(access_error)
    })
    .await
    .map_err(|e| {
        AppError::new(ErrorCode::Internal, "打开作品时发生错误。").with_detail(e.to_string())
    })??;

    restart_work_watcher(&app, &services);
    Ok(info)
}

/// 用户确认后把现有文件夹导入为作品，不改动原文件。
#[tauri::command]
#[specta::specta]
pub async fn work_import(
    app: tauri::AppHandle,
    services: tauri::State<'_, crate::state::WorkServices>,
    path: String,
    title: String,
    levels: Vec<WorkLevelInput>,
) -> Result<WorkInfo, AppError> {
    checked_path(&path)?;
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
    let store = settings(&app, &services)?;
    let manager = Arc::clone(&services.manager);
    let info = tauri::async_runtime::spawn_blocking(move || {
        let mut manager = manager
            .lock()
            .map_err(|_| AppError::new(ErrorCode::Internal, "作品状态暂时不可用。"))?;
        zembla_storage::work_access::import_work(
            &mut manager,
            Path::new(&path),
            &title,
            levels,
            &store,
        )
        .map(WorkInfo::from)
        .map_err(access_error)
    })
    .await
    .map_err(|e| {
        AppError::new(ErrorCode::Internal, "导入作品时发生错误。").with_detail(e.to_string())
    })??;

    restart_work_watcher(&app, &services);
    Ok(info)
}

/// 关闭作品，释放持有的文件锁。
#[tauri::command]
#[specta::specta]
pub async fn work_close(
    services: tauri::State<'_, crate::state::WorkServices>,
) -> Result<(), AppError> {
    let watcher = services
        .watcher
        .lock()
        .map_err(|_| AppError::new(ErrorCode::Internal, "作品状态暂时不可用。"))?
        .take();
    let manager = Arc::clone(&services.manager);
    tauri::async_runtime::spawn_blocking(move || {
        let mut manager = manager
            .lock()
            .map_err(|_| AppError::new(ErrorCode::Internal, "作品状态暂时不可用。"))?;
        if let Some(watcher) = watcher {
            watcher.stop();
        }
        manager.close();
        Ok(())
    })
    .await
    .map_err(|error| {
        AppError::new(ErrorCode::Internal, "关闭作品时发生错误。").with_detail(error.to_string())
    })?
}

/// 读取最近作品列表。
#[tauri::command]
#[specta::specta]
pub async fn work_recent(
    app: tauri::AppHandle,
    services: tauri::State<'_, crate::state::WorkServices>,
) -> Result<Vec<RecentWorkInfo>, AppError> {
    let store = settings(&app, &services)?;
    tauri::async_runtime::spawn_blocking(move || {
        store
            .recent_works()
            .map(|works| {
                works
                    .into_iter()
                    .map(|w| RecentWorkInfo {
                        id: w.id,
                        title: w.title,
                        path: w.path,
                    })
                    .collect()
            })
            .map_err(AppError::from)
    })
    .await
    .map_err(|e| {
        AppError::new(ErrorCode::Internal, "读取最近作品时发生错误。").with_detail(e.to_string())
    })?
}
