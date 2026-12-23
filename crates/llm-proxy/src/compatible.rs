use crate::{
    Error, Result,
    credentials::read_key,
    diagnostics::{CompletionTrace, HttpAttempt},
};
use reqwest::{
    Client, RequestBuilder, Response, StatusCode, Url, header::CONTENT_TYPE, redirect::Policy,
};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{
    sync::{
        Arc, OnceLock,
        atomic::{AtomicBool, Ordering},
    },
    time::{Duration, Instant},
};
use tokio::sync::Notify;

mod stream;

const MAX_PAYLOAD: usize = 2 * 1024 * 1024;
// Request and response budgets are separate: an SSE stream's wire size also
// contains protocol overhead, so its limit must not be based on total traffic.
pub const MAX_RESPONSE_BYTES: usize = 16 * 1024 * 1024;
const MAX_MODEL_LIST_BYTES: usize = 2 * 1024 * 1024;
const MAX_MULTIMODAL_PAYLOAD: usize = 16 * 1024 * 1024;
const MAX_IMAGE_DATA_URL_BYTES: usize = 2 * 1024 * 1024;
const MAX_ERROR_BODY_BYTES: usize = 4 * 1024;
// The main assistant and delegated assistants validate the same batch size.
const MAX_TOOL_CALLS_PER_STEP: usize = 32;
const MAX_RETRIES: usize = 2;
const MAX_RETRY_AFTER_SECS: u64 = 5;
const IMAGE_DATA_URL_PREFIXES: [&str; 4] = [
    "data:image/png;base64,",
    "data:image/jpeg;base64,",
    "data:image/webp;base64,",
    "data:image/gif;base64,",
];

/// 跨任务协作式取消令牌，用于在用户停止生成时立刻断开底层 HTTP 请求。
#[derive(Clone, Default)]
pub struct CancelToken {
    flag: Arc<AtomicBool>,
    notify: Arc<Notify>,
}

impl CancelToken {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn cancel(&self) {
        self.flag.store(true, Ordering::SeqCst);
        self.notify.notify_waiters();
    }

    pub fn is_cancelled(&self) -> bool {
        self.flag.load(Ordering::SeqCst)
    }

