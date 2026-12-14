use super::work::settings;
use crate::{
    error::{AppError, ErrorCode},
    state::WorkServices,
};
use agent::conversations;
use serde::{Deserialize, Serialize};
use specta::Type;
use std::sync::{
    Arc, Weak,
    atomic::{AtomicBool, AtomicU64, Ordering},
};
use tauri::{AppHandle, State, ipc::Channel};
use zembla_core::path::WorkPath;
use zembla_llm_proxy::{Config, Provider, RequestOptions};
use zembla_storage::{agent, db::WorkDb, work_fs::WorkRoot};

#[derive(Debug, Clone, Copy, Deserialize, Serialize, Type)]
#[serde(rename_all = "snake_case")]
pub enum AgentProvider {
    DeepSeek,
    OpenAi,
    Compatible,
}

#[derive(Debug, Clone, Deserialize, Serialize, Type)]
pub struct AgentSettings {
    #[serde(default = "legacy_id")]
    pub id: String,
    #[serde(default)]
    pub name: String,
    pub provider: AgentProvider,
    pub base_url: String,
    pub model: String,
    #[serde(default)]
    pub extra_models: Vec<String>,
    #[serde(default)]
    pub advanced: AgentAdvanced,
}

#[derive(Debug, Clone, Deserialize, Serialize, Type)]
pub struct AgentAdvanced {
    pub temperature: Option<f64>,
    pub max_output_tokens: Option<u32>,
    pub timeout_seconds: u32,
}

impl Default for AgentAdvanced {
    fn default() -> Self {
        Self {
            temperature: None,
            max_output_tokens: None,
            timeout_seconds: 90,
        }
    }
}

impl Default for AgentSettings {
    fn default() -> Self {
        Self {
            id: legacy_id(),
            name: "DeepSeek".into(),
            provider: AgentProvider::DeepSeek,
            base_url: String::new(),
            model: "deepseek-flash".into(),
            extra_models: Vec::new(),
            advanced: AgentAdvanced::default(),
        }
    }
}

impl AgentSettings {
    fn config(&self, model: &str) -> Result<Config, AppError> {
        let options = RequestOptions::new(
            self.advanced.temperature,
            self.advanced.max_output_tokens,
            self.advanced.timeout_seconds,
        )?;
        Ok(Config::new(self.provider.into(), &self.base_url, model)?
            .with_options(options)
            .with_profile(credential_profile(&self.id)?))
    }
}

impl From<AgentProvider> for Provider {
    fn from(provider: AgentProvider) -> Self {
        match provider {
            AgentProvider::DeepSeek => Provider::DeepSeek,
            AgentProvider::OpenAi => Provider::OpenAi,
            AgentProvider::Compatible => Provider::Compatible,
        }
    }
}

#[derive(Debug, Serialize, Type)]
pub struct AgentSettingsStatus {
    pub settings: AgentSettings,
    pub endpoint: String,
    pub has_key: bool,
    pub key_required: bool,
}

fn status(settings: AgentSettings) -> Result<AgentSettingsStatus, AppError> {
    let config = settings.config(&settings.model)?;
    let has_key = zembla_llm_proxy::has_key(&config.endpoint, credential_profile(&settings.id)?)?;
    Ok(AgentSettingsStatus {
        settings,
        endpoint: config.endpoint.to_string(),
        has_key,
        key_required: config.key_required(),
    })
}

const LEGACY_ID: &str = "legacy";

fn legacy_id() -> String {
    LEGACY_ID.into()
}

fn credential_profile(id: &str) -> Result<Option<&str>, AppError> {
    if id.is_empty()
        || id.len() > 64
        || !id
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || byte == b'-' || byte == b'_')
    {
        return Err(AppError::new(ErrorCode::Parse, "服务商标识无效。"));
    }
    Ok((id != LEGACY_ID).then_some(id))
}

fn parse_providers(value: Option<serde_json::Value>) -> Result<Vec<AgentSettings>, AppError> {
    let Some(value) = value else {
        return Ok(vec![AgentSettings::default()]);
    };
    let invalid = |_| AppError::new(ErrorCode::Parse, "模型设置格式无效，请重新保存配置。");
    let mut providers: Vec<AgentSettings> = if value.is_array() {
        serde_json::from_value(value).map_err(invalid)?
    } else {
        vec![serde_json::from_value(value).map_err(invalid)?]
    };
    for provider in &mut providers {
        if provider.name.is_empty() {
            provider.name = match provider.provider {
                AgentProvider::DeepSeek => "DeepSeek".into(),
                AgentProvider::OpenAi => "OpenAI".into(),
                AgentProvider::Compatible => provider.base_url.clone(),
            };
        }
    }
    Ok(providers)
}

