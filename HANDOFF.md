# Zembla 开发交接

核对日期为 2026-12-12。进源码前先读 [代码阅读指南](CODEBASE.md) 和 [领域术语](CONTEXT.md)，再用 `git status --short` 核对工作树。完整规划和开发规则保存在本地 `docs/plan/` 和 `AGENTS.md`，仓库检出可直接使用本页和代码阅读指南。

## 当前进度

| 范围 | 已接入 | 入口 |
|---|---|---|
| Before | 设定分类与资料书架为同级折叠区块。设定打开卡片浮窗查看和编辑，资料点击卷宗阅读 Markdown。根目录直属设定在有文件时列为「未分类」。 | [导航](src/features/workspace/FolderNavigation.tsx)、[共享标题](src/features/workspace/sidebar-section-heading.tsx)、[浮窗](src/features/workspace/entry-dialog.tsx) |
| 设定格式 | 每条设定对应一份 Markdown，卡片名称来自 `title` 或文件名，概述来自 `summary`。字段属性由直属文件夹派生，颜色由界面分配。已有自定义 YAML 在编辑时保留。 | [核心解析](crates/core/src/entry.rs)、[前端往返](src/features/workspace/entry-format.ts)、[卡片存储](crates/storage/src/work_folders.rs) |
| 助手与引用 | 正文助手可读当前作品受管 Markdown，变更只限正文区。读取正文或大纲时，`agent_read_file` 返回 `entry_refs`，由助手在需要时跟进读取设定。 | [工具循环](src/features/agent/harness.ts)、[IPC 命令](src-tauri/src/commands/agent.rs)、[引用解析](crates/storage/src/agent.rs) |
| 最近作品 | 用户确认路径后，通过 `work_trash_recent` 将整部作品移入 Windows 回收站。关闭作品先等监听退出，再释放数据库和作品会话。 | [欢迎页](src/features/welcome/Welcome.tsx)、[命令](src-tauri/src/commands/work.rs)、[访问校验](crates/storage/src/work_access.rs) |

设定引用示例为 `设定/人物/林晚.md` 和正文中的 `characters: ["[[人物/林晚]]"]`。字段值是「林晚」，字段属性是「人物」，`characters` 是承载双链的 frontmatter 键。多候选的短名引用按字段优先匹配人物或地点目录，仍有歧义时交由用户确认。资料书架沿用 `material` 会话区域，设定沿用 `entry`。

## 开发边界

- 前端通过 [IPC 客户端](src/ipc/client.ts) 操作作品。Rust 用 `WorkPath`、作品清单和受管文件系统校验路径，经存储层原子写入。IPC 变化用 `pnpm bindings` 重生成绑定。
- Agent 修改既有正文或大纲须经过用户确认，应用前校验基准哈希并创建写前快照。本文提到的最近作品回收和 Agent 文稿回收分别走自己的确认与校验链。
- 整部作品回收检查最近记录 ID、规范路径、作品锁和清单 ID。磁盘回收成功后才清理最近记录，维护时保留系统回收站语义。回收测试使用独立临时作品。
- 用户稿件、真实服务商凭据、模型请求内容和本地运行时状态都属于本地数据。

## 验证和待确认事项

- 2026-12-12 通过 `pnpm lint`、`pnpm typecheck`、`pnpm test`、`cargo fmt --all --check`、`cargo clippy --workspace --all-targets -- -D warnings`、`cargo test --workspace`。前端为 103 个测试。重新生成的 IPC 绑定与工作树一致，分层检查通过。Rust 仍报告两个既有 manifest 依赖警告。
- 已用浏览器模拟数据验证 Before 分类折叠、设定编辑与冲突保留、资料卷宗打开和回收错误提示。Rust 测试验证监听释放数据库、校验作品身份及整部临时作品进入 Windows 回收站。
- 对曾报错的实际作品只做了权限探测。受限进程拒绝删除访问，上一级目录也拒绝创建同级测试目录。实际作品的回收仍待在具备权限的 Windows 进程内确认。维护入口是 `trash_recent` 与 `recycle_error`。
- 独立的 Forge、Preference 主内容区目前仍为占位。资料卷宗当前提供 Markdown 阅读。

回归入口为 [App 测试](src/app/App.test.tsx)、[设定往返测试](src/features/workspace/entry-format.test.ts)、[Harness 测试](src/features/agent/harness.test.ts)、[平铺目录与设定卡测试](crates/storage/tests/flat_work_folders.rs) 和 [作品回收测试](crates/storage/src/work_access.rs)。
