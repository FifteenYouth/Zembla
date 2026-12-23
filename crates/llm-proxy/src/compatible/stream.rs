use super::{
    CancelToken, MAX_RESPONSE_BYTES, MAX_TOOL_CALLS_PER_STEP, StreamDelta, UsageInfo,
    attach_metrics, parse_completion, parse_usage, response_parse_error, saturating_ms,
    split_reply_chunks, upstream_error,
};
use crate::{Error, Result, diagnostics::CompletionTrace};
use serde::Deserialize;
use serde_json::{Value, json};
use std::time::{Duration, Instant};

// Bound one incomplete SSE event, not the total bytes sent over the connection.
const MAX_EVENT_BYTES: usize = 2 * 1024 * 1024;

#[derive(Deserialize)]
struct Event {
    error: Option<Value>,
    choices: Option<Vec<Choice>>,
    #[serde(default)]
    #[serde(alias = "usageMetadata")]
    usage: Option<Value>,
}

#[derive(Deserialize)]
struct Choice {
    delta: Delta,
    finish_reason: Option<String>,
}

#[derive(Deserialize)]
struct Delta {
    content: Option<Value>,
    reasoning_content: Option<String>,
    reasoning: Option<String>,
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
struct Reply<'a> {
    secret: Option<&'a str>,
    event_number: usize,
    content: String,
    reasoning: String,
    tools: [Option<Tool>; MAX_TOOL_CALLS_PER_STEP],
    stored_bytes: usize,
    finish_reason: Option<String>,
    usage: Option<UsageInfo>,
    raw_usage: Option<Value>,
    record: bool,
    first_token_ms: Option<u32>,
    last_token_ms: Option<u32>,
}