fn configured(
    store: &zembla_storage::recent::SettingsStore,
    id: Option<&str>,
) -> Result<AgentSettings, AppError> {
    parse_providers(store.harness_config()?)?
        .into_iter()
        .find(|provider| provider.id == id.unwrap_or(LEGACY_ID))
        .ok_or_else(|| AppError::new(ErrorCode::NotFound, "此会话绑定的服务商已不可用。"))
}

async fn blocking<T: Send + 'static>(
    task: impl FnOnce() -> Result<T, AppError> + Send + 'static,
) -> Result<T, AppError> {
    tauri::async_runtime::spawn_blocking(task)
        .await
        .map_err(|_| AppError::new(ErrorCode::Internal, "写作助手操作未完成。"))?
}

#[tauri::command]
#[specta::specta]
pub async fn agent_get_settings(
    app: AppHandle,
    services: State<'_, WorkServices>,
) -> Result<Vec<AgentSettingsStatus>, AppError> {
    let store = settings(&app, &services)?;
    blocking(move || {
        parse_providers(store.harness_config()?)?
            .into_iter()
            .map(status)
            .collect()
    })
    .await
}

#[tauri::command]
#[specta::specta]
pub async fn agent_save_settings(
    app: AppHandle,
    services: State<'_, WorkServices>,
    mut input: AgentSettings,
) -> Result<AgentSettingsStatus, AppError> {
    let store = settings(&app, &services)?;
    blocking(move || {
        input.name = input.name.trim().to_owned();
        if input.name.is_empty()
            || input.name.chars().count() > 64
            || input.name.chars().any(char::is_control)
        {
            return Err(AppError::new(
                ErrorCode::Parse,
                "请输入 1–64 个字符的服务商名称。",
            ));
        }
        input.model = input.model.trim().to_owned();
        input.base_url = match input.provider {
            AgentProvider::Compatible => input.base_url.trim().to_owned(),
            _ => String::new(),
        };
        if input.extra_models.len() > 200 {
            return Err(AppError::new(
                ErrorCode::Parse,
                "最多可配置 200 个额外模型。",
            ));
        }
        for model in &mut input.extra_models {
            *model = model.trim().to_owned();
        }
        for model in &input.extra_models {
            input.config(model)?;
        }
        let status = status(input)?;
        store.update_harness_config(|previous| {
            let mut providers = parse_providers(previous)?;
            if let Some(existing) = providers
                .iter_mut()
                .find(|profile| profile.id == status.settings.id)
            {
                *existing = status.settings.clone();
            } else {
                providers.push(status.settings.clone());
            }
            serde_json::to_value(providers)
                .map_err(|_| AppError::new(ErrorCode::Internal, "无法保存模型设置。"))
        })?;
        Ok(status)
    })
    .await
}

#[derive(Debug, Serialize, Type)]
pub struct AgentCredentialStatus {
    pub endpoint: String,
    pub has_key: bool,
}

#[tauri::command]
#[specta::specta]
pub async fn agent_save_key(
    profile_id: String,
    provider: AgentProvider,
    base_url: String,
    key: String,
) -> Result<AgentCredentialStatus, AppError> {
    blocking(move || {
        let endpoint = zembla_llm_proxy::save_key(
            provider.into(),
            &base_url,
            key,
            credential_profile(&profile_id)?,
        )?;
        Ok(AgentCredentialStatus {
            has_key: true,
            endpoint: endpoint.to_string(),
        })
    })
    .await
}

#[tauri::command]
#[specta::specta]
pub async fn agent_discover_models(
    profile_id: String,
    provider: AgentProvider,
    base_url: String,
) -> Result<Vec<String>, AppError> {
    Ok(
        zembla_llm_proxy::list_models(provider.into(), &base_url, credential_profile(&profile_id)?)
            .await?,
    )
}

