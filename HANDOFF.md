# Zembla 开发交接（`HANDOFF.md`）

> 核对基线：`2026-12-19`
> 接手时先运行 `git status --short`，再对照 [领域术语](CONTEXT.md) 和 [代码阅读指南](CODEBASE.md)。本地若有 `AGENTS.md` 和 `docs/`，按 `AGENTS.md` 第 8 节的顺序补读。这两项按仓库规则只在本地保留。

---

## 本轮交接要点

- **分区文件删除、独立会话统计底栏与轮末用量回执（PR #9）**。新增统一 `delete_file` 工具，覆盖正文、大纲、设定、资料、指南与工作台等可写分区（含领域子 Agent 与指南委派，只读研究子任务与 Preference 不开放），旧 `propose_trash_file` 仅保留正文历史会话兼容；后端经 Windows `FILE_STANDARD_INFO` 单硬链接检查、精确大小写与基线哈希校验后先存原字节快照再移入系统回收站（拒绝目录、固定指南、跨区与硬/软链接）。会话输入框下方新增独立三列统计底栏 [session-usage-bar.tsx](src/features/agent/session-usage-bar.tsx)（生成速度、缓存命中、总 token（M））。逐轮用量回执 [usage-display.ts](src/features/agent/usage-display.ts) 移至助手回复结束与下一条普通用户消息之间（含末轮），`continue_turn` 由后端 `Update::ContinueTurn` 严格派生落盘并在跨分页加载时归属原轮次。