impl Reply<'_> {
    fn event(
        &mut self,
        payload: &[u8],
        started: Instant,
        output: &mut (dyn FnMut(StreamDelta) + Send),
    ) -> Result<()> {
        self.event_number += 1;
        let event: Event = serde_json::from_slice(payload).map_err(|err| {
            response_parse_error(&format!("第 {} 个流式事件", self.event_number), &err)
        })?;
        if let Some(error) = &event.error {
            return Err(upstream_error(error, self.secret));
        }
        if let Some(parsed_usage) = event.usage.as_ref().and_then(parse_usage) {
            self.usage
                .get_or_insert_with(UsageInfo::default)
                .merge(parsed_usage);
            if let Some(usage) = self.usage {
                output(StreamDelta::Usage(usage));
            }
            if self.record {
                self.raw_usage = event.usage;
            }
        }
        let Some(choice) = event.choices.into_iter().flatten().next() else {
            return Ok(());
        };
        if self.finish_reason.is_some() {
            return Err(Error::Parse(format!(
                "结束标记后仍收到第 {} 个流式事件中的回复内容。",
                self.event_number
            )));
        }
        let Delta {
            content,
            reasoning_content,
            reasoning: gateway_reasoning,
            tool_calls,
        } = choice.delta;
        let (content, chunk_reasoning) = match content {
            None => (String::new(), String::new()),
            Some(Value::String(text)) => (text, String::new()),
            Some(Value::Array(chunks)) => split_reply_chunks(&chunks),
            _ => {
                return Err(Error::Parse(
                    "流式回复 delta.content 应为文本或内容数组。".into(),
                ));
            }
        };
        let reasoning = reasoning_content
            .filter(|part| !part.is_empty())
            .or(gateway_reasoning)
            .unwrap_or(chunk_reasoning);
        let delta_bytes = content.len()
            + reasoning.len()
            + tool_calls.as_ref().map_or(0, |calls| {
                calls
                    .iter()
                    .map(|call| {
                        call.id.as_ref().map_or(0, String::len)
                            + call.function.as_ref().map_or(0, |function| {
                                function.name.as_ref().map_or(0, String::len)
                                    + function.arguments.as_ref().map_or(0, String::len)
                            })
                    })
                    .sum::<usize>()
            });
        if delta_bytes > MAX_RESPONSE_BYTES.saturating_sub(self.stored_bytes) {
            return Err(Error::Parse(
                "模型回复内容超过安全上限，请将任务分段后重试。".into(),
            ));
        }
        self.stored_bytes += delta_bytes;
        self.finish_reason = choice.finish_reason;
        let has_token = !content.is_empty()
            || !reasoning.is_empty()
            || tool_calls.as_ref().is_some_and(|calls| !calls.is_empty());
        if has_token {
            let now = saturating_ms(started.elapsed());
            self.first_token_ms.get_or_insert(now);
            self.last_token_ms = Some(now);
        }
        if !content.is_empty() {
            self.content.push_str(&content);
            output(StreamDelta::Text(content));
        }
        if !reasoning.is_empty() {
            self.reasoning.push_str(&reasoning);
            output(StreamDelta::Reasoning(reasoning));
        }
        for delta in tool_calls.into_iter().flatten() {
            let tool = self.tools.get_mut(delta.index).ok_or_else(|| {
                Error::Parse(format!(
                    "工具调用索引 {} 超出范围，每轮最多接收 {MAX_TOOL_CALLS_PER_STEP} 个调用。",
                    delta.index
                ))
            })?;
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

    fn finish_with_duration(&self, duration_ms: u32) -> Result<String> {
        let first_token_ms = self.first_token_ms;
        let decode_ms = self
            .last_token_ms
            .zip(first_token_ms)
            .and_then(|(last, first)| last.checked_sub(first))
            .filter(|ms| *ms >= 50);
        let message = self.finish()?;
        attach_metrics(
            &message,
            self.usage.as_ref(),
            first_token_ms,
            duration_ms,
            decode_ms,
        )
    }

    fn finish(&self) -> Result<String> {
        let finish_reason = self.finish_reason.as_deref().ok_or_else(|| {
            Error::Parse(
                "流式连接已结束，但没有收到 finish_reason，未执行未完成的工具调用。".into(),
            )
        })?;
        let has_partial_tools = self.tools.iter().any(Option::is_some);
        let mut calls = Vec::new();
        if finish_reason == "tool_calls" {
            for tool in self.tools.iter().flatten() {
                if tool.id.is_empty() || tool.name.is_empty() {
                    return Err(Error::Parse(
                        "流式工具调用缺少 id 或 function.name。".into(),
                    ));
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
    response: reqwest::Response,
    started: Instant,
    idle_timeout: Duration,
    cancel: Option<&CancelToken>,
    output: &mut (dyn FnMut(StreamDelta) + Send),
    (secret, trace): (Option<&str>, Option<&mut CompletionTrace>),
) -> Result<String> {
    let mut reply = Reply {
        secret,
        record: trace.is_some(),
        ..Reply::default()
    };
    let result = read_events(response, started, idle_timeout, cancel, output, &mut reply)
        .await
        .and_then(|()| reply.finish_with_duration(saturating_ms(started.elapsed())));
    if let Some(trace) = trace {
        let partial = result.is_err().then(||json!({
            "role":"assistant",
            "content":reply.content,
            "reasoning_content":reply.reasoning,
            "tool_calls":reply.tools.iter().flatten().map(|tool|json!({
                "id":tool.id,"type":"function","function":{"name":tool.name,"arguments":tool.arguments}
            })).collect::<Vec<_>>(),
            "_metrics":{"ttft_ms":reply.first_token_ms,"last_token_ms":reply.last_token_ms,
                        "duration_ms":saturating_ms(started.elapsed()), "reported_usage":reply.usage},
        }));
        trace.in_progress(
            partial.as_ref(),
            reply.raw_usage.as_ref(),
            reply.finish_reason.as_deref(),
            secret,
        );
        if let Ok(complete) = &result {
            trace.replace_response(complete, false, secret);
        }
    }
    result
}

async fn read_events(
    mut response: reqwest::Response,
    started: Instant,
    idle_timeout: Duration,
    cancel: Option<&CancelToken>,
    output: &mut (dyn FnMut(StreamDelta) + Send),
    reply: &mut Reply<'_>,
) -> Result<()> {
    let mut pending = Vec::new();
    let mut payload = Vec::new();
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
            Ok(Ok(chunk)) => chunk,
            Ok(Err(_)) => return Err(Error::Network("读取模型回复时连接中断。".into())),
            Err(_) => return Err(Error::Network("读取模型回复超时。".into())),
        };
        // Some gateways close immediately after the last data line. Flush it,
        // but still require a finish_reason before accepting any tool calls.
        let bytes = chunk.as_deref().unwrap_or(b"\n\n");
        for part in bytes.split_inclusive(|byte| *byte == b'\n') {
            let complete = part.ends_with(b"\n");
            let part = part.strip_suffix(b"\n").unwrap_or(part);
            if part.len() > MAX_EVENT_BYTES.saturating_sub(pending.len()) {
                return Err(Error::Parse("服务商返回的单条流式数据过大。".into()));
            }
            pending.extend_from_slice(part);
            if !complete {
                continue;
            }
            let line = pending.strip_suffix(b"\r").unwrap_or(&pending);
            if line.is_empty() && !payload.is_empty() {
                if payload == b"[DONE]" {
                    return Ok(());
                }
                reply.event(&payload, started, output)?;
                payload.clear();
            } else if let Some(data) = line.strip_prefix(b"data:") {
                let data = data.strip_prefix(b" ").unwrap_or(data);
                let extra = usize::from(!payload.is_empty());
                if data.len() + extra > MAX_EVENT_BYTES.saturating_sub(payload.len()) {
                    return Err(Error::Parse("服务商返回的单条流式数据过大。".into()));
                }
                if !payload.is_empty() {
                    payload.push(b'\n');
                }
                payload.extend_from_slice(data);
            }
            pending.clear();
        }
        if chunk.is_none() {
            break;
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn handles_streamed_thinking_chunks_and_text_chunks() {
        let mut reply = Reply::default();
        let val = json!({"choices":[{"delta":{"content":[
            {"type":"thinking","thinking":[{"type":"text","text":"thinking"}]},
            {"type":"text","text":"answer"}
        ]},"finish_reason":"stop"}]});
        let mut chunks = Vec::new();
        reply
            .event(val.to_string().as_bytes(), Instant::now(), &mut |chunk| {
                chunks.push(chunk)
            })
            .unwrap();
        assert!(chunks.contains(&StreamDelta::Reasoning("thinking".into())));
        assert!(chunks.contains(&StreamDelta::Text("answer".into())));
        let result: Value = serde_json::from_str(&reply.finish().unwrap()).unwrap();
        assert_eq!(result["content"], "answer");
        assert_eq!(result["reasoning_content"], "thinking");
    }

    #[test]
    fn assembles_visible_output_and_complete_tool_calls() {
        let mut reply = Reply::default();
        let mut visible = String::new();
        let mut thinking = String::new();
        let mut output = |delta: StreamDelta| match delta {
            StreamDelta::Text(text) => visible.push_str(&text),
            StreamDelta::Reasoning(text) => thinking.push_str(&text),
            StreamDelta::Usage(_) => {}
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
        reply
            .event(
                br#"{"choices":[],"usage":{"completion_tokens":345}}"#,
                started,
                &mut output,
            )
            .unwrap();
        let message: serde_json::Value =
            serde_json::from_str(&reply.finish_with_duration(42).unwrap()).unwrap();
        assert_eq!(message["tool_calls"].as_array().unwrap().len(), 8);
        assert_eq!(message["_metrics"]["prompt_tokens"], 1200);
        assert_eq!(message["_metrics"]["completion_tokens"], 345);
        assert_eq!(message["_metrics"]["cached_tokens"], 900);
        assert_eq!(message["_metrics"]["duration_ms"], 42);
        assert!(message["_metrics"]["ttft_ms"].is_number());
    }

    #[test]
    fn accepts_large_delegated_batches_but_bounds_indices() {
        let started = Instant::now();
        let mut reply = Reply::default();
        let mut output = |_: StreamDelta| {};
        for index in 0..MAX_TOOL_CALLS_PER_STEP {
            let event = json!({"choices":[{"delta":{"tool_calls":[{"index":index,"id":format!("call_{index}"),
                "function":{"name":"read_file","arguments":"{}"}}]}}]});
            reply
                .event(event.to_string().as_bytes(), started, &mut output)
                .unwrap();
        }
        reply
            .event(
                br#"{"choices":[{"delta":{},"finish_reason":"tool_calls"}]}"#,
                started,
                &mut output,
            )
            .unwrap();
        let result: Value = serde_json::from_str(&reply.finish().unwrap()).unwrap();
        assert_eq!(
            result["tool_calls"].as_array().unwrap().len(),
            MAX_TOOL_CALLS_PER_STEP
        );
        let invalid =
            json!({"choices":[{"delta":{"tool_calls":[{"index":MAX_TOOL_CALLS_PER_STEP}]}}]});
        let err = Reply::default()
            .event(invalid.to_string().as_bytes(), started, &mut output)
            .unwrap_err();
        assert!(err.to_string().contains("工具调用索引"));
    }

    #[test]
    fn surfaces_gateway_error_after_partial_stream() {
        let mut reply = Reply::default();
        let started = Instant::now();
        let mut output = |_: StreamDelta| {};
        reply
            .event(
                br#"{"choices":[{"delta":{"content":"partial"}}]}"#,
                started,
                &mut output,
            )
            .unwrap();
        let err = reply.event(br#"{"error":{"code":"upstream_error","type":"server_error","message":"Upstream stream interrupted: NetworkError"}}"#,started,&mut output).unwrap_err();
        assert!(err.to_string().contains("upstream_error"));
        assert!(err.to_string().contains("NetworkError"));
        assert!(!err.to_string().contains("502"));
        let invalid = reply.event(b"{", started, &mut output).unwrap_err();
        assert!(invalid.to_string().contains("第 3 个流式事件"));
    }

    #[test]
    fn rejects_interrupted_stream_without_a_finish_reason() {
        assert!(Reply::default().finish().is_err());
    }

    #[test]
    fn limits_actual_accumulated_content_not_event_envelopes() {
        let mut reply = Reply::default();
        let mut output = |_: StreamDelta| {};
        let started = Instant::now();
        let event = json!({"choices": [{
            "delta": {"reasoning_content": "a".repeat(1024 * 1024)},
            "finish_reason": null
        }]})
        .to_string();
        for _ in 0..16 {
            reply.event(event.as_bytes(), started, &mut output).unwrap();
        }
        let error = reply
            .event(event.as_bytes(), started, &mut output)
            .unwrap_err();
        assert!(error.to_string().contains("模型回复内容超过安全上限"));
        assert_eq!(reply.stored_bytes, MAX_RESPONSE_BYTES);
    }
}
