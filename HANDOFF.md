# Zembla 开发交接

核对日期为 2026-12-13。进源码前先读 [代码阅读指南](CODEBASE.md) 和 [领域术语](CONTEXT.md)，再用 `git status --short` 核对工作树。完整规划和开发规则保存在本地 `docs/plan/` 和 `AGENTS.md`，仓库检出可直接使用本页和代码阅读指南。

## 当前进度

| 范围 | 已接入 | 入口 |
|---|---|---|
| Before | 设定分类与资料档案为同级折叠区块。根目录有直属设定时显示「未分类」，否则优先打开有内容的分类。点击设定卡片查看和编辑，点击资料档案袋阅读 Markdown。 | [导航](src/features/workspace/FolderNavigation.tsx)、[共享标题](src/features/workspace/sidebar-section-heading.tsx)、[浮窗](src/features/workspace/entry-dialog.tsx) |
| 设定格式 | 每条设定对应一份 Markdown，卡片名称来自 `title` 或文件名，概述来自 `summary`。字段属性由直属文件夹派生，没有概述时仅在卡片上展示正文摘录。已有自定义 YAML 在编辑时保留。 | [核心解析](crates/core/src/entry.rs)、[前端往返](src/features/workspace/entry-format.ts)、[卡片存储](crates/storage/src/work_folders.rs) |
| 工作区交互 | 欢迎页、文档工具栏和查找栏适配窄窗口。文件栏分隔线支持方向键调宽和双击复位，关闭助手后焦点回到工具栏。 | [欢迎页](src/features/welcome/Welcome.tsx)、[查找栏](src/features/editor/FindBar.tsx)、[工作区](src/app/App.tsx) |
| 对话输入 | 新对话按服务商分组选择模型，既有会话保留服务商绑定。推理强度有五档，权限与模型分列两侧。支持 Ctrl+Enter 发送，输入法组字期间不触发，消息保存失败时保留草稿。 | [输入选项](src/features/agent/composer-options.tsx)、[权限选择](src/features/agent/permission-select.tsx)、[对话侧栏](src/features/agent/agent-sidebar.tsx) |
| 设置与配色 | 双栏设置页管理服务商、模型与连接测试。杏笺、竹影、汀雪为浅色，灯下、深潭、星河为深色。配色即时生效，本机保存失败时回退并提示。 | [设置页](src/features/settings/settings-dialog.tsx)、[主题状态](src/features/settings/store.ts)、[设置存储](crates/storage/src/recent.rs) |
| 助手与引用 | 正文助手支持 10 项 P0 工具：`list_files`、`list_directory`、`read_file`（支持 2 MiB 分页）、`search_text`、`get_editor_context`（选区/脏状态）、`propose_patch`（局部 diff）、`propose_edit`、`propose_create_file`、`propose_trash_file` 与 `run_command`（`Git Bash > PowerShell 7 > PowerShell 5`），支持 20 步循环、输出预算截断与停止中止。读取正文或大纲时，`agent_read_file` 返回 `entry_refs`，由助手在需要时跟进读取设定。 | [工具注册](src/features/agent/tools/registry.ts)、[工具循环](src/features/agent/harness.ts)、[IPC 命令](src-tauri/src/commands/agent.rs)、[Shell 执行](crates/storage/src/agent/shell.rs) |
| 最近作品 | 用户确认路径后，通过 `work_trash_recent` 将整部作品移入 Windows 回收站。关闭作品先等监听退出，再释放数据库和作品会话。 | [欢迎页](src/features/welcome/Welcome.tsx)、[命令](src-tauri/src/commands/work.rs)、[访问校验](crates/storage/src/work_access.rs) |

设定引用示例为 `设定/人物/林晚.md` 和正文中的 `characters: ["[[人物/林晚]]"]`。字段值是「林晚」，字段属性是「人物」，`characters` 是承载双链的 frontmatter 键。多候选的短名引用按字段优先匹配人物或地点目录，仍有歧义时交由用户确认。资料档案沿用 `material` 会话区域，设定沿用 `entry`。

## 开发边界

- 前端通过 [IPC 客户端](src/ipc/client.ts) 操作作品。Rust 用 `WorkPath`、作品清单和受管文件系统校验路径，经存储层原子写入。IPC 变化用 `pnpm bindings` 重生成绑定。
- 助手每轮默认严格模式，命令、文稿修改和回收均需用户逐项确认。自动模式通过[独立模型请求](src/features/agent/review.ts)核对本轮目标和安全性。模型未通过、响应无效或请求失败时，用户可允许一次或拒绝。允许一次后，后续操作仍逐项审批。
- 完全模式在允许的作品和文件范围内免审批，包含文稿回收。三种模式均保护未保存的编辑，修改既有文稿时校验基准哈希并创建写前快照。欢迎页回收整部作品仍需用户确认。
- 整部作品回收检查最近记录 ID、规范路径、作品锁和清单 ID。磁盘回收成功后才清理最近记录，维护时保留系统回收站语义。回收测试使用独立临时作品。
- 用户稿件、真实服务商凭据、模型请求内容和本地运行时状态都属于本地数据。

## 验证和待确认事项

- 2026-12-13 已完成 Harness P0 工具底座落地（详见 [06B · Harness 工具体系规划](docs/plan/06B-Harness工具规划.md)），并验证 `pnpm lint`、`pnpm typecheck`、`pnpm test`、`cargo fmt --all --check`、`cargo clippy --workspace --all-targets -- -D warnings`、`cargo test --workspace` 与分层检查通过。真实服务商的自动审批、命令行交互与 Windows 桌面端完整流程仍待联调。
- 已在 960×640 和 1280×800 窗口用模拟 IPC 检查界面，覆盖 Before、按服务商选模型、配色切换与恢复。自动化测试覆盖查询目录转人工、允许一次后继续审批和跨轮权限重置。真实服务商的自动审批与 Windows 桌面端完整流程仍待联调。
- 已用浏览器模拟数据验证 Before 分类折叠、设定编辑与冲突保留、资料档案袋打开和回收错误提示。Rust 测试验证监听释放数据库、校验作品身份及整部临时作品进入 Windows 回收站。
- 对曾报错的实际作品只做了权限探测。受限进程拒绝删除访问，上一级目录也拒绝创建同级测试目录。实际作品的回收仍待在具备权限的 Windows 进程内确认。维护入口是 `trash_recent` 与 `recycle_error`。
- 独立的 Forge、Preference 主内容区目前仍为占位。资料档案袋当前提供 Markdown 阅读。

回归入口为 [欢迎页测试](src/features/welcome/Welcome.test.tsx)、[App 测试](src/app/App.test.tsx)、[设定往返测试](src/features/workspace/entry-format.test.ts)、[Harness 测试](src/features/agent/harness.test.ts)、[平铺目录与设定卡测试](crates/storage/tests/flat_work_folders.rs) 和 [作品回收测试](crates/storage/src/work_access.rs)。
