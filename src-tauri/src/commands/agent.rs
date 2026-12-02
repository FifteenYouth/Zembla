use super::work::settings;
use crate::{
    error::{AppError, ErrorCode},
    state::WorkServices,
};
use agent::conversations;
use serde::{Deserialize, Serialize};
use specta::Type;
use std::sync::{
    Arc,
    atomic::{AtomicU64, Ordering},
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

pub(crate) struct PendingEdit {
    path: WorkPath,
    hash: String,
    next: String,
    db: Arc<WorkDb>,
}

#[derive(Debug, Serialize, Type)]
pub struct AgentDocument {
    pub text: String,
    pub hash: String,
    pub read_only: bool,
}

#[derive(Debug, Serialize, Type)]
pub struct AgentEditPreview {
    pub id: String,
    pub path: String,
    pub before: String,
    pub after: String,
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

#[tauri::command]
#[specta::specta]
pub async fn agent_list_sessions(
    services: State<'_, WorkServices>,
    work_id: String,
) -> Result<String, AppError> {
    let manager = services.manager.clone();
    blocking(move || {
        let manager = manager.lock().map_err(|_| busy())?;
        let (work, _) = active(&manager, &work_id)?;
        session_json(conversations::list(work.db())?)
    })
    .await
}

#[tauri::command]
#[specta::specta]
pub async fn agent_load_session(
    services: State<'_, WorkServices>,
    work_id: String,
    id: String,
) -> Result<String, AppError> {
    let manager = services.manager.clone();
    blocking(move || {
        let manager = manager.lock().map_err(|_| busy())?;
        let (work, _) = active(&manager, &work_id)?;
        session_json(conversations::load(work.db(), &id)?)
    })
    .await
}

#[tauri::command]
#[specta::specta]
pub async fn agent_create_session(
    app: AppHandle,
    services: State<'_, WorkServices>,
    work_id: String,
    route: AgentRoute,
) -> Result<String, AppError> {
    let store = settings(&app, &services)?;
    let manager = services.manager.clone();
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
    id: String,
    input: String,
) -> Result<String, AppError> {
    let manager = services.manager.clone();
    blocking(move || {
        let update = serde_json::from_str(&input)
            .map_err(|_| AppError::new(ErrorCode::Parse, "会话更新格式无效。"))?;
        let manager = manager.lock().map_err(|_| busy())?;
        let (work, _) = active(&manager, &work_id)?;
        super::file::ensure_writable(work.read_only())?;
        session_json(conversations::update(work.db(), &id, update)?)
    })
    .await
}

#[tauri::command]
#[specta::specta]
pub async fn agent_list_files(
    services: State<'_, WorkServices>,
    work_id: String,
    directory: Option<String>,
) -> Result<Vec<String>, AppError> {
    let manager = services.manager.clone();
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
pub async fn agent_read_file(
    services: State<'_, WorkServices>,
    work_id: String,
    file: String,
) -> Result<AgentDocument, AppError> {
    let manager = services.manager.clone();
    let file = path(file)?;
    blocking(move || {
        let manager = manager.lock().map_err(|_| busy())?;
        let (work, root) = active(&manager, &work_id)?;
        let doc = agent::read_markdown(&root, work.manifest(), &file)?;
        Ok(AgentDocument {
            text: doc.text,
            hash: doc.hash,
            read_only: doc.read_only || work.read_only(),
        })
    })
    .await
}

#[tauri::command]
#[specta::specta]
pub async fn agent_propose_edit(
    services: State<'_, WorkServices>,
    work_id: String,
    file: String,
    base_hash: String,
    content: String,
) -> Result<AgentEditPreview, AppError> {
    static NEXT_ID: AtomicU64 = AtomicU64::new(1);
    let manager = services.manager.clone();
    let pending = services.agent_edit.clone();
    let file = path(file)?;
    blocking(move || {
        let manager = manager.lock().map_err(|_| busy())?;
        let (work, root) = active(&manager, &work_id)?;
        super::file::ensure_writable(work.read_only())?;
        let doc = agent::verify_edit(&root, work.manifest(), &file, &base_hash, &content)?;
        let id = NEXT_ID.fetch_add(1, Ordering::Relaxed).to_string();
        let preview = AgentEditPreview {
            id: id.clone(),
            path: file.to_string(),
            before: doc.text,
            after: content.clone(),
        };
        pending.lock().map_err(|_| busy())?.insert(
            id,
            PendingEdit {
                path: file,
                hash: base_hash,
                next: content,
                db: Arc::clone(work.db()),
            },
        );
        Ok(preview)
    })
    .await
}

#[tauri::command]
#[specta::specta]
pub async fn agent_apply_edit(
    services: State<'_, WorkServices>,
    work_id: String,
    edit_id: String,
) -> Result<String, AppError> {
    let manager = services.manager.clone();
    let pending = services.agent_edit.clone();
    blocking(move || {
        let manager = manager.lock().map_err(|_| busy())?;
        let (work, root) = active(&manager, &work_id)?;
        super::file::ensure_writable(work.read_only())?;
        let mut pending = pending.lock().map_err(|_| busy())?;
        let edit = pending
            .get(&edit_id)
            .filter(|edit| Arc::ptr_eq(&edit.db, work.db()))
            .ok_or_else(|| AppError::new(ErrorCode::NotFound, "修改建议已失效，请重新生成。"))?;
        let saved = zembla_snapshot::apply_agent_edit(
            &root,
            work.db(),
            work.manifest(),
            &edit.path,
            &edit.hash,
            &edit.next,
        )
        .map_err(|err| match err {
            zembla_snapshot::Error::Storage(err) => AppError::from(err),
            other => AppError::from(other),
        })?;
        pending.remove(&edit_id);
        Ok(saved.path.to_string())
    })
    .await
}

#[tauri::command]
#[specta::specta]
pub fn agent_discard_edit(
    services: State<'_, WorkServices>,
    edit_id: String,
) -> Result<(), AppError> {
    services
        .agent_edit
        .lock()
        .map_err(|_| busy())?
        .remove(&edit_id);
    Ok(())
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
