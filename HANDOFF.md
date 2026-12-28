# 微火开发交接

## 2026-12-28 · 双视图工作区

先看 [代码地图](CODEBASE.md) 和 [领域术语](CONTEXT.md)。本机 docs/redesign 保留当前方案、原型与遗产审计。旧交接原文可通过 `git show archive/v1:HANDOFF.md` 查看。

- 启动落在 Editor，可选记住上一次作品与阅读位置。文件菜单统一打开、导入、新建、最近和关闭。取消或保存失败时保留当前编辑器。
- 两种视图共用助手会话。切换作品时重新挂载，切换视图或暂时收起面板时保留草稿。会话用量从固定底栏移入百分比圆环，逐轮回执仍随消息显示。所有深层 Agent 组件（工具审批、ChangeSet、彩色 Unified Diff、思考过程、Shell 卡片、追问、执行计划、压缩分隔、Papyrus 与旧稿整理、模型/推理强度/权限液态玻璃浮层）均已按新版 Studio 设计体系重构，仅保留 Harness 底层引擎。
- 全应用已落地统一液态玻璃右键菜单：覆盖文件树（文件、文件夹与空白区，支持引用到助手、复制路径及带预览确认的回收站删除）、编辑器标签页（关闭/关闭其他/关闭右侧/关闭全部）、编辑器正文（有选区/无选区菜单）、Agent 左侧与历史会话列表（打开/重命名/置顶/归档/删除）、左右侧栏文件项与消息复制，同时屏蔽非编辑区原生浏览器菜单。
- 作品仍由 Rust 管理，写入、快照、哈希校验、回收站、密钥和工具审批边界保持原有约束。文件列表的 IPC 差异见代码地图。
- 已清理旧版空间名称残留与硬编码文案，补齐 `public/icon.png` 供生产前端使用。工作台沿用协议和渲染器。自定义 bot 模板、外部执行器与通用插件运行时属于后续规划。

## 回归入口

运行 pnpm lint、pnpm typecheck、pnpm test、cargo fmt --all --check、cargo clippy --workspace --all-targets -- -D warnings、cargo test --workspace。生产前端用 pnpm build:web。

重点用例位于 [工作区测试](src/app/App.test.tsx)、[作品操作测试](src/features/workspace/use-work-actions.test.tsx)、[目录集成测试](crates/storage/tests/flat_work_folders.rs)。桌面验收另需检查 Windows 原生对话框、关窗冲突拦截、真实服务商流式调用与凭据管理器。使用独立测试作品，避免在真实书稿上演练变更。
