# Zembla 代码阅读指南（`CODEBASE.md`）

> 核对基线：`2026-12-19` · 面向对象：人类开发者与接手任务的 AI
> 接手时先看 [开发交接](HANDOFF.md) 和 [领域术语](CONTEXT.md)，运行 `git status --short` 核对工作树。若本地有 `AGENTS.md`，按第 8 节顺序阅读 `docs/codebase/` 中的概括篇和相关详篇。

---

## 1. 一分钟速览与仓库地图

Zembla（微火）是面向长篇创作的 Windows 桌面写作应用：作品保存在普通本地文件夹，正文使用纯净 Markdown；前端采用 React 19 + TypeScript + Tailwind v4 + Zustand + Milkdown + CodeMirror 6，后端通过 Tauri 2 路由至 Rust Workspace（`core` / `storage` / `snapshot` / `llm-proxy`）。

```text
d:\Codes\Zembla\
├── src/                         # 前端应用（React + TS strict + Zustand + i18n）
│   ├── main.tsx                 # 入口：初始化全局主题后挂载 App
│   ├── app/                     # App 顶层工作台、无边框 TitleBar、底部 StatusBar
│   ├── features/
│   │   ├── welcome/             # 欢迎页（新建、打开、导入、最近作品与整部回收）
│   │   ├── workspace/           # 活动栏、Home 全书文件树、分区导航、Before 设定卡片与资料档案袋
│   │   ├── editor/              # 双模编辑器（Milkdown + CodeMirror 6）、批注面板、自动保存与冲突解决
│   │   ├── outline/             # 大纲目录区块解析器
│   │   ├── agent/               # Harness（41 项工具含作品决定、指南委派与跨作品记忆、20 步循环、个性化注入、/指令、压缩与过程侧栏）
│   │   ├── skills/              # Tutorial「写作指南合集」与分卷指南/专项技能工作区（Sidebar / Editor / BranchIcon / Store）
│   │   ├── forge/               # Forge 可扩展工作台（zembla.forge/v1 协议、三层渲染器、iframe 沙箱桥接与源码/JSON 编辑）
│   │   ├── preference/          # Preference 作品概况与全书总纲编辑、助手分工与会话入口（另保留旧 Hierarchy 兼容模块）
│   │   ├── settings/            # 设置弹窗（通用、编辑器、保存与备份、模型配置、助手个性与改名/记忆、联网考据、隐私与权限、配色）
│   │   ├── tree/                # 兼容旧层级的组件（ActivityRailView 被 FolderNavigation 复用）
│   ├── ipc/                     # tauri-specta 生成绑定 bindings.ts（禁手改）与 client.ts
│   ├── ui/theme.css             # 六套浅/深全局配色令牌与编辑器 CSS
│   └── i18n/zh-CN.ts            # 统一简体中文文案词典
├── src-tauri/                   # Tauri 2 桌面宿主（main.rs、lib.rs 126 命令注册、WorkServices、CSP/Capabilities）
├── crates/
│   ├── core/                    # 纯领域规则（WorkPath、命名、清单、Forge 视图规范、Skill 元数据/解析、Agent 个性档案、frontmatter、大纲、双链、字数，无 I/O）
│   ├── storage/                 # 唯一允许读写作品磁盘与 SQLite 的 crate（atomic_write / WorkRoot / watcher / forge / attachment / skills & materials 后端）
│   ├── snapshot/                # 去重快照（BLAKE3 + zstd）、diff 与 Agent 写前快照/改稿应用
│   └── llm-proxy/               # 唯一允许发外网请求的 crate（Chat Completions 流式代理/遥测、web_search/web_fetch 与 Windows 凭据）
├── fixtures/                    # 测试夹具（示例作品、三万字压测、往返与字数用例）
├── scripts/check-layering.ps1   # Cargo workspace 分层依赖强制检查
├── .cargo/config.toml           # 将 Cargo/MSVC link.exe 临时目录固定到项目内 linktmp/
├── .vscode/                     # VS Code 推荐插件、工作区设置与 MSVC/Vitest 断点调试配置
└── .github/workflows/ci.yml     # Windows CI 全门禁检查与 `v*` 标签 NSIS 打包
```

---

## 2. 分层架构、入口与 126 个 IPC 命令

