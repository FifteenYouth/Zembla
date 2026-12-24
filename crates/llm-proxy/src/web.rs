use crate::{
    Error, Result,
    credentials::{has_web_search_key, read_web_search_key, save_web_search_key},
};
use reqwest::{Client, Response, StatusCode, Url, redirect::Policy};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{
    net::{IpAddr, Ipv4Addr, Ipv6Addr},
    time::Duration,
};

const MAX_WEB_PAYLOAD: usize = 2 * 1024 * 1024;
const USER_AGENT: &str = concat!(
    "Zembla/",
    env!("CARGO_PKG_VERSION"),
    " (+https://github.com/FifteenYouth/Zembla)"
);

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum WebSearchProvider {
    DuckDuckGo,
    Tavily,
    Brave,
    Custom,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct WebSearchConfig {
    pub provider: WebSearchProvider,
    pub endpoint: String,
    pub max_results: u32,
    pub timeout_seconds: u32,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct WebSearchItem {
    pub title: String,
    pub url: String,
    pub snippet: String,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct WebSearchOutput {
    pub query: String,
    pub provider: WebSearchProvider,
    pub items: Vec<WebSearchItem>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct WebFetchOutput {
    pub url: String,
    pub final_url: String,
    pub title: Option<String>,
    pub content_type: String,
    pub text: String,
    pub truncated: bool,
}

pub fn web_search_key_required(provider: WebSearchProvider, endpoint: &str) -> bool {
    match provider {
        WebSearchProvider::DuckDuckGo => false,
        WebSearchProvider::Tavily | WebSearchProvider::Brave => true,
        WebSearchProvider::Custom => {
            Url::parse(endpoint.trim()).is_ok_and(|url| url.scheme() != "http")
        }
    }
}

pub fn web_search_credential_account(
    provider: WebSearchProvider,
    endpoint: &str,
) -> Result<String> {
    match provider {
        WebSearchProvider::DuckDuckGo => Ok("duck_duck_go".into()),
        WebSearchProvider::Tavily => Ok("tavily:https://api.tavily.com/search".into()),
        WebSearchProvider::Brave => {
            Ok("brave:https://api.search.brave.com/res/v1/web/search".into())
        }
        WebSearchProvider::Custom => {
            let parsed = validate_custom_endpoint(endpoint)?;
            Ok(format!("custom:{}", parsed.as_str()))
        }
    }
}

pub fn has_provider_web_search_key(provider: WebSearchProvider, endpoint: &str) -> Result<bool> {
    if provider == WebSearchProvider::DuckDuckGo {
        return Ok(false);
    }
    let account = web_search_credential_account(provider, endpoint)?;
    has_web_search_key(&account)
}

pub fn save_provider_web_search_key(
    provider: WebSearchProvider,
    endpoint: &str,
    key: String,
) -> Result<()> {
    if provider == WebSearchProvider::DuckDuckGo {
        return Err(Error::Config(
            "DuckDuckGo 默认方式无需配置 API Key。".into(),
        ));
    }
    let account = web_search_credential_account(provider, endpoint)?;
    save_web_search_key(&account, key)
}

fn is_forbidden_ip(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(v4) => is_forbidden_ipv4(v4),
        IpAddr::V6(v6) => is_forbidden_ipv6(v6),
    }
}

fn is_forbidden_ipv4(ip: Ipv4Addr) -> bool {
    ip.is_loopback()
        || ip.is_private()
        || ip.is_link_local()
        || ip.is_multicast()
        || ip.is_broadcast()
        || ip.is_documentation()
        || ip.is_unspecified()
        || (ip.octets()[0] == 100 && (ip.octets()[1] & 0b1100_0000) == 64)
}

fn is_forbidden_ipv6(ip: Ipv6Addr) -> bool {
    if let Some(mapped) = ip.to_ipv4_mapped() {
        return is_forbidden_ipv4(mapped);
    }
    ip.is_loopback()
        || ip.is_unspecified()
        || ip.is_multicast()
        || (ip.segments()[0] & 0xfe00) == 0xfc00
        || (ip.segments()[0] & 0xffc0) == 0xfe80
}

fn is_loopback_host(url: &Url) -> bool {
    url.host_str().is_some_and(|host| {
        host.eq_ignore_ascii_case("localhost")
            || host
                .trim_matches(['[', ']'])
                .parse::<IpAddr>()
                .is_ok_and(|ip| ip.is_loopback())
    })
}

pub fn validate_public_https_url(raw: &str) -> Result<Url> {
    let trimmed = raw.trim();
    if trimmed.is_empty() || trimmed.len() > 2048 || trimmed.chars().any(char::is_control) {
        return Err(Error::Config("请输入有效的公开 HTTPS 网址。".into()));
    }
    let url = Url::parse(trimmed).map_err(|_| Error::Config("网页地址格式无效。".into()))?;
    if url.scheme() != "https" || !url.username().is_empty() || url.password().is_some() {
        return Err(Error::Config(
            "网页抓取仅允许使用不包含账号密码的公开 HTTPS 地址。".into(),
        ));
    }
    let host = url
        .host_str()
        .ok_or_else(|| Error::Config("网页地址缺少有效域名。".into()))?;
    let host_lower = host.trim_end_matches('.').to_ascii_lowercase();
    if host_lower == "localhost"
        || host_lower.ends_with(".localhost")
        || host_lower.ends_with(".local")
        || host_lower.ends_with(".internal")
    {
        return Err(Error::Config("禁止访问本机或内网域名。".into()));
    }
    if let Ok(ip) = host.trim_matches(['[', ']']).parse::<IpAddr>()
        && is_forbidden_ip(ip)
    {
        return Err(Error::Config("禁止访问本机或内网 IP 地址。".into()));
    }
    Ok(url)
}

pub fn validate_custom_endpoint(raw: &str) -> Result<Url> {
    let trimmed = raw.trim();
    if trimmed.is_empty() || trimmed.len() > 256 || trimmed.chars().any(char::is_control) {
        return Err(Error::Config("请输入有效的自定义搜索接口地址。".into()));
    }
    let url = Url::parse(trimmed).map_err(|_| Error::Config("搜索接口地址格式无效。".into()))?;
    let valid_scheme =
        url.scheme() == "https" || (url.scheme() == "http" && is_loopback_host(&url));
    if !valid_scheme
        || url.host().is_none()
        || !url.username().is_empty()
        || url.password().is_some()
    {
        return Err(Error::Config(
            "自定义搜索接口只支持 HTTPS 地址或本机 HTTP 地址。".into(),
        ));
    }
    Ok(url)
}

fn web_client(timeout_seconds: u32) -> Result<Client> {
    let timeout = Duration::from_secs(u64::from(timeout_seconds.clamp(5, 60)));
    Client::builder()
        .redirect(Policy::none())
        .user_agent(USER_AGENT)
        .connect_timeout(Duration::from_secs(10))
        .timeout(timeout)
        .build()
        .map_err(|_| Error::Network("无法初始化联网考据连接。".into()))
}

async fn read_limited_bytes(mut response: Response, max_bytes: usize) -> Result<Vec<u8>> {
    let mut bytes = Vec::new();
    while let Some(chunk) = response
        .chunk()
        .await
        .map_err(|_| Error::Network("读取网页内容时连接中断。".into()))?
    {
        if bytes.len().saturating_add(chunk.len()) > max_bytes {
            bytes.extend_from_slice(&chunk[..max_bytes.saturating_sub(bytes.len())]);
            break;
        }
        bytes.extend_from_slice(&chunk);
    }
    Ok(bytes)
}

pub async fn web_search(
    config: &WebSearchConfig,
    query: &str,
    max_results: Option<u32>,
) -> Result<WebSearchOutput> {
    let query = query.trim();
    let query_chars = query.chars().count();
    if query_chars == 0 || query_chars > 300 || query.chars().any(char::is_control) {
        return Err(Error::Config("搜索关键词须为 1–300 个可见字符。".into()));
    }
    let limit = max_results.unwrap_or(config.max_results).clamp(1, 10) as usize;
    let client = web_client(config.timeout_seconds)?;

    let items = match config.provider {
        WebSearchProvider::DuckDuckGo => search_duckduckgo(&client, query, limit).await?,
        WebSearchProvider::Tavily => search_tavily(&client, query, limit).await?,
        WebSearchProvider::Brave => search_brave(&client, query, limit).await?,
        WebSearchProvider::Custom => search_custom(&client, &config.endpoint, query, limit).await?,
    };

    Ok(WebSearchOutput {
        query: query.to_owned(),
        provider: config.provider,
        items,
    })
}

async fn check_status(response: Response, auth_error: &str) -> Result<Response> {
    match response.status() {
        StatusCode::UNAUTHORIZED | StatusCode::FORBIDDEN => Err(Error::Auth(auth_error.into())),
        StatusCode::TOO_MANY_REQUESTS => Err(Error::RateLimit("HTTP 429 Too Many Requests".into())),
        status if !status.is_success() => Err(Error::Network(format!(
            "远端服务返回 HTTP {}，请稍后重试或检查接口配置。",
            status.as_u16()
        ))),
        _ => Ok(response),
    }
}

async fn search_duckduckgo(
    client: &Client,
    query: &str,
    limit: usize,
) -> Result<Vec<WebSearchItem>> {
    let url = Url::parse_with_params("https://html.duckduckgo.com/html/", &[("q", query)])
        .map_err(|_| Error::Config("无法构造搜索请求地址。".into()))?;
    let response = client
        .get(url)
        .header("Accept", "text/html,application/xhtml+xml")
        .send()
        .await
        .map_err(map_request_err)?;
    let response = check_status(response, "DuckDuckGo 搜索拒绝访问。").await?;
    let bytes = read_limited_bytes(response, MAX_WEB_PAYLOAD).await?;
    let html = String::from_utf8_lossy(&bytes);
    Ok(parse_duckduckgo_html(&html, limit))
}

async fn search_tavily(client: &Client, query: &str, limit: usize) -> Result<Vec<WebSearchItem>> {
    let account = web_search_credential_account(WebSearchProvider::Tavily, "")?;
    let key = read_web_search_key(&account)?
        .ok_or_else(|| Error::Auth("请先在设置中配置 Tavily API Key。".into()))?;
    let response = client
        .post("https://api.tavily.com/search")
        .json(&json!({
            "api_key": key.as_str(),
            "query": query,
            "max_results": limit,
            "search_depth": "basic",
            "include_answer": false,
        }))
        .send()
        .await
        .map_err(map_request_err)?;
    let response = check_status(response, "Tavily 拒绝了此 API Key。").await?;
    let bytes = read_limited_bytes(response, MAX_WEB_PAYLOAD).await?;
    parse_tavily_json(&bytes, limit)
}

async fn search_brave(client: &Client, query: &str, limit: usize) -> Result<Vec<WebSearchItem>> {
    let account = web_search_credential_account(WebSearchProvider::Brave, "")?;
    let key = read_web_search_key(&account)?
        .ok_or_else(|| Error::Auth("请先在设置中配置 Brave Search API Key。".into()))?;
    let url = Url::parse_with_params(
        "https://api.search.brave.com/res/v1/web/search",
        &[("q", query), ("count", &limit.to_string())],
    )
    .map_err(|_| Error::Config("无法构造 Brave 搜索请求地址。".into()))?;
    let response = client
        .get(url)
        .header("Accept", "application/json")
        .header("X-Subscription-Token", key.as_str())
        .send()
        .await
        .map_err(map_request_err)?;
    let response = check_status(response, "Brave Search 拒绝了此 API Key。").await?;
    let bytes = read_limited_bytes(response, MAX_WEB_PAYLOAD).await?;
    parse_brave_json(&bytes, limit)
}

async fn search_custom(
    client: &Client,
    endpoint: &str,
    query: &str,
    limit: usize,
) -> Result<Vec<WebSearchItem>> {
    let account = web_search_credential_account(WebSearchProvider::Custom, endpoint)?;
    let base = validate_custom_endpoint(endpoint)?;
    let key = read_web_search_key(&account)?;
    let mut request = if base.path().trim_end_matches('/').ends_with("/search") {
        client
            .post(base)
            .json(&json!({ "query": query, "max_results": limit }))
    } else {
        let mut url = base;
        url.query_pairs_mut()
            .append_pair("q", query)
            .append_pair("limit", &limit.to_string());
        client.get(url)
    };
    if let Some(key) = key.as_ref() {
        request = request.bearer_auth(key.as_str());
    }
    let response = request.send().await.map_err(map_request_err)?;
    let response = check_status(response, "自定义搜索接口拒绝了凭据。").await?;
    let bytes = read_limited_bytes(response, MAX_WEB_PAYLOAD).await?;
    parse_custom_json(&bytes, limit)
}

fn map_request_err(err: reqwest::Error) -> Error {
    Error::Network(
        if err.is_timeout() {
            "联网考据请求超时。"
        } else {
            "无法连接到联网考据目标地址。"
        }
        .into(),
    )
}

pub async fn web_fetch(
    raw_url: &str,
    max_chars: Option<u32>,
    timeout_seconds: u32,
) -> Result<WebFetchOutput> {
    let initial = validate_public_https_url(raw_url)?;
    let client = web_client(timeout_seconds)?;
    let mut current = initial.clone();

    let response = {
        let mut hops = 0usize;
        loop {
            let response = client
                .get(current.clone())
                .header(
                    "Accept",
                    "text/html,application/xhtml+xml,text/plain,application/json;q=0.9,*/*;q=0.5",
                )
                .send()
                .await
                .map_err(map_request_err)?;
            if response.status().is_redirection() {
                if hops >= 3 {
                    return Err(Error::Network("网页重定向次数过多，已中止抓取。".into()));
                }
                let Some(location) = response
                    .headers()
                    .get(reqwest::header::LOCATION)
                    .and_then(|value| value.to_str().ok())
                else {
                    return Err(Error::Network("网页返回了无效的重定向响应。".into()));
                };
                let next = current
                    .join(location)
                    .map_err(|_| Error::Config("重定向目标地址无效。".into()))?;
                current = validate_public_https_url(next.as_str())?;
                hops += 1;
                continue;
            }
            break response;
        }
    };

    let response = check_status(response, "目标网页拒绝访问（需要登录或授权）。").await?;
    let content_type = response
        .headers()
        .get(reqwest::header::CONTENT_TYPE)
        .and_then(|value| value.to_str().ok())
        .unwrap_or("text/plain")
        .split(';')
        .next()
        .unwrap_or("text/plain")
        .trim()
        .to_ascii_lowercase();

    let supported = content_type.starts_with("text/")
        || matches!(
            content_type.as_str(),
            "application/json" | "application/xml" | "application/xhtml+xml"
        );
    if !supported {
        return Err(Error::Parse(format!(
            "暂不支持直接抓取 {content_type} 类型的非文本网页。"
        )));
    }

    let bytes = read_limited_bytes(response, MAX_WEB_PAYLOAD).await?;
    let raw_text = String::from_utf8_lossy(&bytes);
    let (title, cleaned) = if content_type.contains("html") {
        extract_html_title_and_text(&raw_text)
    } else {
        (None, normalize_whitespace_lines(&raw_text))
    };

    let limit = max_chars.unwrap_or(12_000).clamp(500, 32_000) as usize;
    let total_chars = cleaned.chars().count();
    let truncated = total_chars > limit;
    let text = if truncated {
        cleaned.chars().take(limit).collect()
    } else {
        cleaned
    };

    Ok(WebFetchOutput {
        url: initial.to_string(),
        final_url: current.to_string(),
        title,
        content_type,
        text,
        truncated,
    })
}

fn parse_tavily_json(bytes: &[u8], limit: usize) -> Result<Vec<WebSearchItem>> {
    let value: Value =
        serde_json::from_slice(bytes).map_err(|_| Error::Parse("Tavily 返回结果无效。".into()))?;
    let results = value
        .get("results")
        .and_then(Value::as_array)
        .ok_or_else(|| Error::Parse("Tavily 未返回搜索结果列表。".into()))?;
    Ok(collect_json_items(results, "content", limit))
}

fn parse_brave_json(bytes: &[u8], limit: usize) -> Result<Vec<WebSearchItem>> {
    let value: Value = serde_json::from_slice(bytes)
        .map_err(|_| Error::Parse("Brave Search 返回结果无效。".into()))?;
    let Some(results) = value
        .get("web")
        .and_then(|web| web.get("results"))
        .and_then(Value::as_array)
    else {
        return Ok(Vec::new());
    };
    Ok(collect_json_items(results, "description", limit))
}

fn parse_custom_json(bytes: &[u8], limit: usize) -> Result<Vec<WebSearchItem>> {
    let value: Value = serde_json::from_slice(bytes)
        .map_err(|_| Error::Parse("自定义搜索接口返回了无效的 JSON。".into()))?;
    let list = value
        .get("results")
        .or_else(|| value.get("items"))
        .or_else(|| value.get("data"))
        .and_then(Value::as_array)
        .ok_or_else(|| Error::Parse("自定义搜索结果缺少 results/items/data 数组。".into()))?;
    Ok(list
        .iter()
        .filter_map(|item| {
            let url = item
                .get("url")
                .or_else(|| item.get("link"))?
                .as_str()?
                .trim();
            if url.is_empty() {
                return None;
            }
            let title = item
                .get("title")
                .and_then(Value::as_str)
                .unwrap_or(url)
                .trim()
                .to_owned();
            let snippet = item
                .get("snippet")
                .or_else(|| item.get("content"))
                .or_else(|| item.get("description"))
                .and_then(Value::as_str)
                .unwrap_or("")
                .trim()
                .to_owned();
            Some(WebSearchItem {
                title,
                url: url.to_owned(),
                snippet,
            })
        })
        .take(limit)
        .collect())
}

fn collect_json_items(results: &[Value], snippet_field: &str, limit: usize) -> Vec<WebSearchItem> {
    results
        .iter()
        .filter_map(|item| {
            let url = item.get("url").and_then(Value::as_str)?.trim();
            if url.is_empty() {
                return None;
            }
            let title = item
                .get("title")
                .and_then(Value::as_str)
                .unwrap_or(url)
                .trim()
                .to_owned();
            let snippet = item
                .get(snippet_field)
                .or_else(|| item.get("snippet"))
                .and_then(Value::as_str)
                .unwrap_or("")
                .trim()
                .to_owned();
            Some(WebSearchItem {
                title,
                url: url.to_owned(),
                snippet,
            })
        })
        .take(limit)
        .collect()
}

pub(crate) fn parse_duckduckgo_html(html: &str, limit: usize) -> Vec<WebSearchItem> {
    let mut items = Vec::new();
    let mut cursor = 0usize;
    let marker = "class=\"result__a\"";
    let marker_single = "class='result__a'";

    while items.len() < limit {
        let rest = &html[cursor..];
        let next_pos = match (rest.find(marker), rest.find(marker_single)) {
            (Some(a), Some(b)) => a.min(b),
            (Some(a), None) => a,
            (None, Some(b)) => b,
            (None, None) => break,
        };
        let abs = cursor + next_pos;
        let tag_start = html[..abs].rfind("<a ").unwrap_or(abs);
        let Some(tag_end_rel) = html[tag_start..].find("</a>") else {
            break;
        };
        let a_block = &html[tag_start..tag_start + tag_end_rel + 4];
        cursor = tag_start + tag_end_rel + 4;

        let raw_href = extract_attr(a_block, "href").unwrap_or_default();
        let url = unwrap_duckduckgo_href(&raw_href);
        let title = clean_inline_html(
            a_block
                .split_once('>')
                .map(|(_, inner)| inner.strip_suffix("</a>").unwrap_or(inner))
                .unwrap_or(""),
        );

        let after = &html[cursor..];
        let next_result = after
            .find(marker)
            .or_else(|| after.find(marker_single))
            .unwrap_or(after.len());
        let window = &after[..next_result.min(2000)];
        let snippet = extract_duckduckgo_snippet(window);

        if !url.is_empty() && !title.is_empty() {
            items.push(WebSearchItem {
                title,
                url,
                snippet,
            });
        }
    }

    items
}

fn extract_duckduckgo_snippet(window: &str) -> String {
    let Some(pos) = window.find("result__snippet") else {
        return String::new();
    };
    let slice = &window[pos..];
    let Some((_, after_gt)) = slice.split_once('>') else {
        return String::new();
    };
    let end = after_gt
        .find("</a>")
        .or_else(|| after_gt.find("</div>"))
        .or_else(|| after_gt.find("</span>"))
        .unwrap_or(after_gt.len().min(600));
    clean_inline_html(&after_gt[..end])
}

fn extract_attr(tag: &str, attr: &str) -> Option<String> {
    let double = format!("{attr}=\"");
    if let Some((_, rest)) = tag.split_once(&double) {
        let (value, _) = rest.split_once('"')?;
        return Some(decode_html_entities(value));
    }
    let single = format!("{attr}='");
    if let Some((_, rest)) = tag.split_once(&single) {
        let (value, _) = rest.split_once('\'')?;
        return Some(decode_html_entities(value));
    }
    None
}

fn unwrap_duckduckgo_href(raw: &str) -> String {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return String::new();
    }
    let normalized = if trimmed.starts_with("//") {
        format!("https:{trimmed}")
    } else if trimmed.starts_with('/') {
        format!("https://duckduckgo.com{trimmed}")
    } else {
        trimmed.to_owned()
    };
    if let Ok(parsed) = Url::parse(&normalized) {
        for (key, value) in parsed.query_pairs() {
            if key == "uddg" && !value.is_empty() {
                return value.into_owned();
            }
        }
        return parsed.to_string();
    }
    normalized
}

pub(crate) fn extract_html_title_and_text(html: &str) -> (Option<String>, String) {
    let title = extract_tag_text(html, "title")
        .map(|text| clean_inline_html(&text))
        .filter(|text| !text.is_empty());

    let mut work = strip_ignored_blocks(html);
    for block in [
        "</p>",
        "</div>",
        "</h1>",
        "</h2>",
        "</h3>",
        "</h4>",
        "</h5>",
        "</h6>",
        "</li>",
        "</tr>",
        "</section>",
        "</article>",
        "<br>",
        "<br/>",
        "<br />",
        "<hr>",
        "<hr/>",
    ] {
        work = replace_ascii_ci(&work, block, "\n");
    }
    let stripped = strip_all_tags(&work);
    let decoded = decode_html_entities(&stripped);
    (title, normalize_whitespace_lines(&decoded))
}

fn extract_tag_text(html: &str, tag_name: &str) -> Option<String> {
    let lower = html.to_ascii_lowercase();
    let open = format!("<{tag_name}");
    let close = format!("</{tag_name}>");
    let start = lower.find(&open)?;
    let open_end = start + lower[start..].find('>')? + 1;
    let end = open_end + lower[open_end..].find(&close)?;
    Some(html[open_end..end].to_owned())
}

fn strip_ignored_blocks(html: &str) -> String {
    let mut current = strip_between(html, "<!--", "-->");
    for tag in ["script", "style", "noscript", "svg"] {
        current = strip_tag_block(&current, tag);
    }
    current
}

fn strip_between(input: &str, start_pat: &str, end_pat: &str) -> String {
    let mut out = String::with_capacity(input.len());
    let mut rest = input;
    while let Some(pos) = rest.find(start_pat) {
        out.push_str(&rest[..pos]);
        let after = &rest[pos + start_pat.len()..];
        if let Some(end) = after.find(end_pat) {
            rest = &after[end + end_pat.len()..];
        } else {
            return out;
        }
    }
    out.push_str(rest);
    out
}

fn strip_tag_block(input: &str, tag: &str) -> String {
    let mut current = input.to_owned();
    let open = format!("<{tag}");
    let close = format!("</{tag}>");
    loop {
        let lower = current.to_ascii_lowercase();
        let Some(start) = lower.find(&open) else {
            break;
        };
        let Some(after_open) = lower[start..].find('>') else {
            break;
        };
        let search_from = start + after_open + 1;
        let end = lower[search_from..]
            .find(&close)
            .map(|offset| search_from + offset + close.len())
            .unwrap_or(current.len());
        current.replace_range(start..end, " ");
    }
    current
}

fn replace_ascii_ci(input: &str, pat: &str, replacement: &str) -> String {
    let lower = input.to_ascii_lowercase();
    let pat_lower = pat.to_ascii_lowercase();
    if pat_lower.is_empty() || !lower.contains(&pat_lower) {
        return input.to_owned();
    }
    let mut out = String::with_capacity(input.len());
    let mut last = 0usize;
    for (idx, _) in lower.match_indices(&pat_lower) {
        if idx < last || !input.is_char_boundary(idx) {
            continue;
        }
        out.push_str(&input[last..idx]);
        out.push_str(replacement);
        last = idx + pat_lower.len();
    }
    if input.is_char_boundary(last) {
        out.push_str(&input[last..]);
    }
    out
}

fn strip_all_tags(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    let mut in_tag = false;
    for ch in input.chars() {
        match ch {
            '<' => in_tag = true,
            '>' => {
                in_tag = false;
                out.push(' ');
            }
            _ if !in_tag => out.push(ch),
            _ => {}
        }
    }
    out
}

pub(crate) fn clean_inline_html(fragment: &str) -> String {
    let plain = strip_all_tags(fragment);
    let decoded = decode_html_entities(&plain);
    decoded.split_whitespace().collect::<Vec<_>>().join(" ")
}

pub(crate) fn decode_html_entities(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    let mut rest = input;
    while let Some(amp) = rest.find('&') {
        out.push_str(&rest[..amp]);
        let after = &rest[amp + 1..];
        if let Some(semi) = after.find(';').filter(|idx| *idx <= 12) {
            let entity = &after[..semi];
            if let Some(ch) = decode_named_or_numeric_entity(entity) {
                out.push(ch);
                rest = &after[semi + 1..];
                continue;
            }
        }
        out.push('&');
        rest = after;
    }
    out.push_str(rest);
    out
}

fn decode_named_or_numeric_entity(entity: &str) -> Option<char> {
    match entity {
        "amp" => Some('&'),
        "lt" => Some('<'),
        "gt" => Some('>'),
        "quot" => Some('"'),
        "apos" | "#39" | "#x27" => Some('\''),
        "nbsp" => Some(' '),
        "ndash" => Some('–'),
        "mdash" => Some('—'),
        "hellip" => Some('…'),
        "lsquo" => Some('‘'),
        "rsquo" => Some('’'),
        "ldquo" => Some('“'),
        "rdquo" => Some('”'),
        _ if entity.starts_with("#x") || entity.starts_with("#X") => {
            u32::from_str_radix(&entity[2..], 16)
                .ok()
                .and_then(char::from_u32)
        }
        _ if entity.starts_with('#') => entity[1..].parse::<u32>().ok().and_then(char::from_u32),
        _ => None,
    }
}

fn normalize_whitespace_lines(input: &str) -> String {
    let mut lines = Vec::new();
    let mut prev_blank = false;
    for raw in input.lines() {
        let collapsed = raw.split_whitespace().collect::<Vec<_>>().join(" ");
        if collapsed.is_empty() {
            if !prev_blank && !lines.is_empty() {
                lines.push(String::new());
                prev_blank = true;
            }
        } else {
            lines.push(collapsed);
            prev_blank = false;
        }
    }
    while lines.last().is_some_and(String::is_empty) {
        lines.pop();
    }
    lines.join("\n")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rejects_private_loopback_and_non_https_urls_for_web_fetch() {
        assert!(validate_public_https_url("http://example.com").is_err());
        assert!(validate_public_https_url("https://localhost:8080/test").is_err());
        assert!(validate_public_https_url("https://127.0.0.1/admin").is_err());
        assert!(validate_public_https_url("https://192.168.1.10/").is_err());
        assert!(validate_public_https_url("https://10.0.0.1/secret").is_err());
        assert!(validate_public_https_url("https://169.254.169.254/latest/meta-data").is_err());
        assert!(validate_public_https_url("https://[::1]/").is_err());
        assert!(validate_public_https_url("https://user:pass@example.com/").is_err());
        assert!(validate_public_https_url("https://zh.wikipedia.org/wiki/Markdown").is_ok());
    }

    #[test]
    fn extracts_clean_html_text_and_decodes_entities() {
        let html = r#"
        <html>
          <head>
            <title>古籍考据 &amp; 记录</title>
            <style>body { color: red; }</style>
          </head>
          <body>
            <script>alert("secret")</script>
            <h1>雨城档案</h1>
            <p>第一段内容 &quot;引文&quot; &#x4E2D;&#25991;。</p>
            <p>第二段内容&nbsp;结束。</p>
          </body>
        </html>
        "#;
        let (title, text) = extract_html_title_and_text(html);
        assert_eq!(title.as_deref(), Some("古籍考据 & 记录"));
        assert!(!text.contains("alert("));
        assert!(!text.contains("color: red"));
        assert!(text.contains("雨城档案"));
        assert!(text.contains("第一段内容 \"引文\" 中文。"));
        assert!(text.contains("第二段内容 结束。"));
    }

    #[test]
    fn parses_duckduckgo_html_results_and_unwraps_uddg_links() {
        let html = r#"
        <div class="result">
          <a rel="nofollow" class="result__a" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fexample.com%2Fhist&amp;rut=1">江南驿站制度</a>
          <a class="result__snippet">明清时期官办驿传路线考证。</a>
        </div>
        <div class="result">
          <a rel="nofollow" class="result__a" href="https://docs.example.org/entry">第二条</a>
          <div class="result__snippet">补充史料 &amp; 笔记。</div>
        </div>
        "#;
        let items = parse_duckduckgo_html(html, 5);
        assert_eq!(items.len(), 2);
        assert_eq!(items[0].title, "江南驿站制度");
        assert_eq!(items[0].url, "https://example.com/hist");
        assert_eq!(items[0].snippet, "明清时期官办驿传路线考证。");
        assert_eq!(items[1].url, "https://docs.example.org/entry");
        assert_eq!(items[1].snippet, "补充史料 & 笔记。");
    }

    #[test]
    fn parses_tavily_and_brave_search_payloads() {
        let tavily = r#"{"results":[{"title":"标题A","url":"https://a.test","content":"摘要A"}]}"#
            .as_bytes();
        let parsed_tavily = parse_tavily_json(tavily, 5).unwrap();
        assert_eq!(parsed_tavily.len(), 1);
        assert_eq!(parsed_tavily[0].snippet, "摘要A");

        let brave =
            r#"{"web":{"results":[{"title":"标题B","url":"https://b.test","description":"摘要B"}]}}"#
                .as_bytes();
        let parsed_brave = parse_brave_json(brave, 5).unwrap();
        assert_eq!(parsed_brave.len(), 1);
        assert_eq!(parsed_brave[0].snippet, "摘要B");
    }
}
