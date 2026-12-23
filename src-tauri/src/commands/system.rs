//! 系统类命令：连通性检查、日志写入。

use crate::{
    error::{AppError, ErrorCode},
    state::WorkServices,
};
use tauri::{AppHandle, Manager, State};
use tauri_plugin_opener::OpenerExt;

#[tauri::command]
#[specta::specta]
pub async fn settings_get_theme(
    app: AppHandle,
    services: State<'_, WorkServices>,
) -> Result<Option<String>, AppError> {
    let store = super::work::settings(&app, &services)?;
    tauri::async_runtime::spawn_blocking(move || store.theme())
        .await
        .map_err(|err| {
            AppError::new(ErrorCode::Internal, "无法读取配色。").with_detail(err.to_string())
        })?
        .map_err(Into::into)
}

#[tauri::command]
#[specta::specta]
pub async fn settings_set_theme(
    app: AppHandle,
    services: State<'_, WorkServices>,
    theme: String,
) -> Result<(), AppError> {
    if !matches!(
        theme.as_str(),
        "apricot" | "bamboo" | "glacier" | "ember" | "lagoon" | "iris"
    ) {
        return Err(AppError::new(ErrorCode::Parse, "未知的配色方案。"));
    }
    let store = super::work::settings(&app, &services)?;
    tauri::async_runtime::spawn_blocking(move || store.set_theme(&theme))
        .await
        .map_err(|err| {
            AppError::new(ErrorCode::Internal, "无法保存配色。").with_detail(err.to_string())
        })?
        .map_err(Into::into)
}

#[tauri::command]
#[specta::specta]
pub async fn settings_get_agent_permissions(
    app: AppHandle,
    services: State<'_, WorkServices>,
) -> Result<std::collections::BTreeMap<String, String>, AppError> {
    let store = super::work::settings(&app, &services)?;
    super::agent::blocking(move || Ok(store.agent_permissions()?)).await
}

#[tauri::command]
#[specta::specta]
pub async fn settings_set_agent_permission(
    app: AppHandle,
    services: State<'_, WorkServices>,
    work_id: String,
    area: String,
    session_id: Option<String>,
    mode: String,
    set_default: bool,
) -> Result<(), AppError> {
    if !matches!(mode.as_str(), "strict" | "auto" | "full") {
        return Err(AppError::new(ErrorCode::Parse, "未知的权限模式。"));
    }
    let store = super::work::settings(&app, &services)?;
    super::agent::blocking(move || {
        Ok(store.set_agent_permission(
            &work_id,
            &area,
            session_id.as_deref(),
            &mode,
            set_default,
        )?)
    })
    .await
}

/// 连通性检查，用于验证前后端 IPC 通路。
///
/// T0.2 的验收命令：前端调用它并显示返回值，确认 tauri-specta 生成的类型
/// 与 Rust 侧一致。
#[tauri::command]
#[specta::specta]
pub async fn ping(name: String) -> Result<String, AppError> {
    Ok(format!("pong, {name}"))
}

use serde::{Deserialize, Serialize};
use specta::Type;
use std::path::Path;

#[derive(Debug, Clone, Serialize, Deserialize, Type, PartialEq)]
#[serde(default)]
pub struct DesktopPreferences {
    pub reopen: bool,
    pub remember: bool,
    pub parent_dir: String,
    pub font: String,
    pub font_size: u32,
    pub line_height: u32,
    pub paragraph_gap: u32,
    pub width: u32,
    pub indent: bool,
    pub source: bool,
    pub focus: bool,
    pub typewriter: bool,
    pub save_delay: u32,
    pub snapshot_minutes: u32,
    pub backup_dir: String,
    pub backup_minutes: u32,
    pub shell: bool,
    pub agent_request_logs: bool,
}

impl Default for DesktopPreferences {
    fn default() -> Self {
        Self {
            reopen: false,
            remember: false,
            parent_dir: String::new(),
            font: "serif".into(),
            font_size: 17,
            line_height: 190,
            paragraph_gap: 6,
            width: 68,
            indent: true,
            source: false,
            focus: false,
            typewriter: false,
            save_delay: 1500,
            snapshot_minutes: 5,
            backup_dir: String::new(),
            backup_minutes: 0,
            shell: false,
            agent_request_logs: false,
        }
    }
}

