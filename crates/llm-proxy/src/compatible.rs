use crate::{Error, Result, credentials::read_key};
use reqwest::{
    Client, RequestBuilder, Response, StatusCode, Url, header::CONTENT_TYPE, redirect::Policy,
};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::time::{Duration, Instant};

mod stream;

const MAX_PAYLOAD: usize = 2 * 1024 * 1024;
const MAX_MULTIMODAL_PAYLOAD: usize = 16 * 1024 * 1024;
const MAX_IMAGE_DATA_URL_BYTES: usize = 2 * 1024 * 1024;
const IMAGE_DATA_URL_PREFIXES: [&str; 4] = [
    "data:image/png;base64,",
    "data:image/jpeg;base64,",
    "data:image/webp;base64,",
    "data:image/gif;base64,",
];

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

#[derive(Clone, Debug, Default, Serialize)]
pub(super) struct UsageInfo {
    pub prompt_tokens: Option<u32>,
    pub completion_tokens: Option<u32>,
    pub total_tokens: Option<u32>,
    pub cached_tokens: Option<u32>,
}

fn to_u32(value: Option<u64>) -> Option<u32> {
    value.map(|v| u32::try_from(v).unwrap_or(u32::MAX))
}

pub(super) fn saturating_ms(elapsed: Duration) -> u32 {
    u32::try_from(elapsed.as_millis()).unwrap_or(u32::MAX)
}

pub(super) fn parse_usage(value: &Value) -> Option<UsageInfo> {
    let usage = value.as_object()?;
    let prompt_tokens = to_u32(usage.get("prompt_tokens").and_then(Value::as_u64));
    let completion_tokens = to_u32(usage.get("completion_tokens").and_then(Value::as_u64));
    let total_tokens = to_u32(usage.get("total_tokens").and_then(Value::as_u64));
    let cached_tokens = to_u32(
        usage
            .get("prompt_tokens_details")
            .and_then(|d| d.get("cached_tokens"))
            .and_then(Value::as_u64)
            .or_else(|| usage.get("prompt_cache_hit_tokens").and_then(Value::as_u64)),
    );
    if prompt_tokens.is_none()
        && completion_tokens.is_none()
        && total_tokens.is_none()
        && cached_tokens.is_none()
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
            }),
        );
    }
    Ok(message.to_string())
}

#[derive(Deserialize)]
struct Completion {
    choices: Vec<Choice>,
    #[serde(default)]
    usage: Option<Value>,
}

#[derive(Deserialize)]
struct Choice {
    finish_reason: String,
    message: Value,
}

fn parse_completion_with_usage(bytes: &[u8]) -> Result<(String, Option<UsageInfo>)> {
    let reply: Completion = serde_json::from_slice(bytes)
        .map_err(|_| Error::Parse("服务商没有返回有效的对话结果。".into()))?;
    let usage = reply.usage.as_ref().and_then(parse_usage);
    let choice = reply
        .choices
        .into_iter()
        .next()
        .ok_or_else(|| Error::Parse("服务商没有返回候选结果。".into()))?;
    if !matches!(choice.finish_reason.as_str(), "stop" | "tool_calls") {
        return Err(Error::Parse("回复未完整结束，请缩短请求后重试。".into()));
    }
    let mut message = choice.message;
    if message.get("role").and_then(Value::as_str) != Some("assistant") {
        return Err(Error::Parse("回复角色无效。".into()));
    }
    if choice.finish_reason == "tool_calls" {
        if !message
            .get("tool_calls")
            .and_then(Value::as_array)
            .is_some_and(|calls| !calls.is_empty() && calls.len() <= 8)
        {
            return Err(Error::Parse("工具调用数量无效。".into()));
        }
    } else if let Some(object) = message.as_object_mut() {
        object.remove("tool_calls");
    }
    Ok((message.to_string(), usage))
}

fn parse_completion(bytes: &[u8]) -> Result<String> {
    Ok(parse_completion_with_usage(bytes)?.0)
}

