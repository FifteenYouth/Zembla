# 会话用量的口径

- Zembla 的请求协议是 Chat Completions。所有流式路由（包括自定义中转）都请求 `stream_options.include_usage`。仅当网关在接受流之前以 400/422 明确拒绝该参数时，去掉它重试一次；不会因为没命中缓存、没上报用量或者流中断而重发成功请求。依据：[OpenAI 流式事件](https://developers.openai.com/api/reference/resources/chat/subresources/completions/streaming-events/)、[通义流式 usage](https://help.aliyun.com/zh/model-studio/explicit-cache-qwen4)、[DeepSeek Chat API](https://api-docs.deepseek.com/api/create-chat-completion/)。
- 缓存命中是读取缓存的输入 token / 上报缓存信息的全部输入 token，按 token 加权，不是命中请求数。可识别标准嵌套字段、[DeepSeek 的命中/未命中](https://api-docs.deepseek.com/zh-cn/guides/kv_cache/)及兼容桥透传的统计；多个别名不相加，缓存写入不计命中。部分服务商（例如 [OpenRouter](https://openrouter.ai/docs/cookbook/administration/usage-accounting)）自动附用量。这里不增加原生 Anthropic/Gemini 消息协议支持，也不按模型名称猜测。
- 会话平均速度 = 累计输出 token / 累计有效生成秒数。并行调用按各自生成时长加权，暂停、用户输入及工具等待不造成归零。有多帧时用首个至最后一个输出帧；无可测生成区间的批量返回以请求耗时近似。生成过程中可见文字/思考估算；结束后优先厂商上报，没有输出计数时可见文字仅用来估算速度，不冒充已消费 token。
- 每个模型请求先在作品数据库记一笔，仅保存数字。结算以请求编号去重；续跑、打断追加、工具循环、子助手、自动审核和压缩均归属原始请求轮次；队列开始下一轮时另起一笔。厂商上报的 `total_tokens` 优先，否则用完整输入加输出。缓存命中已含在输入中，不重复算。没有完整统计或程序意外退出只显示未知或已报告下限。旧版未保存的历史无法补算。日志无需开启。
- 权限选择只写本机 WebView 的应用存储，按作品和会话隔离，不从随原稿分发的数据库导入授权。旧会话没有单独设置时使用本机在此作品最后选定的模式；从没选过才使用严格模式。显式选回严格也会保存。升级到作品数据库 v8 后，用作品副本验证，不要用旧版本打开已升级的库。