#[tauri::command]
#[specta::specta]
pub async fn agent_test_connection(
    app: AppHandle,
    services: State<'_, WorkServices>,
    profile_id: String,
    expected_endpoint: String,
) -> Result<String, AppError> {
    let store = settings(&app, &services)?;
    let config = blocking(move || {
        let settings = configured(&store, Some(&profile_id))?;
        settings.config(&settings.model)
    })
    .await?;
    check_endpoint(&config, &expected_endpoint)?;
    let response = zembla_llm_proxy::complete(
        &config,
        r#"{"messages":[{"role":"user","content":"Reply with OK."}],"tools":[]}"#,
        "default",
        None,
    )
    .await?;
    let message: serde_json::Value = serde_json::from_str(&response)
        .map_err(|_| AppError::new(ErrorCode::Parse, "模型返回的测试结果无效。"))?;
    let output = message["content"].as_str().unwrap_or_default().trim();
    if output.is_empty() {
        return Err(AppError::new(
            ErrorCode::Parse,
            "连接已建立，但模型没有返回测试文本。",
        ));
    }
    Ok(output.to_owned())
}

fn check_endpoint(config: &Config, expected_endpoint: &str) -> Result<(), AppError> {
    if config.endpoint.as_str() != expected_endpoint {
        return Err(AppError::new(
            ErrorCode::Conflict,
            "模型端点已变化，请刷新配置后重试。",
        ));
    }
    Ok(())
}

#[tauri::command]
#[specta::specta]
pub async fn agent_complete(
    app: AppHandle,
    services: State<'_, WorkServices>,
    input: String,
    route: AgentRoute,
    output: Channel<String>,
) -> Result<String, AppError> {
    let store = settings(&app, &services)?;
    let effort = parse_effort(route.effort)?;
    let config = blocking(move || {
        let config = configured(&store, route.provider_id.as_deref())?.config(&route.model)?;
        check_endpoint(&config, &route.endpoint)?;
        Ok(config)
    })
    .await?;
    let mut emit = |text: &str| {
        let _ = output.send(text.to_owned());
    };
    Ok(zembla_llm_proxy::complete(&config, &input, effort.as_str(), Some(&mut emit)).await?)
}

#[derive(Debug, Deserialize, Type)]
pub struct AgentRoute {
    pub provider_id: Option<String>,
    pub endpoint: String,
    pub model: String,
    pub effort: String,
}

pub(crate) struct PendingChange {
    path: WorkPath,
    area: conversations::Area,
    change: PendingAction,
    db: Weak<WorkDb>,
}

enum PendingAction {
    Create { content: String },
    Edit { base_hash: String, content: String },
    Trash { base_hash: String },
}

#[derive(Debug, Serialize, Type)]
pub struct AgentDocument {
    pub text: String,
    pub hash: String,
    pub read_only: bool,
    pub total_lines: u32,
    pub start_line: u32,
    pub end_line: u32,
    pub truncated: bool,
    pub entry_refs: Vec<AgentEntryReference>,
}

#[derive(Debug, Serialize, Type)]
pub struct AgentEntryReference {
    pub field: String,
    pub target: String,
    pub candidates: Vec<String>,
}

#[derive(Debug, Clone, Deserialize, Type)]
pub struct AgentPatchEdit {
    pub old_text: String,
    pub new_text: String,
}

#[derive(Debug, Deserialize, Type)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum AgentChangeRequest {
    Create {
        name: String,
        directory: Option<String>,
        content: String,
    },
    Edit {
        path: String,
        base_hash: String,
        content: String,
    },
    Patch {
        path: String,
        base_hash: String,
        edits: Vec<AgentPatchEdit>,
    },
    Trash {
        path: String,
        base_hash: String,
    },
}

#[derive(Debug, Deserialize, Type)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum AgentApproval {
    Write,
    Trash { confirmed_path: String },
}

#[derive(Debug, Serialize, Type)]
#[serde(rename_all = "snake_case")]
enum AgentChangeKind {
    Create,
    Edit,
    Trash,
}

#[derive(Debug, Serialize, Type)]
pub struct AgentChangePreview {
    pub id: String,
    pub path: String,
    kind: AgentChangeKind,
    pub before: Option<String>,
    pub after: Option<String>,
    pub diff: Option<String>,
}

#[derive(Debug, Serialize, Type)]
pub struct AgentDirectoryEntry {
    pub path: String,
    pub is_dir: bool,
    pub kind: String,
    pub size_bytes: Option<u32>,
    pub title: Option<String>,
    pub status: Option<String>,
    pub word_count: Option<u32>,
}