impl DesktopPreferences {
    fn validate(&self) -> Result<(), AppError> {
        if !matches!(self.font.as_str(), "serif" | "sans" | "kai" | "wenkai")
            || !(14..=22).contains(&self.font_size)
            || !(130..=260).contains(&self.line_height)
            || self.paragraph_gap > 30
            || !(40..=100).contains(&self.width)
            || !(500..=10000).contains(&self.save_delay)
            || !(1..=60).contains(&self.snapshot_minutes)
            || !matches!(self.backup_minutes, 0 | 15 | 30 | 60 | 180 | 360)
            || (self.backup_minutes > 0 && self.backup_dir.is_empty())
            || [&self.parent_dir, &self.backup_dir]
                .iter()
                .any(|p| !p.is_empty() && !Path::new(p).is_absolute())
        {
            return Err(AppError::new(
                ErrorCode::Parse,
                "请检查写作设置的数值和文件夹。",
            ));
        }
        Ok(())
    }
}

pub(super) fn agent_request_log_base(app: &AppHandle) -> Result<std::path::PathBuf, AppError> {
    app.path()
        .local_data_dir()
        .map_err(|_| AppError::new(ErrorCode::Io, "无法找到本机模型请求日志目录。"))
}

#[tauri::command]
#[specta::specta]
pub async fn settings_open_agent_request_logs(app: AppHandle) -> Result<(), AppError> {
    let base = agent_request_log_base(&app)?;
    let dir = super::agent::blocking(move || Ok(zembla_storage::request_log::open_folder(&base)?))
        .await?;
    app.opener()
        .open_path(dir.to_string_lossy(), None::<&str>)
        .map_err(|_| AppError::new(ErrorCode::Io, "无法打开模型请求日志目录。"))
}

#[tauri::command]
#[specta::specta]
pub async fn settings_get_preferences(
    app: AppHandle,
    services: State<'_, WorkServices>,
) -> Result<DesktopPreferences, AppError> {
    let store = super::work::settings(&app, &services)?;
    super::agent::blocking(move || {
        let prefs = store.desktop::<DesktopPreferences>()?;
        prefs.validate()?;
        Ok(prefs)
    })
    .await
}

#[tauri::command]
#[specta::specta]
pub async fn settings_save_preferences(
    app: AppHandle,
    services: State<'_, WorkServices>,
    input: DesktopPreferences,
) -> Result<(), AppError> {
    input.validate()?;
    let store = super::work::settings(&app, &services)?;
    super::agent::blocking(move || {
        let previous = store.desktop::<DesktopPreferences>()?;
        if !input.backup_dir.is_empty()
            && (previous.backup_dir != input.backup_dir
                || previous.backup_minutes != input.backup_minutes)
        {
            zembla_storage::backup::backup_directory(Path::new(&input.backup_dir))?;
        }
        Ok(store.set_desktop(&input)?)
    })
    .await
}

#[derive(Debug, Serialize, Deserialize, Type)]
pub struct ReadingPosition {
    file: String,
    outline: bool,
    source: bool,
    offset: u32,
}

#[tauri::command]
#[specta::specta]
pub async fn settings_position(
    app: AppHandle,
    services: State<'_, WorkServices>,
    work_id: String,
    root: String,
    input: Option<ReadingPosition>,
) -> Result<Option<ReadingPosition>, AppError> {
    let store = super::work::settings(&app, &services)?;
    super::agent::blocking(move || {
        if !store.desktop::<DesktopPreferences>()?.remember {
            return Ok(None);
        }
        if let Some(position) = input {
            zembla_core::path::WorkPath::new(&position.file)
                .map_err(zembla_storage::Error::from)?;
            store.save_position(
                &work_id,
                &root,
                serde_json::to_value(&position).map_err(zembla_storage::Error::from)?,
            )?;
            return Ok(None);
        }
        Ok(store
            .recent_works()?
            .into_iter()
            .find(|w| w.id == work_id && w.path == root)
            .and_then(|mut w| w.extra.remove("position"))
            .and_then(|v| serde_json::from_value(v).ok()))
    })
    .await
}