    pub async fn cancelled(&self) {
        if self.is_cancelled() {
            return;
        }
        let notified = self.notify.notified();
        if self.is_cancelled() {
            return;
        }
        notified.await;
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Provider {
    DeepSeek,
    OpenAi,
    Compatible,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum StreamDelta {
    Text(String),
    Reasoning(String),
    /// Cumulative provider counters (never text or credentials).
    Usage(UsageInfo),
}

pub struct Config {
    provider: Provider,
    pub endpoint: Url,
    model: String,
    options: RequestOptions,
    profile: Option<String>,
}

pub struct RequestOptions {
    temperature: Option<f64>,
    max_output_tokens: Option<u32>,
    timeout: Duration,
}

impl Default for RequestOptions {
    fn default() -> Self {
        Self {
            temperature: None,
            max_output_tokens: None,
            timeout: Duration::from_secs(90),
        }
    }
}

impl RequestOptions {
    pub fn new(
        temperature: Option<f64>,
        max_output_tokens: Option<u32>,
        timeout_seconds: u32,
    ) -> Result<Self> {
        if temperature.is_some_and(|value| !(0.0..=2.0).contains(&value))
            || max_output_tokens.is_some_and(|value| !(1..=1_000_000).contains(&value))
            || !(10..=600).contains(&timeout_seconds)
        {
            return Err(Error::Config("高级参数超出允许范围。".into()));
        }
        Ok(Self {
            temperature,
            max_output_tokens,
            timeout: Duration::from_secs(u64::from(timeout_seconds)),
        })
    }
}

impl Config {
    pub fn new(provider: Provider, base: &str, model: &str) -> Result<Self> {
        let model = model.trim();
        if model.is_empty() || model.len() > 128 || model.chars().any(char::is_control) {
            return Err(Error::Config("请输入模型名称。".into()));
        }
        Ok(Self {
            provider,
            endpoint: Self::endpoint_for(provider, base)?,
            model: model.into(),
            options: RequestOptions::default(),
            profile: None,
        })
    }

    pub fn endpoint_for(provider: Provider, base: &str) -> Result<Url> {
        let base = match provider {
            Provider::DeepSeek => "https://api.deepseek.com",
            Provider::OpenAi => "https://api.openai.com/v1",
            Provider::Compatible => base.trim(),
        };
        if base.len() > 192 {
            return Err(Error::Config("端点地址太长。".into()));
        }
        let mut endpoint =
            Url::parse(base).map_err(|_| Error::Config("请输入有效的 API 地址。".into()))?;
        let loopback = endpoint.host_str().is_some_and(|host| {
            host.eq_ignore_ascii_case("localhost")
                || host
                    .trim_matches(['[', ']'])
                    .parse::<std::net::IpAddr>()
                    .is_ok_and(|ip| ip.is_loopback())
        });
        if !(endpoint.scheme() == "https" || (endpoint.scheme() == "http" && loopback))
            || endpoint.host().is_none()
            || !endpoint.username().is_empty()
            || endpoint.password().is_some()
            || endpoint.query().is_some()
            || endpoint.fragment().is_some()
        {
            return Err(Error::Config(
                "请输入 HTTPS 地址或本机 HTTP 地址，地址中不能包含凭据、查询参数或片段。".into(),
            ));
        }
        let path = endpoint.path().trim_end_matches('/');
        let path = if path.ends_with("/chat/completions") {
            path.to_owned()
        } else {
            format!("{path}/chat/completions")
        };
        endpoint.set_path(&path);
        Ok(endpoint)
    }

    pub fn key_required(&self) -> bool {
        self.endpoint.scheme() != "http"
    }

    pub fn with_options(mut self, options: RequestOptions) -> Self {
        self.options = options;
        self
    }

    pub fn with_profile(mut self, profile: Option<&str>) -> Self {
        self.profile = profile.map(str::to_owned);
        self
    }
}

#[derive(Clone, Copy, Debug, Default, Serialize, PartialEq, Eq)]
pub struct UsageInfo {
    pub prompt_tokens: Option<u32>,
    pub completion_tokens: Option<u32>,
    pub total_tokens: Option<u32>,
    pub cached_tokens: Option<u32>,
}

pub(super) fn saturating_ms(elapsed: Duration) -> u32 {
    u32::try_from(elapsed.as_millis()).unwrap_or(u32::MAX)
}

impl UsageInfo {
    // Some gateways send partial usage in multiple events. A late timing-only
    // or cache-only update must not erase earlier reported counts.
    fn merge(&mut self, next: Self) {
        self.prompt_tokens = next.prompt_tokens.or(self.prompt_tokens);
        self.completion_tokens = next.completion_tokens.or(self.completion_tokens);
        self.total_tokens = next.total_tokens.or(self.total_tokens);
        self.cached_tokens = next.cached_tokens.or(self.cached_tokens);
    }
}

pub(super) fn parse_usage(value: &Value) -> Option<UsageInfo> {
    let usage = value.as_object()?;
    let count = |value: Option<&Value>| {
        value
            .and_then(Value::as_u64)
            .and_then(|n| u32::try_from(n).ok())
    };
    // OpenAI and OpenRouter expose the nested field; DeepSeek reports separate
    // hit and miss counters. They describe the same hits, never add them.
    let deepseek_hit = count(usage.get("prompt_cache_hit_tokens"));
    let cached_tokens = count(
        usage
            .get("prompt_tokens_details")
            .and_then(|d| d.get("cached_tokens")),
    )
    .or(deepseek_hit)
    .or_else(|| count(usage.get("cached_tokens")))
    .or_else(|| {
        count(
            usage
                .get("input_tokens_details")
                .and_then(|d| d.get("cached_tokens")),
        )
    })
    .or_else(|| count(usage.get("cache_read_input_tokens")))
    .or_else(|| count(usage.get("cachedContentTokenCount")));
    // Some OpenAI-compatible bridges forward the underlying usage object.
    // Anthropic's input_tokens is uncached input; Responses' is already inclusive.
    let native_input = count(usage.get("input_tokens")).and_then(|input| {
        if usage.contains_key("cache_read_input_tokens")
            || usage.contains_key("cache_creation_input_tokens")
        {
            input
                .checked_add(count(usage.get("cache_read_input_tokens")).unwrap_or(0))?
                .checked_add(count(usage.get("cache_creation_input_tokens")).unwrap_or(0))
        } else {
            Some(input)
        }
    });
    let prompt_tokens = count(usage.get("prompt_tokens"))
        .or(native_input)
        .or_else(|| count(usage.get("promptTokenCount")))
        .or_else(|| deepseek_hit?.checked_add(count(usage.get("prompt_cache_miss_tokens"))?));
    let completion_tokens = count(usage.get("completion_tokens"))
        .or_else(|| count(usage.get("output_tokens")))
        .or_else(|| {
            count(usage.get("candidatesTokenCount"))?
                .checked_add(count(usage.get("thoughtsTokenCount")).unwrap_or(0))
        });
    let total_tokens =
        count(usage.get("total_tokens")).or_else(|| count(usage.get("totalTokenCount")));
    if [
        prompt_tokens,
        completion_tokens,
        total_tokens,
        cached_tokens,
    ]
    .iter()
    .all(Option::is_none)
    {
        return None;
    }
    Some(UsageInfo {
        prompt_tokens,
        completion_tokens,
        total_tokens,
        cached_tokens,
    })
}

pub(super) fn attach_metrics(
    message_json: &str,
    usage: Option<&UsageInfo>,
    ttft_ms: Option<u32>,
    duration_ms: u32,
    decode_ms: Option<u32>,
) -> Result<String> {
    let mut message: Value = serde_json::from_str(message_json)
        .map_err(|_| Error::Parse("服务商没有返回有效的对话结果。".into()))?;
    if let Some(object) = message.as_object_mut() {
        object.insert(
            "_metrics".into(),
            json!({
                "prompt_tokens": usage.and_then(|u| u.prompt_tokens),
                "completion_tokens": usage.and_then(|u| u.completion_tokens),
                "total_tokens": usage.and_then(|u| u.total_tokens),
                "cached_tokens": usage.and_then(|u| u.cached_tokens),
                "ttft_ms": ttft_ms,
                "duration_ms": duration_ms,
                "decode_ms": decode_ms,
            }),
        );
    }
    Ok(message.to_string())
}

#[derive(Deserialize)]
struct Completion {
    error: Option<Value>,
    #[serde(default)]
    choices: Vec<Choice>,
    #[serde(default)]
    #[serde(alias = "usageMetadata")]
    usage: Option<Value>,
}

#[derive(Deserialize)]
struct Choice {
    finish_reason: String,
    message: Value,
}

/// Chat-compatible providers such as Mistral may use separate typed answer/thought chunks.
fn split_reply_chunks(chunks: &[Value]) -> (String, String) {
    let mut text = String::new();
    let mut thinking = String::new();
    for chunk in chunks {
        match chunk["type"].as_str() {
            Some("text") => text.push_str(chunk["text"].as_str().unwrap_or_default()),
            Some("thinking") => {
                if let Some(parts) = chunk["thinking"].as_array() {
                    for part in parts {
                        if part["type"].as_str() == Some("text") {
                            thinking.push_str(part["text"].as_str().unwrap_or_default());
                        }
                    }
                }
            }
            _ => {}
        }
    }
    (text, thinking)
}

fn parse_completion_with_usage(
    bytes: &[u8],
    secret: Option<&str>,
    mut trace: Option<&mut CompletionTrace>,
) -> Result<(String, Option<UsageInfo>)> {
    let reply: Completion =
        serde_json::from_slice(bytes).map_err(|err| response_parse_error("对话回复", &err))?;
    if let Some(trace) = trace.as_deref_mut() {
        trace.in_progress(None, reply.usage.as_ref(), None, secret);
    }
    if let Some(error) = &reply.error {
        return Err(upstream_error(error, secret));
    }
    let usage = reply.usage.as_ref().and_then(parse_usage);
    let choice = reply
        .choices
        .into_iter()
        .next()
        .ok_or_else(|| Error::Parse("服务商没有返回候选结果。".into()))?;
    let mut message = choice.message;
    if message.get("role").and_then(Value::as_str) != Some("assistant") {
        return Err(Error::Parse("回复角色无效。".into()));
    }
    if let Some(chunks) = message["content"].as_array() {
        let (text, thinking) = split_reply_chunks(chunks);
        message["content"] = json!(text);
        if !thinking.is_empty()
            && message["reasoning_content"]
                .as_str()
                .is_none_or(str::is_empty)
        {
            message["reasoning_content"] = json!(thinking);
        }
    }
    if message["reasoning_content"]
        .as_str()
        .is_none_or(str::is_empty)
        && let Some(reasoning) = message["reasoning"].as_str()
    {
        message["reasoning_content"] = json!(reasoning);
    }
    if let Some(trace) = trace {
        trace.in_progress(
            None,
            reply.usage.as_ref(),
            Some(&choice.finish_reason),
            secret,
        );
    }
    match choice.finish_reason.as_str() {
        "stop" => {
            if let Some(object) = message.as_object_mut() {
                object.remove("tool_calls");
            }
        }
        "tool_calls" => {
            if !message
                .get("tool_calls")
                .and_then(Value::as_array)
                .is_some_and(|calls| !calls.is_empty() && calls.len() <= MAX_TOOL_CALLS_PER_STEP)
            {
                return Err(Error::Parse(format!(
                    "工具调用数量无效，每轮应为 1 至 {MAX_TOOL_CALLS_PER_STEP} 个。"
                )));
            }
        }
        "length" => {
            let has_tool_calls = message
                .get("tool_calls")
                .and_then(Value::as_array)
                .is_some_and(|calls| !calls.is_empty());
            let has_text = message
                .get("content")
                .and_then(Value::as_str)
                .is_some_and(|text| !text.trim().is_empty());
            if has_tool_calls || !has_text {
                return Err(Error::Parse("回复未完整结束，请缩短请求后重试。".into()));
            }
            if let Some(object) = message.as_object_mut() {
                object.remove("tool_calls");
                object.insert("_finish_reason".into(), json!("length"));
            }
        }
        "content_filter" => {
            return Err(Error::Parse(
                "服务商内容过滤器中止了回复（finish_reason=content_filter）。".into(),
            ));
        }
        other => {
            let reason = safe_detail(other, secret).unwrap_or_else(|| "未知".into());
            return Err(Error::Parse(format!(
                "无法处理服务商返回的 finish_reason={reason}。"
            )));
        }
    }
    Ok((message.to_string(), usage))
}

fn parse_completion(bytes: &[u8]) -> Result<String> {
    Ok(parse_completion_with_usage(bytes, None, None)?.0)
}

/// 代理一个模型步骤。正文与思考增量分别以 `StreamDelta` 发送到输出通道。
pub async fn complete(
    config: &Config,
    input: &str,
    effort: &str,
    output: Option<&mut (dyn FnMut(StreamDelta) + Send)>,
) -> Result<String> {
    complete_cancellable(config, input, effort, output, None).await
}

/// 代理一个模型步骤，支持协作式取消、读流空闲超时与瞬时错误退避重试。
pub async fn complete_cancellable(
    config: &Config,
    input: &str,
    effort: &str,
    output: Option<&mut (dyn FnMut(StreamDelta) + Send)>,
    cancel: Option<&CancelToken>,
) -> Result<String> {
    complete_inner(config, input, effort, output, cancel, None).await
}

pub async fn complete_recorded(
    config: &Config,
    input: &str,
    effort: &str,
    output: Option<&mut (dyn FnMut(StreamDelta) + Send)>,
    cancel: Option<&CancelToken>,
    trace: &mut CompletionTrace,
) -> Result<String> {
    complete_inner(config, input, effort, output, cancel, Some(trace)).await
}

async fn complete_inner(
    config: &Config,
    input: &str,
    effort: &str,
    mut output: Option<&mut (dyn FnMut(StreamDelta) + Send)>,
    cancel: Option<&CancelToken>,
    mut trace: Option<&mut CompletionTrace>,
) -> Result<String> {
    if cancel.is_some_and(CancelToken::is_cancelled) {
        return Err(Error::Cancelled);
    }
    let payload_len = input.len();
    let may_contain_image = input.contains("\"image_url\"");
    if payload_len > MAX_MULTIMODAL_PAYLOAD || (!may_contain_image && payload_len > MAX_PAYLOAD) {
        return Err(Error::Config(
            "对话上下文过大，请开启新对话或减少读取内容。".into(),
        ));
    }
    let input: Value =
        serde_json::from_str(input).map_err(|_| Error::Config("对话请求格式无效。".into()))?;
    if !input["messages"]
        .as_array()
        .is_some_and(|messages| !messages.is_empty())
        || !input["tools"].is_array()
    {
        return Err(Error::Config("缺少对话或工具定义。".into()));
    }
    let image_bytes = validate_content_parts(&input["messages"])?;
    if image_bytes == 0 {
        if payload_len > MAX_PAYLOAD {
            return Err(Error::Config(
                "对话上下文过大，请开启新对话或减少读取内容。".into(),
            ));
        }
    } else {
        let text_bytes = payload_len.saturating_sub(image_bytes);
        if text_bytes > MAX_PAYLOAD {
            return Err(Error::Config(
                "对话上下文过大，请开启新对话或减少读取内容。".into(),
            ));
        }
    }
    let mut body = json!({
        "model": config.model,
        "messages": input["messages"],
        "stream": output.is_some(),
    });
    if input["tools"]
        .as_array()
        .is_some_and(|tools| !tools.is_empty())
    {
        body["tools"] = input["tools"].clone();
    }
    apply_reasoning_effort(&mut body, config.provider, &config.endpoint, effort)?;
    if matches!(effort, "default" | "none" | "off") {
        if let Some(temperature) = config.options.temperature {
            body["temperature"] = json!(temperature);
        }
    }
    if let Some(max_output_tokens) = config.options.max_output_tokens {
        let field = if config.provider == Provider::OpenAi {
            "max_completion_tokens"
        } else {
            "max_tokens"
        };
        body[field] = json!(max_output_tokens);
    }
    if output.is_some() {
        body["stream_options"] = json!({"include_usage": true});
    }
    let client = client()?;
    let idle_timeout = config.options.timeout;
    let started = Instant::now();
    let key = request_key(&config.endpoint, config.profile.as_deref())?;
    let secret = key.as_deref().map(String::as_str);
    if let Some(trace) = trace.as_deref_mut() {
        let protocol = match config.provider {
            Provider::OpenAi => "openai",
            Provider::DeepSeek => "deepseek",
            Provider::Compatible => "compatible",
        };
        trace.request(protocol, &body, secret);
    }
    let send = |body: &Value| client.post(config.endpoint.clone()).json(body);
    let first = send_with_retry(
        || send(&body),
        secret,
        idle_timeout,
        cancel,
        trace.as_deref_mut().map(|trace| &mut trace.attempts),
    )
    .await;
    // Compatibility fallback is narrow: never replay an accepted stream, a
    // timeout, auth failure, 429 or an unrelated bad request.
    let response = match first {
        Err(Error::UnsupportedStreamUsage) if body.get("stream_options").is_some() => {
            if let Some(object) = body.as_object_mut() {
                object.remove("stream_options");
            }
            if let Some(diag) = trace.as_deref_mut() {
                diag.request(
                    match config.provider {
                        Provider::OpenAi => "openai",
                        Provider::DeepSeek => "deepseek",
                        Provider::Compatible => "compatible",
                    },
                    &body,
                    secret,
                );
            }
            send_with_retry(
                || send(&body),
                secret,
                idle_timeout,
                cancel,
                trace.as_deref_mut().map(|trace| &mut trace.attempts),
            )
            .await?
        }
        result => result?,
    };
    if response
        .headers()
        .get(CONTENT_TYPE)
        .and_then(|value| value.to_str().ok())
        .is_some_and(|value| value.starts_with("text/event-stream"))
    {
        let mut ignore = |_: StreamDelta| {};
        return stream::read(
            response,
            started,
            idle_timeout,
            cancel,
            output.take().unwrap_or(&mut ignore),
            (secret, trace),
        )
        .await;
    }
    let bytes = read_bytes(
        response,
        idle_timeout,
        cancel,
        MAX_RESPONSE_BYTES,
        "模型回复内容超过安全上限，请将任务分段后重试。",
    )
    .await?;
    let duration_ms = saturating_ms(started.elapsed());
    let (message, usage) = parse_completion_with_usage(&bytes, secret, trace.as_deref_mut())?;
    if let Some(output) = output {
        let parsed: Value = serde_json::from_str(&message)
            .map_err(|_| Error::Parse("服务商没有返回有效的对话结果。".into()))?;
        if let Some(reasoning) = parsed["reasoning_content"].as_str()
            && !reasoning.is_empty()
        {
            output(StreamDelta::Reasoning(reasoning.to_owned()));
        }
        if let Some(text) = parsed["content"].as_str() {
            output(StreamDelta::Text(text.to_owned()));
        }
    }
    let result = attach_metrics(&message, usage.as_ref(), None, duration_ms, None)?;
    if let Some(trace) = trace {
        trace.replace_response(&result, false, secret);
    }
    Ok(result)
}

fn client() -> Result<Client> {
    Client::builder()
        .redirect(Policy::none())
        .connect_timeout(Duration::from_secs(15))
        .build()
        .map_err(|_| Error::Network("无法初始化模型连接。".into()))
}

async fn wait_retry_delay(delay: Duration, cancel: Option<&CancelToken>) -> Result<()> {
    if let Some(token) = cancel {
        tokio::select! {
            () = token.cancelled() => Err(Error::Cancelled),
            () = tokio::time::sleep(delay) => Ok(()),
        }
    } else {
        tokio::time::sleep(delay).await;
        Ok(())
    }
}

fn parse_retry_after(response: &Response) -> Option<Duration> {
    let raw = response
        .headers()
        .get(reqwest::header::RETRY_AFTER)
        .and_then(|value| value.to_str().ok())?
        .trim();
    let secs = raw.parse::<u64>().ok()?;
    Some(Duration::from_secs(secs.clamp(1, MAX_RETRY_AFTER_SECS)))
}

fn response_parse_error(label: &str, err: &serde_json::Error) -> Error {
    // serde's Display can include untrusted text from the response.
    let reason = match err.classify() {
        serde_json::error::Category::Eof => "JSON 被截断",
        serde_json::error::Category::Data => "字段缺失或类型不匹配",
        serde_json::error::Category::Syntax => "JSON 语法错误",
        serde_json::error::Category::Io => "读取失败",
    };
    Error::Parse(format!(
        "{label}第 {} 行第 {} 列，{reason}。",
        err.line(),
        err.column()
    ))
}

fn safe_detail(raw: &str, secret: Option<&str>) -> Option<String> {
    let redacted = match secret.filter(|s| !s.is_empty()) {
        Some(key) => raw.replace(key, "[已隐藏]"),
        None => raw.to_owned(),
    };
    let compact = redacted.split_whitespace().collect::<Vec<_>>().join(" ");
    let lower = compact.to_ascii_lowercase();
    if compact.is_empty() || compact.starts_with('<') {
        return None;
    }
    if [
        "bearer ",
        "sk-",
        "aiza",
        "authorization:",
        "api_key=",
        "api-key:",
        "token=",
    ]
    .iter()
    .any(|s| lower.contains(s))
    {
        return Some("服务商的错误信息可能包含凭据，已隐藏。".into());
    }
    Some(compact.chars().take(320).collect())
}

fn error_detail(error: &Value, secret: Option<&str>) -> Option<String> {
    let mut parts = Vec::new();
    for field in ["status", "status_code", "code", "type"] {
        let value = &error[field];
        let part = if value.is_number() {
            Some(value.to_string())
        } else {
            value.as_str().and_then(|s| safe_detail(s, secret))
        };
        if let Some(part) = part
            && !parts.contains(&part)
        {
            parts.push(part);
        }
    }
    if let Some(message) = error
        .as_str()
        .or_else(|| error["message"].as_str())
        .or_else(|| error["detail"].as_str())
        .and_then(|s| safe_detail(s, secret))
    {
        parts.push(message);
    }
    (!parts.is_empty()).then(|| parts.join(" · "))
}

fn upstream_error(error: &Value, secret: Option<&str>) -> Error {
    let detail = error_detail(error, secret).unwrap_or_else(|| "服务商未返回错误详情。".into());
    Error::Network(format!("模型服务报告错误：{detail}"))
}

fn extract_error_snippet(bytes: &[u8], secret: Option<&str>) -> Option<String> {
    if let Ok(json) = serde_json::from_slice::<Value>(bytes) {
        // Structured OpenAI/Pydantic rejections often keep the offending field
        // separate from their generic message. Do not echo any submitted input.
        let field = |v: &Value| {
            v.as_str().is_some_and(|s| {
                matches!(
                    s,
                    "stream_options" | "stream_options.include_usage" | "include_usage"
                )
            })
        };
        let error = json.get("error").unwrap_or(&json);
        if (field(&error["param"])
            && error["code"].as_str().is_some_and(|s| {
                matches!(
                    s,
                    "unsupported_parameter" | "unknown_parameter" | "unrecognized_parameter"
                )
            }))
            || json["detail"].as_array().is_some_and(|fields| {
                fields.iter().any(|f| {
                    matches!(
                        f["type"].as_str(),
                        Some("extra_forbidden" | "value_error.extra")
                    ) && f["loc"]
                        .as_array()
                        .is_some_and(|path| path.iter().any(field))
                })
            })
        {
            return Some("Unsupported parameter: stream_options".into());
        }
        return error_detail(error, secret);
    }
    let text = String::from_utf8_lossy(bytes);
    // Never echo malformed/truncated JSON containing a request or credentials.
    if text.trim_start().starts_with(['{', '[']) {
        return None;
    }
    safe_detail(&text, secret)
}

#[derive(Deserialize)]
struct ReasoningCatalog {
    providers: Vec<ReasoningProvider>,
}
#[derive(Deserialize)]
struct ReasoningProvider {
    id: String,
    hosts: Vec<String>,
    suffixes: Vec<String>,
    #[serde(default)]
    host_prefix: String,
    levels: Vec<String>,
    extra: Vec<String>,
    wire: String,
}

fn reasoning_provider(
    provider: Provider,
    endpoint: &Url,
) -> Result<Option<&'static ReasoningProvider>> {
    static CATALOG: OnceLock<serde_json::Result<ReasoningCatalog>> = OnceLock::new();
    let catalog = CATALOG
        .get_or_init(|| serde_json::from_str(include_str!("../reasoning-providers.json")))
        .as_ref()
        .map_err(|_| Error::Config("内置推理档位配置无效。".into()))?;
    let host = endpoint
        .host_str()
        .ok_or_else(|| Error::Config("模型端点缺少主机名。".into()))?
        .trim_end_matches('.');
    Ok(catalog.providers.iter().find(|item| match provider {
        Provider::OpenAi => item.id == "openai",
        Provider::DeepSeek => item.id == "deepseek",
        Provider::Compatible => {
            item.hosts.iter().any(|exact| exact == host)
                || (host.starts_with(&item.host_prefix)
                    && item.suffixes.iter().any(|suffix| {
                        host.strip_suffix(suffix)
                            .is_some_and(|prefix| prefix.ends_with('.'))
                    }))
        }
    }))
}

/// Apply the protocol of the configured endpoint, not a guess based on model IDs or aliases.
fn apply_reasoning_effort(
    body: &mut Value,
    provider: Provider,
    endpoint: &Url,
    effort: &str,
) -> Result<()> {
    if !matches!(
        effort,
        "default"
            | "off"
            | "none"
            | "minimal"
            | "low"
            | "medium"
            | "high"
            | "xhigh"
            | "max"
            | "ultra"
    ) {
        return Err(Error::Config("推理强度无效。".into()));
    }
    if effort == "default" {
        // Keep the existing non-thinking default on the built-in DeepSeek route.
        if provider == Provider::DeepSeek {
            body["thinking"] = json!({"type": "disabled"});
        }
        return Ok(());
    }
    let profile = reasoning_provider(provider, endpoint)?;
    if profile.is_some_and(|item| {
        !item
            .levels
            .iter()
            .chain(item.extra.iter())
            .any(|level| level == effort)
    }) {
        return Err(Error::Config("此服务商接口不支持所选推理档位。".into()));
    }
    match profile.map(|item| item.wire.as_str()) {
        Some("thinking_effort") => {
            body["thinking"] =
                json!({"type": if effort == "none" { "disabled" } else { "enabled" }});
            body["reasoning_effort"] = json!(effort);
        }
        Some("ark") => {
            let disabled = effort == "none";
            body["thinking"] = json!({"type": if disabled { "disabled" } else { "enabled" }});
            body["reasoning_effort"] = json!(if disabled { "minimal" } else { effort });
        }
        Some("tencent") => {
            body["reasoning_effort"] = json!(if effort == "none" { "no_think" } else { effort })
        }
        Some("reasoning_object") => body["reasoning"] = json!({"effort": effort}),
        Some("effort") | None => body["reasoning_effort"] = json!(effort),
        _ => return Err(Error::Config("此服务商接口不接收推理档位。".into())),
    }
    Ok(())
}

fn is_context_length_error(status: StatusCode, snippet: &str) -> bool {
    if !matches!(
        status,
        StatusCode::BAD_REQUEST | StatusCode::PAYLOAD_TOO_LARGE | StatusCode::UNPROCESSABLE_ENTITY
    ) {
        return false;
    }
    let lower = snippet.to_ascii_lowercase();
    [
        "context_length_exceeded",
        "maximum context length",
        "context window",
        "too many tokens",
        "token limit",
        "reduce the length",
        "input is too long",
        "prompt is too long",
        "exceeds the maximum",
        "上下文长度",
        "超出最大长度",
    ]
    .iter()
    .any(|needle| lower.contains(needle))
}

async fn read_error_snippet(mut response: Response, secret: Option<&str>) -> Option<String> {
    let mut buf = Vec::new();
    while let Ok(Ok(Some(chunk))) =
        tokio::time::timeout(Duration::from_secs(3), response.chunk()).await
    {
        let remaining = MAX_ERROR_BODY_BYTES.saturating_sub(buf.len());
        if remaining == 0 {
            break;
        }
        buf.extend_from_slice(&chunk[..chunk.len().min(remaining)]);
        if buf.len() >= MAX_ERROR_BODY_BYTES {
            break;
        }
    }
    extract_error_snippet(&buf, secret)
}

fn http_error(status: StatusCode, snippet: Option<String>) -> Error {
    let detail = match snippet {
        Some(text) => format!("HTTP {status} · {text}"),
        None => format!("HTTP {status}"),
    };
    match status {
        StatusCode::UNAUTHORIZED | StatusCode::FORBIDDEN => Error::Auth(detail),
        StatusCode::TOO_MANY_REQUESTS => Error::RateLimit(detail),
        _ if is_context_length_error(status, &detail) => Error::ContextLength(detail),
        _ => Error::Network(detail),
    }
}

fn request_key(
    endpoint: &Url,
    profile: Option<&str>,
) -> Result<Option<zeroize::Zeroizing<String>>> {
    let key = read_key(endpoint, profile)?;
    if key.is_none() && endpoint.scheme() != "http" {
        return Err(Error::Auth("请先在设置中添加此端点的 API Key。".into()));
    }
    Ok(key)
}

async fn send_with_retry(
    build_request: impl Fn() -> RequestBuilder,
    key: Option<&str>,
    idle_timeout: Duration,
    cancel: Option<&CancelToken>,
    mut trace: Option<&mut Vec<HttpAttempt>>,
) -> Result<Response> {
    for attempt in 0..=MAX_RETRIES {
        if cancel.is_some_and(CancelToken::is_cancelled) {
            return Err(Error::Cancelled);
        }
        let mut request = build_request();
        if let Some(key) = key {
            request = request.bearer_auth(key);
        }
        let started = Instant::now();
        let mut record = |outcome, status| {
            if let Some(trace) = trace.as_mut() {
                trace.push(HttpAttempt {
                    duration_ms: saturating_ms(started.elapsed()),
                    status,
                    outcome,
                });
            }
        };
        let send_result = if let Some(token) = cancel {
            tokio::select! {
                () = token.cancelled() => {
                    record("cancelled",None);
                    return Err(Error::Cancelled);
                },
                res = tokio::time::timeout(idle_timeout, request.send()) => res,
            }
        } else {
            tokio::time::timeout(idle_timeout, request.send()).await
        };
        let response = match send_result {
            Ok(Ok(response)) => response,
            Ok(Err(err)) => {
                let is_timeout = err.is_timeout();
                record(
                    if is_timeout {
                        "timeout"
                    } else {
                        "network_error"
                    },
                    None,
                );
                if attempt < MAX_RETRIES && (is_timeout || err.is_connect()) {
                    wait_retry_delay(Duration::from_secs((attempt as u64) + 1), cancel).await?;
                    continue;
                }
                return Err(Error::Network(
                    if is_timeout {
                        "模型请求超时。"
                    } else {
                        "无法连接到配置的模型端点。"
                    }
                    .into(),
                ));
            }
            Err(_) => {
                record("timeout", None);
                if attempt < MAX_RETRIES {
                    wait_retry_delay(Duration::from_secs((attempt as u64) + 1), cancel).await?;
                    continue;
                }
                return Err(Error::Network("模型请求超时。".into()));
            }
        };
        let status = response.status();
        record("http", Some(status.as_u16()));
        if status.is_success() {
            return Ok(response);
        }
        if attempt < MAX_RETRIES
            && matches!(
                status,
                StatusCode::TOO_MANY_REQUESTS
                    | StatusCode::BAD_GATEWAY
                    | StatusCode::SERVICE_UNAVAILABLE
                    | StatusCode::GATEWAY_TIMEOUT
            )
        {
            let delay = parse_retry_after(&response)
                .unwrap_or_else(|| Duration::from_secs((attempt as u64) + 1));
            wait_retry_delay(delay, cancel).await?;
            continue;
        }
        let snippet = read_error_snippet(response, key).await;
        if matches!(
            status,
            StatusCode::BAD_REQUEST | StatusCode::UNPROCESSABLE_ENTITY
        ) && snippet.as_deref().is_some_and(|s| {
            let s = s.to_ascii_lowercase();
            (s.contains("stream_options") || s.contains("include_usage"))
                && [
                    "unsupported",
                    "not supported",
                    "unknown",
                    "unrecognized",
                    "not allowed",
                    "not permitted",
                    "extra inputs",
                    "unexpected",
                    "不支持",
                    "未知参数",
                ]
                .iter()
                .any(|word| s.contains(word))
        }) {
            return Err(Error::UnsupportedStreamUsage);
        }
        return Err(http_error(status, snippet));
    }
    Err(Error::Network("模型请求失败，请稍后重试。".into()))
}

fn validate_content_parts(messages: &Value) -> Result<usize> {
    let Some(array) = messages.as_array() else {
        return Err(Error::Config("缺少对话或工具定义。".into()));
    };
    let mut image_bytes = 0usize;
    for message in array {
        let Some(content) = message.get("content") else {
            continue;
        };
        match content {
            Value::String(_) | Value::Null => {}
            Value::Array(parts) => {
                if parts.is_empty() {
                    return Err(Error::Config("对话消息格式无效。".into()));
                }
                for part in parts {
                    let kind = part.get("type").and_then(Value::as_str).unwrap_or_default();
                    match kind {
                        "text" => {
                            if !part.get("text").is_some_and(Value::is_string) {
                                return Err(Error::Config("对话消息格式无效。".into()));
                            }
                        }
                        "image_url" => {
                            let url = part
                                .get("image_url")
                                .and_then(|value| value.get("url"))
                                .and_then(Value::as_str)
                                .ok_or_else(|| Error::Config("图片内容格式无效。".into()))?;
                            if !is_supported_image_data_url(url) {
                                return Err(Error::Config(
                                    "图片内容只支持 PNG、JPEG、WebP 或 GIF 的 data URL。".into(),
                                ));
                            }
                            if url.len() > MAX_IMAGE_DATA_URL_BYTES {
                                return Err(Error::Config(
                                    "请求中的图片数据过大，请缩小图片或减少图片数量。".into(),
                                ));
                            }
                            image_bytes = image_bytes
                                .checked_add(url.len())
                                .ok_or_else(|| Error::Config("请求中的图片数据过大。".into()))?;
                        }
                        _ => {}
                    }
                }
            }
            _ => return Err(Error::Config("对话消息格式无效。".into())),
        }
    }
    Ok(image_bytes)
}

fn is_supported_image_data_url(url: &str) -> bool {
    IMAGE_DATA_URL_PREFIXES.iter().any(|prefix| {
        url.strip_prefix(prefix).is_some_and(|data| {
            !data.is_empty()
                && data.len() % 4 == 0
                && data
                    .bytes()
                    .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'+' | b'/' | b'='))
        })
    })
}