```text
React / Zustand ──► src/ipc/client.ts (Zod) ──► src/ipc/bindings.ts
                                                      │
src-tauri/src/lib.rs (build_bindings: 126 命令) ◄─────┘
        ├──► crates/llm-proxy          (无内部存储依赖)
        ├──► crates/snapshot ──┐
        └──► crates/storage ◄──┘──► crates/core (纯逻辑，零 I/O)
```

- **双进程启动与关窗拦截**：[main.rs](src-tauri/src/main.rs) → [lib.rs](src-tauri/src/lib.rs) 设置 Windows `AppUserModelID` 与任务栏大小图标、注入 `WorkServices`（[state.rs](src-tauri/src/state.rs) 持有 `manager`、`settings`、`watcher`、`agent_changes`、`agent_commands`、`allow_close`），Debug 启动自动导出 [bindings.ts](src/ipc/bindings.ts)。关闭主窗口时若 `allow_close == false`，先拦截并发出 `app:close-requested`（[events.rs](src-tauri/src/events.rs)），等待前端保存未落盘正文（最多 5 秒）后再调 `app_confirm_close` 退出。
- **权限隔离**：[main.json](src-tauri/capabilities/main.json) 不赋予前端 `tauri-plugin-fs` 权限；[tauri.conf.json](src-tauri/tauri.conf.json) 的 CSP 禁用前端直连外网（仅放行 `frame-src 'self' blob:;` 用于严格沙箱化 `<iframe sandbox="allow-scripts">` 渲染工作台自定义 HTML 视图）。
- **126 个注册命令**：集中注册在 [lib.rs](src-tauri/src/lib.rs#L204-L335)，分属 `system.rs`（24，含版本与静默更新 `app_get_version` / `app_check_update` / `app_download_update` / `app_apply_update_now`、`settings_open_agent_request_logs`、本机权限持久化 `settings_get_agent_permissions` / `settings_set_agent_permission`、全局/单作品助手改名 4 个与个性化/动态记忆档案 4 个）、`agent.rs`（55，含 `agent_search_work_decisions`、`agent_project_memory`、`agent_project_memory_notes`、`agent_papyrus`、`agent_save_effort_override`、`agent_organize_inventory`、`agent_organize_read`、`agent_organize_apply`、`agent_cancel_complete`、`agent_load_session_messages` 与 `agent_manage_session`）、`attachment.rs`（3 个，含 `attachment_import` / `attachment_paste` / `attachment_image_data`）、`skills.rs`（6）、`forge.rs`（6）、`work.rs`（6）、`tree.rs`（13，旧树兼容）、`file.rs`（13，含 `app_confirm_close`）。签名变更时必须运行 `pnpm bindings` 同步并通过 [client.ts](src/ipc/client.ts) 做 Zod 校验和 `AppErrorException` 转换；后端错误映射在 [error.rs](src-tauri/src/error.rs)。
- **原生事件**（[events.rs](src-tauri/src/events.rs)）：活跃发出 `fs:changed`、`fs:renamed`、`app:close-requested`；`work:validated` 与 `index:progress` 为预留常量。

---

## 3. 工作区、双模编辑器与磁盘安全底座

- **欢迎页与作品会话**：[Welcome.tsx](src/features/welcome/Welcome.tsx) 经 [work.rs](src-tauri/src/commands/work.rs) 与 [work_access.rs](crates/storage/src/work_access.rs) 处理创建、打开、无损导入已有文件夹与整部作品移入 Windows 回收站。打开时由 [WorkSession](crates/storage/src/work_session.rs) 与 [WorkManager](crates/storage/src/work_manager.rs) 获取 `.zembla/lock` 排他锁、执行 SQL 迁移（[db.rs](crates/storage/src/db.rs)）、`recover_pending_ops()`（[op_log.rs](crates/storage/src/op_log.rs)）、`scan_work()`（[index.rs](crates/storage/src/index.rs)）并启动 [WorkWatcher](crates/storage/src/watcher.rs)。
- **工作区、Before、Forge、Tutorial 与 Preference**：[TitleBar.tsx](src/app/TitleBar.tsx) 承接 `Home` 全局视图按钮；[FolderNavigation.tsx](src/features/workspace/FolderNavigation.tsx) 复用 `ActivityRailView`（[ActivityRail.tsx](src/features/tree/ActivityRail.tsx)）渲染可折叠可调宽导航栏，提供 After/Vague/Before/Forge/Tutorial/Preference 六个一级栏位。Before 下的设定与资料由 **Lore** 共同服务，拆成两个视图。加上标题栏的 Home，全局共 8 项 `WorkspaceView`。[Home 文件树](src/features/workspace/home-file-tree.tsx) 展示六个分区，右侧常驻 **Folio**。After/Vague 使用 [writing-file-tree.tsx](src/features/workspace/writing-file-tree.tsx) 与 [work_folders.rs](crates/storage/src/work_folders.rs)；Before 由 [entry-library.tsx](src/features/workspace/entry-library.tsx)、[entry-dialog.tsx](src/features/workspace/entry-dialog.tsx) 与 [material-shelf.tsx](src/features/workspace/material-shelf.tsx)、[material-library.tsx](src/features/workspace/material-library.tsx) 支撑；**Forge**（[ForgeSidebar.tsx](src/features/forge/ForgeSidebar.tsx)、[ForgeWorkspaceView.tsx](src/features/forge/ForgeWorkspaceView.tsx)、[forge/store.ts](src/features/forge/store.ts)、[renderers/registry.ts](src/features/forge/renderers/registry.ts) 与后端 [core/forge.rs](crates/core/src/forge.rs)、[storage/forge.rs](crates/storage/src/forge.rs)、[commands/forge.rs](src-tauri/src/commands/forge.rs)）支持单文件 `*.forge.json` 与 `forge.json + data.json + view.html` 交互包，提供关系图/时间线/矩阵内建原语、`sandbox:html` 隔离 `Blob` iframe 桥接及 `plugin:*/*` 扩展注册槽位；**Preference**（[PreferenceSidebar.tsx](src/features/preference/PreferenceSidebar.tsx)、[WorkPreferenceView.tsx](src/features/preference/WorkPreferenceView.tsx)）展示与编辑全书元数据、全书总纲 `指南/SKILL.md`（同步 `zembla.json` 书名）与助手分工与会话入口；**Tutorial**（[SkillTreeSidebar.tsx](src/features/skills/SkillTreeSidebar.tsx)、[SkillEditorPane.tsx](src/features/skills/SkillEditorPane.tsx)、[skills/store.ts](src/features/skills/store.ts)）默认呈现「写作指南合集」总览，管理四大分卷指南（兼容旧 `指南/资料/`）及其任意深度专项技能。切区由 [useWorkspaceFolder.ts](src/features/workspace/useWorkspaceFolder.ts) 保护未保存稿件。
- **双模编辑器与往返**：[EditorPane.tsx](src/features/editor/EditorPane.tsx) 挂载 [EditEditor.tsx](src/features/editor/EditEditor.tsx)（Milkdown）或 [SourceEditor.tsx](src/features/editor/SourceEditor.tsx)（CodeMirror 6）以及可折叠批注栏 [AnnotationsPanel.tsx](src/features/editor/AnnotationsPanel.tsx)。[editor/store.ts](src/features/editor/store.ts) 维护 默认 1.5s 自动保存、300ms 字数统计防抖（前后端共享口径：[wordcount.ts](src/features/editor/wordcount.ts) / [wordcount.rs](crates/core/src/wordcount.rs)）、IME 保护、并发保存合并、行号滚动定位与实时选区上下文；[markdown.ts](src/features/editor/markdown.ts)、[markdown-source.ts](src/features/editor/markdown-source.ts)、[frontmatter.ts](src/features/editor/frontmatter.ts) 与 [outline.ts](src/features/outline/outline.ts) 保障往返字节无损。
- **安全写盘、数据库与快照**：[WorkRoot](crates/storage/src/work_fs.rs) 与 [atomic_write](crates/storage/src/atomic.rs)（同目录临时文件 + `MoveFileExW` 重试）负责所有写盘，[encoding.rs](crates/storage/src/encoding.rs) 与 [file_io.rs](crates/storage/src/file_io.rs) 保留原始 BOM/CRLF 与编码安全。`0001_init.sql` 至 [0008_conversation_usage.sql](crates/storage/migrations/0008_conversation_usage.sql) 共建 **14 张表**（schema v8，`proposals` 预留）：`conversation_messages` 支持长会话按行增量追加与按压缩锚点分页读取，`conversation_recovery` 保存恢复记录和最新计划，`work_decisions` 单独保存作者确认的作品决定，`conversation_usage` 按 `(conversation_id, request_id)` 持久化纯数字用量与缓存账本。[crates/snapshot](crates/snapshot/src/lib.rs) 以 `blake3` + `zstd` 去重存储（`auto` 间隔 300s，`agent`/`manual`/`restore`/`external` 无节流），并通过 [agent_edit.rs](crates/snapshot/src/agent_edit.rs) 为全部 Agent 写入、双链级联重命名、快照恢复与回收提供写前快照。

---

## 4. Harness 写作助手全链路（P0–P3）

- **前端引擎（`src/features/agent/`）**：
  - [输入框附件与引用](src/features/agent/composer-attachments.ts) 接收剪贴板文件、[文件树拖放](src/features/workspace/file-drag.ts)及[编辑器选区](src/features/editor/EditorPane.tsx)。外部文件经 [Rust 存储层](crates/storage/src/attachment.rs) 导入，内部文件和选区作为引用保存在消息中。[attachments.ts](src/features/agent/attachments.ts) 负责摘录预算、图片与历史消息装配。
  - [project_memory.rs](crates/storage/src/agent/project_memory.rs) 在受保护的作品私有目录按需物化概要与版本化出处摘记（支持列出与精确移除）；[project-memory.ts](src/features/agent/project-memory.ts) 在每轮开始冻结快照并追加到当轮 `user` 消息末尾，保护多轮与步骤内 Prompt Cache 前缀，不写回会话也不挤占作品决定预算。
  - [tools/registry.ts](src/features/agent/tools/registry.ts) 定义 **41 项工具**及其风险和权限。Home 的 **Folio** 沿用 `preference` 会话键，开放 18 项工具，包括 `propose_work_decision`、`list_materials`、`extract_material`、检查点、任务编排、委派与记忆。Folio 不能直接改稿。
  - [agent-tree.ts](src/features/agent/agent-tree.ts) 与 [skills-context.ts](src/features/agent/skills-context.ts) 负责助手分工、指南装配和 `/指令`。**Quill** 写正文，**Arc** 写大纲，**Lore** 管理设定与资料，**Atlas** 仅可修改 `工作台/` 内的受管视图文件。**Rubric** 管理 `指南/`，其他五位助手可通过 `delegate_guide` 委派。`delete_file` 在对应助手的既有可写范围内回收单个受管文本文件，先核对最新哈希并保留原始字节快照，拒绝目录、固定指南、链接及跨区域文件；只读研究子任务与 Preference 不开放此工具。Forge 禁用 `propose_frontmatter_edit`。
  - 所有助手可通过 `update_agent_memory` 更新[跨作品档案](crates/core/src/agent_profile.rs)，消极和主动模式都需确认，自由模式自动写入。作品指南优先于全局偏好。[tools/truncate.ts](src/features/agent/tools/truncate.ts) 将工具输出限制在 `24 KiB`。
  - [live-inference.ts](src/features/agent/live-inference.ts) 在实际模型调用边界按会话采样并收敛到 [ContextWindowPopover](src/features/agent/context-window-popover.tsx)（不渲染常驻空规划卡，不混入子代理指标，生成中保留 `lastPromptTokens` 校准）；最终统计与缓存规范化来自 [compatible.rs](crates/llm-proxy/src/compatible.rs)。请求日志由 [diagnostics.rs](crates/llm-proxy/src/diagnostics.rs) 只投影已过滤的数据，宿主把 JSON 交给 [request_log.rs](crates/storage/src/request_log.rs) 写入应用配置目录；代理不依赖存储层。
  - **Papyrus 多层委派**：[papyrus.ts](src/features/agent/papyrus.ts)、[delegation.ts](src/features/agent/delegation.ts)、[PapyrusPanel.tsx](src/features/agent/PapyrusPanel.tsx) 与 [AgentMap.tsx](src/features/preference/AgentMap.tsx) 让每个内置与运行时 Agent 在现有角色边界内拆分最多 3 层 / 4 并发同级子任务（经 `agent_papyrus` 持久化在所属会话元数据，`json_patch(COALESCE(...))` 兼容旧行且限制 512 KiB）；统一通过 [client.ts](src/ipc/client.ts) 调用，定向重派走结构化 `directedTask` 参数，不污染对话历史，子代理只读审批展示可读目标。
  - **本机权限与用量账本**：[permissions.ts](src/features/agent/permissions.ts) 经 `settings_get_agent_permissions` / `settings_set_agent_permission` 将权限模式持久化在应用本机 `settings.json`（不进作品目录、不用 `localStorage`）；[usage.rs](crates/storage/src/agent/conversations/usage.rs) 记录纯数字请求/缓存/耗时账本；[独立用量底栏](src/features/agent/session-usage-bar.tsx) 展示会话累计平均生成速度、缓存命中率及以 M 计的总 token；[上下文弹窗](src/features/agent/context-window-popover.tsx) 保留明细。[轮末回执](src/features/agent/usage-display.ts) 跟随已完成的助手回复、排在下一个用户提问前，续写与追加不另计轮次，`begin_usage` 异常时降级跳过不阻断对话。
  - **版本检查与静默更新（1.0.0）**：[updater.rs](crates/llm-proxy/src/updater.rs) 独占 GitHub Releases HTTPS 检查与 `latest.json` + BLAKE3 流式校验下载（拒绝预发布版与非官方域名）；[updater.ts](src/features/settings/updater.ts) 与 `设置 → 通用` 支持后台静默下载、退出时静默 NSIS 覆盖安装或一键重启更新（保留 `%APPDATA%\Zembla` 与全部作品数据库），[release-manifest.rs](src-tauri/src/bin/release-manifest.rs) 在发版时生成清单。
  - [harness.ts](src/features/agent/harness.ts) 驱动最多 20 步 ReAct 循环（单步最多接收 32 个工具调用，按顺序逐项执行、`AbortSignal` 联动 `agent_cancel_complete` 真取消），无固定 24 条截断、按原子消息组安全压缩并支持 400 超长自动降级与 `length` 保留续写，支持多文件 ChangeSet、追问卡 `ask_user`、持久化 `update_plan`、跨区定位 `navigate_to`、只读调研与共享指南子任务 [subagent.ts](src/features/agent/subagent.ts)（`delegate_research` / `runGuideSubagent()`，其中 `delegate_guide` 复用父区三档权限与写前快照，应用后同步广播刷新指南树与 `/` 菜单）、运行时上下文统计 [context.ts](src/features/agent/context.ts) 与状态机压缩 [compaction.ts](src/features/agent/compaction.ts)；[review.ts](src/features/agent/review.ts) 在自动模式下发起无历史/无工具独立审批请求。
  - [agent/store.ts](src/features/agent/store.ts) 通过 `createAgentWorkspace` 按作品、区域和会话管理并发任务，按 48 条自动分批落盘。各会话独立保留流式正文和思考、`plan`、`telemetry`、草稿、审批和停止信号；[agent-sidebar.tsx](src/features/agent/agent-sidebar.tsx) 配合 [tool-process.tsx](src/features/agent/tool-process.tsx) 渲染 `ThinkingBlock`、`StepNote`、`ToolActivity`（去框动态聚合 + 小图标 + 可点路径）、可折叠复制的 `ShellCommandCard`（保留 `bash/pwsh/powershell` 标注）、[ContextWindowPopover](src/features/agent/context-window-popover.tsx)、`CompactionDivider`、`PlanCard`、`ChangeSetPanel`、`TrashConfirmDialog` 与 `UserQuestionCard`。
- **后端支撑**：[agent.rs](crates/storage/src/agent.rs)、[writing.rs](crates/storage/src/agent/writing.rs)、[materials.rs](crates/storage/src/agent/materials.rs)（PDF/EPUB/DOCX/TXT/HTML/RTF 等文本与图片列举/提取）、[attachment.rs](crates/storage/src/attachment.rs) 与 [commands/attachment.rs](src-tauri/src/commands/attachment.rs)（私有附件导入、旧版上传识别、图片校验/缩放/重编码 data URL）、[annotations.rs](crates/storage/src/annotations.rs)、[search.rs](crates/storage/src/agent/search.rs)、[shell.rs](crates/storage/src/agent/shell.rs)、[conversations.rs](crates/storage/src/agent/conversations.rs)（含 `reasoning`、`tool_event`、`compaction.kept_recent_count`、`plan` 与 `attachments` 持久化）以及 [crates/llm-proxy](crates/llm-proxy/src/lib.rs)（`StreamDelta` 文本与思考流式代理/遥测、`CancelToken` 真取消、瞬时重试/空闲超时/`length` 保留、OpenAI 兼容 `image_url` 多模态内容段校验与透传、[web.rs](crates/llm-proxy/src/web.rs) 安全外网搜索与网页正文抓取、Windows 凭据管理）；前端 [attachments.ts](src/features/agent/attachments.ts) 负责摘录装配、近 2 轮 / 8 MiB 预算内图片解析与多模态消息构造。

---

## 5. 按任务快速找入口

| 要改的行为 | 先看这些文件 |
|---|---|
| 模型切换、推理档位与请求校验 | [选择菜单](src/features/agent/composer-options.tsx)、[厂商适配](src/features/agent/reasoning-effort.ts)、[服务商和端点校验](src-tauri/src/commands/agent.rs) |
| 归档、立即追加、队列与活动计划 | [会话列表](src/features/agent/session-history.tsx)、[会话状态](src/features/agent/store.ts)、[持久化与旧计划兼容](crates/storage/src/agent/conversations.rs) |
| HTTP 错误、流式响应与工具参数 | [代理错误](crates/llm-proxy/src/error.rs)、[流式解析](crates/llm-proxy/src/compatible/stream.rs)、[调用校验](src/features/agent/tool-calls.ts) |
| 新对话问候、加号菜单、`/compact` 和 `/organize` | [助手面板](src/features/agent/agent-sidebar.tsx)、[命令识别](src/features/agent/skills-context.ts)、[中文文案](src/i18n/zh-CN.ts) |
| 旧稿全文分析、逐篇调整与确认移动 | [分段阅读与建议](src/features/agent/organize.ts)、[清单面板](src/features/agent/organize-panel.tsx)、[范围与哈希校验](crates/storage/src/agent/organize.rs)、[快照和执行](crates/snapshot/src/agent_edit.rs) |
| 长回复接收、保存、历史分页与续聊 | [流式响应](crates/llm-proxy/src/compatible/stream.rs)、[普通响应](crates/llm-proxy/src/compatible.rs)、[消息存储](crates/storage/src/agent/conversations.rs)、[跨页读取](src/features/agent/store.ts)、[模型上下文](src/features/agent/harness.ts) |
| 活动栏、标题栏、导航栏与切区快捷键 | [App.tsx](src/app/App.tsx)、[TitleBar.tsx](src/app/TitleBar.tsx)、[FolderNavigation.tsx](src/features/workspace/FolderNavigation.tsx)、[useWorkspaceFolder.ts](src/features/workspace/useWorkspaceFolder.ts) |
| 欢迎页、创建/导入与整部作品回收 | [Welcome.tsx](src/features/welcome/Welcome.tsx)、[work.rs](src-tauri/src/commands/work.rs)、[work_access.rs](crates/storage/src/work_access.rs) |
| Before 设定与资料多级树、卡片与浮窗 | [library-folders.tsx](src/features/workspace/library-folders.tsx)、[material-shelf.tsx](src/features/workspace/material-shelf.tsx)、[entry-library.tsx](src/features/workspace/entry-library.tsx)、[entry-dialog.tsx](src/features/workspace/entry-dialog.tsx)、[material-library.tsx](src/features/workspace/material-library.tsx)、[work_folders.rs](crates/storage/src/work_folders.rs) |
| 编辑器双模、属性栏、IME、保存与冲突 | [EditorPane.tsx](src/features/editor/EditorPane.tsx)、[editor/store.ts](src/features/editor/store.ts)、[file.rs](src-tauri/src/commands/file.rs)、[file_io.rs](crates/storage/src/file_io.rs)、[watcher.rs](crates/storage/src/watcher.rs) |
| Harness 工具、权限、Shell 与过程卡片 | [tools/registry.ts](src/features/agent/tools/registry.ts)、[harness.ts](src/features/agent/harness.ts)、[tool-process.tsx](src/features/agent/tool-process.tsx)、[agent-sidebar.tsx](src/features/agent/agent-sidebar.tsx)、[agent.rs](src-tauri/src/commands/agent.rs)、[storage/agent.rs](crates/storage/src/agent.rs) |
| 助手附件、引用、缩略图与多模态消息 | [composer-attachments.ts](src/features/agent/composer-attachments.ts)、[attachment-thumbnail.tsx](src/features/agent/attachment-thumbnail.tsx)、 [attachments.ts](src/features/agent/attachments.ts)、[agent-sidebar.tsx](src/features/agent/agent-sidebar.tsx)、[storage/attachment.rs](crates/storage/src/attachment.rs)、[materials.rs](crates/storage/src/agent/materials.rs)、[commands/attachment.rs](src-tauri/src/commands/attachment.rs)、[compatible.rs](crates/llm-proxy/src/compatible.rs) |
| 设置、助手个性、改名、动态记忆与配色 | [agent-settings.tsx](src/features/settings/agent-settings.tsx)、[agent-persona-settings.tsx](src/features/settings/agent-persona-settings.tsx)、[agent-names-settings.tsx](src/features/settings/agent-names-settings.tsx)、[model-settings.tsx](src/features/settings/model-settings.tsx)、[settings/store.ts](src/features/settings/store.ts)、[recent.rs](crates/storage/src/recent.rs)、[theme.css](src/ui/theme.css)、[llm-proxy/credentials.rs](crates/llm-proxy/src/credentials.rs) |
| 路径校验、原子写盘、双链级联与恢复 | [core/path.rs](crates/core/src/path.rs)、[work_fs.rs](crates/storage/src/work_fs.rs)、[atomic.rs](crates/storage/src/atomic.rs)、[fs_ops.rs](crates/storage/src/fs_ops.rs)、[op_log.rs](crates/storage/src/op_log.rs) |
| Preference 作品综述、Tutorial 指南树与 `/指令` 装配 | [WorkPreferenceView.tsx](src/features/preference/WorkPreferenceView.tsx)、[PreferenceSidebar.tsx](src/features/preference/PreferenceSidebar.tsx)、[SkillTreeSidebar.tsx](src/features/skills/SkillTreeSidebar.tsx)、[SkillEditorPane.tsx](src/features/skills/SkillEditorPane.tsx)、[skills/store.ts](src/features/skills/store.ts)、[core/skill.rs](crates/core/src/skill.rs)、[storage/skills.rs](crates/storage/src/skills.rs)、[commands/skills.rs](src-tauri/src/commands/skills.rs) |
| Forge 工作台协议、三层渲染与沙箱桥接 | [core/forge.rs](crates/core/src/forge.rs)、[storage/forge.rs](crates/storage/src/forge.rs)、[commands/forge.rs](src-tauri/src/commands/forge.rs)、[protocol.ts](src/features/forge/protocol.ts)、[forge/store.ts](src/features/forge/store.ts)、[ForgeSidebar.tsx](src/features/forge/ForgeSidebar.tsx)、[ForgeWorkspaceView.tsx](src/features/forge/ForgeWorkspaceView.tsx)、[renderers/registry.ts](src/features/forge/renderers/registry.ts) |
| IPC 类型生成与分层检查 | [lib.rs](src-tauri/src/lib.rs)、[client.ts](src/ipc/client.ts)、[check-layering.ps1](scripts/check-layering.ps1) |

---

## 6. 运行、门禁与常用测试命令

Windows 开发环境安装依赖后，可双击 [启动微火.bat](启动微火.bat) 以管理员权限启动。开发服务、编译输出和 WebView2 缓存设置见脚本。

Cargo 和 Vite 分别输出到 `Build/rust/` 和 `Build/web/`。`pnpm dev` 与 `pnpm build` 启动前运行[缓存检查](scripts/check-build-cache.mjs)，超过 4 GiB 时清理开发和测试缓存。该阈值只检查 `Build/rust/debug/`，直接执行 Cargo 时不会触发。

```powershell
# 启动桌面开发环境（Vite 固定端口 1420 + Tauri）
pnpm install --frozen-lockfile
pnpm dev

# 每次改动后必跑的全量门禁
pnpm lint
pnpm typecheck
pnpm test
cargo fmt --all --check
cargo clippy --workspace --all-targets -- -D warnings
cargo test --workspace

# IPC 变更与依赖方向校验
pnpm bindings
./scripts/check-layering.ps1
```

> 说明：`fixtures/示例作品/` 仅供手工调试与实机体验使用（可自由改动，不绑定自动化测试）；`fixtures/large/`、`fixtures/roundtrip/`、`fixtures/wordcount/` 为自动化测试数据（参见 [fixtures/README.md](fixtures/README.md)）。根目录的 `AGENTS.md`、本地 `docs/` 与 `.vscode/` 忽略策略见 [.gitignore](.gitignore)。