#[tauri::command]
#[specta::specta]
pub async fn work_backup(
    app: AppHandle,
    services: State<'_, WorkServices>,
    work_id: String,
    expected_dir: String,
) -> Result<String, AppError> {
    let store = super::work::settings(&app, &services)?;
    let manager = services.manager.clone();
    super::agent::blocking(move || {
        let prefs = store.desktop::<DesktopPreferences>()?;
        if prefs.backup_dir.is_empty() || prefs.backup_dir != expected_dir {
            return Err(AppError::new(
                ErrorCode::InvalidPath,
                "请先确认独立备份目录。",
            ));
        }
        let root = {
            let manager = manager.lock().map_err(|_| super::agent::busy())?;
            super::agent::active(&manager, &work_id)?.1
        };
        Ok(zembla_storage::backup::export_copy(
            &root,
            Path::new(&prefs.backup_dir),
        )?)
    })
    .await
}

#[tauri::command]
#[specta::specta]
pub async fn snapshot_usage(
    services: State<'_, WorkServices>,
    work_id: String,
) -> Result<(u32, String), AppError> {
    let manager = services.manager.clone();
    super::agent::blocking(move || {
        let manager = manager.lock().map_err(|_| super::agent::busy())?;
        let (work, _) = super::agent::active(&manager, &work_id)?;
        Ok(zembla_storage::snapshots::usage(work.db())?)
    })
    .await
}

#[tauri::command]
#[specta::specta]
pub async fn snapshot_restore(
    services: State<'_, WorkServices>,
    work_id: String,
    outline: bool,
    file: String,
    snapshot_id: String,
    base_hash: String,
) -> Result<(), AppError> {
    use zembla_storage::agent::conversations::Area;
    let manager = services.manager.clone();
    super::agent::blocking(move || {
        let manager = manager.lock().map_err(|_| super::agent::busy())?;
        let (work, root) = super::agent::active(&manager, &work_id)?;
        super::file::ensure_writable(work.read_only())?;
        let target = zembla_core::path::WorkPath::new(file).map_err(zembla_storage::Error::from)?;
        let area = if outline {
            Area::Outline
        } else {
            Area::Manuscript
        };
        zembla_snapshot::apply_agent_restore_in_area(
            &root,
            work.db(),
            work.manifest(),
            area,
            &target,
            &snapshot_id,
            &base_hash,
        )?;
        Ok(())
    })
    .await
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, Type, PartialEq, Eq)]
#[serde(default)]
pub struct AgentNamesDto {
    pub preference: Option<String>,
    pub manuscript: Option<String>,
    pub outline: Option<String>,
    pub entry: Option<String>,
    pub board: Option<String>,
    pub guide: Option<String>,
}

impl From<zembla_core::work::AgentNames> for AgentNamesDto {
    fn from(value: zembla_core::work::AgentNames) -> Self {
        Self {
            preference: value.preference,
            manuscript: value.manuscript,
            outline: value.outline,
            entry: value.entry,
            board: value.board,
            guide: value.guide,
        }
    }
}

impl TryFrom<AgentNamesDto> for zembla_core::work::AgentNames {
    type Error = AppError;

    fn try_from(value: AgentNamesDto) -> Result<Self, Self::Error> {
        Self {
            preference: value.preference,
            manuscript: value.manuscript,
            outline: value.outline,
            entry: value.entry,
            board: value.board,
            guide: value.guide,
        }
        .normalize_and_validate()
        .map_err(|err| AppError::from(zembla_storage::Error::from(err)))
    }
}

#[tauri::command]
#[specta::specta]
pub async fn settings_get_agent_names(
    app: AppHandle,
    services: State<'_, WorkServices>,
) -> Result<AgentNamesDto, AppError> {
    let store = super::work::settings(&app, &services)?;
    super::agent::blocking(move || Ok(store.agent_names()?.into())).await
}