- **版本检查与后台静默更新（1.0.0）**。新增 [updater.rs](crates/llm-proxy/src/updater.rs) 独占 GitHub Releases 检查、`latest.json` 清单校验与 BLAKE3 流式下载（严格限制 HTTPS + 官方域名 + 稳定三段版本号）。前端 [updater.ts](src/features/settings/updater.ts) 在启动 5 秒后按 `DesktopPreferences.auto_update`（默认开）静默检查并暂存到 `%LOCALAPPDATA%\Zembla\updates\<version>\`；退出应用或点击「设置 → 通用 → 立即静默更新并重启」时复验 BLAKE3 后以 `/S /D=<安装目录>` 静默覆盖安装，全程保留 `%APPDATA%\Zembla\settings.json` 与作品 `.zembla/project.db`。CI 在 `v*` 标签下自动通过 [release-manifest.rs](src-tauri/src/bin/release-manifest.rs) 生成 `latest.json` 并发布 GitHub Release（当前 **126 个 IPC 命令**）。

- **会话用量台账、流式累计测速与队列交互（PR #7）**。SQLite 升级至 **schema v8**（新增 [0008_conversation_usage.sql](crates/storage/migrations/0008_conversation_usage.sql) 共 14 张表），按 `(conversation_id, request_id)` 持久化纯数字用量与缓存命中账本；`begin_usage` 初始化异常时降级跳过并记录告警，绝不阻断正常对话。`llm-proxy` 统一请求 `stream_options.include_usage` 并支持 400/422 精确回退与多厂商缓存/推理 token 兼容；实时速率改为累计输出 / 活跃生成用时，会话汇总收敛展示在 [ContextWindowPopover](src/features/agent/context-window-popover.tsx)（取消输入框上方重复的常驻用量条），单轮消息保留「本轮用量」。生成中默认改为「加入队列」，支持逐条升格为「立即追加」。权限模式经 Rust `settings.json`（`settings_get_agent_permissions` / `settings_set_agent_permission`）按本机隔离持久化，不使用 `localStorage`。
- **Papyrus 多层委派与关系图（PR #8）**。工具体系扩展至 **41 项**（Folio 开放 18 项，IPC 命令共 **122 个**）：`delegate_agents` 支持 1–4 并行子任务、最多 3 层嵌套、每轮 12 项与每作品 3 路模型并发池（`ModelPool`）。Preference 新增 `AgentMap` 关系图，侧栏新增 `PapyrusPanel` 支持查看、停止分支、编辑补充要求/步数/继续委派开关及复用空闲节点重派任务。全部文案收口至 [zh-CN.ts](src/i18n/zh-CN.ts)，IPC 统一走 [client.ts](src/ipc/client.ts)，定向任务通过结构化 `directedTask` 传递（不往聊天历史塞 `/papyrus <uuid>`），严格审批展示可读目标路径而非裸 JSON，存储更新使用 `json_patch(COALESCE(harness_settings, '{}'), ?2)` 并限制 512 KiB。
- **上下文窗口统计与本机请求日志**。实时速度来自一秒内实际收到的正文/可见思考文本，500ms 采样并统一展示在底部「上下文窗口」按钮与详情弹窗中（无计划时不渲染空的规划卡片）；流结束优先使用 `completion_tokens` 和首末有效输出间隔，无可靠间隔则用总用时。缓存兼容 `prompt_tokens_details.cached_tokens` 与 DeepSeek 命中/未命中字段，按输入 token 加权累计，缺失值不补 0%。生成中与缺失 `prompt_tokens` 时保留上一轮校准值避免环形图跳变，`delegate_research` / `delegate_guide` 子代理指标不混入主会话统计。设置「隐私与权限」中的「保存模型请求日志」默认关闭，开启后将凭据脱敏 JSON 写入本机 `%LOCALAPPDATA%\Zembla\agent-request-logs`。
- **无破坏性共享作品记忆**。原生 `agent_project_memory` 与 `agent_project_memory_notes` 在 `.zembla/project-memory.json` 中按需物化当前作品概要、大纲、近改正文、设定与版本化出处摘记（已保存决定仍完整保留在 `system` prompt 的 24 KiB 预算内，`get_work_overview(decision_query)` 支持检索旧决定）。主循环与子代理均在单轮开始时冻结快照并追加到当轮 `user` 消息末尾，不改写历史前缀也不在步骤间重置 `tokenCalibration`；新登记摘记通过工具结果即时可见，严格模式审批提供出处/行号/原句/摘要预览，作者可在侧栏「作品决定」抽屉中查看并单条移除摘记。不再在每次编辑器自动保存后高频锁库刷新。

- **会话与模型**。在同一条历史会话内可以选择任意已启用服务商的模型。选中时恢复默认推理档位，允许再次调节。当前模型请求保持原路由，生成中切换模型会从下一轮起生效，包括已有队列。此时 Enter 加入队列，避免把给新模型的消息追加给原模型。后续请求会携带会话上下文，密钥由后端按新服务商读取。
- **计划与恢复**。[会话状态](src/features/agent/store.ts) 在新请求开始时清空活动计划。请求未保存时恢复原计划。[会话存储](crates/storage/src/agent/conversations.rs) 区分 `append` 和 `continue_turn`，重开旧版会话时核对最近一次用户请求与计划的先后顺序。清空计划不影响历史消息或待确认的变更。
- **升级方式**。本轮沿用现有会话表，未新增数据库迁移。旧附件仍从原位置读取。更新代码后重启桌面应用，使前端与 Rust 一起生效。
- **回归重点**。用两个服务商下的同名模型验证切换与历史保留。在计划未完成时排队发一条新问题，再重开会话，确认旧计划只保留在历史中。另测「立即追加」与「继续执行」能接回当前任务。

## 1. 当前已落地能力总览

| 范围 | 已实现基线 | 核心代码入口 |
|---|---|---|
| **作品与存储底座** | 新建六大空目录、打开与无损导入旧目录、排他 `.zembla/lock`、`atomic_write` + Windows `MoveFileExW` 重试、SQLite WAL（schema v8，14 张表定义，13 张活跃使用含 `conversation_messages`、`conversation_recovery`、`work_decisions` 与 `conversation_usage`）、`op_log` 崩溃恢复、`watcher`（300ms 去抖 + 2s 自身写入过滤）与整部作品安全回收 | [work_access.rs](crates/storage/src/work_access.rs)、[atomic.rs](crates/storage/src/atomic.rs)、[index.rs](crates/storage/src/index.rs)、[watcher.rs](crates/storage/src/watcher.rs) |
| **双模无损编辑器** | Milkdown 富文本 + CodeMirror 6 源码切换、默认 1.5s 自动保存、300ms 字数统计（中英/标点/emoji/三万字 `<10ms`）、中文 IME 保护、`PropertiesBar` 属性编辑、`AnnotationsPanel` 审稿批注栏与行号定位、`[[双链]]` 高亮、查找替换、外部修改三选一冲突处理与 5s 关窗拦截保存 | [EditorPane.tsx](src/features/editor/EditorPane.tsx)、[AnnotationsPanel.tsx](src/features/editor/AnnotationsPanel.tsx)、[store.ts](src/features/editor/store.ts)、[file_io.rs](crates/storage/src/file_io.rs)、[lib.rs](src-tauri/src/lib.rs) |
| **工作区与 Before / Forge** | 欢迎页与顶部标题栏集成的 `Home` 入口（品牌区居中展示书名与当前文档，移除左侧导航栏底部重复作品名）、左侧活动栏（After/Vague/Before/Forge/Tutorial/Preference）；Before 统一由 **Lore** 助手服务，同级呈现「设定分类」卡片与「资料档案」档案袋（Markdown 全文 + PDF/EPUB/DOCX/TXT/HTML/RTF 预览弹窗及一键提炼，兼容历史 `harness_material` 会话）；**Forge** 落地 `zembla.forge/v1` 可扩展工作台规范，支持单文件（`工作台/*.forge.json` / 兼容 `.board.json`）与分离目录包（`工作台/<视图>/forge.json` + `data.json` + `view.html`）以及三层渲染架构（内建 `builtin:graph`/`timeline`/`matrix` + 严格 `sandbox="allow-scripts"` 隔离沙箱 HTML 桥接 `window.ZemblaForge` + `plugin:<id>/<view>` 扩展槽位与降级），**Atlas** 可跨区读取并在 `工作台/` 内受控创建/编辑视图（含写前快照与回收站回收）；**Preference** 落地「全书总纲」元数据与总纲编辑（同步 `zembla.json` 书名）+ 助手分工与会话入口；**Tutorial** 重塑为「写作指南合集」首屏 + 四卷常驻分区指南（`After · 正文指南` / `Vague · 大纲指南` / `Before · 设定与资料指南` / `Forge · 工作台指南`，兼容旧 `指南/资料/`）+ 卷下「专项技能 / `/指令`」树，全面面向写作者去除工程术语 | [App.tsx](src/app/App.tsx)、[TitleBar.tsx](src/app/TitleBar.tsx)、[FolderNavigation.tsx](src/features/workspace/FolderNavigation.tsx)、[ForgeWorkspaceView.tsx](src/features/forge/ForgeWorkspaceView.tsx)、[protocol.ts](src/features/forge/protocol.ts)、[forge.rs](crates/core/src/forge.rs)、[WorkPreferenceView.tsx](src/features/preference/WorkPreferenceView.tsx)、[SkillEditorPane.tsx](src/features/skills/SkillEditorPane.tsx)、[skills.rs](crates/storage/src/skills.rs) |
| **设置、个性化与全局配色** | 多栏设置页管理多服务商（DeepSeek / OpenAI / 自定义兼容端点 + 上下文窗口/自动压缩阈值配置）、独立「联网考据」搜索设置（DuckDuckGo/Tavily/Brave/Custom）、**「助手个性」设置页**（支持 **个性与记忆**：消极/主动/自由三档动态记忆模式 + 跨作品全局 `user.md` 与 6 位助手各自的[角色档案](CONTEXT.md)编辑，落盘应用配置目录 `agents/`；支持 **助手名称**：英文文学默认命名 `Folio`/`Quill`/`Arc`/`Lore`/`Atlas`/`Rubric` 及全局/单作品两级自定义覆盖）、Windows 凭据管理器存储密钥与三浅三深 6 套配色 | [settings-dialog.tsx](src/features/settings/settings-dialog.tsx)、[agent-settings.tsx](src/features/settings/agent-settings.tsx)、[agent-persona-settings.tsx](src/features/settings/agent-persona-settings.tsx)、[agent-names-settings.tsx](src/features/settings/agent-names-settings.tsx)、[model-settings.tsx](src/features/settings/model-settings.tsx)、[web-search-settings.tsx](src/features/settings/web-search-settings.tsx)、[theme.css](src/ui/theme.css)、[recent.rs](crates/storage/src/recent.rs)、[credentials.rs](crates/llm-proxy/src/credentials.rs) |
| **Harness（P0–P3 + 指南、记忆与长对话全阶段加固）** | **40 项工具体系**落地，并完整解决多轮长对话 **Q1–Q10**：取消固定 24 条静默硬截断、修复手动/自动压缩近轮保留与工具体积校准、按原子消息组防孤儿 `tool` 400、分批落盘、`finish_reason=length` 长文保留与续写提示、`429/502/503/504` 退避重试与空闲超时、HTTP 400 上下文超长自动压缩重试、`agent_cancel_complete` 真取消、跨轮工具摘要与续跑时的 `PlanRecord` 恢复、历史图片预算降级，以及 **20 步收尾引导与一键「继续执行」、SQLite `conversation_messages` 独立行表（0004 迁移）+ 80 条窗口分页加载与旧压缩段默认折叠** | [registry.ts](src/features/agent/tools/registry.ts)、[harness.ts](src/features/agent/harness.ts)、[tool-process.tsx](src/features/agent/tool-process.tsx)、[context-window-popover.tsx](src/features/agent/context-window-popover.tsx)、[subagent.ts](src/features/agent/subagent.ts)、[compaction.ts](src/features/agent/compaction.ts)、[compatible.rs](crates/llm-proxy/src/compatible.rs)、[conversations.rs](crates/storage/src/agent/conversations.rs) |
| **工程与调试环境** | 构建统一到项目内 `Build/rust/` 和 `Build/web/`，关闭增量编译和详细调试信息。`pnpm dev` 和 `pnpm build` 启动前通过 [空间检查脚本](scripts/check-build-cache.mjs) 回收超过 4 GiB 的开发缓存；通过 `.cargo/config.toml` 将编译器与链接器 `TMP`/`TEMP` 固定到项目内 `linktmp/` 规避 Windows `LNK1104`；配妥 `.vscode/` 审阅、断点调试与插件配置 | [Cargo.toml](Cargo.toml)、[.cargo/config.toml](.cargo/config.toml)、[src-tauri/Cargo.toml](src-tauri/Cargo.toml)、[settings.json](.vscode/settings.json)。`.vscode/launch.json` 为本地调试配置 |

---

### Windows 整部作品回收

欢迎页回收整部作品时，存储层在同级目录通过硬链接持有作品锁。Windows 如果准备永久删除，微火会在执行前取消并保留最近记录。成功时还要核对原路径已消失、回收站出现新的对应记录，才能移除最近记录。补丁详见 [trash 的 Windows 扩展](vendor/trash/ZEMBLA.md)。

测试用同目录的独立空文件夹判断回收站是否可用。可用时检查恢复、原稿内容与重新打开，不可用时检查操作被拒绝、原稿与清单未变、最近记录保留且作品仍能打开。

### 助手输入、工具调用与模型错误

- Enter 发送，Shift+Enter 换行。中文输入法组合与指令补全优先。Preference 左栏只展示六位助手的分工，点击后切到对应工作区和会话。写作指南树保留在 Tutorial。
- Rust 的流式、普通回复和前端主助手、子助手统一接收每轮最多 32 个工具调用。逐项校验和权限控制不变。重复 ID 拒绝整批调用，未收到结束标记时不执行残缺的工具请求。
- HTTP 错误保留实际状态码，流内错误显示服务商传来的错误码和原因。不能从连接中断推定 HTTP 状态。带有失败项的工具过程默认展开。

### 模型推理档位

- 前端和 Rust 共用 [厂商协议目录](crates/llm-proxy/reasoning-providers.json)，已知接口按协议选择预设，本地和未知兼容网关额外使用 [模型系列与名称匹配](src/features/agent/reasoning-effort.ts)。旧会话与各厂商映射见 [推理档位说明](crates/llm-proxy/REASONING.md)。
- `agent_save_effort_override` 在锁内按服务商 ID、当前端点和模型更新 `settings.json` 的 `harness[].effort_overrides`。旧配置缺失该字段时使用预设，无需迁移作品。传入空数组只保留默认档位，传入 `null` 恢复自动适配。保存服务商资料会保留已写入的档位。

### 运行中追加、归档和分层目录

- 「全部会话」显示归档入口和数量。归档、移回可直接在行尾操作，永久删除需确认。归档和删除会检查运行、未发队列和待处理提案。
- 普通对话生成中，未切换模型时 Enter 默认立即追加，单独取消当前模型请求，保留工具历史。队列按会话独立运行，切区不影响，停止或失败后手动继续。队列仅在内存中，关闭作品会清空。权限与推理强度分别用于后续工具审批和模型请求。
- Before 的两棵树支持独立展开多个分支。资料 `shelf` 是相对资料根的完整父目录，指定时仅列直接文件。列表和卡片按同一路径选择。
- 新附件在 `.zembla/attachments/` 中，附件接口限定为单层、受支持的文件名。旧版上传按用户消息中的路径和哈希核对后隐藏，保留磁盘原件，避免误动个人资料。独立备份仍不包含私有目录。

### 会话整理与模型菜单

- 历史列表支持标题搜索、重命名、置顶、归档和移回。迁移 0007 增加归档和置顶标记；既有会话默认不归档、不置顶。测试请使用作品副本：升级打开之后，旧版本不会打开新版本的数据库。
- 删除时二次确认，只删除该会话和对应消息、恢复数据。未处理的提案会阻止删除，作品文件和作品决定保留。未发送的草稿可丢弃，但不走数据库删除。
- 模型列表只在焦点移到外部控件、点击外部或按 Esc 时关闭；触碰列表标题或滚动区不会被当作离开。所有会话都可跨服务商切换模型。保存前校验服务商和端点，切换时重置推理档位。运行中的模型保持不变，下一轮及已排队的消息使用新选择。
- 活动计划跟随当前轮次。普通发送与排队请求会清除旧活动计划，立即追加与「继续执行」保留当前计划。历史记录和待确认变更独立保留。

### Home 与后台会话（2026-12-16）

- Home 入口迁至顶部标题栏品牌右侧，左侧栏集中展示六个作品分区的目录和文件，右侧直接进入总领助手 **Folio**。原 Preference 会话继续使用 `preference` 区域键，保留历史记录。Folio 可用 17 项工具，含作品决定提议、资料列举与文本提取，不能直接改稿。Preference 保留作品概况、全书总纲和助手分工与会话入口。
- 六位助手在新对话中按当前名称和职责自我介绍。Folio 提供「从灵感开始创作」和「整理已有作品」两个入口，分别预填引导对话和 `/organize`。用户发送后才开始对话或通读旧稿，移动文件前仍需确认清单。
- 分区助手可在侧栏与右侧全宽之间切换。展开时保留编辑器实例。切区、收起面板和切换对话均保留运行任务，历史列表标出运行和待处理状态。每个会话独立管理草稿、流式消息、审批、提案和停止操作。关闭作品时清理任务，退出应用后不继续执行。
- [会话管理](src/features/agent/store.ts) 发送时保存编辑器上下文和初始权限，运行期间按会话调整后续审批和推理强度。后台对话不会主动切换当前文稿。[App.tsx](src/app/App.tsx) 按顺序应用并发会话的文件变更，执行前检查取消信号、作品实例和编辑器状态，再由 Rust 校验提案与基准哈希。
- [模型等待与取消](src/features/agent/model-request.ts) 与 `agent_cancel_complete` 协同工作：停止或中止信号触发时通过 `CancelToken`（`tokio::select!`）即时断开 Rust 侧底层 HTTP 连接与 SSE 读流。并发回归使用模拟模型响应，真实服务商与 Windows 原生窗口仍需联调。

### Home 旧稿整理与内置指令

- 加号菜单按添加与指令分组。所有助手都可调用 `/compact`。仅总助手可用 `/organize`，由应用实现，不依赖作品内 Skill，也不增加模型工具。旧作品打开时保留目录结构，新建作品自动建立六个分区。
- [整理建议](src/features/agent/organize.ts) 在作者发送指令后逐篇读取分区外旧稿，向当前模型提交相对路径、可提取的全文和作者要求。长稿分段累积阅读笔记，全部读完后再综合全书概览和逐篇笔记给建议。原稿与中间笔记不追加到聊天记录。模型必须覆盖每个可读文件编号，无法完整提取的文档注明原因并默认留在原位。[整理面板](src/features/agent/organize-panel.tsx) 按同目录同去向合并展示，可逐篇查看理由、调整分区与子目录，预览并确认后才执行。
- [存储层](crates/storage/src/agent/organize.rs) 限制来源为分区外受支持的旧文档，排除点号目录、隐藏文件名和 node_modules。先校验路径与基准哈希、建快照，再按有回滚记录的操作计划移动。禁止覆盖、不改正文、不清理空目录。确认前的建议只在当前会话内存中保留，重新打开需重新分析。

### 作品决定

- 对话顶部的「作品决定」允许作者手动记录、修改和移除已确认事项；决定按作品保存，各区助手后续发送时获取。记录过多时受上下文预算限制，优先加载最近保存的决定；暂不自动从对话识别、保留修订历史或按语义检索。
- 助手提议的决定由作者逐条确认。预览标明「作品决定内容」，过程卡片单独展示作品决定及处理结果，与跨作品个人记忆分开。
- 迁移 0006 将作品数据库升级到 v6，旧版应用无法打开升级后的数据库。试用前先备份作品。已用 Windows 桌面端和本机模拟服务验证，真实模型服务商仍待验证。

### 长程会话与中断恢复

- [PR #1](https://github.com/FifteenYouth/Zembla/pull/1) 分开计算请求、流式事件和回复大小。单个 SSE 事件最多 2 MiB，累计正文、思考及工具调用最多 16 MiB，普通回复按完整 JSON 计量，上限 16 MiB。协议开销不计入流式累计内容。存储层允许助手正文和思考合计 16 MiB，用户消息与模型回放上下文各保留 2 MiB 限制。
- 界面默认加载最近 80 条消息，必要时向前覆盖压缩记录。消息页另有 32 MiB 预算，按整条分页，至少能取到一条。发送、续跑和手动压缩共用 [历史读取逻辑](src/features/agent/store.ts)，跨页补齐最新摘要保留的轮次。分页不连续时中止操作并保留草稿。超长回复续聊只向模型回放首尾节选并提醒作者，本地完整记录不变，禁止用截断片段生成新的自动压缩记录。
- [会话存储](crates/storage/src/agent/conversations.rs) 在会话 JSON 中返回 `has_unanswered_user`，按整段会话最后一条非过程消息判断。即使首屏全是工具记录也能提示手动继续，无需额外迁移。旧版本已生成的摘要不会自动重写。
- 压缩输入按预算分段，失败或历史超限时提示；资料重复提取使用缓存。摘要仍可能丢失早期决定，不能代替独立决策账本；预算估算不是精确的模型 tokenizer。
- 严格模式下，待确认文件修改在生成预览前记录、预览后持久化；重新打开时重新验证，不自动应用。若上次操作的结果不确定，禁止直接重复应用，须检查文件并舍弃后重新生成。
- 自动和完全模式的文件修改也在预览前保存意图、写入前记录进行中，步骤结果落盘后才清除记录。中断或写入结果不确定时展示原预览并禁止直接重复应用，须检查文件后处理；不自动重放。Shell 和其他外部副作用不在此保障范围。
- 每个工具步骤和更新计划时保存过程记录；最新计划单独存储，不受消息分页影响。重开时未得到最终回复的会话可手动继续，不能恢复中断时尚未完成的模型回复或自动重放整个任务。
- 迁移 0005 新增会话恢复表并回填最新计划。在 Windows 桌面端用本机模拟服务复测了 182 条记录的跨页续跑、92 条消息的手动压缩和 88 条连续工具记录后的恢复。重启后仍能带入首条约束或其摘要。

### 多轮长对话全阶段加固（2026-12-17，Q1–Q10）

- **上下文与压缩修复（Q1–Q4）**：移除 [harness.ts](src/features/agent/harness.ts) 固定 24 条历史硬截断（保留 1.5 MiB 纯文本熔断）；[CompactionRecord](crates/storage/src/agent/conversations.rs) 新增向后兼容可选字段 `kept_recent_count`，重写 `sliceAfterLatestCompaction` 状态机精确保留手动/自动压缩近轮并在 UI/压缩后重置旧 `lastPromptTokens` 校准；新增 `computeRuntimeContextBreakdown` 纳入 `tool`/`tool_calls` 与真实 `prompt_tokens` 增量校准；新增 `groupRuntimeMessages` / `selectCompactionSplit` 按完整 `assistant(tool_calls) + tool` 原子组边界压缩并自动交替摘要角色，单轮支持最多 3 次自动压缩。
- **落盘、截断、重试与真取消（Q5–Q7）**：[store.ts](src/features/agent/store.ts) 按 48 条自动分批调用 `append`（后端 `MAX_APPEND_BATCH` 放宽至 256）；[compatible.rs](crates/llm-proxy/src/compatible.rs) 与 [stream.rs](crates/llm-proxy/src/compatible/stream.rs) 对 `finish_reason=length` 纯文本截断保留正文并透传 `_finish_reason` 引导续写（仍拒残缺 `tool_calls`），将总超时改为读流空闲超时，对 `429/502/503/504` 与建连/超时增加最多 2 次退避重试，识别上下文超长错误触发一次激进压缩重试；新增 `agent_cancel_complete` 真取消底层 HTTP。
- **跨轮记忆与多模态预算（Q8–Q9）**：[conversations.rs](crates/storage/src/agent/conversations.rs) 新增向后兼容可选 `Message.plan` 持久化 `update_plan` 并回注系统提示词；跨轮向全模型注入上一轮简洁 `tool_summary` 并让压缩输入纳入 `tool_event`；[attachments.ts](src/features/agent/attachments.ts) 仅保留最近 2 轮且总字节 ≤ 8 MiB 的历史原图（保底最新提问首图），更早轮次图片自动降级为文字占位。
- **20 步收尾续跑与独立消息分表分页（Q10）**：新增迁移 [0004_conversation_messages.sql](crates/storage/migrations/0004_conversation_messages.sql)（[db.rs](crates/storage/src/db.rs) v4 自动回填存量 `conversations.messages` 到 `conversation_messages`），`Update::Append` 改为 `O(batch)` 行插入；`load` 按最近 80 条及压缩锚点保底返回窗口（`total_messages` / `oldest_seq` / `has_more`），新增 `agent_load_session_messages`（注册 IPC 总数 **115**）向前翻页懒加载；[harness.ts](src/features/agent/harness.ts) 在剩余 2 步与最后 1 步通过末尾 `tool` 消息追加收尾与总结引导（不破坏消息数组协议），[agent-sidebar.tsx](src/features/agent/agent-sidebar.tsx) 提供顶部「加载更早消息」、最新压缩锚点前旧消息默认折叠/展开以及「继续执行」一键续跑衔接条。

### 全局设置与独立备份

- 欢迎页和工作区均可打开设置。通用、编辑器、保存与备份、隐私与权限即时保存。服务商与联网考据需手动保存，关闭时可返回编辑或放弃未保存项。提交密钥是单独操作。
- 本机 settings.json 新增 desktop 偏好和 recentWorks[].position。旧配置按字段使用默认值，服务商 disabled、preferred 默认为 false。无作品格式或数据库迁移。启动续写、光标记录、定期备份和命令行默认关闭。命令行开启后仍走会话权限审批，关闭时 Rust 拒绝执行新的命令。
- 自动保存间隔 0.5–10 秒，自动快照最短间隔 1–60 分钟。文稿历史提供最近 50 条快照预览与确认恢复，恢复前校验当前文稿、文件 ID 和基准哈希，并保存恢复前快照。
- 独立备份只在作品打开期间运行，写入作品外的新目录，清单最后写入。备份覆盖普通作品文件，不包含私有目录、临时文件、历史或会话。副本不会自动清理，打开副本可继续写作。详见 [备份实现](crates/storage/src/backup.rs) 和 [设置页面](src/features/settings/preference-pages.tsx)。

### 输入框附件与多模态资料（2026-12-16）

- 助手输入框通过「＋ → 上传附件」或粘贴剪贴板文件导入，支持 `md / txt / pdf / epub / docx / html / htm / rtf / csv / json / xml` 与 `png / jpg / jpeg / webp / gif`，单文件 ≤ 20 MiB；经 `attachment_import` 或 `attachment_paste` 校验内容与大小后原子复制到 `.zembla/attachments/`，重名递增、不引用外部原路径，失败项逐条提示，单条消息最多 8 个附件。
- 可拖入文件树条目或在正文和大纲编辑器右键引用选区。[引用处理](src/features/agent/composer-attachments.ts) 将路径、选区或文件摘录放入当前会话的附件草稿，原文件无需复制。消息 JSON 的 `attachments[].kind` 新增 `reference` 和 `selection`，兼容已有 `document` 与 `image`，无需数据库结构迁移。
- [附件命令](src-tauri/src/commands/attachment.rs) 共 3 个，含路径导入、剪贴板导入和图片读取（当前注册总数 **115**）；图片读取按需缩放并重编码为 ≤ 1.5 MB 的 JPEG/PNG data URL。
- 资料提取新增 EPUB（按 OPF spine 顺序解析 XHTML、实体解码与加密/损坏检测）；`list_materials` / `extract_material` 保持只读并开放到包括 Home 在内的全部区域。
- 服务商的 `supports_vision` 默认关闭，启用后可添加图片。每条消息最多 8 个附件或引用，文本摘录单份上限 4,000 字符、合计 12,000 字符。模型可用 `extract_material` 继续按行读取资料。图片通过 `attachment_image_data` 转为 `image_url` 内容段，重放历史时按路径重新读取，文件缺失时提供文字说明。`llm-proxy` 对含图片请求限制总载荷 16 MiB、单图 data URL 2 MiB。
- [图片缩略图](src/features/agent/attachment-thumbnail.tsx) 在输入框和历史消息中按需加载。移除草稿附件不会删除已导入的文件。当前没有 OCR，暂不支持扫描件识别、加密 EPUB 或音视频。
- 自动化测试覆盖粘贴、文件拖放、选区引用、草稿隔离、缩略图显示和加载失败。App 测试使用模拟 IPC。Windows 桌面剪贴板、拖放、原生文件选择框与真实视觉模型仍待实机验证。

### 构建与验收目录

Cargo 使用项目内 `Build/rust/`。请勿再将 `CARGO_TARGET_DIR` 指向 `target/` 或 `D:\Build`。测试期间如确实需要独立构建，使用本项目 `Build/` 下专属子目录，结束后清理该测试生成的编译缓存和临时浏览器缓存，保留验收记录和用户数据。正常验收无需创建额外构建目录。2026-12-19 完成编译、Clippy 和全量测试后，开发缓存约 2.70 GiB。4 GiB 为启动时的清理阈值，直接使用 Cargo 时不会自动执行。

## 2. 开发红线与边界提醒

- **前后端隔离**：前端不直接碰磁盘路径，所有作品与文件操作走 [client.ts](src/ipc/client.ts)；调整任何 Rust IPC 命令签名后必须运行 `pnpm bindings` 同步 [bindings.ts](src/ipc/bindings.ts)（禁止手改）。
- **权限与数据保护**：Harness 三档权限默认为严格模式，用户在界面修改权限后在后续发送、换会话和切区时持续保持，直到再次手动切换。自动模式通过 [review.ts](src/features/agent/review.ts) 发起无历史/无工具独立请求裁决，未通过或异常时交由用户单次允许或拒绝。一切修改/重命名/回收均强制校验 `base_hash` 并经 [agent_edit.rs](crates/snapshot/src/agent_edit.rs) 创建写前去重快照。
- **凭据与隐私**：API Key 仅在密码框提交瞬间传给 Rust 存入 Windows 凭据管理器，`run_command` 子进程清除环境继承（绝不透传密钥），日志不得记录书稿正文。

---

## 3. 当前占位、预留与待办边界

1. **数据库与事件预留**：`0001_init.sql` 中的 `proposals` 表（`work_snapshots` 与 `annotations` 已在 P2 接入）及 `events.rs` 中的 `work:validated`、`index:progress` 尚未接入界面流程；主界面暂无独立全库历史快照时间线页面。
2. **兼容旧模块**：`src/features/tree/`（除复用的 `ActivityRailView`）、`src/features/preference/PreferencePanel.tsx` 与 `tree_*`/`hierarchy_*` 13 个命令保留以维持旧层级测试与兼容，当前主应用 `Preference` 已采用 [WorkPreferenceView.tsx](src/features/preference/WorkPreferenceView.tsx)。
3. **后续演进（宏观调度与生态扩展）**：Harness P0–P3、多轮长对话全阶段加固（Q1–Q10）、会话用量台账与本机权限持久化、Papyrus 多层委派、版本检查与静默更新（`1.0.0`，共 **41 项工具**、**126 个 IPC 命令**）、输入框附件与多模态资料链路、全书指南/助手个性化双体系以及 Forge 可扩展工作台核心链路已全部落地。下一步将继续推进 `Folio` 跨区宏观调度能力与第三方渲染插件生态。真实大模型服务商与 Windows 桌面端完整流程仍在持续联调中。

---

## 4. 验证状态与回归测试入口

- **最近一次验证结果（`2026-12-19`）**：
  - `pnpm lint`、`pnpm typecheck`、`pnpm test`（**24 个测试文件 / 294 项用例全过**）、`./scripts/check-layering.ps1`、`cargo fmt --all --check`、`cargo clippy --workspace --all-targets -- -D warnings`、`cargo test --workspace`（**231/231 全过**）全部通过。
  - Rust 测试已移除对 `fixtures/示例作品/` 的依赖（现保留供手工实机测试自由改动）：`zembla` (5/5)、`zembla-core` (38/38)、`zembla-llm-proxy` (28/28)、`zembla-snapshot` (11/11)、`zembla-storage --lib` (127/127)、`flat_work_folders` (6/6)、`t2_1a_recovery` (2/2)、`t2_4_fs_ops` (3/3)、`t2_4_hierarchy` (4/4)、`t2_5_links` (1/1)、`t3_1_file_io` (4/4)、`t3_5_watcher_conflict` (2/2) 均全部通过。
  - [界面测试](src/app/App.test.tsx) 和 [会话测试](src/features/agent/store.test.ts) 用模拟接口验证跨服务商切换、同名模型排队、旧历史保留与计划卡清除。Rust 测试验证重开后的模型与端点、旧计划缓存和待确认变更。跨服务商切换尚未连接真实厂商实测。
  - 新增桌面回归覆盖本地兼容网关的 Gemini 档位自动识别、Enter 发送、偏好助手导航、HTTP 403 与 502，以及成功建连后收到的流式错误事件。使用隔离配置和本机模拟端点。
  - Windows 隔离作品实测通过。模拟接口收到立即追加和后续排队请求，两次均使用新选的高推理档位。归档、移回、设定多分支、资料父层 1 份与子层 4 份、粘贴 Markdown 与截图、历史缩略图均可用。另用混合目录模拟旧作品，未改动的历史上传隐藏，作者自存文件可见，重启后旧图可读。
  - Windows 调试构建和 Vite 生产构建通过。使用本机模拟服务在 Tauri + WebView2 回归了超过 2 MiB 的流式传输、2,097,156 字节正文和 524,289 字节思考内容。检查 SQLite 与重启后的会话，回答完整，续聊可用。未使用真实服务商或个人作品。
  - [旧稿整理回归](src/features/agent/organize.test.ts) 覆盖同目录不同用途、分段阅读到末尾、超过 100 篇、无法提取、遗漏编号和取消。新对话问候、快捷入口与确认移动见 [应用交互测试](src/app/App.test.tsx)。
- **核心回归入口**：
  - 前端：[App.test.tsx](src/app/App.test.tsx)、[Forge 协议](src/features/forge/protocol.test.ts)、[会话隔离](src/features/agent/store.test.ts)、[Home 文件树](src/features/workspace/home-file-tree.test.tsx)、[harness.test.ts](src/features/agent/harness.test.ts)、[Editor.test.tsx](src/features/editor/Editor.test.tsx)、[Welcome.test.tsx](src/features/welcome/Welcome.test.tsx)、[roundtrip.test.ts](src/features/editor/roundtrip.test.ts)
  - 后端：[flat_work_folders.rs](crates/storage/tests/flat_work_folders.rs)、[t2_1a_recovery.rs](crates/storage/tests/t2_1a_recovery.rs)、[t2_5_links.rs](crates/storage/tests/t2_5_links.rs)、[t3_1_file_io.rs](crates/storage/tests/t3_1_file_io.rs)、[t3_5_watcher_conflict.rs](crates/storage/tests/t3_5_watcher_conflict.rs)

- 作品决定支持助手提议记录，作者确认后写入当前作品，跨会话读取；不会自动把推测写成决定。当前尚无语义检索、变更历史或自动合并。