/// 代理一个模型步骤。正文与思考增量分别以 `StreamDelta` 发送到输出通道。
pub async fn complete(
    config: &Config,
    input: &str,
    effort: &str,
    mut output: Option<&mut (dyn FnMut(StreamDelta) + Send)>,
) -> Result<String> {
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
    if !matches!(effort, "default" | "low" | "medium" | "high" | "max") {
        return Err(Error::Config("推理强度无效。".into()));
    }
    let mut effort = effort;
    if config.provider == Provider::DeepSeek {
        body["thinking"] =
            json!({"type": if effort == "default" { "disabled" } else { "enabled" }});
        if effort == "medium" {
            effort = "high";
        }
    } else if config.provider == Provider::OpenAi && effort == "max" {
        effort = "xhigh";
    }
    if effort != "default" {
        body["reasoning_effort"] = json!(effort);
    }
    if effort == "default" {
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
    if output.is_some() && matches!(config.provider, Provider::OpenAi | Provider::DeepSeek) {
        body["stream_options"] = json!({"include_usage": true});
    }
    let client = client(config.options.timeout)?;
    let started = Instant::now();
    let response = send(
        client.post(config.endpoint.clone()).json(&body),
        &config.endpoint,
        config.profile.as_deref(),
    )
    .await?;
    if response
        .headers()
        .get(CONTENT_TYPE)
        .and_then(|value| value.to_str().ok())
        .is_some_and(|value| value.starts_with("text/event-stream"))
    {
        let mut ignore = |_: StreamDelta| {};
        return stream::read(response, started, output.take().unwrap_or(&mut ignore)).await;
    }
    let bytes = read_bytes(response).await?;
    let duration_ms = saturating_ms(started.elapsed());
    let (message, usage) = parse_completion_with_usage(&bytes)?;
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
    attach_metrics(&message, usage.as_ref(), None, duration_ms)
}

fn client(timeout: Duration) -> Result<Client> {
    Client::builder()
        .redirect(Policy::none())
        .connect_timeout(Duration::from_secs(10))
        .timeout(timeout)
        .build()
        .map_err(|_| Error::Network("无法初始化模型连接。".into()))
}

async fn send(
    mut request: RequestBuilder,
    credential_endpoint: &Url,
    profile: Option<&str>,
) -> Result<Response> {
    let key = read_key(credential_endpoint, profile)?;
    if key.is_none() && credential_endpoint.scheme() != "http" {
        return Err(Error::Auth("请先在设置中添加此端点的 API Key。".into()));
    }
    if let Some(key) = key.as_ref() {
        request = request.bearer_auth(key.as_str());
    }
    let response = request.send().await.map_err(|err| {
        Error::Network(
            if err.is_timeout() {
                "模型请求超时。"
            } else {
                "无法连接到配置的模型端点。"
            }
            .into(),
        )
    })?;
    match response.status() {
        StatusCode::UNAUTHORIZED | StatusCode::FORBIDDEN => {
            return Err(Error::Auth("服务商拒绝了此凭据。".into()));
        }
        StatusCode::TOO_MANY_REQUESTS => return Err(Error::RateLimit),
        status if !status.is_success() => {
            return Err(Error::Network(format!(
                "服务商返回 HTTP {}，请检查接口地址、参数和访问权限。",
                status.as_u16()
            )));
        }
        _ => {}
    }
    Ok(response)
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

async fn read_bytes(mut response: Response) -> Result<Vec<u8>> {
    let mut bytes = Vec::new();
    while let Some(chunk) = response
        .chunk()
        .await
        .map_err(|_| Error::Network("读取模型回复时连接中断。".into()))?
    {
        if bytes.len() + chunk.len() > MAX_PAYLOAD {
            return Err(Error::Parse("模型回复过大。".into()));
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
    let client = client(Duration::from_secs(30))?;
    let response = send(client.get(url), &endpoint, profile).await?;
    let bytes = read_bytes(response).await?;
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

    fn serve_reply(
        content_type: &'static str,
        reply: &'static str,
        streaming: bool,
    ) -> (Config, thread::JoinHandle<()>) {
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
                assert_eq!(request["max_tokens"], 1024);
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
}
