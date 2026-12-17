use super::{
    CancelToken, MAX_PAYLOAD, StreamDelta, UsageInfo, attach_metrics, parse_completion,
    parse_usage, saturating_ms,
};
use crate::{Error, Result};
use serde::Deserialize;
use serde_json::{Value, json};
use std::time::{Duration, Instant};

#[derive(Deserialize)]
struct Event {
    #[serde(default)]
    choices: Vec<Choice>,
    #[serde(default)]
    usage: Option<Value>,
}

#[derive(Deserialize)]
struct Choice {
    delta: Delta,
    finish_reason: Option<String>,
}

#[derive(Deserialize)]
struct Delta {
    content: Option<String>,
    reasoning_content: Option<String>,
    tool_calls: Option<Vec<ToolDelta>>,
}

#[derive(Deserialize)]
struct ToolDelta {
    index: usize,
    id: Option<String>,
    function: Option<FunctionDelta>,
}

#[derive(Deserialize)]
struct FunctionDelta {
    name: Option<String>,
    arguments: Option<String>,
}

#[derive(Default)]
struct Tool {
    id: String,
    name: String,
    arguments: String,
}

#[derive(Default)]
struct Reply {
    content: String,
    reasoning: String,
    tools: [Option<Tool>; 8],
    finish_reason: Option<String>,
    usage: Option<UsageInfo>,
    first_token_ms: Option<u32>,
}

fn invalid_stream() -> Error {
    Error::Parse("服务商返回了无效的流式对话结果。".into())
}

impl Reply {
    fn event(
        &mut self,
        payload: &[u8],
        started: Instant,
        output: &mut (dyn FnMut(StreamDelta) + Send),
    ) -> Result<()> {
        let event: Event = serde_json::from_slice(payload).map_err(|_| invalid_stream())?;
        if let Some(parsed_usage) = event.usage.as_ref().and_then(parse_usage) {
            self.usage = Some(parsed_usage);
        }
        let Some(choice) = event.choices.into_iter().next() else {
            return Ok(());
        };
        if self.finish_reason.is_some() {
            return Err(invalid_stream());
        }
        self.finish_reason = choice.finish_reason;
        let has_token = choice
            .delta
            .content
            .as_deref()
            .is_some_and(|text| !text.is_empty())
            || choice
                .delta
                .reasoning_content
                .as_deref()
                .is_some_and(|text| !text.is_empty())
            || choice
                .delta
                .tool_calls
                .as_ref()
                .is_some_and(|calls| !calls.is_empty());
        if has_token && self.first_token_ms.is_none() {
            self.first_token_ms = Some(saturating_ms(started.elapsed()));
        }
        if let Some(content) = choice.delta.content {
            self.content.push_str(&content);
            if !content.is_empty() {
                output(StreamDelta::Text(content));
            }
        }
        if let Some(reasoning) = choice.delta.reasoning_content {
            self.reasoning.push_str(&reasoning);
            if !reasoning.is_empty() {
                output(StreamDelta::Reasoning(reasoning));
            }
        }
        for delta in choice.delta.tool_calls.into_iter().flatten() {
            let tool = self.tools.get_mut(delta.index).ok_or_else(invalid_stream)?;
            let tool = tool.get_or_insert_with(Tool::default);
            if let Some(id) = delta.id {
                tool.id.push_str(&id);
            }
            if let Some(function) = delta.function {
                if let Some(name) = function.name {
                    tool.name.push_str(&name);
                }
                if let Some(arguments) = function.arguments {
                    tool.arguments.push_str(&arguments);
                }
            }
        }
        Ok(())
    }

    fn finish_with_duration(self, duration_ms: u32) -> Result<String> {
        let first_token_ms = self.first_token_ms;
        let usage = self.usage.clone();
        let message = self.finish()?;
        attach_metrics(&message, usage.as_ref(), first_token_ms, duration_ms)
    }

    fn finish(self) -> Result<String> {
        let finish_reason = self
            .finish_reason
            .ok_or_else(|| Error::Parse("模型回复未完整结束，请重试。".into()))?;
        let has_partial_tools = self.tools.iter().any(Option::is_some);
        let mut calls = Vec::new();
        if finish_reason == "tool_calls" {
            for tool in self.tools.into_iter().flatten() {
                if tool.id.is_empty() || tool.name.is_empty() {
                    return Err(invalid_stream());
                }
                calls.push(json!({"id": tool.id, "type": "function", "function": {
                    "name": tool.name, "arguments": tool.arguments,
                }}));
            }
        } else if finish_reason == "length" && has_partial_tools {
            return Err(Error::Parse("回复未完整结束，请缩短请求后重试。".into()));
        }
        let mut message = json!({"role": "assistant", "content": self.content});
        if !self.reasoning.is_empty() {
            message["reasoning_content"] = json!(self.reasoning);
        }
        if !calls.is_empty() {
            message["tool_calls"] = json!(calls);
        }
        let response = json!({"choices": [{"finish_reason": finish_reason, "message": message}]});
        parse_completion(response.to_string().as_bytes())
    }
}