#[derive(Debug, Serialize, Type)]
pub struct AgentDirectoryListing {
    pub entries: Vec<AgentDirectoryEntry>,
    pub truncated: bool,
}

#[derive(Debug, Serialize, Type)]
pub struct AgentSearchMatch {
    pub path: String,
    pub line: u32,
    pub column: u32,
    pub snippet: String,
}

#[derive(Debug, Serialize, Type)]
pub struct AgentSearchResult {
    pub matches: Vec<AgentSearchMatch>,
    pub total_matches: u32,
    pub truncated: bool,
}

#[derive(Debug, Clone, Copy, Serialize, Type)]
#[serde(rename_all = "snake_case")]
pub enum AgentShellKind {
    GitBash,
    Pwsh,
    Powershell5,
}

impl From<agent::shell::ShellKind> for AgentShellKind {
    fn from(value: agent::shell::ShellKind) -> Self {
        match value {
            agent::shell::ShellKind::GitBash => Self::GitBash,
            agent::shell::ShellKind::Pwsh => Self::Pwsh,
            agent::shell::ShellKind::Powershell5 => Self::Powershell5,
        }
    }
}

#[derive(Debug, Serialize, Type)]
pub struct AgentShellInfo {
    pub kind: AgentShellKind,
    pub executable: String,
    pub version: Option<String>,
    pub display_name: String,
}

#[derive(Debug, Serialize, Type)]
pub struct AgentCommandOutcome {
    pub shell_kind: AgentShellKind,
    pub shell_name: String,
    pub cwd: String,
    pub exit_code: Option<i32>,
    pub timed_out: bool,
    pub cancelled: bool,
    pub stdout: String,
    pub stderr: String,
    pub truncated: bool,
}

type WorkManager = zembla_storage::work_manager::WorkManager;
type WorkSession = zembla_storage::work_session::WorkSession;

fn active<'a>(
    manager: &'a WorkManager,
    work_id: &str,
) -> Result<(&'a WorkSession, WorkRoot), AppError> {
    let not_found = || AppError::new(ErrorCode::NotFound, "当前作品已切换，请重新开始这次操作。");
    let session = manager
        .active()
        .filter(|session| session.manifest().id == work_id)
        .ok_or_else(not_found)?;
    Ok((
        session,
        WorkRoot::new(manager.active_path().ok_or_else(not_found)?)?,
    ))
}

fn path(value: String) -> Result<WorkPath, AppError> {
    WorkPath::new(value).map_err(|err| AppError::from(zembla_storage::Error::from(err)))
}

fn busy() -> AppError {
    AppError::new(ErrorCode::Internal, "作品状态暂时不可用，请稍后重试。")
}

fn session_json(value: impl Serialize) -> Result<String, AppError> {
    serde_json::to_string(&value).map_err(|_| AppError::new(ErrorCode::Internal, "无法编码会话。"))
}

fn parse_effort(effort: String) -> Result<conversations::Effort, AppError> {
    serde_json::from_value(serde_json::Value::String(effort))
        .map_err(|_| AppError::new(ErrorCode::Parse, "推理强度无效。"))
}

fn conversation_area(area: String) -> Result<conversations::Area, AppError> {
    serde_json::from_value(serde_json::Value::String(area))
        .map_err(|_| AppError::new(ErrorCode::Parse, "助手所在区域无效。"))
}

#[tauri::command]
#[specta::specta]
pub async fn agent_list_sessions(
    services: State<'_, WorkServices>,
    work_id: String,
    area: String,
) -> Result<String, AppError> {
    let manager = services.manager.clone();
    let area = conversation_area(area)?;
    blocking(move || {
        let manager = manager.lock().map_err(|_| busy())?;
        let (work, _) = active(&manager, &work_id)?;
        session_json(conversations::list(work.db(), area)?)
    })
    .await
}

#[tauri::command]
#[specta::specta]
pub async fn agent_load_session(
    services: State<'_, WorkServices>,
    work_id: String,
    area: String,
    id: String,
) -> Result<String, AppError> {
    let manager = services.manager.clone();
    let area = conversation_area(area)?;
    blocking(move || {
        let manager = manager.lock().map_err(|_| busy())?;
        let (work, _) = active(&manager, &work_id)?;
        session_json(conversations::load(work.db(), area, &id)?)
    })
    .await
}