async fn read_bytes(
    mut response: Response,
    idle_timeout: Duration,
    cancel: Option<&CancelToken>,
    max_bytes: usize,
    too_large: &str,
) -> Result<Vec<u8>> {
    let mut bytes = Vec::new();
    loop {
        let next = if let Some(token) = cancel {
            tokio::select! {
                () = token.cancelled() => return Err(Error::Cancelled),
                res = tokio::time::timeout(idle_timeout, response.chunk()) => res,
            }
        } else {
            tokio::time::timeout(idle_timeout, response.chunk()).await
        };
        let chunk = match next {
            Ok(Ok(Some(chunk))) => chunk,
            Ok(Ok(None)) => break,
            Ok(Err(_)) => return Err(Error::Network("读取模型回复时连接中断。".into())),
            Err(_) => return Err(Error::Network("读取模型回复超时。".into())),
        };
        if chunk.len() > max_bytes.saturating_sub(bytes.len()) {
            return Err(Error::Parse(too_large.into()));
        }
        bytes.extend_from_slice(&chunk);
    }
    Ok(bytes)
}

#[derive(Deserialize)]
struct Models {
    data: Vec<Model>,
}

#[derive(Deserialize)]
struct Model {
    id: String,
}

pub async fn list_models(
    provider: Provider,
    base: &str,
    profile: Option<&str>,
) -> Result<Vec<String>> {
    let endpoint = Config::endpoint_for(provider, base)?;
    let path = endpoint.path().trim_end_matches("/chat/completions");
    let mut url = endpoint.clone();
    url.set_path(&format!("{path}/models"));
    let client = client()?;
    let timeout = Duration::from_secs(30);
    let key = request_key(&endpoint, profile)?;
    let response = send_with_retry(
        || client.get(url.clone()),
        key.as_deref().map(String::as_str),
        timeout,
        None,
        None,
    )
    .await?;
    let bytes = read_bytes(
        response,
        timeout,
        None,
        MAX_MODEL_LIST_BYTES,
        "服务商返回的模型列表过大。",
    )
    .await?;
    let models: Models = serde_json::from_slice(&bytes)
        .map_err(|_| Error::Parse("服务商没有返回有效的模型列表。".into()))?;
    let mut ids: Vec<_> = models
        .data
        .into_iter()
        .map(|model| model.id)
        .filter(|id| !id.trim().is_empty() && id.len() <= 128 && !id.chars().any(char::is_control))
        .collect();
    ids.sort_unstable();
    ids.dedup();
    Ok(ids)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{
        io::{BufRead, BufReader, Read, Write},
        net::TcpListener,
        thread,
    };

    const INPUT: &str = r#"{"messages":[{"role":"user","content":"hello"}],"tools":[]}"#;

    #[test]
    fn reports_http_status_and_provider_code_without_credentials() {
        for status in [
            StatusCode::UNAUTHORIZED,
            StatusCode::FORBIDDEN,
            StatusCode::TOO_MANY_REQUESTS,
            StatusCode::BAD_GATEWAY,
        ] {
            let bytes =
                br#"{"error":{"code":"gateway_denied","message":"denied credential-private"}}"#;
            let snippet = extract_error_snippet(bytes, Some("credential-private"));
            let message = http_error(status, snippet).to_string();
            assert!(message.contains(&format!("HTTP {}", status.as_u16())));
            assert!(message.contains("gateway_denied"));
            assert!(!message.contains("credential-private"));
        }
        assert!(
            !extract_error_snippet(b"Bearer fake-test-token", None)
                .unwrap()
                .contains("fake-test-token")
        );
        let err =
            parse_completion(br#"{"error":{"code":502,"message":"Bad Gateway"}}"#).unwrap_err();
        assert!(err.to_string().contains("502"));
        assert!(err.to_string().contains("Bad Gateway"));
    }

    fn serve_reply(
        content_type: &'static str,
        reply: impl Into<String>,
        streaming: bool,
    ) -> (Config, thread::JoinHandle<()>) {
        let reply = reply.into();
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let addr = listener.local_addr().unwrap();
        let server = thread::spawn(move || {
            let (mut stream, _) = listener.accept().unwrap();
            stream
                .set_read_timeout(Some(Duration::from_secs(5)))
                .unwrap();
            let mut reader = BufReader::new(&stream);
            let mut line = String::new();
            reader.read_line(&mut line).unwrap();
            assert!(line.starts_with("POST /v1/chat/completions "));
            let mut length = 0;
            loop {
                line.clear();
                reader.read_line(&mut line).unwrap();
                if line == "\r\n" || line.is_empty() {
                    break;
                }
                if let Some(value) = line.to_ascii_lowercase().strip_prefix("content-length:") {
                    length = value.trim().parse().unwrap();
                }
                assert!(!line.to_ascii_lowercase().starts_with("authorization:"));
            }
            let mut body = vec![0; length];
            reader.read_exact(&mut body).unwrap();
            let request: Value = serde_json::from_slice(&body).unwrap();
            assert_eq!(request["model"], "demo");
            assert_eq!(request["messages"][0]["content"], "hello");
            assert_eq!(request["stream"], streaming);
            if !streaming {
                assert_eq!(request["temperature"], 0.4);
                assert!(request["max_tokens"] == 1024 || request["max_completion_tokens"] == 1024);
            }
            assert_eq!(
                request["reasoning_effort"].as_str(),
                streaming.then_some("high")
            );
            write!(&mut stream, "HTTP/1.1 200 OK\r\nContent-Type: {content_type}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}", reply.len(), reply).unwrap();
        });
        let config =
            Config::new(Provider::Compatible, &format!("http://{addr}/v1"), "demo").unwrap();
        (config, server)
    }

    #[test]
    fn recognizes_cache_counts_from_supported_wire_formats_without_inventing_a_zero() {
        let nested = parse_usage(&json!({
            "prompt_tokens":200, "prompt_tokens_details":{"cached_tokens":40},
            "prompt_cache_hit_tokens":40, "prompt_cache_miss_tokens":160,
        }))
        .unwrap();
        assert_eq!(nested.cached_tokens, Some(40));
        let deepseek =
            parse_usage(&json!({"prompt_cache_hit_tokens":0, "prompt_cache_miss_tokens":80}))
                .unwrap();
        assert_eq!(
            (deepseek.prompt_tokens, deepseek.cached_tokens),
            (Some(80), Some(0))
        );
        let not_reported =
            parse_usage(&json!({"prompt_tokens":800,"prompt_tokens_details":{}})).unwrap();
        assert_eq!(not_reported.cached_tokens, None);
    }

    #[test]
    fn accepts_compatible_usage_variants_without_double_counting_cache_writes() {
        for (payload, input, output, cached) in [
            (
                json!({"prompt_tokens":500,"completion_tokens":40,"cached_tokens":90}),
                500,
                40,
                90,
            ),
            (
                json!({"input_tokens":100,"output_tokens":40,"cache_read_input_tokens":90,"cache_creation_input_tokens":10}),
                200,
                40,
                90,
            ),
            (
                json!({"input_tokens":500,"output_tokens":40,"input_tokens_details":{"cached_tokens":40}}),
                500,
                40,
                40,
            ),
            (
                json!({"promptTokenCount":500,"candidatesTokenCount":35,"thoughtsTokenCount":5,"cachedContentTokenCount":90}),
                500,
                40,
                90,
            ),
        ] {
            let u = parse_usage(&payload).unwrap();
            assert_eq!(
                (u.prompt_tokens, u.completion_tokens, u.cached_tokens),
                (Some(input), Some(output), Some(cached))
            );
        }
    }

    #[tokio::test]
    async fn compatible_requests_usage_on_wire_and_handles_unsupported_gateways() {
        for mode in [0, 1, 2] {
            let rejects_option = mode != 0;
            let listener = TcpListener::bind("127.0.0.1:0").unwrap();
            let config = Config::new(
                Provider::Compatible,
                &format!("http://{}/v1", listener.local_addr().unwrap()),
                "user-alias",
            )
            .unwrap();
            let server = thread::spawn(move || {
                let (mut socket, _) = listener.accept().unwrap();
                assert_eq!(
                    request_body(&socket)["stream_options"]["include_usage"],
                    true
                );
                if rejects_option {
                    let detail = if mode == 1 {
                        r#"{"error":{"message":"Unsupported parameter: stream_options"}}"#
                    } else {
                        r#"{"detail":[{"loc":["body","stream_options"],"type":"extra_forbidden","msg":"Extra inputs are not permitted","input":{}}]}"#
                    };
                    write!(socket,"HTTP/1.1 400 Bad Request\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{detail}",detail.len()).unwrap();
                    drop(socket);
                    (socket, _) = listener.accept().unwrap();
                    assert!(request_body(&socket).get("stream_options").is_none());
                }
                let mut body = String::from(
                    "data: {\"choices\":[{\"delta\":{\"content\":\"yes\"},\"finish_reason\":\"stop\"}]}\n\n",
                );
                if !rejects_option {
                    body.push_str("data: {\"choices\":[],\"usage\":{\"prompt_tokens\":100,\"completion_tokens\":20,\"cached_tokens\":64}}\n\n");
                }
                body.push_str("data: [DONE]\n\n");
                write!(socket,"HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",body.len()).unwrap();
            });
            let mut streamed = None;
            let raw = complete(
                &config,
                INPUT,
                "default",
                Some(&mut |event| {
                    if let StreamDelta::Usage(u) = event {
                        streamed = Some(u)
                    }
                }),
            )
            .await
            .unwrap();
            server.join().unwrap();
            let reply: Value = serde_json::from_str(&raw).unwrap();
            assert_eq!(reply["content"], "yes");
            assert_eq!(
                reply["_metrics"]["cached_tokens"].as_u64(),
                (!rejects_option).then_some(64)
            );
            assert_eq!(
                streamed.and_then(|u| u.cached_tokens),
                (!rejects_option).then_some(64)
            );
        }
    }

    fn request_body(stream: &std::net::TcpStream) -> Value {
        stream
            .set_read_timeout(Some(Duration::from_secs(5)))
            .unwrap();
        let mut reader = BufReader::new(stream);
        let mut line = String::new();
        reader.read_line(&mut line).unwrap();
        assert!(line.starts_with("POST /v1/chat/completions "));
        let mut len = 0;
        loop {
            line.clear();
            if reader.read_line(&mut line).unwrap() == 0 || line == "\r\n" {
                break;
            }
            if let Some(value) = line.to_ascii_lowercase().strip_prefix("content-length:") {
                len = value.trim().parse().unwrap();
            }
        }
        let mut json = vec![0; len];
        reader.read_exact(&mut json).unwrap();
        serde_json::from_slice(&json).unwrap()
    }

    #[tokio::test]
    async fn records_the_actual_request_and_each_http_retry_without_archiving_headers_or_raw_errors()
     {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let addr = listener.local_addr().unwrap();
        let config = Config::new(
            Provider::Compatible,
            &format!("http://{addr}/v1"),
            "loopback",
        )
        .unwrap()
        .with_options(RequestOptions::new(None, Some(401), 10).unwrap());
        let server = thread::spawn(move || {
            let (mut first, _) = listener.accept().unwrap();
            let body = request_body(&first);
            write!(
                first,
                "HTTP/1.1 503 Service Unavailable\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"
            )
            .unwrap();
            drop(first);
            let (mut second, _) = listener.accept().unwrap();
            assert_eq!(request_body(&second), body);
            let response=json!({"choices":[{"finish_reason":"stop","message":{"role":"assistant","content":"完成"}}],
                "usage":{"prompt_tokens":110,"completion_tokens":77,"prompt_tokens_details":{"cached_tokens":0}}}).to_string();
            write!(second,"HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nX-Provider-Secret: should-not-appear\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{response}",response.len()).unwrap();
            body
        });
        let input=json!({"messages":[{"role":"user","content":"保存正文"}],
            "tools":[{"type":"function","function":{"name":"read_file","parameters":{"type":"object"}}}]}).to_string();
        let mut trace = CompletionTrace::default();
        let output = complete_recorded(&config, &input, "high", None, None, &mut trace)
            .await
            .unwrap();
        let wire = server.join().unwrap();
        let value = serde_json::to_value(trace).unwrap();
        assert_eq!(value["request"], wire);
        assert_eq!(value["request"]["max_tokens"], 401);
        assert_eq!(value["request"]["reasoning_effort"], "high");
        assert_eq!(value["attempts"][0]["status"], 503);
        assert_eq!(value["attempts"][1]["status"], 200);
        assert_eq!(
            value["response"],
            serde_json::from_str::<Value>(&output).unwrap()
        );
        assert_eq!(value["response"]["_metrics"]["cached_tokens"], 0);
        assert_eq!(value["response"]["_metrics"]["decode_ms"], Value::Null);
        assert!(value.get("headers").is_none());
        assert!(!value.to_string().contains(&addr.to_string()));
        assert!(!value.to_string().contains("should-not-appear"));
    }

    #[tokio::test]
    async fn cancelled_stream_keeps_partial_content_and_usage_if_reported_before_stop() {
        const TEXT: &str = "先写到这里。";
        for stop_after_text in [false, true] {
            let listener = TcpListener::bind("127.0.0.1:0").unwrap();
            let addr = listener.local_addr().unwrap();
            let config = Config::new(
                Provider::Compatible,
                &format!("http://{addr}/v1"),
                "loopback",
            )
            .unwrap();
            let (usage_seen, allow_text) = std::sync::mpsc::channel();
            let (stop, finished) = std::sync::mpsc::channel();
            let server = thread::spawn(move || {
                let (mut socket, _) = listener.accept().unwrap();
                request_body(&socket);
                write!(socket,"HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nContent-Length: 10240\r\n\r\n").unwrap();
                let usage = json!({"choices":[],"usage":{"prompt_tokens":300,"prompt_cache_hit_tokens":100}});
                write!(socket, "data: {usage}\n\n").unwrap();
                if stop_after_text {
                    // Do not let TCP coalesce the two frames: only publish text
                    // after the client has actually parsed the usage frame.
                    allow_text.recv_timeout(Duration::from_secs(10)).unwrap();
                    let delta =
                        json!({"choices":[{"delta":{"content":TEXT},"finish_reason":null}]});
                    write!(socket, "data: {delta}\n\n").unwrap();
                }
                // Keep the unfinished response open until the client cancels it.
                finished.recv_timeout(Duration::from_secs(10)).unwrap();
            });
            let token = CancelToken::new();
            let mut trace = CompletionTrace::default();
            let mut received = Vec::new();
            let result = complete_recorded(
                &config,
                INPUT,
                "high",
                Some(&mut |event| {
                    match &event {
                        StreamDelta::Usage(_) if stop_after_text => usage_seen.send(()).unwrap(),
                        StreamDelta::Usage(_) | StreamDelta::Text(_) => token.cancel(),
                        StreamDelta::Reasoning(_) => {}
                    }
                    received.push(event);
                }),
                Some(&token),
                &mut trace,
            )
            .await;
            stop.send(()).unwrap();
            server.join().unwrap();
            assert!(matches!(result, Err(Error::Cancelled)));
            let mut expected = vec![StreamDelta::Usage(UsageInfo {
                prompt_tokens: Some(300),
                cached_tokens: Some(100),
                ..UsageInfo::default()
            })];
            if stop_after_text {
                expected.push(StreamDelta::Text(TEXT.into()));
            }
            assert_eq!(received, expected);
            let value = serde_json::to_value(trace).unwrap();
            assert_eq!(value["partial"], true);
            assert_eq!(
                value["response"]["content"],
                if stop_after_text { TEXT } else { "" }
            );
            assert_eq!(value["usage"]["prompt_cache_hit_tokens"], 100);
            assert!(value["finish_reason"].is_null());
        }
    }

    #[test]
    fn reads_structured_thinking_and_answer_from_chat_completions() {
        let payload = json!({"choices":[{"finish_reason":"stop","message":{
            "role":"assistant","content":[
                {"type":"thinking","thinking":[{"type":"text","text":"思考"}]},
                {"type":"text","text":"回答"}
            ]
        }}]});
        let reply: Value =
            serde_json::from_str(&parse_completion(payload.to_string().as_bytes()).unwrap())
                .unwrap();
        assert_eq!(reply["content"], "回答");
        assert_eq!(reply["reasoning_content"], "思考");
    }

    #[test]
    fn routes_effort_by_endpoint_not_model_name() {
        let wire = |base: &str, effort: &str| -> Result<Value> {
            let url = Url::parse(base).unwrap();
            let mut body = json!({"model": "arbitrary-alias"});
            apply_reasoning_effort(&mut body, Provider::Compatible, &url, effort)?;
            Ok(body)
        };
        assert_eq!(
            wire(
                "https://generativelanguage.googleapis.com/v1beta/openai",
                "xhigh"
            )
            .unwrap()["reasoning_effort"],
            "xhigh"
        );
        assert_eq!(
            wire("https://api.openai.com/v1", "max").unwrap()["reasoning_effort"],
            "max"
        );
        assert!(wire("https://api.anthropic.com/v1", "high").is_err());
        assert_eq!(
            wire("https://openrouter.ai/api/v1", "high").unwrap()["reasoning"]["effort"],
            "high"
        );
        let ark = wire("https://ark.cn-beijing.volces.com/api/v3", "none").unwrap();
        assert_eq!(ark["thinking"]["type"], "disabled");
        assert_eq!(ark["reasoning_effort"], "minimal");
        assert_eq!(
            wire("https://tokenhub.tencentmaas.com/v1", "none").unwrap()["reasoning_effort"],
            "no_think"
        );
        assert_eq!(
            wire("https://api.deepseek.com", "high").unwrap()["thinking"]["type"],
            "enabled"
        );
        assert!(wire("https://api.deepseek.com", "medium").is_err());
        let unknown = wire("https://openrouter.ai.example.com/v1", "high").unwrap();
        assert!(unknown.get("reasoning").is_none());
        assert_eq!(unknown["reasoning_effort"], "high");
        assert!(
            wire("https://openrouter.ai/api/v1", "default")
                .unwrap()
                .get("reasoning")
                .is_none()
        );
    }

    #[tokio::test]
    async fn sends_chat_completions_to_the_configured_local_endpoint() {
        let (config, server) = serve_reply(
            "application/json",
            r#"{"choices":[{"finish_reason":"stop","message":{"role":"assistant","content":"ok"}}],"usage":{"prompt_tokens":200,"completion_tokens":50,"total_tokens":250,"prompt_tokens_details":{"cached_tokens":150}}}"#,
            false,
        );
        let config = config.with_options(RequestOptions::new(Some(0.4), Some(1024), 120).unwrap());
        let reply = complete(&config, INPUT, "default", None).await.unwrap();
        let parsed: Value = serde_json::from_str(&reply).unwrap();
        assert_eq!(parsed["content"], "ok");
        assert_eq!(parsed["_metrics"]["prompt_tokens"], 200);
        assert_eq!(parsed["_metrics"]["completion_tokens"], 50);
        assert_eq!(parsed["_metrics"]["cached_tokens"], 150);
        assert!(parsed["_metrics"]["duration_ms"].is_number());
        server.join().unwrap();
    }

    #[tokio::test]
    async fn discovers_available_models_without_changing_the_base_path() {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let addr = listener.local_addr().unwrap();
        let server = thread::spawn(move || {
            let (mut stream, _) = listener.accept().unwrap();
            stream
                .set_read_timeout(Some(Duration::from_secs(5)))
                .unwrap();
            let mut request = String::new();
            let mut reader = BufReader::new(&stream);
            reader.read_line(&mut request).unwrap();
            assert!(request.starts_with("GET /gateway/v1/models "));
            loop {
                request.clear();
                reader.read_line(&mut request).unwrap();
                if request == "\r\n" || request.is_empty() {
                    break;
                }
            }
            let reply = r#"{"data":[{"id":"zeta"},{"id":"alpha"},{"id":"alpha"},{"id":""}]}"#;
            write!(stream, "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{reply}", reply.len()).unwrap();
        });
        let ids = list_models(
            Provider::Compatible,
            &format!("http://{addr}/gateway/v1/chat/completions"),
            None,
        )
        .await
        .unwrap();
        assert_eq!(ids, ["alpha", "zeta"]);
        server.join().unwrap();
    }

    #[tokio::test]
    async fn reads_events_and_emits_visible_reply_over_the_stream() {
        let response = concat!(
            "data: {\"choices\":[{\"delta\":{\"reasoning_content\":\"先想一下\"},\"finish_reason\":null}]}\n\n",
            "data: {\"choices\":[{\"delta\":{\"content\":\"你\"},\"finish_reason\":null}]}\r\n\r\n",
            "data: {\"choices\":[{\"delta\":{\"content\":\"好\"},\"finish_reason\":null}]}\n\n",
            "data: {\"choices\":[{\"delta\":{},\"finish_reason\":\"stop\"}]}\n\n",
            "data: [DONE]\n\n",
        );
        let (config, server) = serve_reply("text/event-stream; charset=utf-8", response, true);
        let mut events = Vec::new();
        let reply = complete(
            &config,
            INPUT,
            "high",
            Some(&mut |delta| events.push(delta)),
        )
        .await
        .unwrap();
        assert_eq!(
            events,
            [
                StreamDelta::Reasoning("先想一下".into()),
                StreamDelta::Text("你".into()),
                StreamDelta::Text("好".into()),
            ]
        );
        assert_eq!(
            serde_json::from_str::<Value>(&reply).unwrap()["content"],
            "你好"
        );
        server.join().unwrap();
    }

    #[tokio::test]
    async fn handles_final_sse_line_without_separator_and_surfaces_midstream_error() {
        for (last, ok) in [
            (r#"{"choices":[{"delta":{},"finish_reason":"stop"}]}"#, true),
            (
                r#"{"error":{"message":"Gateway failed","code":502}}"#,
                false,
            ),
        ] {
            let response = format!(
                "data: {{\"choices\":[{{\"delta\":{{\"content\":\"ok\"}}}}]}}\n\ndata: {last}"
            );
            let (config, server) = serve_reply("text/event-stream", response, true);
            let result = complete(&config, INPUT, "high", Some(&mut |_| {})).await;
            server.join().unwrap();
            if ok {
                assert_eq!(
                    serde_json::from_str::<Value>(&result.unwrap()).unwrap()["content"],
                    "ok"
                );
            } else {
                let error = result.unwrap_err().to_string();
                assert!(error.contains("502") && error.contains("Gateway failed"));
            }
        }
    }

    #[tokio::test]
    async fn accepts_deepseek_style_stream_when_wire_overhead_exceeds_old_limit() {
        // DeepSeek sends a JSON envelope for every small delta. The wire size
        // can exceed 2 MiB even when the actual answer is only a few KiB.
        let event = concat!(
            "data: {\"id\":\"chatcmpl-test\",\"object\":\"chat.completion.chunk\",",
            "\"model\":\"deepseek-reasoner\",\"choices\":[{\"index\":0,",
            "\"delta\":{\"reasoning_content\":\"想\",\"content\":null},",
            "\"finish_reason\":null}]}\n\n"
        );
        let mut response = event.repeat(15_000);
        assert!(response.len() > MAX_PAYLOAD);
        response.push_str(concat!(
            "data: {\"choices\":[{\"delta\":{\"content\":\"继续读取\",",
            "\"tool_calls\":[{\"index\":0,\"id\":\"call_1\",",
            "\"function\":{\"name\":\"read_file\",\"arguments\":\"{\\\"path\\\":\\\"chapter.md\\\"}\"}}]},",
            "\"finish_reason\":null}]}\n\n",
            "data: {\"choices\":[{\"delta\":{},\"finish_reason\":\"tool_calls\"}]}\n\n",
            "data: [DONE]\n\n",
        ));
        let (mut config, server) = serve_reply("text/event-stream", response, true);
        config.provider = Provider::DeepSeek;
        let mut reasoning = String::new();
        let reply = complete(
            &config,
            INPUT,
            "high",
            Some(&mut |delta| {
                if let StreamDelta::Reasoning(text) = delta {
                    reasoning.push_str(&text);
                }
            }),
        )
        .await
        .unwrap();
        let parsed: Value = serde_json::from_str(&reply).unwrap();
        assert_eq!(parsed["content"], "继续读取");
        assert_eq!(parsed["reasoning_content"], reasoning);
        assert_eq!(parsed["tool_calls"][0]["function"]["name"], "read_file");
        assert_eq!(
            parsed["tool_calls"][0]["function"]["arguments"],
            r#"{"path":"chapter.md"}"#
        );
        assert_eq!(reasoning.chars().count(), 15_000);
        server.join().unwrap();
    }

    #[tokio::test]
    async fn accepts_large_wire_streams_for_every_provider() {
        let event = concat!(
            "data: {\"id\":\"response-123\",\"object\":\"chat.completion.chunk\",",
            "\"model\":\"example-model\",\"choices\":[{\"index\":0,",
            "\"delta\":{\"content\":\"文\"},\"finish_reason\":null}]}\n\n"
        );
        let mut response = event.repeat(18_000);
        assert!(response.len() > MAX_PAYLOAD);
        response.push_str(concat!(
            "data: {\"choices\":[{\"delta\":{},\"finish_reason\":\"stop\"}]}\n\n",
            "data: {\"choices\":[],\"usage\":{\"prompt_tokens\":123,\"completion_tokens\":18000}}\n\n",
            "data: [DONE]\n\n",
        ));
        for provider in [Provider::DeepSeek, Provider::OpenAi, Provider::Compatible] {
            let (mut config, server) = serve_reply("text/event-stream", response.clone(), true);
            config.provider = provider;
            let mut visible = String::new();
            let reply = complete(
                &config,
                INPUT,
                "high",
                Some(&mut |delta| {
                    if let StreamDelta::Text(text) = delta {
                        visible.push_str(&text);
                    }
                }),
            )
            .await
            .unwrap();
            let parsed: Value = serde_json::from_str(&reply).unwrap();
            assert_eq!(parsed["content"], visible, "{provider:?}");
            assert_eq!(visible.chars().count(), 18_000, "{provider:?}");
            assert_eq!(
                parsed["_metrics"]["completion_tokens"], 18000,
                "{provider:?}"
            );
            server.join().unwrap();
        }
    }

    #[tokio::test]
    async fn accepts_non_streaming_reply_larger_than_old_request_limit() {
        let content = "a".repeat(MAX_PAYLOAD + 1);
        let response = json!({"choices": [{
            "finish_reason": "stop",
            "message": {"role": "assistant", "content": content}
        }]})
        .to_string();
        for provider in [Provider::DeepSeek, Provider::OpenAi, Provider::Compatible] {
            let (mut config, server) = serve_reply("application/json", response.clone(), false);
            config.provider = provider;
            let config =
                config.with_options(RequestOptions::new(Some(0.4), Some(1024), 120).unwrap());
            let reply = complete(&config, INPUT, "default", None).await.unwrap();
            let parsed: Value = serde_json::from_str(&reply).unwrap();
            assert_eq!(
                parsed["content"].as_str().unwrap().len(),
                MAX_PAYLOAD + 1,
                "{provider:?}"
            );
            server.join().unwrap();
        }
    }

    #[test]
    fn normalizes_endpoints_and_rejects_insecure_credentials() {
        let endpoint = Config::new(
            Provider::Compatible,
            "https://example.com/gateway/v1/",
            "demo",
        )
        .unwrap();
        assert_eq!(
            endpoint.endpoint.as_str(),
            "https://example.com/gateway/v1/chat/completions"
        );
        assert!(Config::new(Provider::Compatible, "http://127.0.0.1:1234/v1", "demo").is_ok());
        assert!(Config::new(Provider::Compatible, "http://example.com", "demo").is_err());
        assert!(Config::new(Provider::Compatible, "https://example.com?key=no", "demo").is_err());
    }

    #[test]
    fn refuses_truncated_tool_results() {
        let result = parse_completion(br#"{"choices":[{"finish_reason":"length","message":{"role":"assistant","tool_calls":[{}]}}]}"#);
        assert!(result.is_err());
        let result = parse_completion(br#"{"choices":[{"finish_reason":"stop","message":{"role":"assistant","content":"ok"}}]}"#);
        assert!(result.is_ok());
    }

    #[tokio::test]
    async fn forwards_image_content_parts_to_the_upstream_request() {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let addr = listener.local_addr().unwrap();
        let server = thread::spawn(move || {
            let (mut stream, _) = listener.accept().unwrap();
            stream
                .set_read_timeout(Some(Duration::from_secs(5)))
                .unwrap();
            let mut reader = BufReader::new(&stream);
            let mut line = String::new();
            reader.read_line(&mut line).unwrap();
            assert!(line.starts_with("POST /v1/chat/completions "));
            let mut length = 0;
            loop {
                line.clear();
                reader.read_line(&mut line).unwrap();
                if line == "\r\n" || line.is_empty() {
                    break;
                }
                if let Some(value) = line.to_ascii_lowercase().strip_prefix("content-length:") {
                    length = value.trim().parse().unwrap();
                }
            }
            let mut body = vec![0; length];
            reader.read_exact(&mut body).unwrap();
            let request: Value = serde_json::from_slice(&body).unwrap();
            assert_eq!(request["messages"][0]["content"][0]["type"], "text");
            assert_eq!(request["messages"][0]["content"][1]["type"], "image_url");
            assert_eq!(
                request["messages"][0]["content"][1]["image_url"]["url"],
                "data:image/png;base64,AAAA"
            );
            let reply = r#"{"choices":[{"finish_reason":"stop","message":{"role":"assistant","content":"ok"}}]}"#;
            write!(
                &mut stream,
                "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{reply}",
                reply.len()
            )
            .unwrap();
        });
        let config =
            Config::new(Provider::Compatible, &format!("http://{addr}/v1"), "demo").unwrap();
        let input = r#"{"messages":[{"role":"user","content":[{"type":"text","text":"看图"},{"type":"image_url","image_url":{"url":"data:image/png;base64,AAAA"}}]}],"tools":[]}"#;
        let reply = complete(&config, input, "default", None).await.unwrap();
        assert!(reply.contains("ok"));
        server.join().unwrap();
    }

    #[tokio::test]
    async fn rejects_invalid_or_oversized_image_content_parts_before_request() {
        let config = Config::new(Provider::Compatible, "http://127.0.0.1:9/v1", "demo").unwrap();
        let invalid = r#"{"messages":[{"role":"user","content":[{"type":"image_url","image_url":{"url":"https://example.com/a.png"}}]}],"tools":[]}"#;
        let err = complete(&config, invalid, "default", None)
            .await
            .unwrap_err();
        assert!(err.to_string().contains("图片"), "{}", err);
        let oversized = format!(
            r#"{{"messages":[{{"role":"user","content":[{{"type":"image_url","image_url":{{"url":"data:image/png;base64,{}"}}}}]}}],"tools":[]}}"#,
            "A".repeat(2 * 1024 * 1024)
        );
        let err = complete(&config, &oversized, "default", None)
            .await
            .unwrap_err();
        assert!(err.to_string().contains("图片"), "{}", err);
    }

    #[test]
    fn preserves_text_on_length_truncation_while_rejecting_empty_or_tool_truncation() {
        let text_truncated = parse_completion(
            r#"{"choices":[{"finish_reason":"length","message":{"role":"assistant","content":"雨夜未完的长章正文"}}]}"#.as_bytes(),
        )
        .unwrap();
        let parsed: Value = serde_json::from_str(&text_truncated).unwrap();
        assert_eq!(parsed["content"], "雨夜未完的长章正文");
        assert_eq!(parsed["_finish_reason"], "length");

        assert!(
            parse_completion(
                br#"{"choices":[{"finish_reason":"length","message":{"role":"assistant","content":"   "}}]}"#,
            )
            .is_err()
        );
    }

    #[tokio::test]
    async fn retries_transient_429_and_classifies_context_length_errors() {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let addr = listener.local_addr().unwrap();
        let server = thread::spawn(move || {
            // 第 1 次返回 429，第 2 次返回 200
            for attempt in 0..2 {
                let (mut stream, _) = listener.accept().unwrap();
                stream
                    .set_read_timeout(Some(Duration::from_secs(5)))
                    .unwrap();
                let mut reader = BufReader::new(&stream);
                let mut line = String::new();
                let mut length = 0;
                loop {
                    line.clear();
                    reader.read_line(&mut line).unwrap();
                    if line == "\r\n" || line.is_empty() {
                        break;
                    }
                    if let Some(v) = line.to_ascii_lowercase().strip_prefix("content-length:") {
                        length = v.trim().parse().unwrap();
                    }
                }
                let mut body = vec![0; length];
                reader.read_exact(&mut body).unwrap();
                if attempt == 0 {
                    let err_body = r#"{"error":{"message":"rate limited"}}"#;
                    write!(
                        &mut stream,
                        "HTTP/1.1 429 Too Many Requests\r\nRetry-After: 1\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{err_body}",
                        err_body.len()
                    )
                    .unwrap();
                } else {
                    let ok_body = r#"{"choices":[{"finish_reason":"stop","message":{"role":"assistant","content":"重试成功"}}]}"#;
                    write!(
                        &mut stream,
                        "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{ok_body}",
                        ok_body.len()
                    )
                    .unwrap();
                }
            }
            // 第 3 次返回 400 上下文超长
            let (mut stream, _) = listener.accept().unwrap();
            stream
                .set_read_timeout(Some(Duration::from_secs(5)))
                .unwrap();
            let mut reader = BufReader::new(&stream);
            let mut line = String::new();
            let mut length = 0;
            loop {
                line.clear();
                reader.read_line(&mut line).unwrap();
                if line == "\r\n" || line.is_empty() {
                    break;
                }
                if let Some(v) = line.to_ascii_lowercase().strip_prefix("content-length:") {
                    length = v.trim().parse().unwrap();
                }
            }
            let mut body = vec![0; length];
            reader.read_exact(&mut body).unwrap();
            let ctx_err =
                r#"{"error":{"message":"This model's maximum context length is 128000 tokens."}}"#;
            write!(
                &mut stream,
                "HTTP/1.1 400 Bad Request\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{ctx_err}",
                ctx_err.len()
            )
            .unwrap();
        });

        let config =
            Config::new(Provider::Compatible, &format!("http://{addr}/v1"), "demo").unwrap();
        let reply = complete(&config, INPUT, "default", None).await.unwrap();
        assert!(reply.contains("重试成功"));

        let err = complete(&config, INPUT, "default", None).await.unwrap_err();
        assert!(
            matches!(err, Error::ContextLength(_)),
            "unexpected error: {err}"
        );
        server.join().unwrap();
    }

    #[tokio::test]
    async fn cancels_in_flight_http_request_promptly() {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let addr = listener.local_addr().unwrap();
        let server = thread::spawn(move || {
            if let Ok((stream, _)) = listener.accept() {
                thread::sleep(Duration::from_millis(800));
                drop(stream);
            }
        });
        let config =
            Config::new(Provider::Compatible, &format!("http://{addr}/v1"), "demo").unwrap();
        let token = CancelToken::new();
        let cancel_clone = token.clone();
        tokio::spawn(async move {
            tokio::time::sleep(Duration::from_millis(60)).await;
            cancel_clone.cancel();
        });
        let started = Instant::now();
        let err = complete_cancellable(&config, INPUT, "default", None, Some(&token))
            .await
            .unwrap_err();
        assert!(matches!(err, Error::Cancelled), "unexpected error: {err}");
        assert!(started.elapsed() < Duration::from_millis(600));
        server.join().unwrap();
    }
}
