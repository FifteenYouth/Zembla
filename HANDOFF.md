# Zembla 开发交接（`HANDOFF.md`）

> 核对基线：`2026-12-16`
> 接手任务前请按 [AGENTS.md §8](AGENTS.md#L83-L99) 阅读顺序先看 [07 · 概括篇](docs/codebase/07-概括篇-项目目标与当前进度.md)、[领域术语](CONTEXT.md) 与 [代码阅读指南](CODEBASE.md)，并执行 `git status --short` 核对工作树现场。

---

## 1. 当前已落地能力总览

| 范围 | 已实现基线 | 核心代码入口 |
|---|---|---|
| **作品与存储底座** | 新建六大空目录、打开与无损导入旧目录、排他 `.zembla/lock`、`atomic_write` + Windows `MoveFileExW` 重试、SQLite WAL（10 张表定义，9 张活跃使用）、`op_log` 崩溃恢复、`watcher`（300ms 去抖 + 2s 自身写入过滤）与整部作品安全回收 | [work_access.rs](crates/storage/src/work_access.rs)、[atomic.rs](crates/storage/src/atomic.rs)、[index.rs](crates/storage/src/index.rs)、[watcher.rs](crates/storage/src/watcher.rs) |
| **双模无损编辑器** | Milkdown 富文本 + CodeMirror 6 源码切换、默认 1.5s 自动保存、300ms 字数统计（中英/标点/emoji/三万字 `<10ms`）、中文 IME 保护、`PropertiesBar` 属性编辑、`AnnotationsPanel` 审稿批注栏与行号定位、`[[双链]]` 高亮、查找替换、外部修改三选一冲突处理与 5s 关窗拦截保存 | [EditorPane.tsx](src/features/editor/EditorPane.tsx)、[AnnotationsPanel.tsx](src/features/editor/AnnotationsPanel.tsx)、[store.ts](src/features/editor/store.ts)、[file_io.rs](crates/storage/src/file_io.rs)、[lib.rs](src-tauri/src/lib.rs) |
| **工作区与 Before** | 欢迎页与平铺活动栏（Home/After/Vague/Before/Forge/Tutorial/Preference）；Before 同级呈现「设定分类」卡片与「资料档案」档案袋（Markdown 全文 + PDF/DOCX/TXT/HTML/RTF 预览弹窗及助手提炼）；**Preference** 落地全书综述元数据与总纲编辑（同步 `zembla.json` 书名）+ 助手与指南树状总览；**Tutorial** 落地 `After Guidance` / `Vague Guidance` / `Before Guidance · 设定` / `Before Guidance · 资料` / `Forge Guidance` 五大固定分区总纲与无限层级自定义细则树；根综述与五大固定分区总纲**仅可修改内容**、不可删除或改属性，界面文案全面面向写作者去除工程术语 | [App.tsx](src/app/App.tsx)、[FolderNavigation.tsx](src/features/workspace/FolderNavigation.tsx)、[WorkPreferenceView.tsx](src/features/preference/WorkPreferenceView.tsx)、[SkillEditorPane.tsx](src/features/skills/SkillEditorPane.tsx)、[skills.rs](crates/storage/src/skills.rs) |
| **设置与全局配色** | 多栏设置页管理多服务商（DeepSeek / OpenAI / 自定义兼容端点 + 上下文窗口/自动压缩阈值配置）、独立「联网考据」搜索设置（DuckDuckGo/Tavily/Brave/Custom）、Windows 凭据管理器存储密钥与内置三浅三深共 6 套全局配色 | [settings-dialog.tsx](src/features/settings/settings-dialog.tsx)、[model-settings.tsx](src/features/settings/model-settings.tsx)、[web-search-settings.tsx](src/features/settings/web-search-settings.tsx)、[theme.css](src/ui/theme.css)、[credentials.rs](crates/llm-proxy/src/credentials.rs) |
| **Harness（P0–P3 + 指南委派）** | **37 项工具体系**落地：P0（10 项）通用读写检索与 `run_command` + P1（11 项：写作只读、YAML 属性编辑、`[[双链]]` 级联重命名、目录新建、`ask_user`）+ P2（10 项：快照历史与恢复、检查点、`annotations` 批注与 `AnnotationsPanel`、`PlanCard`、`navigate_to`）+ P3（5 项：`web_search`/`web_fetch` 安全外网考据、`list_materials`/`extract_material` 多格式提取、`delegate_research` 只读调研子任务，以及「上下文窗口」环形指示器/弹窗、SSE 速率/首字/缓存遥测与 `/compact` 自动/手动摘要压缩）+ **第 37 项共享子助手工具 `delegate_guide`**（「指南助手」挂载为全部 6 个非指南工作区助手的共享子助手，支持任意创作阶段按三档权限与写前快照读取/增改 `指南/`）；工作过程支持流式与持久化「思考」折叠块（`StreamDelta::Reasoning` / `Message.reasoning`）、独立步骤说明、去框聚合摘要、专属小图标、可点击路径及保留 `bash/pwsh/powershell` 标注的可折叠复制终端块 | [registry.ts](src/features/agent/tools/registry.ts)、[harness.ts](src/features/agent/harness.ts)、[tool-process.tsx](src/features/agent/tool-process.tsx)、[context-window-popover.tsx](src/features/agent/context-window-popover.tsx)、[subagent.ts](src/features/agent/subagent.ts)、[compaction.ts](src/features/agent/compaction.ts)、[materials.rs](crates/storage/src/agent/materials.rs)、[web.rs](crates/llm-proxy/src/web.rs) |
| **工程与调试环境** | 统一构建产物回项目内 `target/`、`src-tauri` 启用 `rlib` 并关闭三方依赖及详细 DWARF 调试符号控体积（`target/` 降至约 2.5 GB）；配妥 `.vscode/` 审阅、断点调试与插件配置 | [Cargo.toml](Cargo.toml)、[src-tauri/Cargo.toml](src-tauri/Cargo.toml)、[settings.json](.vscode/settings.json)、[launch.json](.vscode/launch.json) |

---

### Home 与后台会话（2026-12-16）

- Home 左侧列出六个作品分区的目录和文件，右侧直接进入总领助手。原 Preference 会话继续使用 `preference` 区域键，历史、权限和工具范围保持不变。Preference 保留作品概况、总纲和角色说明。
- 分区助手可在侧栏与右侧全宽之间切换。展开时保留编辑器实例。切区、收起面板和切换对话均保留运行任务，历史列表标出运行和待处理状态。每个会话独立管理草稿、流式消息、审批、提案和停止操作。关闭作品时清理任务，退出应用后不继续执行。
- [会话管理](src/features/agent/store.ts) 在发送时保存编辑器上下文和权限。后台对话不会主动切换当前文稿。[App.tsx](src/app/App.tsx) 按顺序应用并发会话的文件变更，执行前检查取消信号、作品实例和编辑器状态，再由 Rust 校验提案与基准哈希。
- [模型等待与取消](src/features/agent/model-request.ts) 负责停止前端等待。现有 `agent_complete` 接口无法撤回已经发出的 HTTP 请求，服务商仍可能继续处理。并发回归使用模拟模型响应，真实服务商与 Windows 原生窗口仍需联调。

### 全局设置与独立备份

- 欢迎页和工作区均可打开设置。通用、编辑器、保存与备份、隐私与权限即时保存。服务商与联网考据需手动保存，关闭时可返回编辑或放弃未保存项。提交密钥是单独操作。
- 本机 settings.json 新增 desktop 偏好和 recentWorks[].position。旧配置按字段使用默认值，服务商 disabled、preferred 默认为 false。无作品格式或数据库迁移。启动续写、光标记录、定期备份和命令行默认关闭。命令行开启后仍走会话权限审批，关闭时 Rust 拒绝执行新的命令。
- 自动保存间隔 0.5–10 秒，自动快照最短间隔 1–60 分钟。文稿历史提供最近 50 条快照预览与确认恢复，恢复前校验当前文稿、文件 ID 和基准哈希，并保存恢复前快照。
- 独立备份只在作品打开期间运行，写入作品外的新目录，清单最后写入。备份覆盖普通作品文件，不包含私有目录、临时文件、历史或会话。副本不会自动清理，打开副本可继续写作。详见 [备份实现](crates/storage/src/backup.rs) 和 [设置页面](src/features/settings/preference-pages.tsx)。

## 2. 开发红线与边界提醒

- **前后端隔离**：前端不直接碰磁盘路径，所有作品与文件操作走 [client.ts](src/ipc/client.ts)；调整任何 Rust IPC 命令签名后必须运行 `pnpm bindings` 同步 [bindings.ts](src/ipc/bindings.ts)（禁止手改）。
- **权限与数据保护**：Harness 三档权限默认为严格模式，用户在界面修改权限后在后续发送、换会话和切区时持续保持，直到再次手动切换。自动模式通过 [review.ts](src/features/agent/review.ts) 发起无历史/无工具独立请求裁决，未通过或异常时交由用户单次允许或拒绝。一切修改/重命名/回收均强制校验 `base_hash` 并经 [agent_edit.rs](crates/snapshot/src/agent_edit.rs) 创建写前去重快照。
- **凭据与隐私**：API Key 仅在密码框提交瞬间传给 Rust 存入 Windows 凭据管理器，`run_command` 子进程清除环境继承（绝不透传密钥），日志不得记录书稿正文。

---

## 3. 当前占位、预留与待办边界

1. **占位工作区**：活动栏 `Forge` 主内容区仍为占位面板（`Preference` 与 `Tutorial` 已正式落地）。
2. **数据库与事件预留**：`0001_init.sql` 中的 `proposals` 表（`work_snapshots` 与 `annotations` 已在 P2 接入）及 `events.rs` 中的 `work:validated`、`index:progress` 尚未接入界面流程；主界面暂无独立全库历史快照时间线页面。
3. **兼容旧模块**：`src/features/tree/`（除复用的 `ActivityRailView`）、`src/features/preference/PreferencePanel.tsx` 与 `tree_*`/`hierarchy_*` 13 个命令保留以维持旧层级测试与兼容，当前主应用 `Preference` 已采用 [WorkPreferenceView.tsx](src/features/preference/WorkPreferenceView.tsx)。
4. **后续演进**：Harness P0–P3 与共享指南助手委派（共 **37 项工具**、**91 个 IPC 命令**）及全书指南/助手双树体系已落地，下一步将继续推进 `总领助手` 跨区宏观调度能力与 Forge 工作台。真实大模型服务商与 Windows 桌面端完整流程仍在持续联调中。

---

## 4. 验证状态与回归测试入口

- **最近一次验证结果（`2026-12-16`）**：
  - `pnpm lint`、`pnpm typecheck`、`pnpm test`（**19 个测试文件 / 174 项用例全过**）、`./scripts/check-layering.ps1`、`pnpm build:web`、`cargo fmt --all --check`、`cargo clippy --workspace --all-targets -- -D warnings` 全部通过。
  - Rust 测试使用本次代码与提交版示例作品时 181/181 通过。实际工作树 172/181 通过，其中 `zembla` (3/3)、`zembla-core` (33/33)、`zembla-llm-proxy` (12/12)、`zembla-snapshot` (9/9)、`flat_work_folders` (6/6)、`t2_4_fs_ops` (3/3)、`t2_4_hierarchy` (4/4)、`t3_1_file_io` (4/4)、`t3_5_watcher_conflict` (2/2) 以及 `zembla-storage --lib` (89/91，含 `skills` 与 `agent` 嵌套创建测试)、`t2_1a_recovery` (4/6)、`t2_5_links` (3/6) 通过；依赖 `fixtures/示例作品/` 的 9 项测试（`--lib` 2、`t2_1_scan` 2、`t2_1a_recovery` 2、`t2_5_links` 3）仍因本地实机测试现场未还原而偏移。**请保留用户测试现场，未经允许不要擅自还原 `fixtures/示例作品/`。**
- **核心回归入口**：
  - 前端：[App.test.tsx](src/app/App.test.tsx)、[会话隔离](src/features/agent/store.test.ts)、[Home 文件树](src/features/workspace/home-file-tree.test.tsx)、[harness.test.ts](src/features/agent/harness.test.ts)、[Editor.test.tsx](src/features/editor/Editor.test.tsx)、[Welcome.test.tsx](src/features/welcome/Welcome.test.tsx)、[roundtrip.test.ts](src/features/editor/roundtrip.test.ts)
  - 后端：[flat_work_folders.rs](crates/storage/tests/flat_work_folders.rs)、[t2_1_scan.rs](crates/storage/tests/t2_1_scan.rs)、[t2_1a_recovery.rs](crates/storage/tests/t2_1a_recovery.rs)、[t2_5_links.rs](crates/storage/tests/t2_5_links.rs)、[t3_1_file_io.rs](crates/storage/tests/t3_1_file_io.rs)、[t3_5_watcher_conflict.rs](crates/storage/tests/t3_5_watcher_conflict.rs)