#[tauri::command]
#[specta::specta]
pub async fn agent_create_session(
    app: AppHandle,
    services: State<'_, WorkServices>,
    work_id: String,
    area: String,
    route: AgentRoute,
) -> Result<String, AppError> {
    let store = settings(&app, &services)?;
    let manager = services.manager.clone();
    let area = conversation_area(area)?;
    let effort = parse_effort(route.effort)?;
    blocking(move || {
        let provider = configured(&store, route.provider_id.as_deref())?;
        let config = provider.config(&route.model)?;
        check_endpoint(&config, &route.endpoint)?;
        let manager = manager.lock().map_err(|_| busy())?;
        let (work, _) = active(&manager, &work_id)?;
        super::file::ensure_writable(work.read_only())?;
        session_json(conversations::create(
            work.db(),
            area,
            conversations::Preferences {
                endpoint: route.endpoint,
                provider_id: Some(provider.id),
                model: route.model,
                effort,
            },
        )?)
    })
    .await
}

#[tauri::command]
#[specta::specta]
pub async fn agent_update_session(
    services: State<'_, WorkServices>,
    work_id: String,
    area: String,
    id: String,
    input: String,
) -> Result<String, AppError> {
    let manager = services.manager.clone();
    let area = conversation_area(area)?;
    blocking(move || {
        let update = serde_json::from_str(&input)
            .map_err(|_| AppError::new(ErrorCode::Parse, "会话更新格式无效。"))?;
        let manager = manager.lock().map_err(|_| busy())?;
        let (work, _) = active(&manager, &work_id)?;
        super::file::ensure_writable(work.read_only())?;
        session_json(conversations::update(work.db(), area, &id, update)?)
    })
    .await
}

#[tauri::command]
#[specta::specta]
pub async fn agent_list_files(
    services: State<'_, WorkServices>,
    work_id: String,
    area: String,
    directory: Option<String>,
) -> Result<Vec<String>, AppError> {
    let manager = services.manager.clone();
    conversation_area(area)?;
    let directory = directory.map(path).transpose()?;
    blocking(move || {
        let manager = manager.lock().map_err(|_| busy())?;
        let (work, _) = active(&manager, &work_id)?;
        Ok(agent::list_markdown(
            work.db(),
            work.manifest(),
            directory.as_ref(),
        )?)
    })
    .await
}

#[tauri::command]
#[specta::specta]
pub async fn agent_list_directory(
    services: State<'_, WorkServices>,
    work_id: String,
    area: String,
    directory: Option<String>,
    pattern: Option<String>,
    recursive: bool,
    limit: Option<u32>,
) -> Result<AgentDirectoryListing, AppError> {
    let manager = services.manager.clone();
    conversation_area(area)?;
    let directory = directory.map(path).transpose()?;
    blocking(move || {
        let manager = manager.lock().map_err(|_| busy())?;
        let (work, root) = active(&manager, &work_id)?;
        let (entries, truncated) = agent::list_directory(
            &root,
            work.db(),
            work.manifest(),
            directory.as_ref(),
            pattern.as_deref(),
            recursive,
            limit,
        )?;
        Ok(AgentDirectoryListing {
            entries: entries
                .into_iter()
                .map(|entry| AgentDirectoryEntry {
                    path: entry.path,
                    is_dir: entry.is_dir,
                    kind: entry.kind,
                    size_bytes: entry.size_bytes,
                    title: entry.title,
                    status: entry.status,
                    word_count: entry.word_count,
                })
                .collect(),
            truncated,
        })
    })
    .await
}

#[derive(Debug, Deserialize, Type)]
pub struct AgentSearchRequest {
    pub query: String,
    pub regex: bool,
    pub case_sensitive: bool,
    pub directory: Option<String>,
    pub max_matches: Option<u32>,
}

