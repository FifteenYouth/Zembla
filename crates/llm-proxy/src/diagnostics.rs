//! Opt-in transport diagnostics. This crate never opens a log file. Only a
//! redacted JSON projection leaves the proxy, never a URL, header map or key.

use crate::Error;
use regex::Regex;
use serde::Serialize;
use serde_json::{Value, json};
use std::sync::OnceLock;

#[derive(Default, Serialize)]
pub struct CompletionTrace {
    protocol: Option<&'static str>,
    request: Option<Value>,
    pub(crate) attempts: Vec<HttpAttempt>,
    response: Option<Value>,
    usage: Option<Value>,
    finish_reason: Option<String>,
    partial: bool,
}

#[derive(Serialize)]
pub(crate) struct HttpAttempt {
    pub duration_ms: u32,
    pub status: Option<u16>,
    pub outcome: &'static str,
}

/// Store a typed classification and HTTP status, not arbitrary upstream error
/// text (which may repeat a header, credential, URL or submitted prompt).
pub fn completion_error_kind(error: &Error) -> &'static str {
    match error {
        Error::Cancelled => "cancelled",
        Error::Auth(_) => "auth_error",
        Error::Keyring(_) => "keyring_error",
        Error::Network(_) => "network_error",
        Error::RateLimit(_) => "rate_limited",
        Error::Config(_) | Error::UnsupportedStreamUsage => "invalid_request",
        Error::Parse(_) => "invalid_response",
        Error::ContextLength(_) => "context_limit",
    }
}

impl CompletionTrace {
    pub(crate) fn request(&mut self, protocol: &'static str, body: &Value, secret: Option<&str>) {
        self.protocol = Some(protocol);
        self.request = Some(redact(body, secret));
    }

    pub(crate) fn in_progress(
        &mut self,
        response: Option<&Value>,
        usage: Option<&Value>,
        finish_reason: Option<&str>,
        secret: Option<&str>,
    ) {
        self.response = response.map(|v| redact(v, secret));
        self.usage = usage.map(|v| redact(v, secret));
        self.finish_reason = finish_reason.map(|s| sanitize(s, secret));
        self.partial = true;
    }

    pub(crate) fn replace_response(&mut self, json: &str, partial: bool, secret: Option<&str>) {
        self.response = serde_json::from_str::<Value>(json)
            .ok()
            .map(|v| redact(&v, secret));
        self.partial = partial;
    }
}

fn credential_field(name: &str) -> bool {
    let field: String = name
        .chars()
        .filter(char::is_ascii_alphanumeric)
        .map(|c| c.to_ascii_lowercase())
        .collect();
    matches!(
        field.as_str(),
        "authorization"
            | "proxyauthorization"
            | "cookie"
            | "setcookie"
            | "headers"
            | "apikey"
            | "xapikey"
            | "xauthkey"
            | "xauthtoken"
            | "token"
            | "accesstoken"
            | "refreshtoken"
            | "idtoken"
            | "sessiontoken"
            | "password"
            | "passwd"
            | "clientsecret"
            | "credentials"
            | "secret"
            | "privatekey"
    )
}

fn redact(value: &Value, secret: Option<&str>) -> Value {
    match value {
        Value::Array(items) => Value::Array(items.iter().map(|v| redact(v, secret)).collect()),
        Value::Object(fields) => Value::Object(
            fields
                .iter()
                .map(|(key, value)| {
                    let next = if credential_field(key) {
                        json!("[REDACTED]")
                    } else if key == "arguments"
                        && let Value::String(text) = value
                        && (text.trim_start().starts_with(['{', '[']))
                        && let Ok(parsed) = serde_json::from_str::<Value>(text)
                    {
                        // Tool argument JSON is normally carried inside a JSON string.
                        // Leave its original formatting alone when nothing was redacted.
                        let cleaned = redact(&parsed, secret);
                        if parsed == cleaned {
                            json!(sanitize(text, secret))
                        } else {
                            json!(cleaned.to_string())
                        }
                    } else {
                        redact(value, secret)
                    };
                    let safe_key = match secret.filter(|s| !s.is_empty()) {
                        Some(key_secret) if key.contains(key_secret) => {
                            key.replace(key_secret, "[REDACTED]")
                        }
                        _ => key.to_owned(),
                    };
                    (safe_key, next)
                })
                .collect(),
        ),
        Value::String(s) => Value::String(sanitize(s, secret)),
        value => value.clone(),
    }
}

fn sanitize(text: &str, secret: Option<&str>) -> String {
    static URLS: OnceLock<Regex> = OnceLock::new();
    static CREDENTIALS: OnceLock<Regex> = OnceLock::new();
    let raw = if let Some(key) = secret.filter(|s| !s.is_empty() && text.contains(s)) {
        text.replace(key, "[REDACTED]")
    } else {
        text.to_owned()
    };
    if raw.starts_with("data:image/") && raw.len() > 64 && !raw.contains(char::is_whitespace) {
        // Supported data URLs are validated on the real request path. Do not
        // mistake base64 fragments for literal credentials or signed URLs.
        return raw;
    }
    let urls = URLS.get_or_init(|| {
        Regex::new(r#"(?i)https?://[^\s<>"'\x60]+"#).expect("diagnostic URL pattern")
    });
    let cred = CREDENTIALS.get_or_init(|| Regex::new(
        r#"(?ix)(?:\b(?:authorization|proxy-authorization|x-api-key|api[_-]?key|access[_-]?token|refresh[_-]?token|password|client[_-]?secret|cookie|set-cookie)["']?\s*[:=]\s*["']?(?:(?:bearer|basic)\s+)?[^\s"',;}\]]+)|(?:\b(?:bearer|basic)\s+[a-z0-9._~+/=-]{4,})|(?:\b(?:sk-|AIza|ghp_|github_pat_|xox[baprs]-)[a-z0-9_-]{8,})"#
    ).expect("diagnostic credential pattern"));
    let filtered = urls.replace_all(&raw, |m: &regex::Captures<'_>| {
        let matched = &m[0];
        if matched.contains(['?', '#', '@']) {
            "[REDACTED_URL]".to_owned()
        } else {
            matched.to_owned()
        }
    });
    cred.replace_all(&filtered, "[REDACTED]").into_owned()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn transport_projection_removes_secrets_before_disk_or_settings_can_see_them() {
        let configured = "actually-configured-secret";
        let value = json!({
            "messages":[{"role":"user","content":format!("保留手稿 {configured}, see https://user:pass@example.org/private?my-secret=1")}, {
                "role":"assistant",
                "tool_calls":[{"function":{"name":"test","arguments":r#"{ "user": "保留", "a":{"X-API-Key":"unique-nested"} }"#}}]
            }],
            "tools":[{"descriptor":"保留定义"}],
            "response":{"brief":"Authorization: Bearer nonstandard-token",
                        "headers":{"SET-COOKIE":"provider-session-cookie"},
                        "unexpected":"https://example.org/%40?sig=signed-credential and https://example.org/docs"}
        });
        let safe = redact(&value, Some(configured)).to_string();
        for secret in [
            configured,
            "my-secret",
            "user:pass",
            "unique-nested",
            "nonstandard-token",
            "provider-session-cookie",
            "signed-credential",
        ] {
            assert!(!safe.contains(secret), "{secret} survived");
        }
        for safe_text in ["保留手稿", "保留定义", "https://example.org/docs"] {
            assert!(safe.contains(safe_text));
        }
        assert!(
            redact(&json!({"arguments":"{ \"chapter\": 2 }"}), None)["arguments"]
                .as_str()
                .unwrap()
                .contains(" 2 ")
        );
    }
}
