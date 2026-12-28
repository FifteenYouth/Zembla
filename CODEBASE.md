# 微火代码地图

## 现行入口

| 要改的地方 | 从这里开始 |
|---|---|
| 启动、窗口与文件菜单 | [App](src/app/App.tsx)、[TitleBar](src/app/TitleBar.tsx)、[菜单](src/app/studio-menu.tsx)、[快捷键](src/app/use-command-keys.ts) |
| 打开目录与切换作品 | [作品操作](src/features/workspace/use-work-actions.tsx) 负责选择与确认。App.changeWork 先检查冲突并保存，再请求后端切换，成功后才重建工作区 |
| 目录与标签 | [文件树](src/features/workspace/WorkFileTree.tsx)、[快速打开](src/features/workspace/quick-open.tsx)、[标签和历史](src/features/workspace/use-editor-tabs.ts)、[右键菜单](src/features/workspace/file-area-context-menu.tsx) |
| 写作与保存 | [EditorPane](src/features/editor/EditorPane.tsx)、[编辑状态](src/features/editor/store.ts)、[位置恢复](src/features/settings/position.ts) |
| 助手与委派 | [助手视图](src/features/agent/agent-sidebar.tsx)、[思考与工具轨迹](src/features/agent/tool-process.tsx)、[会话历史](src/features/agent/session-history.tsx)、[上下文与用量](src/features/agent/context-window-popover.tsx)、[Harness](src/features/agent/harness.ts)、[审查与文件](src/features/workspace/AgentRightSidebar.tsx) |
| 面板与工作台 | [停靠与浮动](src/features/workspace/EditorRightSidebar.tsx)、[Forge 检视器](src/features/forge/forge-inspector.tsx) |
| 外观与设置 | [主题](src/ui/theme.css)、[工作区](src/ui/studio.css)、[设置](src/features/settings/settings-dialog.tsx)、[设置样式](src/ui/preferences.css) |
| 前后端边界 | [客户端校验](src/ipc/client.ts)、[命令注册](src-tauri/src/lib.rs)、[文件命令](src-tauri/src/commands/file.rs)、[目录索引](crates/storage/src/work_folders.rs) |

## 文件列表协议

file_list_folders 返回受管内容目录。新增只读命令 file_list_loose_texts 无参数，返回当前作品索引内受管目录之外的可见 .md、.markdown 和 .txt 相对路径，跳过点号开头的路径段。两组数据在工作区合并，用于树、检索和会话文件导航。旧 tree_* 与 hierarchy_* 共 13 个命令已退出注册。没有改动数据库结构。修改接口后运行 pnpm bindings，勿手改生成文件。

## 归档与查阅

旧版基线分支为 archive/v1，对应 3722350。可用 `git show archive/v1:HANDOFF.md` 查阅历次交接，或用 `git ls-tree -r --name-only archive/v1` 列出旧路径，无需切换分支。

| 旧内容 | 基线位置 |
|---|---|
| 欢迎、活动栏、分区页、三栏用量条 | src/features 下的 welcome、tree、workspace、skills、preference、agent/session-usage-bar.tsx |
| 旧工作台壳 | src/features/forge 的 ForgeWorkspaceView、ForgeSidebar 与 store。协议与渲染器继续在用 |
| 旧树协议 | crates/storage/src/tree.rs、src-tauri/src/commands/tree.rs 及旧层级测试 |
| 静态演示与样本 | design/zembla-mockup.html、fixtures/示例作品 |
| 旧索引、交接与领域说明 | 同一分支的 CODEBASE.md、HANDOFF.md、CONTEXT.md 与 README.md |

本地设计依据位于 docs/redesign 的 zembla-redesign-plan.md 与 prototype-mac-studio.html。本地 docs/archive/v1/README.md 列出已封存的源码、旧计划、设计参考和归档包内容。docs 按仓库约定只保留在本机。
