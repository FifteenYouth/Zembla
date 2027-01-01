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
    atomic::{AtomicBool, AtomicUsize, Ordering},
};
use tauri::{AppHandle, State, ipc::Channel};
use zembla_core::path::WorkPath;
use zembla_llm_proxy::{Config, Provider, RequestOptions, StreamDelta};
use zembla_storage::{
    agent,
    db::WorkDb,
    request_log::{RequestLogMeta, log_clock_ms},
    work_fs::WorkRoot,
};

// 两个 crate 相互独立。在汇合处保证代理接收的回复也能完整落盘。
const _: () = assert!(conversations::MAX_REPLY_BYTES >= zembla_llm_proxy::MAX_RESPONSE_BYTES);

#[derive(Debug, Clone, Copy, Deserialize, Serialize, Type)]
#[serde(rename_all = "snake_case")]
pub enum AgentProvider {
    DeepSeek,
    OpenAi,
    Compatible,
}

#[derive(Debug, Clone, Deserialize, Serialize, Type)]
pub struct EffortOverride {
    pub endpoint: String,
    pub model: String,
    pub levels: Vec<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize, Serialize, Type)]
#[serde(rename_all = "snake_case")]
pub enum VisionMode {
    Auto,
    Enabled,
    Disabled,
}

#[derive(Debug, Clone, Deserialize, Serialize, Type)]
pub struct ModelAdvancedOverride {
    pub model: String,
    pub advanced: AgentAdvanced,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub vision_mode: Option<VisionMode>,
}

#[derive(Debug, Clone, Deserialize, Serialize, Type)]
pub struct AgentSettings {
    #[serde(default)]
    pub effort_overrides: Vec<EffortOverride>,
    #[serde(default)]
    pub model_overrides: Vec<ModelAdvancedOverride>,
    #[serde(default)]
    pub disabled: bool,
    #[serde(default)]
    pub preferred: bool,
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
    #[serde(default)]
    pub context_window_tokens: Option<u32>,
    #[serde(default)]
    pub auto_compact_threshold: Option<u32>,
    #[serde(default)]
    pub supports_vision: bool,
}

impl Default for AgentAdvanced {
    fn default() -> Self {
        Self {
            temperature: None,
            max_output_tokens: None,
            timeout_seconds: 90,
            context_window_tokens: None,
            auto_compact_threshold: None,
            supports_vision: false,
        }
    }
}

impl Default for AgentSettings {
    fn default() -> Self {
        Self {
            disabled: false,
            preferred: false,
            id: legacy_id(),
            effort_overrides: Vec::new(),
            model_overrides: Vec::new(),
            name: "DeepSeek".into(),
            provider: AgentProvider::DeepSeek,
            base_url: String::new(),
            model: "deepseek-flash".into(),
            extra_models: Vec::new(),
            advanced: AgentAdvanced::default(),
        }
    }
}

fn validate_advanced(advanced: &AgentAdvanced) -> Result<(), AppError> {
    if advanced
        .context_window_tokens
        .is_some_and(|v| !(4_096..=4_000_000).contains(&v))
    {
        return Err(AppError::new(
            ErrorCode::Parse,
            "上下文窗口上限须在 4,096 到 4,000,000 tokens 之间。",
        ));
    }
    if advanced
        .auto_compact_threshold
        .is_some_and(|v| !(50..=95).contains(&v))
    {
        return Err(AppError::new(
            ErrorCode::Parse,
            "自动压缩阈值须在 50% 到 95% 之间。",
        ));
    }
    Ok(())
}

impl AgentSettings {
    pub(crate) fn effective_advanced(&self, model: &str) -> &AgentAdvanced {
        self.model_overrides
            .iter()
            .find(|entry| entry.model == model)
            .map(|entry| &entry.advanced)
            .unwrap_or(&self.advanced)
    }

    fn config(&self, model: &str) -> Result<Config, AppError> {
        let advanced = self.effective_advanced(model);
        let options = RequestOptions::new(
            advanced.temperature,
            advanced.max_output_tokens,
            advanced.timeout_seconds,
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
        .find(|provider| !provider.disabled && provider.id == id.unwrap_or(LEGACY_ID))
        .ok_or_else(|| AppError::new(ErrorCode::NotFound, "此会话绑定的服务商已不可用。"))
}

pub(super) async fn blocking<T: Send + 'static>(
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
        validate_advanced(&input.advanced)?;
        if input.model_overrides.len() > 210 {
            return Err(AppError::new(
                ErrorCode::Parse,
                "模型参数配置数量超过上限。",
            ));
        }
        let mut seen_overrides = std::collections::HashSet::new();
        for entry in &mut input.model_overrides {
            entry.model = entry.model.trim().to_owned();
            if entry.model.is_empty() || !seen_overrides.insert(entry.model.clone()) {
                return Err(AppError::new(
                    ErrorCode::Parse,
                    "模型参数配置存在无效或重复的模型 ID。",
                ));
            }
            validate_advanced(&entry.advanced)?;
        }
        for model in &input.extra_models {
            input.config(model)?;
        }
        for entry in &input.model_overrides {
            input.config(&entry.model)?;
        }
        // 档位由专用命令更新，不允许旧的设置表单覆盖并发保存的档位。
        input.effort_overrides.clear();
        let mut status = status(input)?;
        store.update_harness_config(|previous| {
            let mut providers = parse_providers(previous)?;
            if let Some(existing) = providers
                .iter_mut()
                .find(|profile| profile.id == status.settings.id)
            {
                status.settings.effort_overrides = std::mem::take(&mut existing.effort_overrides);
                status.settings.disabled = existing.disabled;
                status.settings.preferred = existing.preferred;
                *existing = status.settings.clone();
            } else {
                status.settings.disabled = false;
                status.settings.preferred = false;
                providers.push(status.settings.clone());
            }
            serde_json::to_value(providers)
                .map_err(|_| AppError::new(ErrorCode::Internal, "无法保存模型设置。"))
        })?;
        Ok(status)
    })
    .await
}

fn update_effort_override(
    previous: Option<serde_json::Value>,
    profile_id: &str,
    endpoint: &str,
    model: String,
    levels: Option<Vec<String>>,
) -> Result<serde_json::Value, AppError> {
    let mut providers = parse_providers(previous)?;
    let profile = providers
        .iter_mut()
        .find(|p| !p.disabled && p.id == profile_id)
        .ok_or_else(|| AppError::new(ErrorCode::NotFound, "服务商已不可用。"))?;
    if profile.config(&model)?.endpoint.as_str() != endpoint {
        return Err(AppError::new(
            ErrorCode::Parse,
            "模型端点已变更，请刷新后重试。",
        ));
    }
    let entries = &mut profile.effort_overrides;
    entries.retain(|entry| entry.endpoint != endpoint || entry.model != model);
    if let Some(levels) = levels {
        for (i, level) in levels.iter().enumerate() {
            if matches!(parse_effort(level.clone())?, conversations::Effort::Default)
                || levels[..i].contains(level)
            {
                return Err(AppError::new(ErrorCode::Parse, "自定义档位无效。"));
            }
        }
        entries.push(EffortOverride {
            endpoint: endpoint.to_owned(),
            model,
            levels,
        });
    }
    serde_json::to_value(providers)
        .map_err(|_| AppError::new(ErrorCode::Internal, "无法保存推理档位。"))
}