#[tauri::command]
#[specta::specta]
pub async fn agent_search_text(
    services: State<'_, WorkServices>,
    work_id: String,
    area: String,
    request: AgentSearchRequest,
) -> Result<AgentSearchResult, AppError> {
    let manager = services.manager.clone();
    conversation_area(area)?;
    let directory = request.directory.map(path).transpose()?;
    blocking(move || {
        let manager = manager.lock().map_err(|_| busy())?;
        let (work, root) = active(&manager, &work_id)?;
        let result = agent::search::search_text(
            &root,
            work.db(),
            work.manifest(),
            agent::search::SearchOptions {
                query: &request.query,
                is_regex: request.regex,
                case_sensitive: request.case_sensitive,
                directory: directory.as_ref(),
                max_matches: request.max_matches,
            },
        )?;
        Ok(AgentSearchResult {
            matches: result
                .matches
                .into_iter()
                .map(|m| AgentSearchMatch {
                    path: m.path,
                    line: m.line,
                    column: m.column,
                    snippet: m.snippet,
                })
                .collect(),
            total_matches: result.total_matches,
            truncated: result.truncated,
        })
    })
    .await
}

#[tauri::command]
#[specta::specta]
pub async fn agent_get_shell_info() -> Result<Option<AgentShellInfo>, AppError> {
    blocking(move || {
        Ok(agent::shell::detect_shell().map(|info| AgentShellInfo {
            kind: info.kind.into(),
            executable: info.executable,
            version: info.version,
            display_name: info.display_name,
        }))
    })
    .await
}

#[tauri::command]
#[specta::specta]
pub async fn agent_run_command(
    services: State<'_, WorkServices>,
    work_id: String,
    area: String,
    command: String,
    cwd: Option<String>,
    timeout_seconds: Option<u32>,
    run_id: Option<String>,
) -> Result<AgentCommandOutcome, AppError> {
    let manager = services.manager.clone();
    let commands = services.agent_commands.clone();
    conversation_area(area)?;
    let cwd = cwd.map(path).transpose()?;
    blocking(move || {
        let (root, db, manifest, read_only) = {
            let manager = manager.lock().map_err(|_| busy())?;
            let (work, root) = active(&manager, &work_id)?;
            (
                root,
                Arc::clone(work.db()),
                work.manifest().clone(),
                work.read_only(),
            )
        };

        struct CommandGuard {
            map: Arc<std::sync::Mutex<std::collections::HashMap<String, Arc<AtomicBool>>>>,
            id: Option<String>,
        }
        impl Drop for CommandGuard {
            fn drop(&mut self) {
                if let Some(id) = self.id.as_deref()
                    && let Ok(mut guard) = self.map.lock()
                {
                    guard.remove(id);
                }
            }
        }

        let cancel_flag = if let Some(ref id) = run_id {
            let flag = Arc::new(AtomicBool::new(false));
            commands
                .lock()
                .map_err(|_| busy())?
                .insert(id.clone(), Arc::clone(&flag));
            Some(flag)
        } else {
            None
        };
        let _guard = CommandGuard {
            map: commands,
            id: run_id,
        };

        let outcome = agent::shell::run_command(
            &root,
            &db,
            &manifest,
            agent::shell::CommandOptions {
                read_only,
                command: &command,
                cwd: cwd.as_ref(),
                timeout_seconds,
                cancel_flag: cancel_flag.as_deref(),
            },
        )?;
        Ok(AgentCommandOutcome {
            shell_kind: outcome.shell_kind.into(),
            shell_name: outcome.shell_name,
            cwd: outcome.cwd,
            exit_code: outcome.exit_code,
            timed_out: outcome.timed_out,
            cancelled: outcome.cancelled,
            stdout: outcome.stdout,
            stderr: outcome.stderr,
            truncated: outcome.truncated,
        })
    })
    .await
}

#[tauri::command]
#[specta::specta]
pub fn agent_cancel_command(
    services: State<'_, WorkServices>,
    run_id: String,
) -> Result<bool, AppError> {
    let guard = services.agent_commands.lock().map_err(|_| busy())?;
    if let Some(flag) = guard.get(&run_id) {
        flag.store(true, Ordering::Relaxed);
        Ok(true)
    } else {
        Ok(false)
    }
}

