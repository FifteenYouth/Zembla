# Zembla 代码阅读指南（`CODEBASE.md`）

> 核对基线：`2026-12-16` · 面向对象：人类开发者与接手任务的 AI
> 接手前先按 [AGENTS.md §8](AGENTS.md#L83-L99) 顺序阅读：先看 [HANDOFF.md](HANDOFF.md)、[CONTEXT.md](CONTEXT.md) 并跑 `git status --short`。若本地工作区包含 `docs/codebase/`，其中 **7 篇代码分布详篇**（特别是 [07 · 概括篇：项目目标与当前进度](docs/codebase/07-概括篇-项目目标与当前进度.md)）提供了更细的逐文件与时序图解。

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
│   │   ├── agent/               # Harness（38 项工具含指南委派与跨作品记忆工具、20 步循环、个性化注入、/指令、压缩与过程侧栏）
│   │   ├── skills/              # Tutorial「写作指南合集」与分卷指南/专项技能工作区（Sidebar / Editor / BranchIcon / Store）
│   │   ├── forge/               # Forge 可扩展工作台（zembla.forge/v1 协议、三层渲染器、iframe 沙箱桥接与源码/JSON 编辑）
│   │   ├── preference/          # Preference 作品概况与全书总纲编辑、助手与指南总览（另保留旧 Hierarchy 兼容模块）
│   │   ├── settings/            # 设置弹窗（通用、编辑器、保存与备份、模型配置、助手个性与改名/记忆、联网考据、隐私与权限、配色）
│   │   ├── tree/                # 兼容旧层级的组件（ActivityRailView 被 FolderNavigation 复用）
│   ├── ipc/                     # tauri-specta 生成绑定 bindings.ts（禁手改）与 client.ts
│   ├── ui/theme.css             # 六套浅/深全局配色令牌与编辑器 CSS
│   └── i18n/zh-CN.ts            # 统一简体中文文案词典
├── src-tauri/                   # Tauri 2 桌面宿主（main.rs、lib.rs 107 命令注册、WorkServices、CSP/Capabilities）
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

## 2. 分层架构、入口与 107 个 IPC 命令

```text
React / Zustand ──► src/ipc/client.ts (Zod) ──► src/ipc/bindings.ts
                                                      │
src-tauri/src/lib.rs (build_bindings: 107 命令) ◄─────┘
        ├──► crates/llm-proxy          (无内部存储依赖)
        ├──► crates/snapshot ──┐
        └──► crates/storage ◄──┘──► crates/core (纯逻辑，零 I/O)
```

- **双进程启动与关窗拦截**：[main.rs](src-tauri/src/main.rs) → [lib.rs](src-tauri/src/lib.rs) 设置 Windows `AppUserModelID` 与任务栏大小图标、注入 `WorkServices`（[state.rs](src-tauri/src/state.rs) 持有 `manager`、`settings`、`watcher`、`agent_changes`、`agent_commands`、`allow_close`），Debug 启动自动导出 [bindings.ts](src/ipc/bindings.ts)。关闭主窗口时若 `allow_close == false`，先拦截并发出 `app:close-requested`（[events.rs](src-tauri/src/events.rs)），等待前端保存未落盘正文（最多 5 秒）后再调 `app_confirm_close` 退出。
- **权限隔离**：[main.json](src-tauri/capabilities/main.json) 不赋予前端 `tauri-plugin-fs` 权限；[tauri.conf.json](src-tauri/tauri.conf.json) 的 CSP 禁用前端直连外网（仅放行 `frame-src 'self' blob:;` 用于严格沙箱化 `<iframe sandbox="allow-scripts">` 渲染工作台自定义 HTML 视图）。
- **107 个注册命令**：集中注册在 [lib.rs](src-tauri/src/lib.rs#L204-L315)，分属 `system.rs`（17，含全局/单作品助手改名 4 个与个性化/动态记忆档案 4 个）、`agent.rs`（44）、`attachment.rs`（2：`attachment_import` / `attachment_image_data`）、`skills.rs`（6）、`forge.rs`（6）、`work.rs`（6）、`tree.rs`（13，旧树兼容）、`file.rs`（13，含 `app_confirm_close`）。签名变更时必须运行 `pnpm bindings` 同步并通过 [client.ts](src/ipc/client.ts) 做 Zod 校验和 `AppErrorException` 转换；后端错误映射在 [error.rs](src-tauri/src/error.rs)。
- **原生事件**（[events.rs](src-tauri/src/events.rs)）：活跃发出 `fs:changed`、`fs:renamed`、`app:close-requested`；`work:validated` 与 `index:progress` 为预留常量。

---

## 3. 工作区、双模编辑器与磁盘安全底座

- **欢迎页与作品会话**：[Welcome.tsx](src/features/welcome/Welcome.tsx) 经 [work.rs](src-tauri/src/commands/work.rs) 与 [work_access.rs](crates/storage/src/work_access.rs) 处理创建、打开、无损导入已有文件夹与整部作品移入 Windows 回收站。打开时由 [WorkSession](crates/storage/src/work_session.rs) 与 [WorkManager](crates/storage/src/work_manager.rs) 获取 `.zembla/lock` 排他锁、执行 SQL 迁移（[db.rs](crates/storage/src/db.rs)）、`recover_pending_ops()`（[op_log.rs](crates/storage/src/op_log.rs)）、`scan_work()`（[index.rs](crates/storage/src/index.rs)）并启动 [WorkWatcher](crates/storage/src/watcher.rs)。
- **工作区、Before、Forge、Tutorial 与 Preference**：[TitleBar.tsx](src/app/TitleBar.tsx) 承接 `Home` 全局视图按钮；[FolderNavigation.tsx](src/features/workspace/FolderNavigation.tsx) 复用 `ActivityRailView`（[ActivityRail.tsx](src/features/tree/ActivityRail.tsx)）渲染可折叠可调宽导航栏，提供 After/Vague/Before/Forge/Tutorial/Preference 六个一级栏位（Before 统一由 **Lore** 服务，含设定分类与资料档案共 8 项 `WorkspaceView`）。[Home 文件树](src/features/workspace/home-file-tree.tsx) 展示六个分区，右侧常驻 **Folio**。After/Vague 使用 [writing-file-tree.tsx](src/features/workspace/writing-file-tree.tsx) 与 [work_folders.rs](crates/storage/src/work_folders.rs)；Before 由 [entry-library.tsx](src/features/workspace/entry-library.tsx)、[entry-dialog.tsx](src/features/workspace/entry-dialog.tsx) 与 [material-shelf.tsx](src/features/workspace/material-shelf.tsx)、[material-library.tsx](src/features/workspace/material-library.tsx) 支撑；**Forge**（[ForgeSidebar.tsx](src/features/forge/ForgeSidebar.tsx)、[ForgeWorkspaceView.tsx](src/features/forge/ForgeWorkspaceView.tsx)、[forge/store.ts](src/features/forge/store.ts)、[renderers/registry.ts](src/features/forge/renderers/registry.ts) 与后端 [core/forge.rs](crates/core/src/forge.rs)、[storage/forge.rs](crates/storage/src/forge.rs)、[commands/forge.rs](src-tauri/src/commands/forge.rs)）支持单文件 `*.forge.json` 与 `forge.json + data.json + view.html` 交互包，提供关系图/时间线/矩阵内建原语、`sandbox:html` 隔离 `Blob` iframe 桥接及 `plugin:*/*` 扩展注册槽位；**Preference**（[PreferenceSidebar.tsx](src/features/preference/PreferenceSidebar.tsx)、[WorkPreferenceView.tsx](src/features/preference/WorkPreferenceView.tsx)）展示与编辑全书元数据、全书总纲 `指南/SKILL.md`（同步 `zembla.json` 书名）与助手/指南总览；**Tutorial**（[SkillTreeSidebar.tsx](src/features/skills/SkillTreeSidebar.tsx)、[SkillEditorPane.tsx](src/features/skills/SkillEditorPane.tsx)、[skills/store.ts](src/features/skills/store.ts)）默认呈现「写作指南合集」总览，管理四大分卷指南（兼容旧 `指南/资料/`）及其任意深度专项技能。切区由 [useWorkspaceFolder.ts](src/features/workspace/useWorkspaceFolder.ts) 保护未保存稿件。
- **双模编辑器与往返**：[EditorPane.tsx](src/features/editor/EditorPane.tsx) 挂载 [EditEditor.tsx](src/features/editor/EditEditor.tsx)（Milkdown）或 [SourceEditor.tsx](src/features/editor/SourceEditor.tsx)（CodeMirror 6）以及可折叠批注栏 [AnnotationsPanel.tsx](src/features/editor/AnnotationsPanel.tsx)。[editor/store.ts](src/features/editor/store.ts) 维护 默认 1.5s 自动保存、300ms 字数统计防抖（前后端共享口径：[wordcount.ts](src/features/editor/wordcount.ts) / [wordcount.rs](crates/core/src/wordcount.rs)）、IME 保护、并发保存合并、行号滚动定位与实时选区上下文；[markdown.ts](src/features/editor/markdown.ts)、[markdown-source.ts](src/features/editor/markdown-source.ts)、[frontmatter.ts](src/features/editor/frontmatter.ts) 与 [outline.ts](src/features/outline/outline.ts) 保障往返字节无损。
- **安全写盘、数据库与快照**：[WorkRoot](crates/storage/src/work_fs.rs) 与 [atomic_write](crates/storage/src/atomic.rs)（同目录临时文件 + `MoveFileExW` 重试）负责所有写盘，[encoding.rs](crates/storage/src/encoding.rs) 与 [file_io.rs](crates/storage/src/file_io.rs) 保留原始 BOM/CRLF 与编码安全。[0001_init.sql](crates/storage/migrations/0001_init.sql)、[0002_file_ops_log.sql](crates/storage/migrations/0002_file_ops_log.sql) 与 [0003_harness_session_settings.sql](crates/storage/migrations/0003_harness_session_settings.sql) 共建 10 张表（`proposals` 预留，其余 9 张活跃）。[crates/snapshot](crates/snapshot/src/lib.rs) 以 `blake3` + `zstd` 去重存储（`auto` 间隔 300s，`agent`/`manual`/`restore`/`external` 无节流），并通过 [agent_edit.rs](crates/snapshot/src/agent_edit.rs) 为全部 Agent 写入、双链级联重命名、快照恢复与回收提供写前快照。

---

## 4. Harness 写作助手全链路（P0–P3）

- **前端引擎（`src/features/agent/`）**：
  - [tools/registry.ts](src/features/agent/tools/registry.ts) 声明 **38 项工具**的风险级别 `ToolRisk` 与分区权限；[agent-tree.ts](src/features/agent/agent-tree.ts) 与 [skills-context.ts](src/features/agent/skills-context.ts) 实现「Home 总领助手 **Folio**（沿用 `preference` 会话键）（14 项工具，含宏观只读、检查点、编排、调研、`delegate_guide` 与 `update_agent_memory`）→ 4 大领域子 Agent（**Quill** / **Arc** / **Lore** / **Atlas**，读取全书总纲与本区分卷指南子树）+ Tutorial 指南助手 **Rubric**（可读写 `指南/`）」的树状结构及 `/指令` 装配调用，同时将 **Rubric** 挂载为共享子助手（通过 `delegate_guide` 唤起）；After/Vague/Before/Tutorial 开放本区 Markdown 读写，Forge 开放 `工作台/` 受管视图文件与目录包的受控创建/编辑/改名/恢复快照（禁改正文、禁 `propose_frontmatter_edit`、`propose_trash_file` 限正文），Home 不改正文；全区统一开放跨作品个人记忆工具 `update_agent_memory`（[agent_profile.rs](crates/core/src/agent_profile.rs)），按 消极/主动/自由 三模式决定写入 `user.md`/`soul.md` 前是否强制弹窗确认，并与作品指南保持“作品规范优先于全局个人偏好”；[tools/truncate.ts](src/features/agent/tools/truncate.ts) 将工具输出限制在 `24 KiB`。
  - [harness.ts](src/features/agent/harness.ts) 驱动最多 20 步 ReAct 循环（单步最多 8 并发、`AbortSignal` 中止），支持多文件 ChangeSet、追问卡 `ask_user`、清单 `update_plan`、跨区定位 `navigate_to`、只读调研与共享指南子任务 [subagent.ts](src/features/agent/subagent.ts)（`delegate_research` / `runGuideSubagent()`，其中 `delegate_guide` 复用父区三档权限与写前快照，应用后同步广播刷新指南树与 `/` 菜单）、上下文统计 [context.ts](src/features/agent/context.ts) 与阈值自动/手动压缩 [compaction.ts](src/features/agent/compaction.ts)；[review.ts](src/features/agent/review.ts) 在自动模式下发起无历史/无工具独立审批请求。
  - [agent/store.ts](src/features/agent/store.ts) 通过 `createAgentWorkspace` 按作品、区域和会话管理并发任务。各会话独立保留流式正文和思考、`plan`、`telemetry`、草稿、审批和停止信号；[agent-sidebar.tsx](src/features/agent/agent-sidebar.tsx) 配合 [tool-process.tsx](src/features/agent/tool-process.tsx) 渲染 `ThinkingBlock`、`StepNote`、`ToolActivity`（去框动态聚合 + 小图标 + 可点路径）、可折叠复制的 `ShellCommandCard`（保留 `bash/pwsh/powershell` 标注）、[ContextWindowPopover](src/features/agent/context-window-popover.tsx)、`CompactionDivider`、`PlanCard`、`ChangeSetPanel`、`TrashConfirmDialog` 与 `UserQuestionCard`。
- **后端支撑**：[agent.rs](crates/storage/src/agent.rs)、[writing.rs](crates/storage/src/agent/writing.rs)、[materials.rs](crates/storage/src/agent/materials.rs)（PDF/EPUB/DOCX/TXT/HTML/RTF 等文本与图片列举/提取）、[attachment.rs](crates/storage/src/attachment.rs) 与 [commands/attachment.rs](src-tauri/src/commands/attachment.rs)（附件导入校验、图片校验/缩放/重编码 data URL）、[annotations.rs](crates/storage/src/annotations.rs)、[search.rs](crates/storage/src/agent/search.rs)、[shell.rs](crates/storage/src/agent/shell.rs)、[conversations.rs](crates/storage/src/agent/conversations.rs)（含 `reasoning`、`tool_event`、`compaction` 与 `attachments` 持久化）以及 [crates/llm-proxy](crates/llm-proxy/src/lib.rs)（`StreamDelta` 文本与思考流式代理/遥测、OpenAI 兼容 `image_url` 多模态内容段校验与透传、[web.rs](crates/llm-proxy/src/web.rs) 安全外网搜索与网页正文抓取、Windows 凭据管理）；前端 [attachments.ts](src/features/agent/attachments.ts) 负责摘录装配、图片解析与多模态消息构造。

---

## 5. 按任务快速找入口

| 要改的行为 | 先看这些文件 |
|---|---|
| 活动栏、标题栏、导航栏与切区快捷键 | [App.tsx](src/app/App.tsx)、[TitleBar.tsx](src/app/TitleBar.tsx)、[FolderNavigation.tsx](src/features/workspace/FolderNavigation.tsx)、[useWorkspaceFolder.ts](src/features/workspace/useWorkspaceFolder.ts) |
| 欢迎页、创建/导入与整部作品回收 | [Welcome.tsx](src/features/welcome/Welcome.tsx)、[work.rs](src-tauri/src/commands/work.rs)、[work_access.rs](crates/storage/src/work_access.rs) |
| Before 设定卡片、资料档案袋与浮窗 | [entry-library.tsx](src/features/workspace/entry-library.tsx)、[entry-dialog.tsx](src/features/workspace/entry-dialog.tsx)、[material-library.tsx](src/features/workspace/material-library.tsx)、[work_folders.rs](crates/storage/src/work_folders.rs) |
| 编辑器双模、属性栏、IME、保存与冲突 | [EditorPane.tsx](src/features/editor/EditorPane.tsx)、[editor/store.ts](src/features/editor/store.ts)、[file.rs](src-tauri/src/commands/file.rs)、[file_io.rs](crates/storage/src/file_io.rs)、[watcher.rs](crates/storage/src/watcher.rs) |
| Harness 工具、权限、Shell 与过程卡片 | [tools/registry.ts](src/features/agent/tools/registry.ts)、[harness.ts](src/features/agent/harness.ts)、[tool-process.tsx](src/features/agent/tool-process.tsx)、[agent-sidebar.tsx](src/features/agent/agent-sidebar.tsx)、[agent.rs](src-tauri/src/commands/agent.rs)、[storage/agent.rs](crates/storage/src/agent.rs) |
| 助手输入框附件、EPUB 与图片多模态 | [attachments.ts](src/features/agent/attachments.ts)、[agent-sidebar.tsx](src/features/agent/agent-sidebar.tsx)、[storage/attachment.rs](crates/storage/src/attachment.rs)、[materials.rs](crates/storage/src/agent/materials.rs)、[commands/attachment.rs](src-tauri/src/commands/attachment.rs)、[compatible.rs](crates/llm-proxy/src/compatible.rs) |
| 设置、助手个性、改名、动态记忆与配色 | [agent-settings.tsx](src/features/settings/agent-settings.tsx)、[agent-persona-settings.tsx](src/features/settings/agent-persona-settings.tsx)、[agent-names-settings.tsx](src/features/settings/agent-names-settings.tsx)、[model-settings.tsx](src/features/settings/model-settings.tsx)、[settings/store.ts](src/features/settings/store.ts)、[recent.rs](crates/storage/src/recent.rs)、[theme.css](src/ui/theme.css)、[llm-proxy/credentials.rs](crates/llm-proxy/src/credentials.rs) |
| 路径校验、原子写盘、双链级联与恢复 | [core/path.rs](crates/core/src/path.rs)、[work_fs.rs](crates/storage/src/work_fs.rs)、[atomic.rs](crates/storage/src/atomic.rs)、[fs_ops.rs](crates/storage/src/fs_ops.rs)、[op_log.rs](crates/storage/src/op_log.rs) |
| Preference 作品综述、Tutorial 指南树与 `/指令` 装配 | [WorkPreferenceView.tsx](src/features/preference/WorkPreferenceView.tsx)、[PreferenceSidebar.tsx](src/features/preference/PreferenceSidebar.tsx)、[SkillTreeSidebar.tsx](src/features/skills/SkillTreeSidebar.tsx)、[SkillEditorPane.tsx](src/features/skills/SkillEditorPane.tsx)、[skills/store.ts](src/features/skills/store.ts)、[core/skill.rs](crates/core/src/skill.rs)、[storage/skills.rs](crates/storage/src/skills.rs)、[commands/skills.rs](src-tauri/src/commands/skills.rs) |
| Forge 工作台协议、三层渲染与沙箱桥接 | [core/forge.rs](crates/core/src/forge.rs)、[storage/forge.rs](crates/storage/src/forge.rs)、[commands/forge.rs](src-tauri/src/commands/forge.rs)、[protocol.ts](src/features/forge/protocol.ts)、[forge/store.ts](src/features/forge/store.ts)、[ForgeSidebar.tsx](src/features/forge/ForgeSidebar.tsx)、[ForgeWorkspaceView.tsx](src/features/forge/ForgeWorkspaceView.tsx)、[renderers/registry.ts](src/features/forge/renderers/registry.ts) |
| IPC 类型生成与分层检查 | [lib.rs](src-tauri/src/lib.rs)、[client.ts](src/ipc/client.ts)、[check-layering.ps1](scripts/check-layering.ps1) |

---

## 6. 运行、门禁与常用测试命令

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