#[tauri::command]
#[specta::specta]
pub async fn agent_save_effort_override(
    app: AppHandle,
    services: State<'_, WorkServices>,
    profile_id: String,
    endpoint: String,
    model: String,
    levels: Option<Vec<String>>,
) -> Result<(), AppError> {
    let store = settings(&app, &services)?;
    blocking(move || {
        store.update_harness_config(|previous| {
            update_effort_override(previous, &profile_id, &endpoint, model, levels)
        })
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

#[derive(Debug, Clone, Serialize, Type)]
#[serde(tag = "kind", content = "text", rename_all = "snake_case")]
pub enum AgentStreamChunk {
    Text(String),
    Reasoning(String),
    Usage(String),
}

struct RequestGuard {
    requests: std::sync::Arc<
        std::sync::Mutex<std::collections::HashMap<String, zembla_llm_proxy::CancelToken>>,
    >,
    id: String,
}

impl Drop for RequestGuard {
    fn drop(&mut self) {
        if let Ok(mut guard) = self.requests.lock() {
            guard.remove(&self.id);
        }
    }
}

// Bound memory while capturing large prompts / image inputs and block neither
// the model nor subsequent requests on a slow diagnostic disk.
struct LogPermit(Arc<AtomicUsize>);
impl LogPermit {
    fn try_acquire(slots: &Arc<AtomicUsize>) -> Option<Self> {
        let mut n = slots.load(Ordering::Relaxed);
        while n < 4 {
            match slots.compare_exchange_weak(n, n + 1, Ordering::Relaxed, Ordering::Relaxed) {
                Ok(_) => return Some(Self(Arc::clone(slots))),
                Err(current) => n = current,
            }
        }
        None
    }
}
impl Drop for LogPermit {
    fn drop(&mut self) {
        self.0.fetch_sub(1, Ordering::Relaxed);
    }
}

#[tauri::command]
#[specta::specta]
pub async fn agent_complete(
    app: AppHandle,
    services: State<'_, WorkServices>,
    input: String,
    route: AgentRoute,
    output: Channel<AgentStreamChunk>,
) -> Result<String, AppError> {
    let store = settings(&app, &services)?;
    let effort = parse_effort(route.effort)?;
    let request_id = route
        .request_id
        .as_deref()
        .map(str::trim)
        .filter(|id| !id.is_empty() && id.len() <= 128)
        .map(str::to_owned);
    let (token, _guard) = if let Some(id) = request_id {
        let token = zembla_llm_proxy::CancelToken::new();
        {
            let mut guard = services
                .agent_requests
                .lock()
                .map_err(|_| AppError::new(ErrorCode::Internal, "模型请求管理状态不可用。"))?;
            guard.insert(id.clone(), token.clone());
        }
        (
            Some(token),
            Some(RequestGuard {
                requests: std::sync::Arc::clone(&services.agent_requests),
                id,
            }),
        )
    } else {
        (None, None)
    };
    let started_at_unix_ms = log_clock_ms();
    let started = std::time::Instant::now();
    let configured_store = Arc::clone(&store);
    let (config, log_enabled) = blocking(move || {
        let enabled = configured_store
            .agent_request_log_enabled()
            .unwrap_or(false);
        let config: Result<Config, AppError> = (|| {
            let config = configured(&configured_store, route.provider_id.as_deref())?
                .config(&route.model)?;
            check_endpoint(&config, &route.endpoint)?;
            Ok(config)
        })();
        Ok((config, enabled))
    })
    .await?;
    // Reserve a numeric-only row before dispatch; a killed app leaves an
    // unknown request rather than under-reporting it as zero. Never accept an
    // arbitrary path, and don't keep a closed work's SQLite handle alive.
    let usage = if let Some(scope) = route.usage_scope {
        if let Some(request) = route.request_id {
            let manager = services.manager.clone();
            match blocking(move || {
                let manager = manager.lock().map_err(|_| busy())?;
                let (work, _) = active(&manager, &scope.work_id)?;
                super::file::ensure_writable(work.read_only())?;
                conversations::begin_usage(
                    work.db(),
                    conversation_area(scope.area)?,
                    &scope.session_id,
                    scope.through_seq,
                    &request,
                )?;
                Ok((Arc::downgrade(work.db()), scope.session_id, request))
            })
            .await
            {
                Ok(handle) => Some(handle),
                Err(err) => {
                    tracing::warn!(code = ?err.code, "用量台账初始化跳过，继续模型请求");
                    None
                }
            }
        } else {
            tracing::warn!("缺少请求编号，跳过用量台账记录");
            None
        }
    } else {
        None
    };
    let mut partial = conversations::Counters::default();
    let mut visible_weight: u64 = 0;
    let mut first_output = None;
    let mut last_output = None;
    let mut emit = |delta: StreamDelta| {
        if usage.is_some()
            && let StreamDelta::Text(t) | StreamDelta::Reasoning(t) = &delta
            && !t.is_empty()
        {
            let now = started.elapsed();
            first_output.get_or_insert(now);
            last_output = Some(now);
            for ch in t.chars() {
                visible_weight += match u32::from(ch) {
                    0x3400..=0x9fff | 0x3000..=0x303f | 0xff00..=0xffef => 198,
                    _ => 50,
                };
            }
        }
        let chunk = match delta {
            StreamDelta::Usage(counts) => {
                partial.prompt_tokens = counts.prompt_tokens;
                partial.completion_tokens = counts.completion_tokens;
                partial.cached_tokens = counts.cached_tokens;
                partial.total_tokens = counts.total_tokens;
                return;
            }
            StreamDelta::Text(text) => AgentStreamChunk::Text(text),
            StreamDelta::Reasoning(text) => AgentStreamChunk::Reasoning(text),
        };
        let _ = output.send(chunk);
    };
    let log_context = if log_enabled {
        super::system::agent_request_log_base(&app)
            .ok()
            .and_then(|base| {
                LogPermit::try_acquire(&services.agent_log_slots).map(|permit| (base, permit))
            })
    } else {
        None
    };
    let mut trace = zembla_llm_proxy::CompletionTrace::default();
    let (status, result) = match config {
        Ok(config) => {
            let result = if log_context.is_some() {
                zembla_llm_proxy::complete_recorded(
                    &config,
                    &input,
                    effort.as_str(),
                    Some(&mut emit),
                    token.as_ref(),
                    &mut trace,
                )
                .await
            } else {
                if log_enabled {
                    tracing::warn!("模型请求日志不可用，跳过本条诊断");
                }
                zembla_llm_proxy::complete_cancellable(
                    &config,
                    &input,
                    effort.as_str(),
                    Some(&mut emit),
                    token.as_ref(),
                )
                .await
            };
            let status = match &result {
                Ok(_) => "completed",
                Err(err) => zembla_llm_proxy::completion_error_kind(err),
            };
            (status, result.map_err(AppError::from))
        }
        Err(err) => ("invalid_route", Err(err)),
    };
    let duration_ms = started.elapsed().as_millis().try_into().unwrap_or(u64::MAX);
    if let Some((db, id, request)) = usage {
        #[derive(Deserialize)]
        struct Metered {
            _metrics: conversations::Counters,
        }
        let mut counts = result
            .as_ref()
            .ok()
            .and_then(|r| serde_json::from_str::<Metered>(r).ok())
            .map(|m| m._metrics)
            .unwrap_or(partial);
        if visible_weight > 0 {
            counts.estimated_output =
                Some(u32::try_from(visible_weight.div_ceil(180)).unwrap_or(u32::MAX));
            counts
                .duration_ms
                .get_or_insert(u32::try_from(duration_ms).unwrap_or(u32::MAX));
            if counts.decode_ms.is_none()
                && let Some((first, last)) = first_output.zip(last_output)
            {
                counts.decode_ms = u32::try_from((last - first).as_millis())
                    .ok()
                    .filter(|&ms| ms >= 50);
            }
        }
        match blocking(move || {
            db.upgrade()
                .map(|db| session_json(conversations::finish_usage(&db, &id, &request, counts)?))
                .transpose()
        })
        .await
        {
            Ok(Some(receipt)) => {
                let _ = output.send(AgentStreamChunk::Usage(receipt));
            }
            Ok(None) => {}
            Err(_) => {
                tracing::warn!("用量台账结算失败，保留未完整上报标记");
            }
        }
    }
    if let Some((log_base, permit)) = log_context {
        let meta = RequestLogMeta {
            started_at_unix_ms,
            duration_ms,
            status,
        };
        let _save = tauri::async_runtime::spawn_blocking(move || {
            let _permit = permit;
            if store
                .save_agent_request_log(&log_base, &meta, &trace)
                .is_err()
            {
                tracing::warn!("模型请求诊断未能写入本机");
            }
        });
    }
    result
}

#[tauri::command]
#[specta::specta]
pub async fn agent_cancel_complete(
    services: State<'_, WorkServices>,
    request_id: String,
) -> Result<bool, AppError> {
    let id = request_id.trim();
    if id.is_empty() || id.len() > 128 {
        return Ok(false);
    }
    let token = {
        let guard = services
            .agent_requests
            .lock()
            .map_err(|_| AppError::new(ErrorCode::Internal, "模型请求管理状态不可用。"))?;
        guard.get(id).cloned()
    };
    if let Some(token) = token {
        token.cancel();
        return Ok(true);
    }
    Ok(false)
}

#[derive(Debug, Deserialize, Type)]
pub struct AgentUsageScope {
    pub work_id: String,
    pub area: String,
    pub session_id: String,
    pub through_seq: u32,
}

#[derive(Debug, Deserialize, Type)]
pub struct AgentRoute {
    #[serde(default)]
    pub usage_scope: Option<AgentUsageScope>,
    pub provider_id: Option<String>,
    pub endpoint: String,
    pub model: String,
    pub effort: String,
    #[serde(default)]
    pub request_id: Option<String>,
}

pub(crate) struct PendingChange {
    path: WorkPath,
    area: conversations::Area,
    change: PendingAction,
    work_id: String,
    instance_generation: u64,
    preview_hash: String,
    db: Weak<WorkDb>,
}

enum PendingAction {
    Create {
        content: String,
    },
    Edit {
        base_hash: String,
        content: String,
    },
    Rename {
        base_hash: String,
        destination: WorkPath,
    },
    CreateDir,
    Restore {
        base_hash: String,
        snapshot_id: String,
    },
    Trash {
        base_hash: String,
    },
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

#[derive(Debug, Clone, Deserialize, Type)]
#[serde(tag = "type", content = "value", rename_all = "snake_case")]
pub enum AgentFrontmatterValue {
    String(String),
    Strings(Vec<String>),
    Int(i32),
    Float(f64),
    Bool(bool),
}

#[derive(Debug, Clone, Deserialize, Type)]
pub struct AgentFrontmatterEntry {
    pub key: String,
    pub value: AgentFrontmatterValue,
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
    FrontmatterEdit {
        path: String,
        base_hash: String,
        set: Vec<AgentFrontmatterEntry>,
        remove: Vec<String>,
    },
    RenameOrMove {
        path: String,
        destination: String,
        base_hash: String,
    },
    CreateDirectory {
        path: String,
    },
    RestoreSnapshot {
        path: String,
        snapshot_id: String,
        base_hash: String,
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
    Rename,
    CreateDir,
}

#[derive(Debug, Serialize, Type)]
pub struct AgentChangePreview {
    pub id: String,
    pub path: String,
    kind: AgentChangeKind,
    pub before: Option<String>,
    pub after: Option<String>,
    pub diff: Option<String>,
    pub target_path: Option<String>,
    pub preview_hash: String,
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

#[derive(Debug, Serialize, Type)]
pub struct AgentOverviewKindCounts {
    pub outline: u32,
    pub manuscript: u32,
    pub entry: u32,
    pub material: u32,
    pub guide: u32,
    pub board: u32,
}

#[derive(Debug, Serialize, Type)]
pub struct AgentOverviewLevel {
    pub key: String,
    pub name: String,
}

#[derive(Debug, Serialize, Type)]
pub struct AgentOverviewGroups {
    pub outline: String,
    pub manuscript: String,
    pub entries: String,
    pub materials: String,
    pub guides: String,
    pub workbench: String,
}

#[derive(Debug, Serialize, Type)]
pub struct AgentOverviewItem {
    pub path: String,
    pub kind: String,
    pub title: Option<String>,
    pub status: Option<String>,
    pub word_count: Option<u32>,
}

#[derive(Debug, Serialize, Type)]
pub struct AgentWorkOverview {
    pub title: String,
    pub groups: AgentOverviewGroups,
    pub levels: Vec<AgentOverviewLevel>,
    pub kind_counts: AgentOverviewKindCounts,
    pub manuscript_words: u32,
    pub outline_words: u32,
    pub total_words: u32,
    pub items: Vec<AgentOverviewItem>,
    pub items_truncated: bool,
}

#[derive(Debug, Serialize, Type)]
pub struct AgentEntrySummary {
    pub path: String,
    pub category: Option<String>,
    pub title: String,
    pub aliases: Vec<String>,
    pub summary: Option<String>,
    pub matched_in: Option<String>,
}

#[derive(Debug, Serialize, Type)]
pub struct AgentEntrySearchResult {
    pub entries: Vec<AgentEntrySummary>,
    pub total: u32,
    pub truncated: bool,
}

#[derive(Debug, Serialize, Type)]
pub struct AgentBacklinkMatch {
    pub source_path: String,
    pub link_text: String,
    pub line: u32,
    pub snippet: String,
}

#[derive(Debug, Serialize, Type)]
pub struct AgentBacklinkResult {
    pub target_path: Option<String>,
    pub candidates: Vec<String>,
    pub backlinks: Vec<AgentBacklinkMatch>,
    pub total: u32,
    pub truncated: bool,
}

#[derive(Debug, Serialize, Type)]
pub struct AgentLinkIssue {
    pub source_path: String,
    pub line: u32,
    pub link_text: String,
    pub target: String,
    pub issue_kind: String,
    pub candidates: Vec<String>,
}

#[derive(Debug, Serialize, Type)]
pub struct AgentLinkCheckResult {
    pub scanned_files: u32,
    pub total_links: u32,
    pub broken_count: u32,
    pub ambiguous_count: u32,
    pub issues: Vec<AgentLinkIssue>,
    pub truncated: bool,
}

#[derive(Debug, Serialize, Type)]
pub struct AgentWordCountFileItem {
    pub path: String,
    pub kind: String,
    pub title: Option<String>,
    pub status: Option<String>,
    pub chars: u32,
    pub chars_with_punct: u32,
}

#[derive(Debug, Serialize, Type)]
pub struct AgentWordCountDirectoryItem {
    pub directory: String,
    pub file_count: u32,
    pub chars: u32,
    pub chars_with_punct: u32,
}

#[derive(Debug, Serialize, Type)]
pub struct AgentWordCountResult {
    pub total_chars: u32,
    pub total_chars_with_punct: u32,
    pub file_count: u32,
    pub by_directory: Vec<AgentWordCountDirectoryItem>,
    pub files: Vec<AgentWordCountFileItem>,
    pub truncated: bool,
}

#[derive(Debug, Serialize, Type)]
pub struct AgentGuideSummary {
    pub path: String,
    pub name: String,
    pub description: Option<String>,
    pub word_count: u32,
}

#[derive(Debug, Serialize, Type)]
pub struct AgentGuideDocument {
    pub path: String,
    pub name: String,
    pub text: String,
    pub hash: String,
    pub read_only: bool,
    pub total_lines: u32,
    pub start_line: u32,
    pub end_line: u32,
    pub truncated: bool,
}

#[derive(Debug, Serialize, Type)]
pub struct AgentSnapshotItem {
    pub id: String,
    pub created_at: String,
    pub source: String,
    pub label: Option<String>,
    pub base_hash: Option<String>,
    pub blob_hash: String,
    pub size_bytes: u32,
}

#[derive(Debug, Serialize, Type)]
pub struct AgentSnapshotListResult {
    pub path: String,
    pub file_id: String,
    pub snapshots: Vec<AgentSnapshotItem>,
}

#[derive(Debug, Serialize, Type)]
pub struct AgentSnapshotDocument {
    pub id: String,
    pub path: Option<String>,
    pub created_at: String,
    pub source: String,
    pub label: Option<String>,
    pub blob_hash: String,
    pub text: String,
    pub total_lines: u32,
    pub start_line: u32,
    pub end_line: u32,
    pub truncated: bool,
}

#[derive(Debug, Serialize, Type)]
pub struct AgentSnapshotDiffResult {
    pub path: String,
    pub from_id: String,
    pub to_id: Option<String>,
    pub diff: String,
    pub added_lines: u32,
    pub removed_lines: u32,
    pub identical: bool,
    pub truncated: bool,
}

#[derive(Debug, Serialize, Type)]
pub struct AgentWorkCheckpoint {
    pub id: String,
    pub label: String,
    pub created_at: String,
    pub file_count: u32,
    pub new_snapshots: u32,
}

#[derive(Debug, Serialize, Type)]
pub struct AgentAnnotationItem {
    pub id: String,
    pub file_id: String,
    pub path: String,
    pub anchor_hash: String,
    pub context: String,
    pub byte_start: u32,
    pub byte_end: u32,
    pub line: u32,
    pub author: String,
    pub body: String,
    pub resolved: bool,
    pub created_at: String,
}

type WorkManager = zembla_storage::work_manager::WorkManager;
type WorkSession = zembla_storage::work_session::WorkSession;

pub(super) fn active<'a>(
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

pub(super) fn busy() -> AppError {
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
pub async fn agent_manage_session(
    services: State<'_, WorkServices>,
    work_id: String,
    area: String,
    id: String,
    input: String,
) -> Result<String, AppError> {
    let manager = services.manager.clone();
    let area = conversation_area(area)?;
    blocking(move || {
        let action = serde_json::from_str(&input)
            .map_err(|_| AppError::new(ErrorCode::Parse, "会话管理操作无效。"))?;
        let manager = manager.lock().map_err(|_| busy())?;
        let (work, _) = active(&manager, &work_id)?;
        super::file::ensure_writable(work.read_only())?;
        session_json(conversations::manage(work.db(), area, &id, action)?)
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
pub async fn agent_load_session_messages(
    services: State<'_, WorkServices>,
    work_id: String,
    area: String,
    id: String,
    before_seq: u32,
    limit: Option<u32>,
) -> Result<String, AppError> {
    let manager = services.manager.clone();
    let area = conversation_area(area)?;
    blocking(move || {
        let manager = manager.lock().map_err(|_| busy())?;
        let (work, _) = active(&manager, &work_id)?;
        let page_limit = limit.unwrap_or(conversations::DEFAULT_MESSAGE_PAGE_LIMIT);
        session_json(conversations::load_older(
            work.db(),
            area,
            &id,
            before_seq,
            page_limit,
        )?)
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
                native_effort: true,
            },
        )?)
    })
    .await
}

#[tauri::command]
#[specta::specta]
pub async fn agent_update_session(
    app: AppHandle,
    services: State<'_, WorkServices>,
    work_id: String,
    area: String,
    id: String,
    input: String,
) -> Result<String, AppError> {
    let store = settings(&app, &services)?;
    let manager = services.manager.clone();
    let area = conversation_area(area)?;
    blocking(move || {
        let update = serde_json::from_str(&input)
            .map_err(|_| AppError::new(ErrorCode::Parse, "会话更新格式无效。"))?;
        if let conversations::Update::Options {
            model,
            provider: Some(route),
            ..
        } = &update
        {
            let config = configured(&store, Some(&route.id))?.config(model)?;
            check_endpoint(&config, &route.endpoint)?;
        }
        let manager = manager.lock().map_err(|_| busy())?;
        let (work, root) = active(&manager, &work_id)?;
        super::file::ensure_writable(work.read_only())?;
        let decision_changed = matches!(
            &update,
            conversations::Update::SaveDecision { .. }
                | conversations::Update::RemoveDecision { .. }
        );
        let result = conversations::update(work.db(), area, &id, update)?;
        if decision_changed
            && let Err(e) = agent::project_memory::reconcile(
                &root,
                work.db(),
                work.manifest(),
                false,
                None,
                800,
                true,
            )
        {
            // Decision is already committed; preserve it and retry memory before next request.
            tracing::warn!(error = %e, "作品决定已保存，作品记忆稍后重建");
        }
        session_json(result)
    })
    .await
}

#[tauri::command]
#[specta::specta]
pub async fn agent_organize_inventory(
    services: State<'_, WorkServices>,
    work_id: String,
    area: String,
) -> Result<String, AppError> {
    if conversation_area(area)? != conversations::Area::Preference {
        return Err(AppError::new(
            ErrorCode::Parse,
            "请在 Home 中分析已有作品。",
        ));
    }
    let manager = services.manager.clone();
    blocking(move || {
        let manager = manager.lock().map_err(|_| busy())?;
        let (work, _) = active(&manager, &work_id)?;
        session_json(agent::organize::inventory(work.db(), work.manifest())?)
    })
    .await
}

#[tauri::command]
#[specta::specta]
pub async fn agent_organize_read(
    services: State<'_, WorkServices>,
    work_id: String,
    area: String,
    source: String,
    base_hash: String,
) -> Result<String, AppError> {
    if conversation_area(area)? != conversations::Area::Preference {
        return Err(AppError::new(
            ErrorCode::Parse,
            "请在 Home 中分析已有作品。",
        ));
    }
    let manager = services.manager.clone();
    blocking(move || {
        let manager = manager.lock().map_err(|_| busy())?;
        let (work, root) = active(&manager, &work_id)?;
        session_json(agent::organize::read_document(
            &root,
            work.db(),
            work.manifest(),
            &path(source)?,
            &base_hash,
        )?)
    })
    .await
}

#[derive(Debug, Deserialize, Type)]
pub struct OrganizeMove {
    source: String,
    destination: String,
    base_hash: String,
}

/// 仅由整理清单的人工确认按钮调用，不注册为模型工具。
#[tauri::command]
#[specta::specta]
pub async fn agent_organize_apply(
    services: State<'_, WorkServices>,
    work_id: String,
    area: String,
    moves: Vec<OrganizeMove>,
) -> Result<(), AppError> {
    if conversation_area(area)? != conversations::Area::Preference {
        return Err(AppError::new(ErrorCode::Parse, "请在 Home 中确认整理。"));
    }
    let manager = services.manager.clone();
    blocking(move || {
        let manager = manager.lock().map_err(|_| busy())?;
        let (work, root) = active(&manager, &work_id)?;
        super::file::ensure_writable(work.read_only())?;
        let items = moves
            .into_iter()
            .map(|m| {
                Ok(agent::organize::Move {
                    source: path(m.source)?,
                    destination: path(m.destination)?,
                    base_hash: m.base_hash,
                })
            })
            .collect::<Result<Vec<_>, AppError>>()?;
        zembla_snapshot::apply_organization(&root, work.db(), work.manifest(), items)
            .map_err(snapshot_error)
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
    let store = services
        .settings
        .get()
        .cloned()
        .ok_or_else(|| AppError::new(ErrorCode::Auth, "请先在设置中确认命令行权限。"))?;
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

        if !store.desktop::<super::system::DesktopPreferences>()?.shell {
            return Err(AppError::new(
                ErrorCode::Auth,
                "命令行已关闭。请先在设置的「隐私与权限」中开启。",
            ));
        }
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
        let editable = agent::require_area_document(work.manifest(), area, &file).is_ok();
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
    let manager = services.manager.clone();
    let pending = services.agent_changes.clone();
    let area = conversation_area(area)?;
    blocking(move || {
        let manager = manager.lock().map_err(|_| busy())?;
        let (work, root) = active(&manager, &work_id)?;
        super::file::ensure_writable(work.read_only())?;
        let manifest = work.manifest();
        let (file, change, kind, before, after, diff, target_path) = match request {
            AgentChangeRequest::Create {
                name,
                directory,
                content,
            } => {
                let directory = directory.map(path).transpose()?;
                let file = agent::area_destination(manifest, area, directory.as_ref(), &name)?;
                agent::verify_create_in_area(&root, manifest, area, &file, &content)?;
                let after = Some(content.clone());
                (
                    file,
                    PendingAction::Create { content },
                    AgentChangeKind::Create,
                    None,
                    after,
                    None,
                    None,
                )
            }
            AgentChangeRequest::Edit {
                path: file,
                base_hash,
                content,
            } => {
                let file = path(file)?;
                let doc =
                    agent::verify_edit_in_area(&root, manifest, area, &file, &base_hash, &content)?;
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
                    None,
                )
            }
            AgentChangeRequest::Patch {
                path: file,
                base_hash,
                edits,
            } => {
                let file = path(file)?;
                let mapped: Vec<agent::PatchEdit> = edits
                    .into_iter()
                    .map(|edit| agent::PatchEdit {
                        old_text: edit.old_text,
                        new_text: edit.new_text,
                    })
                    .collect();
                let (doc, content) =
                    agent::verify_patch_in_area(&root, manifest, area, &file, &base_hash, &mapped)?;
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
                    None,
                )
            }
            AgentChangeRequest::FrontmatterEdit {
                path: file,
                base_hash,
                set,
                remove,
            } => {
                let file = path(file)?;
                let mapped_set: Vec<(String, zembla_core::tree::FrontmatterValue)> = set
                    .into_iter()
                    .map(|entry| {
                        let val = match entry.value {
                            AgentFrontmatterValue::String(s) => {
                                zembla_core::tree::FrontmatterValue::String(s)
                            }
                            AgentFrontmatterValue::Strings(items) => {
                                zembla_core::tree::FrontmatterValue::Strings(items)
                            }
                            AgentFrontmatterValue::Int(n) => {
                                zembla_core::tree::FrontmatterValue::Int(i64::from(n))
                            }
                            AgentFrontmatterValue::Float(n) => {
                                zembla_core::tree::FrontmatterValue::Float(n)
                            }
                            AgentFrontmatterValue::Bool(b) => {
                                zembla_core::tree::FrontmatterValue::Bool(b)
                            }
                        };
                        (entry.key, val)
                    })
                    .collect();
                let (doc, content) = agent::verify_frontmatter_edit(
                    &root,
                    manifest,
                    area,
                    &file,
                    &base_hash,
                    &mapped_set,
                    &remove,
                )?;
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
                    None,
                )
            }
            AgentChangeRequest::RenameOrMove {
                path: file,
                destination,
                base_hash,
            } => {
                let file = path(file)?;
                let destination = path(destination)?;
                let preview = agent::verify_rename_or_move(
                    &root,
                    work.db(),
                    manifest,
                    area,
                    &file,
                    &destination,
                    &base_hash,
                )?;
                let mut summary = format!("重命名/移动：{file} -> {destination}\n");
                if preview.affected_links.is_empty() {
                    summary.push_str("无其他文件双链引用需要级联更新。");
                } else {
                    summary.push_str("将自动级联更新以下文件中的双链：\n");
                    for affected in &preview.affected_links {
                        summary.push_str(&format!(
                            "- {}（{} 处）\n",
                            affected.path, affected.match_count
                        ));
                    }
                }
                (
                    file,
                    PendingAction::Rename {
                        base_hash,
                        destination: destination.clone(),
                    },
                    AgentChangeKind::Rename,
                    Some(preview.doc.text),
                    None,
                    Some(summary),
                    Some(destination.to_string()),
                )
            }
            AgentChangeRequest::CreateDirectory { path: dir } => {
                let dir = path(dir)?;
                agent::verify_create_directory(&root, manifest, area, &dir)?;
                (
                    dir,
                    PendingAction::CreateDir,
                    AgentChangeKind::CreateDir,
                    None,
                    None,
                    None,
                    None,
                )
            }
            AgentChangeRequest::RestoreSnapshot {
                path: file,
                snapshot_id,
                base_hash,
            } => {
                let file = path(file)?;
                let (doc, restored) = zembla_snapshot::verify_restore_in_area(
                    &root,
                    work.db(),
                    manifest,
                    area,
                    &file,
                    &snapshot_id,
                    &base_hash,
                )
                .map_err(snapshot_error)?;
                let diff = Some(zembla_snapshot::unified_diff(
                    file.as_str(),
                    &doc.text,
                    &restored,
                ));
                (
                    file,
                    PendingAction::Restore {
                        base_hash,
                        snapshot_id,
                    },
                    AgentChangeKind::Edit,
                    Some(doc.text),
                    Some(restored),
                    diff,
                    None,
                )
            }
            AgentChangeRequest::Trash {
                path: file,
                base_hash,
            } => {
                let file = path(file)?;
                let doc = agent::verify_trash(&root, manifest, area, &file, &base_hash)?;
                (
                    file,
                    PendingAction::Trash { base_hash },
                    AgentChangeKind::Trash,
                    Some(doc.text),
                    None,
                    None,
                    None,
                )
            }
        };
        let id = zembla_core::harness::ids::ChangeSetId::generate()
            .as_str()
            .to_owned();
        let preview_hash = zembla_core::harness::prompt_assembly::blake3_hex(&format!(
            "{kind:?}\n{}\n{}\n{}\n{}",
            file.as_str(),
            target_path.as_deref().unwrap_or(""),
            before.as_deref().unwrap_or(""),
            after.as_deref().unwrap_or(""),
        ));
        let preview = AgentChangePreview {
            id: id.clone(),
            path: file.to_string(),
            kind,
            before,
            after,
            diff,
            target_path,
            preview_hash: preview_hash.clone(),
        };
        let mut pending = pending.lock().map_err(|_| busy())?;
        pending.retain(|_, proposal| proposal.db.strong_count() != 0);
        pending.insert(
            id,
            PendingChange {
                path: file,
                area,
                change,
                work_id: work.manifest().id.clone(),
                instance_generation: work.instance_generation().value(),
                preview_hash,
                db: Arc::downgrade(work.db()),
            },
        );
        Ok(preview)
    })
    .await
}

#[derive(Debug, Clone, Deserialize, Type)]
pub struct ApplyChangeGuard {
    pub expected_path: Option<String>,
    pub expected_preview_hash: Option<String>,
    pub change_set_id: Option<String>,
}

#[tauri::command]
#[specta::specta]
pub async fn agent_apply_change(
    services: State<'_, WorkServices>,
    work_id: String,
    area: String,
    change_id: String,
    approval: AgentApproval,
    guard: Option<ApplyChangeGuard>,
) -> Result<String, AppError> {
    let expected_path = guard.as_ref().and_then(|g| g.expected_path.clone());
    let expected_preview_hash = guard.as_ref().and_then(|g| g.expected_preview_hash.clone());
    let change_set_id = guard.as_ref().and_then(|g| g.change_set_id.clone());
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
                (proposal.area == area || proposal.area == conversations::Area::Guide)
                    && proposal.work_id == work.manifest().id
                    && proposal.instance_generation == work.instance_generation().value()
                    && proposal.db.ptr_eq(&Arc::downgrade(work.db()))
            })
            .ok_or_else(|| AppError::new(ErrorCode::NotFound, "文稿提议已失效，请重新生成。"))?;
        if let Some(ref exp_path) = expected_path
            && proposal.path.as_str() != exp_path
        {
            return Err(AppError::new(
                ErrorCode::Conflict,
                "提案路径与待确认内容不一致，已拒绝写入。",
            ));
        }
        if let Some(ref exp_hash) = expected_preview_hash
            && !exp_hash.is_empty()
            && proposal.preview_hash != *exp_hash
        {
            return Err(AppError::new(
                ErrorCode::Conflict,
                "预览哈希与待确认提案不一致，已拒绝写入。",
            ));
        }
        if let Some(ref cs_raw) = change_set_id
            && let Ok(parsed_wid) = zembla_core::harness::ids::WorkId::parse(&work.manifest().id)
            && let Ok(parsed_cs) = zembla_core::harness::ids::ChangeSetId::parse(cs_raw)
            && let Ok(Some((cs, _))) = zembla_storage::harness_store::get_change_set_with_payload(
                work.db(),
                &parsed_wid,
                &parsed_cs,
            )
            && let Ok(Some(run)) =
                zembla_storage::harness_store::get_workflow_run(work.db(), &parsed_wid, &cs.run_id)
            && run.status == zembla_core::harness::runtime::WorkflowRunStatus::Cancelled
        {
            return Err(AppError::new(
                ErrorCode::Conflict,
                "关联工作流目标已取消，已拒绝写入。",
            ));
        }
        let target_area = proposal.area;
        let file = &proposal.path;
        let manifest = work.manifest();
        let db = work.db();
        let saved = match (&proposal.change, approval) {
            (PendingAction::Create { content }, AgentApproval::Write) => {
                agent::create_document_in_area(&root, db, manifest, target_area, file, content)?
            }
            (PendingAction::Edit { base_hash, content }, AgentApproval::Write) => {
                zembla_snapshot::apply_agent_edit_in_area(
                    &root,
                    db,
                    manifest,
                    target_area,
                    file,
                    base_hash,
                    content,
                )
                .map_err(snapshot_error)?
                .path
            }
            (
                PendingAction::Rename {
                    base_hash,
                    destination,
                },
                AgentApproval::Write,
            ) => zembla_snapshot::apply_agent_rename_in_area(
                &root,
                db,
                manifest,
                target_area,
                file,
                destination,
                base_hash,
            )
            .map_err(snapshot_error)?,
            (PendingAction::CreateDir, AgentApproval::Write) => {
                agent::create_directory_in_area(&root, db, manifest, target_area, file)?
            }
            (
                PendingAction::Restore {
                    base_hash,
                    snapshot_id,
                },
                AgentApproval::Write,
            ) => {
                zembla_snapshot::apply_agent_restore_in_area(
                    &root,
                    db,
                    manifest,
                    target_area,
                    file,
                    snapshot_id,
                    base_hash,
                )
                .map_err(snapshot_error)?
                .path
            }
            (PendingAction::Trash { base_hash }, AgentApproval::Trash { confirmed_path })
                if confirmed_path == file.as_str() =>
            {
                zembla_snapshot::apply_agent_trash(
                    &root,
                    db,
                    manifest,
                    target_area,
                    file,
                    base_hash,
                )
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
        let old_path = file.as_str().to_owned();
        pending.remove(&change_id);
        let saved_str = saved.to_string();
        if let Ok(parsed_wid) = zembla_core::harness::ids::WorkId::parse(&manifest.id) {
            let secs = std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map(|d| d.as_secs())
                .unwrap_or(0);
            let now = format!("ts-{secs}");
            if let Err(err) = zembla_storage::context_pool::invalidate_for_changed_path(
                db,
                &parsed_wid,
                &old_path,
                "agent_apply_change",
                &now,
            ) {
                tracing::warn!(?err, path = %old_path, "刷新共享上下文池失效状态失败");
            }
            if saved_str != old_path
                && let Err(err) = zembla_storage::context_pool::invalidate_for_changed_path(
                    db,
                    &parsed_wid,
                    &saved_str,
                    "agent_apply_change_target",
                    &now,
                )
            {
                tracing::warn!(?err, path = %saved_str, "刷新目标路径上下文池失效状态失败");
            }
            let title = std::path::Path::new(&saved_str)
                .file_stem()
                .map(|s| s.to_string_lossy().into_owned())
                .unwrap_or_else(|| saved_str.clone());
            let rec_id_hex = zembla_core::harness::prompt_assembly::blake3_hex(&format!(
                "{}:{saved_str}",
                parsed_wid.as_str()
            ));
            if let Ok(rec_id) = zembla_core::harness::ids::IndexRecordId::parse(format!(
                "idx_{}",
                &rec_id_hex[..20.min(rec_id_hex.len())]
            )) {
                let record = zembla_core::harness::context::IndexRecord {
                    id: rec_id,
                    work_id: parsed_wid.clone(),
                    record_kind: "document".into(),
                    canonical_name: title,
                    aliases: vec![],
                    source_version: zembla_core::harness::ids::Revision::INITIAL,
                    stale: false,
                    updated_at: now,
                };
                if let Err(err) = zembla_storage::context_pool::upsert_index_record(
                    db,
                    &parsed_wid,
                    &record,
                    &saved_str,
                    None,
                ) {
                    tracing::warn!(?err, path = %saved_str, "更新共享上下文池索引失败");
                }
            }
        }
        Ok(saved_str)
    })
    .await
}

#[tauri::command]
#[specta::specta]
pub async fn agent_search_work_decisions(
    services: State<'_, WorkServices>,
    work_id: String,
    query: String,
) -> Result<Vec<String>, AppError> {
    let manager = services.manager.clone();
    blocking(move || {
        let manager = manager.lock().map_err(|_| busy())?;
        let (work, _) = active(&manager, &work_id)?;
        Ok(agent::project_memory::search_decisions(work.db(), &query)?)
    })
    .await
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
pub struct ProjectMemoryNote {
    pub path: String,
    pub start_line: u32,
    pub end_line: u32,
    pub quote: String,
    pub summary: String,
}

#[tauri::command]
#[specta::specta]
pub async fn agent_project_memory(
    services: State<'_, WorkServices>,
    work_id: String,
    passage: Option<String>,
    max_chars: u32,
    include_decisions: Option<bool>,
) -> Result<String, AppError> {
    let manager = services.manager.clone();
    blocking(move || {
        let manager = manager.lock().map_err(|_| busy())?;
        let (work, root) = active(&manager, &work_id)?;
        let update = match passage {
            None => None,
            Some(s) => {
                super::file::ensure_writable(work.read_only())?;
                if s.len() > 4096 {
                    return Err(AppError::new(ErrorCode::Parse, "作品摘记过长。"));
                }
                Some(
                    serde_json::from_str(&s)
                        .map_err(|_| AppError::new(ErrorCode::Parse, "作品摘记格式错误。"))?,
                )
            }
        };
        Ok(agent::project_memory::reconcile(
            &root,
            work.db(),
            work.manifest(),
            work.read_only(),
            update,
            max_chars,
            include_decisions.unwrap_or(true),
        )?)
    })
    .await
}

#[tauri::command]
#[specta::specta]
pub async fn agent_papyrus(
    services: State<'_, WorkServices>,
    work_id: String,
    input: Option<String>,
) -> Result<String, AppError> {
    let manager = services.manager.clone();
    blocking(move || {
        let manager = manager.lock().map_err(|_| busy())?;
        let (work, _) = active(&manager, &work_id)?;
        let update = if let Some(text) = input {
            super::file::ensure_writable(work.read_only())?;
            if text.len() > 512 * 1024 {
                return Err(AppError::new(ErrorCode::Parse, "子 Agent 记录过大。"));
            }
            Some(
                serde_json::from_str(&text)
                    .map_err(|_| AppError::new(ErrorCode::Parse, "子 Agent 记录无效。"))?,
            )
        } else {
            None
        };
        Ok(agent::papyrus::manage(work.db(), update)?)
    })
    .await
}

#[tauri::command]
#[specta::specta]
pub async fn agent_project_memory_notes(
    services: State<'_, WorkServices>,
    work_id: String,
    remove: Option<ProjectMemoryNote>,
) -> Result<Vec<ProjectMemoryNote>, AppError> {
    let manager = services.manager.clone();
    blocking(move || {
        let manager = manager.lock().map_err(|_| busy())?;
        let (work, root) = active(&manager, &work_id)?;
        if remove.is_some() {
            super::file::ensure_writable(work.read_only())?;
        }
        let target = remove.map(|n| agent::project_memory::PassageNote {
            path: n.path,
            start_line: n.start_line,
            end_line: n.end_line,
            quote: n.quote,
            summary: n.summary,
        });
        Ok(agent::project_memory::manage_notes(
            &root,
            work.db(),
            work.manifest(),
            work.read_only(),
            target,
        )?
        .into_iter()
        .map(|n| ProjectMemoryNote {
            path: n.path,
            start_line: n.start_line,
            end_line: n.end_line,
            quote: n.quote,
            summary: n.summary,
        })
        .collect())
    })
    .await
}

#[tauri::command]
#[specta::specta]
pub async fn agent_get_work_overview(
    services: State<'_, WorkServices>,
    work_id: String,
    area: String,
) -> Result<AgentWorkOverview, AppError> {
    let manager = services.manager.clone();
    conversation_area(area)?;
    blocking(move || {
        let manager = manager.lock().map_err(|_| busy())?;
        let (work, root) = active(&manager, &work_id)?;
        let overview = agent::writing::get_work_overview(&root, work.db(), work.manifest())?;
        Ok(AgentWorkOverview {
            title: overview.title,
            groups: AgentOverviewGroups {
                outline: overview.groups.outline,
                manuscript: overview.groups.manuscript,
                entries: overview.groups.entries,
                materials: overview.groups.materials,
                guides: overview.groups.guides,
                workbench: overview.groups.workbench,
            },
            levels: overview
                .levels
                .into_iter()
                .map(|lvl| AgentOverviewLevel {
                    key: lvl.key,
                    name: lvl.name,
                })
                .collect(),
            kind_counts: AgentOverviewKindCounts {
                outline: overview.kind_counts.outline,
                manuscript: overview.kind_counts.manuscript,
                entry: overview.kind_counts.entry,
                material: overview.kind_counts.material,
                guide: overview.kind_counts.guide,
                board: overview.kind_counts.board,
            },
            manuscript_words: overview.manuscript_words,
            outline_words: overview.outline_words,
            total_words: overview.total_words,
            items: overview
                .items
                .into_iter()
                .map(|item| AgentOverviewItem {
                    path: item.path,
                    kind: item.kind,
                    title: item.title,
                    status: item.status,
                    word_count: item.word_count,
                })
                .collect(),
            items_truncated: overview.items_truncated,
        })
    })
    .await
}

#[tauri::command]
#[specta::specta]
pub async fn agent_search_entries(
    services: State<'_, WorkServices>,
    work_id: String,
    area: String,
    query: Option<String>,
    category: Option<String>,
    limit: Option<u32>,
) -> Result<AgentEntrySearchResult, AppError> {
    let manager = services.manager.clone();
    conversation_area(area)?;
    blocking(move || {
        let manager = manager.lock().map_err(|_| busy())?;
        let (work, root) = active(&manager, &work_id)?;
        let result = agent::writing::search_entries(
            &root,
            work.db(),
            work.manifest(),
            query.as_deref(),
            category.as_deref(),
            limit,
        )?;
        Ok(AgentEntrySearchResult {
            entries: result
                .entries
                .into_iter()
                .map(|item| AgentEntrySummary {
                    path: item.path,
                    category: item.category,
                    title: item.title,
                    aliases: item.aliases,
                    summary: item.summary,
                    matched_in: item.matched_in,
                })
                .collect(),
            total: result.total,
            truncated: result.truncated,
        })
    })
    .await
}

#[tauri::command]
#[specta::specta]
pub async fn agent_find_backlinks(
    services: State<'_, WorkServices>,
    work_id: String,
    area: String,
    target: String,
    max_results: Option<u32>,
) -> Result<AgentBacklinkResult, AppError> {
    let manager = services.manager.clone();
    conversation_area(area)?;
    blocking(move || {
        let manager = manager.lock().map_err(|_| busy())?;
        let (work, root) = active(&manager, &work_id)?;
        let result = agent::writing::find_backlinks(
            &root,
            work.db(),
            work.manifest(),
            &target,
            max_results,
        )?;
        Ok(AgentBacklinkResult {
            target_path: result.target_path,
            candidates: result.candidates,
            backlinks: result
                .backlinks
                .into_iter()
                .map(|m| AgentBacklinkMatch {
                    source_path: m.source_path,
                    link_text: m.link_text,
                    line: m.line,
                    snippet: m.snippet,
                })
                .collect(),
            total: result.total,
            truncated: result.truncated,
        })
    })
    .await
}

#[tauri::command]
#[specta::specta]
pub async fn agent_check_links(
    services: State<'_, WorkServices>,
    work_id: String,
    area: String,
    directory: Option<String>,
    max_issues: Option<u32>,
) -> Result<AgentLinkCheckResult, AppError> {
    let manager = services.manager.clone();
    conversation_area(area)?;
    let directory = directory.map(path).transpose()?;
    blocking(move || {
        let manager = manager.lock().map_err(|_| busy())?;
        let (work, root) = active(&manager, &work_id)?;
        let result = agent::writing::check_links(
            &root,
            work.db(),
            work.manifest(),
            directory.as_ref(),
            max_issues,
        )?;
        Ok(AgentLinkCheckResult {
            scanned_files: result.scanned_files,
            total_links: result.total_links,
            broken_count: result.broken_count,
            ambiguous_count: result.ambiguous_count,
            issues: result
                .issues
                .into_iter()
                .map(|issue| AgentLinkIssue {
                    source_path: issue.source_path,
                    line: issue.line,
                    link_text: issue.link_text,
                    target: issue.target,
                    issue_kind: issue.issue_kind,
                    candidates: issue.candidates,
                })
                .collect(),
            truncated: result.truncated,
        })
    })
    .await
}

#[tauri::command]
#[specta::specta]
pub async fn agent_count_words(
    services: State<'_, WorkServices>,
    work_id: String,
    area: String,
    target_path: Option<String>,
    group_by_directory: bool,
) -> Result<AgentWordCountResult, AppError> {
    let manager = services.manager.clone();
    conversation_area(area)?;
    let target_path = target_path.map(path).transpose()?;
    blocking(move || {
        let manager = manager.lock().map_err(|_| busy())?;
        let (work, root) = active(&manager, &work_id)?;
        let result = agent::writing::count_words(
            &root,
            work.db(),
            work.manifest(),
            target_path.as_ref(),
            group_by_directory,
        )?;
        Ok(AgentWordCountResult {
            total_chars: result.total_chars,
            total_chars_with_punct: result.total_chars_with_punct,
            file_count: result.file_count,
            by_directory: result
                .by_directory
                .into_iter()
                .map(|dir| AgentWordCountDirectoryItem {
                    directory: dir.directory,
                    file_count: dir.file_count,
                    chars: dir.chars,
                    chars_with_punct: dir.chars_with_punct,
                })
                .collect(),
            files: result
                .files
                .into_iter()
                .map(|f| AgentWordCountFileItem {
                    path: f.path,
                    kind: f.kind,
                    title: f.title,
                    status: f.status,
                    chars: f.chars,
                    chars_with_punct: f.chars_with_punct,
                })
                .collect(),
            truncated: result.truncated,
        })
    })
    .await
}

#[tauri::command]
#[specta::specta]
pub async fn agent_list_guides(
    services: State<'_, WorkServices>,
    work_id: String,
    area: String,
) -> Result<Vec<AgentGuideSummary>, AppError> {
    let manager = services.manager.clone();
    let area = conversation_area(area)?;
    blocking(move || {
        let manager = manager.lock().map_err(|_| busy())?;
        let (work, root) = active(&manager, &work_id)?;
        Ok(
            agent::writing::list_guides(&root, work.db(), work.manifest(), Some(area))?
                .into_iter()
                .map(|guide| AgentGuideSummary {
                    path: guide.path,
                    name: guide.name,
                    description: guide.description,
                    word_count: guide.word_count,
                })
                .collect(),
        )
    })
    .await
}

#[tauri::command]
#[specta::specta]
pub async fn agent_read_guide(
    services: State<'_, WorkServices>,
    work_id: String,
    area: String,
    name_or_path: String,
) -> Result<AgentGuideDocument, AppError> {
    let manager = services.manager.clone();
    let area = conversation_area(area)?;
    blocking(move || {
        let manager = manager.lock().map_err(|_| busy())?;
        let (work, root) = active(&manager, &work_id)?;
        let guide = agent::writing::read_guide(
            &root,
            work.db(),
            work.manifest(),
            &name_or_path,
            Some(area),
        )?;
        Ok(AgentGuideDocument {
            path: guide.path,
            name: guide.name,
            text: guide.slice.text,
            hash: guide.slice.hash,
            read_only: guide.slice.read_only || work.read_only(),
            total_lines: guide.slice.total_lines,
            start_line: guide.slice.start_line,
            end_line: guide.slice.end_line,
            truncated: guide.slice.truncated,
        })
    })
    .await
}

fn decode_snapshot_lf(db: &WorkDb, snapshot_id: &str) -> Result<String, AppError> {
    let bytes = zembla_snapshot::load_snapshot_bytes(db, snapshot_id).map_err(snapshot_error)?;
    let detected = zembla_storage::encoding::detect_text(&bytes);
    let text = detected
        .text
        .ok_or_else(|| AppError::new(ErrorCode::Parse, "该快照内容不是可读取的文本编码。"))?;
    Ok(zembla_storage::file_io::normalize_to_lf(&text))
}

#[tauri::command]
#[specta::specta]
pub async fn agent_list_snapshots(
    services: State<'_, WorkServices>,
    work_id: String,
    area: String,
    file: String,
    limit: Option<u32>,
) -> Result<AgentSnapshotListResult, AppError> {
    let manager = services.manager.clone();
    conversation_area(area)?;
    let file = path(file)?;
    blocking(move || {
        let manager = manager.lock().map_err(|_| busy())?;
        let (work, root) = active(&manager, &work_id)?;
        let file_id = agent::document_id(&root, work.db(), work.manifest(), &file)?;
        let entries = zembla_snapshot::list_snapshots_newest_first(work.db(), &file_id, limit)
            .map_err(snapshot_error)?;
        Ok(AgentSnapshotListResult {
            path: file.to_string(),
            file_id,
            snapshots: entries
                .into_iter()
                .map(|entry| AgentSnapshotItem {
                    id: entry.record.id,
                    created_at: entry.record.created_at,
                    source: entry.record.source.as_str().to_owned(),
                    label: entry.record.label,
                    base_hash: entry.record.base_hash,
                    blob_hash: entry.record.blob_hash,
                    size_bytes: u32::try_from(entry.size_bytes).unwrap_or(u32::MAX),
                })
                .collect(),
        })
    })
    .await
}

#[tauri::command]
#[specta::specta]
pub async fn agent_read_snapshot(
    services: State<'_, WorkServices>,
    work_id: String,
    area: String,
    snapshot_id: String,
    start_line: Option<u32>,
    end_line: Option<u32>,
) -> Result<AgentSnapshotDocument, AppError> {
    let manager = services.manager.clone();
    conversation_area(area)?;
    blocking(move || {
        let manager = manager.lock().map_err(|_| busy())?;
        let (work, _) = active(&manager, &work_id)?;
        let trimmed = snapshot_id.trim();
        let row = zembla_storage::snapshots::get_snapshot_row(work.db(), trimmed)?
            .ok_or_else(|| AppError::new(ErrorCode::NotFound, "找不到对应的历史快照。"))?;
        let file_path = zembla_storage::snapshots::get_file_path_by_id(work.db(), &row.file_id)?;
        let lf = decode_snapshot_lf(work.db(), trimmed)?;
        let (sliced, total_lines, start, end, truncated) =
            agent::slice_text_lines(&lf, start_line, end_line);
        Ok(AgentSnapshotDocument {
            id: row.id,
            path: file_path,
            created_at: row.created_at,
            source: row.source,
            label: row.label,
            blob_hash: row.blob_hash,
            text: sliced,
            total_lines,
            start_line: start,
            end_line: end,
            truncated,
        })
    })
    .await
}

#[tauri::command]
#[specta::specta]
pub async fn agent_diff_snapshots(
    services: State<'_, WorkServices>,
    work_id: String,
    area: String,
    file: String,
    from_snapshot_id: String,
    to_snapshot_id: Option<String>,
) -> Result<AgentSnapshotDiffResult, AppError> {
    let manager = services.manager.clone();
    conversation_area(area)?;
    let file = path(file)?;
    blocking(move || {
        let manager = manager.lock().map_err(|_| busy())?;
        let (work, root) = active(&manager, &work_id)?;
        let file_id = agent::document_id(&root, work.db(), work.manifest(), &file)?;
        let from_trimmed = from_snapshot_id.trim().to_owned();
        let from_row = zembla_storage::snapshots::get_snapshot_row(work.db(), &from_trimmed)?
            .ok_or_else(|| AppError::new(ErrorCode::NotFound, "找不到基准历史快照。"))?;
        if from_row.file_id != file_id {
            return Err(AppError::new(
                ErrorCode::Conflict,
                "基准快照不属于当前指定文稿。",
            ));
        }
        let from_text = decode_snapshot_lf(work.db(), &from_trimmed)?;

        let (to_id, to_text) = match to_snapshot_id
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
        {
            Some(target_id) => {
                let to_row = zembla_storage::snapshots::get_snapshot_row(work.db(), target_id)?
                    .ok_or_else(|| AppError::new(ErrorCode::NotFound, "找不到对比目标快照。"))?;
                if to_row.file_id != file_id {
                    return Err(AppError::new(
                        ErrorCode::Conflict,
                        "对比目标快照不属于当前指定文稿。",
                    ));
                }
                (
                    Some(target_id.to_owned()),
                    decode_snapshot_lf(work.db(), target_id)?,
                )
            }
            None => {
                let current = agent::read_markdown_full(&root, work.manifest(), &file)?;
                (None, current.text)
            }
        };

        let summary = zembla_snapshot::diff_texts(file.as_str(), &from_text, &to_text, 48 * 1024);
        Ok(AgentSnapshotDiffResult {
            path: file.to_string(),
            from_id: from_trimmed,
            to_id,
            diff: summary.diff,
            added_lines: summary.added_lines,
            removed_lines: summary.removed_lines,
            identical: summary.identical,
            truncated: summary.truncated,
        })
    })
    .await
}

#[tauri::command]
#[specta::specta]
pub async fn agent_create_work_checkpoint(
    services: State<'_, WorkServices>,
    work_id: String,
    area: String,
    label: String,
) -> Result<AgentWorkCheckpoint, AppError> {
    let manager = services.manager.clone();
    conversation_area(area)?;
    blocking(move || {
        let manager = manager.lock().map_err(|_| busy())?;
        let (work, root) = active(&manager, &work_id)?;
        super::file::ensure_writable(work.read_only())?;
        let summary =
            zembla_snapshot::create_work_checkpoint(&root, work.db(), work.manifest(), &label)
                .map_err(snapshot_error)?;
        Ok(AgentWorkCheckpoint {
            id: summary.id,
            label: summary.label,
            created_at: summary.created_at,
            file_count: summary.file_count,
            new_snapshots: summary.new_snapshots,
        })
    })
    .await
}

fn to_agent_annotation(
    record: zembla_storage::annotations::AnnotationRecord,
) -> AgentAnnotationItem {
    AgentAnnotationItem {
        id: record.id,
        file_id: record.file_id,
        path: record.path,
        anchor_hash: record.anchor_hash,
        context: record.context,
        byte_start: record.byte_start,
        byte_end: record.byte_end,
        line: record.line,
        author: record.author,
        body: record.body,
        resolved: record.resolved,
        created_at: record.created_at,
    }
}

#[tauri::command]
#[specta::specta]
pub async fn agent_list_annotations(
    services: State<'_, WorkServices>,
    work_id: String,
    area: String,
    file: Option<String>,
    include_resolved: Option<bool>,
    limit: Option<u32>,
) -> Result<Vec<AgentAnnotationItem>, AppError> {
    let manager = services.manager.clone();
    conversation_area(area)?;
    let file = file.map(path).transpose()?;
    blocking(move || {
        let manager = manager.lock().map_err(|_| busy())?;
        let (work, root) = active(&manager, &work_id)?;
        let items = zembla_storage::annotations::list_annotations(
            &root,
            work.db(),
            work.manifest(),
            file.as_ref(),
            include_resolved.unwrap_or(false),
            limit,
        )?;
        Ok(items.into_iter().map(to_agent_annotation).collect())
    })
    .await
}

#[derive(Debug, Deserialize, Type)]
pub struct AgentAddAnnotationInput {
    pub file: String,
    pub quote: String,
    pub body: String,
    pub author: Option<String>,
    pub line_hint: Option<u32>,
}

#[tauri::command]
#[specta::specta]
pub async fn agent_add_annotation(
    services: State<'_, WorkServices>,
    work_id: String,
    area: String,
    input: AgentAddAnnotationInput,
) -> Result<AgentAnnotationItem, AppError> {
    let manager = services.manager.clone();
    conversation_area(area)?;
    let file = path(input.file)?;
    blocking(move || {
        let manager = manager.lock().map_err(|_| busy())?;
        let (work, root) = active(&manager, &work_id)?;
        super::file::ensure_writable(work.read_only())?;
        let record = zembla_storage::annotations::add_annotation(
            &root,
            work.db(),
            work.manifest(),
            zembla_storage::annotations::AddAnnotationInput {
                path: &file,
                quote: &input.quote,
                body: &input.body,
                author: input.author.as_deref().unwrap_or("agent"),
                line_hint: input.line_hint,
            },
        )?;
        Ok(to_agent_annotation(record))
    })
    .await
}

#[tauri::command]
#[specta::specta]
pub async fn agent_resolve_annotation(
    services: State<'_, WorkServices>,
    work_id: String,
    area: String,
    annotation_id: String,
    resolved: Option<bool>,
) -> Result<AgentAnnotationItem, AppError> {
    let manager = services.manager.clone();
    conversation_area(area)?;
    blocking(move || {
        let manager = manager.lock().map_err(|_| busy())?;
        let (work, root) = active(&manager, &work_id)?;
        super::file::ensure_writable(work.read_only())?;
        let record = zembla_storage::annotations::resolve_annotation(
            &root,
            work.db(),
            work.manifest(),
            &annotation_id,
            resolved.unwrap_or(true),
        )?;
        Ok(to_agent_annotation(record))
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

#[derive(Debug, Clone, Copy, Deserialize, Serialize, Type, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum AgentWebSearchProvider {
    DuckDuckGo,
    Tavily,
    Brave,
    Custom,
}

impl From<AgentWebSearchProvider> for zembla_llm_proxy::WebSearchProvider {
    fn from(provider: AgentWebSearchProvider) -> Self {
        match provider {
            AgentWebSearchProvider::DuckDuckGo => Self::DuckDuckGo,
            AgentWebSearchProvider::Tavily => Self::Tavily,
            AgentWebSearchProvider::Brave => Self::Brave,
            AgentWebSearchProvider::Custom => Self::Custom,
        }
    }
}

impl From<zembla_llm_proxy::WebSearchProvider> for AgentWebSearchProvider {
    fn from(provider: zembla_llm_proxy::WebSearchProvider) -> Self {
        match provider {
            zembla_llm_proxy::WebSearchProvider::DuckDuckGo => Self::DuckDuckGo,
            zembla_llm_proxy::WebSearchProvider::Tavily => Self::Tavily,
            zembla_llm_proxy::WebSearchProvider::Brave => Self::Brave,
            zembla_llm_proxy::WebSearchProvider::Custom => Self::Custom,
        }
    }
}

#[derive(Debug, Clone, Deserialize, Serialize, Type)]
pub struct AgentWebSearchSettings {
    pub enabled: bool,
    pub provider: AgentWebSearchProvider,
    pub endpoint: String,
    pub max_results: u32,
    pub timeout_seconds: u32,
}

impl Default for AgentWebSearchSettings {
    fn default() -> Self {
        Self {
            enabled: false,
            provider: AgentWebSearchProvider::DuckDuckGo,
            endpoint: String::new(),
            max_results: 5,
            timeout_seconds: 15,
        }
    }
}

#[derive(Debug, Serialize, Type)]
pub struct AgentWebSearchSettingsStatus {
    pub settings: AgentWebSearchSettings,
    pub has_key: bool,
    pub key_required: bool,
}

#[derive(Debug, Serialize, Type)]
pub struct AgentWebSearchItem {
    pub title: String,
    pub url: String,
    pub snippet: String,
}

#[derive(Debug, Serialize, Type)]
pub struct AgentWebSearchResult {
    pub query: String,
    pub provider: AgentWebSearchProvider,
    pub items: Vec<AgentWebSearchItem>,
}

#[derive(Debug, Serialize, Type)]
pub struct AgentWebFetchResult {
    pub url: String,
    pub final_url: String,
    pub title: Option<String>,
    pub content_type: String,
    pub text: String,
    pub truncated: bool,
}

#[derive(Debug, Serialize, Type)]
pub struct AgentMaterialItem {
    pub path: String,
    pub shelf: Option<String>,
    pub file_name: String,
    pub extension: String,
    pub is_markdown: bool,
    pub extractable: bool,
    pub size_bytes: u32,
}

#[derive(Debug, Serialize, Type)]
pub struct AgentExtractedMaterial {
    pub path: String,
    pub format: String,
    pub size_bytes: u32,
    pub total_lines: u32,
    pub start_line: u32,
    pub end_line: u32,
    pub truncated: bool,
    pub text: String,
    pub warning: Option<String>,
}

fn parse_web_search_settings(
    value: Option<serde_json::Value>,
) -> Result<AgentWebSearchSettings, AppError> {
    let Some(value) = value else {
        return Ok(AgentWebSearchSettings::default());
    };
    serde_json::from_value(value)
        .map_err(|_| AppError::new(ErrorCode::Parse, "联网搜索配置格式无效，请重新保存。"))
}

fn web_search_status(
    mut cfg: AgentWebSearchSettings,
) -> Result<AgentWebSearchSettingsStatus, AppError> {
    cfg.endpoint = match cfg.provider {
        AgentWebSearchProvider::Custom => cfg.endpoint.trim().to_owned(),
        _ => String::new(),
    };
    cfg.max_results = cfg.max_results.clamp(1, 10);
    cfg.timeout_seconds = cfg.timeout_seconds.clamp(5, 60);
    if cfg.provider == AgentWebSearchProvider::Custom && !cfg.endpoint.is_empty() {
        zembla_llm_proxy::validate_custom_endpoint(&cfg.endpoint)?;
    }
    let proxy_provider: zembla_llm_proxy::WebSearchProvider = cfg.provider.into();
    let has_key = if cfg.provider == AgentWebSearchProvider::Custom && cfg.endpoint.is_empty() {
        false
    } else {
        zembla_llm_proxy::has_provider_web_search_key(proxy_provider, &cfg.endpoint)?
    };
    let key_required = zembla_llm_proxy::web_search_key_required(proxy_provider, &cfg.endpoint);
    Ok(AgentWebSearchSettingsStatus {
        settings: cfg,
        has_key,
        key_required,
    })
}

#[tauri::command]
#[specta::specta]
pub async fn agent_get_web_search_settings(
    app: AppHandle,
    services: State<'_, WorkServices>,
) -> Result<AgentWebSearchSettingsStatus, AppError> {
    let store = settings(&app, &services)?;
    blocking(move || web_search_status(parse_web_search_settings(store.web_search_config()?)?))
        .await
}

#[tauri::command]
#[specta::specta]
pub async fn agent_save_web_search_settings(
    app: AppHandle,
    services: State<'_, WorkServices>,
    input: AgentWebSearchSettings,
) -> Result<AgentWebSearchSettingsStatus, AppError> {
    let store = settings(&app, &services)?;
    blocking(move || {
        if input.provider == AgentWebSearchProvider::Custom && input.endpoint.trim().is_empty() {
            return Err(AppError::new(
                ErrorCode::Parse,
                "选择自定义接口时请填写搜索服务地址。",
            ));
        }
        let status = web_search_status(input)?;
        let value = serde_json::to_value(&status.settings)
            .map_err(|_| AppError::new(ErrorCode::Internal, "无法编码联网搜索设置。"))?;
        store.set_web_search_config(value)?;
        Ok(status)
    })
    .await
}

#[tauri::command]
#[specta::specta]
pub async fn agent_save_web_search_key(
    provider: AgentWebSearchProvider,
    endpoint: String,
    key: String,
) -> Result<bool, AppError> {
    blocking(move || {
        zembla_llm_proxy::save_provider_web_search_key(provider.into(), &endpoint, key)?;
        Ok(true)
    })
    .await
}

#[tauri::command]
#[specta::specta]
pub async fn agent_web_search(
    app: AppHandle,
    services: State<'_, WorkServices>,
    work_id: Option<String>,
    query: String,
    max_results: Option<u32>,
) -> Result<AgentWebSearchResult, AppError> {
    let store = settings(&app, &services)?;
    let manager = services.manager.clone();
    let cfg = blocking(move || {
        if let Some(wid) = work_id {
            let guard = manager.lock().map_err(|_| busy())?;
            active(&guard, &wid)?;
            let parsed = parse_web_search_settings(store.web_search_config()?)?;
            if !parsed.enabled {
                return Err(AppError::new(
                    ErrorCode::Auth,
                    "联网考据未启用，请先在「设置 → 联网考据」中开启。",
                ));
            }
            Ok(parsed)
        } else {
            parse_web_search_settings(store.web_search_config()?)
        }
    })
    .await?;

    let proxy_cfg = zembla_llm_proxy::WebSearchConfig {
        provider: cfg.provider.into(),
        endpoint: cfg.endpoint,
        max_results: cfg.max_results.clamp(1, 10),
        timeout_seconds: cfg.timeout_seconds.clamp(5, 60),
    };
    let output = zembla_llm_proxy::web_search(&proxy_cfg, &query, max_results).await?;
    Ok(AgentWebSearchResult {
        query: output.query,
        provider: output.provider.into(),
        items: output
            .items
            .into_iter()
            .map(|item| AgentWebSearchItem {
                title: item.title,
                url: item.url,
                snippet: item.snippet,
            })
            .collect(),
    })
}

#[tauri::command]
#[specta::specta]
pub async fn agent_web_fetch(
    app: AppHandle,
    services: State<'_, WorkServices>,
    work_id: String,
    url: String,
    max_chars: Option<u32>,
) -> Result<AgentWebFetchResult, AppError> {
    let store = settings(&app, &services)?;
    let manager = services.manager.clone();
    let timeout_seconds = blocking(move || {
        let guard = manager.lock().map_err(|_| busy())?;
        active(&guard, &work_id)?;
        let cfg = parse_web_search_settings(store.web_search_config()?)?;
        if !cfg.enabled {
            return Err(AppError::new(
                ErrorCode::Auth,
                "联网考据未启用，请先在「设置 → 联网考据」中开启。",
            ));
        }
        Ok(cfg.timeout_seconds.clamp(5, 60))
    })
    .await?;

    let output = zembla_llm_proxy::web_fetch(&url, max_chars, timeout_seconds).await?;
    Ok(AgentWebFetchResult {
        url: output.url,
        final_url: output.final_url,
        title: output.title,
        content_type: output.content_type,
        text: output.text,
        truncated: output.truncated,
    })
}

#[tauri::command]
#[specta::specta]
pub async fn agent_list_materials(
    services: State<'_, WorkServices>,
    work_id: String,
    shelf: Option<String>,
) -> Result<Vec<AgentMaterialItem>, AppError> {
    let manager = services.manager.clone();
    blocking(move || {
        let manager = manager.lock().map_err(|_| busy())?;
        let (work, root) = active(&manager, &work_id)?;
        let items = agent::materials::list_materials(&root, work.manifest(), shelf.as_deref())?;
        let hidden = zembla_storage::attachment::legacy_uploads(
            &root,
            work.db(),
            &work.manifest().groups.materials,
        )?;
        Ok(items
            .into_iter()
            .filter(|item| !hidden.contains(&item.path))
            .map(|item| AgentMaterialItem {
                path: item.path.to_string(),
                shelf: item.shelf,
                file_name: item.file_name,
                extension: item.extension,
                is_markdown: item.is_markdown,
                extractable: item.extractable,
                size_bytes: u32::try_from(item.size_bytes).unwrap_or(u32::MAX),
            })
            .collect())
    })
    .await
}

#[tauri::command]
#[specta::specta]
pub async fn agent_extract_material(
    services: State<'_, WorkServices>,
    work_id: String,
    path: String,
    start_line: Option<u32>,
    end_line: Option<u32>,
) -> Result<AgentExtractedMaterial, AppError> {
    let manager = services.manager.clone();
    blocking(move || {
        let manager = manager.lock().map_err(|_| busy())?;
        let (work, root) = active(&manager, &work_id)?;
        let extracted = agent::materials::extract_reference(
            &root,
            work.manifest(),
            &path,
            start_line,
            end_line,
        )?;
        Ok(AgentExtractedMaterial {
            path,
            format: extracted.format,
            size_bytes: u32::try_from(extracted.size_bytes).unwrap_or(u32::MAX),
            total_lines: extracted.total_lines,
            start_line: extracted.start_line,
            end_line: extracted.end_line,
            truncated: extracted.truncated,
            text: extracted.text,
            warning: extracted.warning,
        })
    })
    .await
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

    #[test]
    fn vision_flag_defaults_to_false_and_roundtrips() {
        let legacy = parse_providers(Some(serde_json::json!({
            "provider": "compatible",
            "base_url": "https://example.com/v1",
            "model": "writing",
        })))
        .unwrap();
        let legacy_value = serde_json::to_value(&legacy[0]).unwrap();
        assert_eq!(legacy_value["advanced"]["supports_vision"], false);
        let enabled = parse_providers(Some(serde_json::json!({
            "provider": "compatible",
            "base_url": "https://example.com/v1",
            "model": "writing",
            "advanced": {
                "temperature": null,
                "max_output_tokens": null,
                "timeout_seconds": 90,
                "supports_vision": true
            }
        })))
        .unwrap();
        let enabled_value = serde_json::to_value(&enabled[0]).unwrap();
        assert_eq!(enabled_value["advanced"]["supports_vision"], true);
    }
}

#[derive(Debug, Deserialize, Type)]
#[serde(rename_all = "snake_case")]
pub enum ProviderAction {
    Disable,
    Enable,
    Prefer,
    Remove,
}

#[tauri::command]
#[specta::specta]
pub async fn agent_manage_provider(
    app: AppHandle,
    services: State<'_, WorkServices>,
    profile_id: String,
    expected_endpoint: String,
    action: ProviderAction,
) -> Result<(), AppError> {
    let store = settings(&app, &services)?;
    blocking(move || {
        store.update_harness_config(|previous| {
            let mut providers = parse_providers(previous)?;
            let i = providers
                .iter()
                .position(|item| item.id == profile_id)
                .ok_or_else(|| AppError::new(ErrorCode::NotFound, "找不到该服务商。"))?;
            let item = &providers[i];
            check_endpoint(&item.config(&item.model)?, &expected_endpoint)?;
            match action {
                ProviderAction::Disable => {
                    providers[i].disabled = true;
                    providers[i].preferred = false;
                }
                ProviderAction::Enable => providers[i].disabled = false,
                ProviderAction::Prefer => {
                    if item.disabled {
                        return Err(AppError::new(ErrorCode::Parse, "请先启用此服务商。"));
                    }
                    for provider in &mut providers {
                        provider.preferred = provider.id == profile_id;
                    }
                }
                ProviderAction::Remove => {
                    zembla_llm_proxy::clear_key(
                        item.provider.into(),
                        &item.base_url,
                        credential_profile(&item.id)?,
                    )?;
                    providers.remove(i);
                }
            }
            serde_json::to_value(providers)
                .map_err(|_| AppError::new(ErrorCode::Internal, "无法保存模型设置。"))
        })
    })
    .await
}

#[tauri::command]
#[specta::specta]
pub async fn agent_clear_key(
    profile_id: String,
    provider: AgentProvider,
    base_url: String,
) -> Result<(), AppError> {
    blocking(move || {
        Ok(zembla_llm_proxy::clear_key(
            provider.into(),
            &base_url,
            credential_profile(&profile_id)?,
        )?)
    })
    .await
}

#[tauri::command]
#[specta::specta]
pub async fn agent_clear_web_search_key(
    provider: AgentWebSearchProvider,
    endpoint: String,
) -> Result<(), AppError> {
    blocking(move || {
        Ok(zembla_llm_proxy::clear_search_key(
            provider.into(),
            &endpoint,
        )?)
    })
    .await
}

#[cfg(test)]
mod effort_tests {
    use super::*;

    #[test]
    fn overrides_preserve_other_models_and_reject_stale_endpoints() {
        let original = serde_json::json!({
            "provider":"compatible", "base_url":"https://example.com/v1", "model":"alias"
        });
        let endpoint = "https://example.com/v1/chat/completions";
        let save = |old, model: &str, levels| {
            update_effort_override(Some(old), "legacy", endpoint, model.into(), levels)
        };
        let first = save(original, "alias", Some(vec!["high".into()])).unwrap();
        let both = save(first, "second", Some(vec![])).unwrap();
        assert_eq!(both[0]["effort_overrides"][0]["levels"][0], "high");
        assert!(
            update_effort_override(
                Some(both.clone()),
                "legacy",
                "https://old.example.com",
                "alias".into(),
                None
            )
            .is_err()
        );
        for bad in [
            vec!["unknown".into()],
            vec!["default".into()],
            vec!["low".into(), "low".into()],
        ] {
            assert!(save(both.clone(), "alias", Some(bad)).is_err());
        }
        let restored = save(both, "alias", None).unwrap();
        let entries = &parse_providers(Some(restored)).unwrap()[0].effort_overrides;
        assert_eq!(entries.len(), 1);
        assert_eq!(entries[0].model, "second");
        assert!(entries[0].levels.is_empty());
    }

    #[test]
    fn model_overrides_resolve_per_model_and_fallback_to_provider_default() {
        let settings = AgentSettings {
            provider: AgentProvider::Compatible,
            base_url: "https://example.com/v1".into(),
            model: "gemini-2.5-pro".into(),
            extra_models: vec!["deepseek-chat".into()],
            advanced: AgentAdvanced {
                temperature: Some(0.5),
                max_output_tokens: Some(4096),
                timeout_seconds: 90,
                context_window_tokens: Some(64_000),
                auto_compact_threshold: Some(82),
                supports_vision: false,
            },
            model_overrides: vec![ModelAdvancedOverride {
                model: "gemini-2.5-pro".into(),
                advanced: AgentAdvanced {
                    temperature: Some(0.9),
                    max_output_tokens: Some(16_384),
                    timeout_seconds: 120,
                    context_window_tokens: Some(1_048_576),
                    auto_compact_threshold: Some(88),
                    supports_vision: true,
                },
                vision_mode: Some(VisionMode::Enabled),
            }],
            ..AgentSettings::default()
        };

        let gemini = settings.effective_advanced("gemini-2.5-pro");
        assert_eq!(gemini.context_window_tokens, Some(1_048_576));
        assert!(gemini.supports_vision);
        assert_eq!(gemini.timeout_seconds, 120);

        let deepseek = settings.effective_advanced("deepseek-chat");
        assert_eq!(deepseek.context_window_tokens, Some(64_000));
        assert!(!deepseek.supports_vision);
        assert_eq!(deepseek.timeout_seconds, 90);

        assert!(settings.config("gemini-2.5-pro").is_ok());
        assert!(settings.config("deepseek-chat").is_ok());
        let mut invalid = settings.clone();
        invalid.model_overrides[0].advanced.timeout_seconds = 5;
        assert!(invalid.config("gemini-2.5-pro").is_err());
        assert!(invalid.config("deepseek-chat").is_ok());
    }

    #[test]
    fn model_override_vision_mode_supports_legacy_and_roundtrips() {
        let legacy: ModelAdvancedOverride = serde_json::from_value(serde_json::json!({
            "model": "gpt-5.4",
            "advanced": {
                "temperature": null,
                "max_output_tokens": null,
                "timeout_seconds": 90,
                "supports_vision": true
            }
        }))
        .unwrap();
        assert_eq!(legacy.vision_mode, None);
        assert!(legacy.advanced.supports_vision);
        let legacy_json = serde_json::to_value(&legacy).unwrap();
        assert!(legacy_json.get("vision_mode").is_none());

        for (mode, expected) in [
            (VisionMode::Auto, "auto"),
            (VisionMode::Enabled, "enabled"),
            (VisionMode::Disabled, "disabled"),
        ] {
            let entry = ModelAdvancedOverride {
                model: "gemini-4-neon".into(),
                advanced: AgentAdvanced::default(),
                vision_mode: Some(mode),
            };
            let value = serde_json::to_value(&entry).unwrap();
            assert_eq!(value["vision_mode"], expected);
            let decoded: ModelAdvancedOverride = serde_json::from_value(value).unwrap();
            assert_eq!(decoded.vision_mode, Some(mode));
        }
    }
}