#[tauri::command]
#[specta::specta]
pub async fn agent_read_file(
    services: State<'_, WorkServices>,
    work_id: String,
    area: String,
    file: String,
    start_line: Option<u32>,
    end_line: Option<u32>,
) -> Result<AgentDocument, AppError> {
    let manager = services.manager.clone();
    let area = conversation_area(area)?;
    let file = path(file)?;
    blocking(move || {
        let manager = manager.lock().map_err(|_| busy())?;
        let (work, root) = active(&manager, &work_id)?;
        let doc = agent::read_markdown_range(&root, work.manifest(), &file, start_line, end_line)?;
        let entry_refs = agent::entry_references(
            &root,
            work.db(),
            work.manifest(),
            &file,
            &doc.frontmatter_head,
        )?;
        let editable = if area == conversations::Area::Manuscript {
            agent::require_manuscript(work.manifest(), &file).is_ok()
        } else {
            agent::editable_document(work.manifest(), &file)
        };
        Ok(AgentDocument {
            text: doc.text,
            hash: doc.hash,
            read_only: doc.read_only || work.read_only() || !editable,
            total_lines: doc.total_lines,
            start_line: doc.start_line,
            end_line: doc.end_line,
            truncated: doc.truncated,
            entry_refs: entry_refs
                .into_iter()
                .map(|reference| AgentEntryReference {
                    field: reference.field.to_owned(),
                    target: reference.target,
                    candidates: reference
                        .candidates
                        .into_iter()
                        .map(|path| path.to_string())
                        .collect(),
                })
                .collect(),
        })
    })
    .await
}

#[tauri::command]
#[specta::specta]
pub async fn agent_propose_change(
    services: State<'_, WorkServices>,
    work_id: String,
    area: String,
    request: AgentChangeRequest,
) -> Result<AgentChangePreview, AppError> {
    static NEXT_ID: AtomicU64 = AtomicU64::new(1);
    let manager = services.manager.clone();
    let pending = services.agent_changes.clone();
    let area = conversation_area(area)?;
    blocking(move || {
        let manager = manager.lock().map_err(|_| busy())?;
        let (work, root) = active(&manager, &work_id)?;
        super::file::ensure_writable(work.read_only())?;
        let manifest = work.manifest();
        let (file, change, kind, before, after, diff) = match request {
            AgentChangeRequest::Create {
                name,
                directory,
                content,
            } if area == conversations::Area::Manuscript => {
                let directory = directory.map(path).transpose()?;
                let file = agent::manuscript_destination(manifest, directory.as_ref(), &name)?;
                agent::verify_create(&root, manifest, &file, &content)?;
                let after = Some(content.clone());
                (
                    file,
                    PendingAction::Create { content },
                    AgentChangeKind::Create,
                    None,
                    after,
                    None,
                )
            }
            AgentChangeRequest::Edit {
                path: file,
                base_hash,
                content,
            } => {
                let file = path(file)?;
                if area == conversations::Area::Manuscript {
                    agent::require_manuscript(manifest, &file)?;
                }
                let doc = agent::verify_edit(&root, manifest, &file, &base_hash, &content)?;
                let diff = Some(zembla_snapshot::unified_diff(
                    file.as_str(),
                    &doc.text,
                    &content,
                ));
                let after = Some(content.clone());
                (
                    file,
                    PendingAction::Edit { base_hash, content },
                    AgentChangeKind::Edit,
                    Some(doc.text),
                    after,
                    diff,
                )
            }
            AgentChangeRequest::Patch {
                path: file,
                base_hash,
                edits,
            } => {
                let file = path(file)?;
                if area == conversations::Area::Manuscript {
                    agent::require_manuscript(manifest, &file)?;
                }
                let mapped: Vec<agent::PatchEdit> = edits
                    .into_iter()
                    .map(|edit| agent::PatchEdit {
                        old_text: edit.old_text,
                        new_text: edit.new_text,
                    })
                    .collect();
                let (doc, content) =
                    agent::verify_patch(&root, manifest, &file, &base_hash, &mapped)?;
                let diff = Some(zembla_snapshot::unified_diff(
                    file.as_str(),
                    &doc.text,
                    &content,
                ));
                let after = Some(content.clone());
                (
                    file,
                    PendingAction::Edit { base_hash, content },
                    AgentChangeKind::Edit,
                    Some(doc.text),
                    after,
                    diff,
                )
            }
            AgentChangeRequest::Trash {
                path: file,
                base_hash,
            } if area == conversations::Area::Manuscript => {
                let file = path(file)?;
                let doc = agent::verify_trash(&root, manifest, &file, &base_hash)?;
                (
                    file,
                    PendingAction::Trash { base_hash },
                    AgentChangeKind::Trash,
                    Some(doc.text),
                    None,
                    None,
                )
            }
            _ => {
                return Err(AppError::new(
                    ErrorCode::InvalidPath,
                    "当前区域不能新建或回收文稿。",
                ));
            }
        };
        let id = NEXT_ID.fetch_add(1, Ordering::Relaxed).to_string();
        let preview = AgentChangePreview {
            id: id.clone(),
            path: file.to_string(),
            kind,
            before,
            after,
            diff,
        };
        let mut pending = pending.lock().map_err(|_| busy())?;
        pending.retain(|_, proposal| proposal.db.strong_count() != 0);
        pending.insert(
            id,
            PendingChange {
                path: file,
                area,
                change,
                db: Arc::downgrade(work.db()),
            },
        );
        Ok(preview)
    })
    .await
}