pub(super) async fn read(
    mut response: reqwest::Response,
    started: Instant,
    idle_timeout: Duration,
    cancel: Option<&CancelToken>,
    output: &mut (dyn FnMut(StreamDelta) + Send),
) -> Result<String> {
    let mut reply = Reply::default();
    let mut pending = Vec::new();
    let mut payload = Vec::new();
    let mut total = 0;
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
        total += chunk.len();
        if total > MAX_PAYLOAD {
            return Err(Error::Parse("模型回复过大。".into()));
        }
        pending.extend_from_slice(&chunk);
        let mut consumed = 0;
        for line in pending.split_inclusive(|byte| *byte == b'\n') {
            let Some(line_without_newline) = line.strip_suffix(b"\n") else {
                break;
            };
            consumed += line.len();
            let line = line_without_newline
                .strip_suffix(b"\r")
                .unwrap_or(line_without_newline);
            if line.is_empty() && !payload.is_empty() {
                if payload == b"[DONE]" {
                    return reply.finish_with_duration(saturating_ms(started.elapsed()));
                }
                reply.event(&payload, started, output)?;
                payload.clear();
            } else if let Some(data) = line.strip_prefix(b"data:") {
                if !payload.is_empty() {
                    payload.push(b'\n');
                }
                payload.extend_from_slice(data.strip_prefix(b" ").unwrap_or(data));
            }
        }
        pending.drain(..consumed);
    }
    reply.finish_with_duration(saturating_ms(started.elapsed()))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn assembles_visible_output_and_complete_tool_calls() {
        let mut reply = Reply::default();
        let mut visible = String::new();
        let mut thinking = String::new();
        let mut output = |delta: StreamDelta| match delta {
            StreamDelta::Text(text) => visible.push_str(&text),
            StreamDelta::Reasoning(text) => thinking.push_str(&text),
        };
        let started = Instant::now();
        reply.event(br#"{"choices":[{"delta":{"content":"Reading ","reasoning_content":"internal","tool_calls":[{"index":0,"id":"call_1","function":{"name":"read_file","arguments":"{"}}]},"finish_reason":null}]}"#, started, &mut output).unwrap();
        reply.event(br#"{"choices":[{"delta":{"content":"now","tool_calls":[{"index":0,"function":{"arguments":"\"path\":\"draft.md\"}"}}]},"finish_reason":"tool_calls"}]}"#, started, &mut output).unwrap();
        let message: serde_json::Value = serde_json::from_str(&reply.finish().unwrap()).unwrap();
        assert_eq!(visible, "Reading now");
        assert_eq!(thinking, "internal");
        assert_eq!(message["reasoning_content"], "internal");
        assert_eq!(
            message["tool_calls"][0]["function"]["arguments"],
            r#"{"path":"draft.md"}"#
        );
    }

    #[test]
    fn supports_up_to_eight_tool_calls_and_usage_metrics() {
        let mut reply = Reply::default();
        let mut output = |_: StreamDelta| {};
        let started = Instant::now();
        for index in 0..8 {
            let chunk = format!(
                r#"{{"choices":[{{"delta":{{"tool_calls":[{{"index":{index},"id":"call_{index}","function":{{"name":"read_file","arguments":"{{}}"}}}}]}},"finish_reason":{}}}]}}"#,
                if index == 7 { "\"tool_calls\"" } else { "null" }
            );
            reply.event(chunk.as_bytes(), started, &mut output).unwrap();
        }
        reply
            .event(
                br#"{"choices":[],"usage":{"prompt_tokens":1200,"completion_tokens":340,"total_tokens":1540,"prompt_cache_hit_tokens":900}}"#,
                started,
                &mut output,
            )
            .unwrap();
        let message: serde_json::Value =
            serde_json::from_str(&reply.finish_with_duration(42).unwrap()).unwrap();
        assert_eq!(message["tool_calls"].as_array().unwrap().len(), 8);
        assert_eq!(message["_metrics"]["prompt_tokens"], 1200);
        assert_eq!(message["_metrics"]["completion_tokens"], 340);
        assert_eq!(message["_metrics"]["cached_tokens"], 900);
        assert_eq!(message["_metrics"]["duration_ms"], 42);
        assert!(message["_metrics"]["ttft_ms"].is_number());
    }

    #[test]
    fn rejects_interrupted_stream_without_a_finish_reason() {
        assert!(Reply::default().finish().is_err());
    }
}
