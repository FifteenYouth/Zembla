use super::{MAX_PAYLOAD, parse_completion};
use crate::{Error, Result};
use serde::Deserialize;
use serde_json::json;

#[derive(Deserialize)]
struct Event {
    choices: Vec<Choice>,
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
    tools: [Option<Tool>; 4],
    finish_reason: Option<String>,
}

fn invalid_stream() -> Error {
    Error::Parse("服务商返回了无效的流式对话结果。".into())
}

impl Reply {
    fn event(&mut self, payload: &[u8], output: &mut (dyn FnMut(&str) + Send)) -> Result<()> {
        let event: Event = serde_json::from_slice(payload).map_err(|_| invalid_stream())?;
        let Some(choice) = event.choices.into_iter().next() else {
            return Ok(());
        };
        if self.finish_reason.is_some() {
            return Err(invalid_stream());
        }
        self.finish_reason = choice.finish_reason;
        if let Some(content) = choice.delta.content {
            self.content.push_str(&content);
            output(&content);
        }
        if let Some(reasoning) = choice.delta.reasoning_content {
            self.reasoning.push_str(&reasoning);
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

    fn finish(self) -> Result<String> {
        let finish_reason = self
            .finish_reason
            .ok_or_else(|| Error::Parse("模型回复未完整结束，请重试。".into()))?;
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
    output: &mut (dyn FnMut(&str) + Send),
) -> Result<String> {
    let mut reply = Reply::default();
    let mut pending = Vec::new();
    let mut payload = Vec::new();
    let mut total = 0;
    while let Some(chunk) = response
        .chunk()
        .await
        .map_err(|_| Error::Network("读取模型回复时连接中断。".into()))?
    {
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
                    return reply.finish();
                }
                reply.event(&payload, output)?;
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
    reply.finish()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn assembles_visible_output_and_complete_tool_calls() {
        let mut reply = Reply::default();
        let mut visible = String::new();
        let mut output = |text: &str| visible.push_str(text);
        reply.event(br#"{"choices":[{"delta":{"content":"Reading ","reasoning_content":"internal","tool_calls":[{"index":0,"id":"call_1","function":{"name":"read_file","arguments":"{"}}]},"finish_reason":null}]}"#, &mut output).unwrap();
        reply.event(br#"{"choices":[{"delta":{"content":"now","tool_calls":[{"index":0,"function":{"arguments":"\"path\":\"draft.md\"}"}}]},"finish_reason":"tool_calls"}]}"#, &mut output).unwrap();
        let message: serde_json::Value = serde_json::from_str(&reply.finish().unwrap()).unwrap();
        assert_eq!(visible, "Reading now");
        assert_eq!(message["reasoning_content"], "internal");
        assert_eq!(
            message["tool_calls"][0]["function"]["arguments"],
            r#"{"path":"draft.md"}"#
        );
    }

    #[test]
    fn rejects_interrupted_stream_without_a_finish_reason() {
        assert!(Reply::default().finish().is_err());
    }
}