#[tauri::command]
#[specta::specta]
pub async fn agent_apply_change(
    services: State<'_, WorkServices>,
    work_id: String,
    area: String,
    change_id: String,
    approval: AgentApproval,
) -> Result<String, AppError> {
    let manager = services.manager.clone();
    let pending = services.agent_changes.clone();
    let area = conversation_area(area)?;
    blocking(move || {
        let manager = manager.lock().map_err(|_| busy())?;
        let (work, root) = active(&manager, &work_id)?;
        super::file::ensure_writable(work.read_only())?;
        let mut pending = pending.lock().map_err(|_| busy())?;
        let proposal = pending
            .get(&change_id)
            .filter(|proposal| {
                proposal.area == area && proposal.db.ptr_eq(&Arc::downgrade(work.db()))
            })
            .ok_or_else(|| AppError::new(ErrorCode::NotFound, "文稿提议已失效，请重新生成。"))?;
        let file = &proposal.path;
        let manifest = work.manifest();
        let db = work.db();
        let saved = match (&proposal.change, approval) {
            (PendingAction::Create { content }, AgentApproval::Write) => {
                agent::create_manuscript(&root, db, manifest, file, content)?
            }
            (PendingAction::Edit { base_hash, content }, AgentApproval::Write) => {
                if area == conversations::Area::Manuscript {
                    agent::require_manuscript(manifest, file)?;
                }
                zembla_snapshot::apply_agent_edit(&root, db, manifest, file, base_hash, content)
                    .map_err(snapshot_error)?
                    .path
            }
            (PendingAction::Trash { base_hash }, AgentApproval::Trash { confirmed_path })
                if confirmed_path == file.as_str() =>
            {
                zembla_snapshot::apply_agent_trash(&root, db, manifest, file, base_hash)
                    .map_err(snapshot_error)?;
                file.clone()
            }
            _ => {
                return Err(AppError::new(
                    ErrorCode::Conflict,
                    "确认操作与文稿提议不一致。",
                ));
            }
        };
        pending.remove(&change_id);
        Ok(saved.to_string())
    })
    .await
}

#[tauri::command]
#[specta::specta]
pub fn agent_discard_change(
    services: State<'_, WorkServices>,
    change_id: String,
) -> Result<(), AppError> {
    services
        .agent_changes
        .lock()
        .map_err(|_| busy())?
        .remove(&change_id);
    Ok(())
}

fn snapshot_error(error: zembla_snapshot::Error) -> AppError {
    match error {
        zembla_snapshot::Error::Storage(error) => error.into(),
        error => error.into(),
    }
}

#[cfg(test)]
mod provider_tests {
    use super::*;

    #[test]
    fn legacy_settings_keep_the_existing_endpoint_and_credential_slot() {
        let profiles = parse_providers(Some(serde_json::json!({
            "provider": "compatible",
            "base_url": "https://example.com/v1",
            "model": "writing",
        })))
        .unwrap();
        let old = &profiles[0];
        assert_eq!(old.id, LEGACY_ID);
        assert_eq!(credential_profile(&old.id).unwrap(), None);
        assert_eq!(
            old.config(&old.model).unwrap().endpoint.as_str(),
            "https://example.com/v1/chat/completions"
        );
        assert_eq!(
            credential_profile("writing-team").unwrap(),
            Some("writing-team")
        );
        let mut extra = old.clone();
        extra.id = "writing-team".into();
        extra.name = "写作团队".into();
        let reloaded = parse_providers(Some(
            serde_json::to_value(vec![old.clone(), extra]).unwrap(),
        ))
        .unwrap();
        assert_eq!(reloaded.len(), 2);
        assert_eq!(reloaded[1].name, "写作团队");
        assert_eq!(reloaded[0].model, "writing");
    }
}
