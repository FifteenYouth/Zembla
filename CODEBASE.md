# 微火代码地图

## 现行入口（阶段 4A–4E 统一编辑室双工作台）

| 要改的地方 | 从这里开始 |
|---|---|
| 启动、窗口与文件菜单 | [App](src/app/App.tsx)、[TitleBar](src/app/TitleBar.tsx)、[菜单](src/app/studio-menu.tsx)、[快捷键](src/app/use-command-keys.ts) |
| 打开目录与切换作品 | [作品操作](src/features/workspace/use-work-actions.tsx) 负责选择与确认。App.changeWork 先检查冲突并保存，再请求后端切换，成功后才重建工作区 |
| 目录、标签与编辑器 | [文件树](src/features/workspace/WorkFileTree.tsx)、[快速打开](src/features/workspace/quick-open.tsx)、[标签和历史](src/features/workspace/use-editor-tabs.ts)、[右键菜单](src/features/workspace/file-area-context-menu.tsx)、[EditorPane](src/features/editor/EditorPane.tsx)、[编辑状态](src/features/editor/store.ts)、[搜索与终端面板](src/features/workspace/EditorPanels.tsx) |
| 统一 Harness 执行与恢复（4A/4B） | [执行主循环](src/features/harness/desk-run.ts)、[工具目录与三档审批](src/features/harness/desk-tools.ts)、[持久化与重启核对](src/features/harness/desk-history.ts)、[提示词与七层记忆装配](src/features/harness/runtime-prompt-adapter.ts)、[上下文与五级压缩引擎](src/features/agent/runtime/context-engine.ts)、[Agent Runtime](src/features/agent/runtime/agent-loop.ts) |
| 主编主动协作与 Atlas（4C） | [主编协议与内置指南](src/features/harness/folio-protocol.ts)、[主编状态校验](src/features/agent/runtime/editor-runtime.ts)、[主编协作条](src/features/harness/FolioWorkflowStrip.tsx) |
| Agent 工作台与分工（4D/4E） | [编辑室状态](src/features/harness/store.ts)、[交互状态](src/features/harness/interaction-state.ts)、[统一对话](src/features/harness/Conversation.tsx)、[参与者选择器](src/features/harness/AssistantPickerSheet.tsx)、[侧栏导航](src/features/harness/AgentStudioSidebar.tsx)、[工作台视图与迁移面板](src/features/harness/WorkbenchPages.tsx)、[本书分工工作台](src/features/harness/RoleWorkbench.tsx) |
| 面板与 Forge 引擎 | [右侧栏](src/features/workspace/EditorRightSidebar.tsx)、[Forge 检视器](src/features/forge/forge-inspector.tsx)、[Rust Forge 宿主](crates/storage/src/forge_engine.rs) |
| 外观与设置 | [主题](src/ui/theme.css)、[工作区](src/ui/studio.css)、[工作台样式](src/ui/workbench.css)、[设置弹窗](src/features/settings/settings-dialog.tsx)、[Harness 偏好页](src/features/settings/harness-settings-pages.tsx)、[设置样式](src/ui/preferences.css) |
| 前后端边界与存储 | [客户端校验](src/ipc/client.ts)、[命令注册](src-tauri/src/lib.rs)、[Harness 命令](src-tauri/src/commands/harness.rs)、[Harness 持久化](crates/storage/src/harness_store.rs)、[共享池与七层记忆](crates/storage/src/context_pool.rs)、[编辑室库](crates/storage/src/studio_db.rs)、[无损迁移](crates/storage/src/migration.rs) |
| 旧版兼容入口（4E 退役中） | [旧工具会话](src/features/agent/agent-sidebar.tsx) 与 [旧 Harness](src/features/agent/harness.ts) 已从主导航退出，仅保留在「交付记录 → 兼容旧历史会话」供回查旧对话与 `/organize` |

## 文件列表与绑定协议

- `file_list_folders` 返回受管内容目录；`file_list_loose_texts` 返回作品索引内受管目录之外的可见 `.md` / `.markdown` / `.txt` 相对路径（跳过点号路径段）。
- 修改任何 Rust Tauri 命令或结构体后，运行 `cargo run --manifest-path src-tauri/Cargo.toml --bin export-bindings`（或 `pnpm bindings`）重新生成 `src/ipc/bindings.ts`，**禁止手改生成文件**。
- 数据库迁移严格只增不改：作品库位于 `crates/storage/migrations/`（当前最新 `0013_desk_threads.sql`），编辑室库位于 `crates/storage/migrations_studio/`（当前最新 `0002_studio_preferences.sql`）。

## 归档与查阅

旧版基线分支为 `archive/v1`（`3722350`）。可用 `git show archive/v1:HANDOFF.md` 查阅历史交接。现行重构依据位于 `docs/redesign/development-plan.md`、`docs/redesign/architecture-review.md` 与 `docs/redesign/interaction-model.md`。