#[tauri::command]
#[specta::specta]
pub async fn settings_save_agent_names(
    app: AppHandle,
    services: State<'_, WorkServices>,
    input: AgentNamesDto,
) -> Result<AgentNamesDto, AppError> {
    let validated = zembla_core::work::AgentNames::try_from(input)?;
    let store = super::work::settings(&app, &services)?;
    super::agent::blocking(move || {
        store.set_agent_names(&validated)?;
        Ok(validated.into())
    })
    .await
}

#[tauri::command]
#[specta::specta]
pub async fn work_get_agent_names(
    services: State<'_, WorkServices>,
    work_id: String,
) -> Result<AgentNamesDto, AppError> {
    let manager = services.manager.clone();
    super::agent::blocking(move || {
        let manager = manager.lock().map_err(|_| super::agent::busy())?;
        let (work, _) = super::agent::active(&manager, &work_id)?;
        Ok(work
            .manifest()
            .agent
            .names
            .clone()
            .unwrap_or_default()
            .into())
    })
    .await
}

#[tauri::command]
#[specta::specta]
pub async fn work_save_agent_names(
    services: State<'_, WorkServices>,
    work_id: String,
    input: AgentNamesDto,
) -> Result<AgentNamesDto, AppError> {
    let validated = zembla_core::work::AgentNames::try_from(input)?;
    let manager = services.manager.clone();
    super::agent::blocking(move || {
        let mut manager = manager.lock().map_err(|_| super::agent::busy())?;
        let active_path = {
            let (work, _) = super::agent::active(&manager, &work_id)?;
            super::file::ensure_writable(work.read_only())?;
            manager
                .active_path()
                .ok_or_else(|| AppError::new(ErrorCode::NotFound, "当前作品已关闭。"))?
                .clone()
        };
        let session = manager
            .active_mut()
            .filter(|s| s.manifest().id == work_id)
            .ok_or_else(|| AppError::new(ErrorCode::NotFound, "当前作品已关闭。"))?;
        let mut manifest = session.manifest().clone();
        manifest.agent.names = if validated.is_empty() {
            None
        } else {
            Some(validated.clone())
        };
        zembla_storage::work::write_manifest(&active_path, &manifest)?;
        session.set_manifest(manifest);
        Ok(validated.into())
    })
    .await
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, Type, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum AgentMemoryModeDto {
    Passive,
    Proactive,
    Free,
}

impl From<zembla_core::agent_profile::AgentMemoryMode> for AgentMemoryModeDto {
    fn from(value: zembla_core::agent_profile::AgentMemoryMode) -> Self {
        use zembla_core::agent_profile::AgentMemoryMode as CoreMode;
        match value {
            CoreMode::Passive => Self::Passive,
            CoreMode::Proactive => Self::Proactive,
            CoreMode::Free => Self::Free,
        }
    }
}

impl From<AgentMemoryModeDto> for zembla_core::agent_profile::AgentMemoryMode {
    fn from(value: AgentMemoryModeDto) -> Self {
        match value {
            AgentMemoryModeDto::Passive => Self::Passive,
            AgentMemoryModeDto::Proactive => Self::Proactive,
            AgentMemoryModeDto::Free => Self::Free,
        }
    }
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, Type, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum AgentProfileTargetDto {
    User,
    Preference,
    Manuscript,
    Outline,
    Entry,
    Board,
    Guide,
}

impl From<AgentProfileTargetDto> for zembla_core::agent_profile::AgentProfileTarget {
    fn from(value: AgentProfileTargetDto) -> Self {
        match value {
            AgentProfileTargetDto::User => Self::User,
            AgentProfileTargetDto::Preference => Self::Preference,
            AgentProfileTargetDto::Manuscript => Self::Manuscript,
            AgentProfileTargetDto::Outline => Self::Outline,
            AgentProfileTargetDto::Entry => Self::Entry,
            AgentProfileTargetDto::Board => Self::Board,
            AgentProfileTargetDto::Guide => Self::Guide,
        }
    }
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, Type, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum MemoryWriteOpDto {
    Append,
    Replace,
}

impl From<MemoryWriteOpDto> for zembla_core::agent_profile::MemoryWriteOp {
    fn from(value: MemoryWriteOpDto) -> Self {
        match value {
            MemoryWriteOpDto::Append => Self::Append,
            MemoryWriteOpDto::Replace => Self::Replace,
        }
    }
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, Type, PartialEq, Eq)]
#[serde(default)]
pub struct AgentSoulsDto {
    pub preference: String,
    pub manuscript: String,
    pub outline: String,
    pub entry: String,
    pub board: String,
    pub guide: String,
}

impl From<zembla_core::agent_profile::AgentSouls> for AgentSoulsDto {
    fn from(value: zembla_core::agent_profile::AgentSouls) -> Self {
        Self {
            preference: value.preference,
            manuscript: value.manuscript,
            outline: value.outline,
            entry: value.entry,
            board: value.board,
            guide: value.guide,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, Type, PartialEq, Eq)]
pub struct AgentProfilesDto {
    pub memory_mode: AgentMemoryModeDto,
    pub user_profile: String,
    pub souls: AgentSoulsDto,
}

impl From<zembla_core::agent_profile::AgentProfilesBundle> for AgentProfilesDto {
    fn from(value: zembla_core::agent_profile::AgentProfilesBundle) -> Self {
        Self {
            memory_mode: value.memory_mode.into(),
            user_profile: value.user_profile,
            souls: value.souls.into(),
        }
    }
}

#[tauri::command]
#[specta::specta]
pub async fn settings_get_agent_profiles(
    app: AppHandle,
    services: State<'_, WorkServices>,
) -> Result<AgentProfilesDto, AppError> {
    let store = super::work::settings(&app, &services)?;
    super::agent::blocking(move || Ok(store.agent_profiles()?.into())).await
}

#[tauri::command]
#[specta::specta]
pub async fn settings_save_agent_memory_mode(
    app: AppHandle,
    services: State<'_, WorkServices>,
    mode: AgentMemoryModeDto,
) -> Result<AgentProfilesDto, AppError> {
    let store = super::work::settings(&app, &services)?;
    super::agent::blocking(move || Ok(store.set_agent_memory_mode(mode.into())?.into())).await
}

#[tauri::command]
#[specta::specta]
pub async fn settings_save_agent_profile(
    app: AppHandle,
    services: State<'_, WorkServices>,
    target: AgentProfileTargetDto,
    content: String,
) -> Result<AgentProfilesDto, AppError> {
    let store = super::work::settings(&app, &services)?;
    super::agent::blocking(move || Ok(store.save_agent_profile(target.into(), &content)?.into()))
        .await
}

#[tauri::command]
#[specta::specta]
pub async fn settings_update_agent_memory(
    app: AppHandle,
    services: State<'_, WorkServices>,
    target: AgentProfileTargetDto,
    operation: MemoryWriteOpDto,
    content: String,
) -> Result<AgentProfilesDto, AppError> {
    let store = super::work::settings(&app, &services)?;
    super::agent::blocking(move || {
        Ok(store
            .update_agent_memory(target.into(), operation.into(), &content)?
            .into())
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn ping_returns_pong_with_name() {
        let got = ping("微火".to_string()).await.unwrap();
        assert_eq!(got, "pong, 微火");
    }

    #[test]
    fn upgrade_uses_safe_defaults_and_rejects_invalid_intervals() {
        let mut prefs: DesktopPreferences = serde_json::from_str(r#"{"font_size":19}"#).unwrap();
        assert_eq!(prefs.font_size, 19);
        assert!(!prefs.shell);
        assert_eq!(prefs.snapshot_minutes, 5);
        assert!(prefs.validate().is_ok());
        prefs.backup_minutes = 15;
        assert!(prefs.validate().is_err());
        prefs.backup_minutes = 0;
        prefs.save_delay = 0;
        assert!(prefs.validate().is_err());
    }
}
