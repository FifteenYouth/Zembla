# 厂商推理档位与 API 协议

核对日期：2026-12-18。已知接口优先按 API 厂商和协议适配。无法从地址识别的兼容网关由前端按当前模型系列、路由前缀和服务商名称选择档位预设。此类网关仍使用标准 `reasoning_effort` 字段，不根据别名改变传输协议。手动保存的自定义档位优先，恢复自动适配后重新计算。预设面向各厂商当前公开的接口，不等于任意型号都接受全部档位。默认不传显式档位（内置 DeepSeek 继续沿用旧版非思考默认）。

同一会话切换模型时，前端按所选服务商、端点和模型名重新计算可选档位，默认选中「默认」。生成中切换模型和调整新模型的档位会从下一轮起生效。只调整当前模型的档位时，下一次模型请求即可使用新值。

**主流厂商不等于同一种协议。** Claude 原生 Messages 可以用 `output_config.effort`，但 Anthropic 自家的 OpenAI 兼容层忽略 `reasoning_effort`；这里不会显示一个无效的选择。若通过 OpenRouter 等做翻译的接口，用该网关的预设。Cohere 原生 API 的思考预算同理。云厂商多模型平台是否接受档位还取决于实际部署。

| 厂商 / 接口 | 预设（另有默认） | 可按接口文档追加 | 协议 |
| --- | --- | --- | --- |
| [OpenAI](https://developers.openai.com/api/reference/resources/chat/subresources/completions/methods/create) | `low`, `medium`, `high`, `xhigh`, `max` | `none`, `minimal` | `reasoning_effort` |
| [Google Gemini](https://ai.google.dev/gemini-api/docs/openai) | `low`, `medium`, `high`, `xhigh` | `none`, `minimal` | `reasoning_effort` |
| [Anthropic Claude](https://platform.claude.com/docs/en/cli-sdks-libraries/libraries/openai-sdk) | — | — | 仅默认；未提供有效的统一兼容档位 |
| [DeepSeek](https://api-docs.deepseek.com/api/create-chat-completion/) | `none`, `low`, `high`, `max` | — | `thinking.type` + `reasoning_effort` |
| [xAI Grok](https://docs.grok.com/developers/model-capabilities/text/reasoning) | `low`, `medium`, `high`, `xhigh` | `none` | `reasoning_effort` |
| [Mistral AI](https://docs.mistral.ai/inference/conversations/reasoning) | `low`, `medium`, `high` | `off`, `none`, `max` | `reasoning_effort` |
| [阿里云百炼 / Qwen](https://www.alibabacloud.com/help/en/model-studio/deep-thinking) | `none`, `minimal`, `low`, `medium`, `high`, `xhigh`, `max` | — | `reasoning_effort` |
| [Moonshot AI / Kimi](https://platform.kimi.com/docs/api/chat) | `low`, `high`, `max` | — | `reasoning_effort` |
| [智谱 Z.ai / GLM](https://docs.z.ai/api-reference/llm/chat-completion) | `low`, `high`, `max` | — | `reasoning_effort` |
| [MiniMax](https://platform.minimax.io/docs/api-reference/text-openai-api) | `low`, `medium`, `high`, `xhigh`, `max` | — | `reasoning_effort` |
| [火山方舟 / 豆包](https://console.volcengine.com/ark/region:cn-beijing/docs/context-management) | `none`, `low`, `medium`, `high`, `xhigh`, `max`, `ultra` | — | `thinking.type` + `reasoning_effort`（关闭映射到 minimal） |
| [腾讯混元 / TokenHub](https://cloud.tencent.com/document/product/1823/131208) | `none`, `low`, `high` | — | `reasoning_effort`（关闭映射到 no_think） |
| [腾讯混元直连](https://cloud.tencent.com/document/product/1729) | — | — | 仅默认；未提供有效的统一兼容档位 |
| [百度千帆 / 文心](https://cloud.baidu.com/doc/qianfan-api/s/5mwsodmx3) | `low`, `medium`, `high` | `max` | `reasoning_effort` |
| [阶跃星辰 StepFun](https://platform.stepfun.com/cookbook/step-5-reasoning) | `low`, `medium`, `high` | — | `reasoning_effort` |
| [OpenRouter（含 Claude、Llama 等）](https://openrouter.ai/docs/guides/best-practices/reasoning-tokens) | `none`, `minimal`, `low`, `medium`, `high`, `xhigh` | `max` | `reasoning.effort` |
| [Microsoft Azure OpenAI](https://learn.microsoft.com/en-us/azure/ai-services/openai/how-to/reasoning) | `low`, `medium`, `high`, `xhigh`, `max` | `none`, `minimal` | `reasoning_effort` |
| [Amazon Bedrock（OpenAI 兼容）](https://docs.aws.amazon.com/bedrock/latest/userguide/inference-chat-completions.html) | `low`, `medium`, `high` | `none`, `minimal`, `xhigh`, `max` | `reasoning_effort` |
| [Cohere Command](https://docs.cohere.com/docs/reasoning) | — | — | 仅默认；未提供有效的统一兼容档位 |
| [Meta Llama / 自托管](https://www.llama.com/docs/) | — | — | 仅默认；未提供有效的统一兼容档位 |
| [Perplexity Agent API（Sonar 已退役）](https://www.perplexity.ai/en-GB/hub/blog/agent-api-one-place-to-build-with-llms-the-web-and-agents) | — | — | 仅默认；未提供有效的统一兼容档位 |

对于未知兼容服务商，只在用户显式勾选后才发送标准字段。新增或调整供应商时修改 `reasoning-providers.json`；前端档位和 Rust HTTP 组包共享这一份目录。不会自动重发被厂商拒绝的请求。

旧版内置 OpenAI 会话里的 `max` 仍按原来的 `xhigh` 发出；旧版内置 DeepSeek 的 `medium` 仍按 `high`。新建会话或重新保存档位后按新接口原样解释，所选的 `max` 不会被转成 `xhigh`。
