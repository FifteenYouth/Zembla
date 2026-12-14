# Zembla 开发交接（`HANDOFF.md`）

> 核对基线：`2026-12-14`  
> 接手任务前请按 [AGENTS.md §8](AGENTS.md#L83-L99) 阅读顺序先看 [07 · 概括篇](docs/codebase/07-概括篇-项目目标与当前进度.md)、[领域术语](CONTEXT.md) 与 [代码阅读指南](CODEBASE.md)，并执行 `git status --short` 核对工作树现场。

---

## 1. 当前已落地能力总览

| 范围 | 已实现基线 | 核心代码入口 |
|---|---|---|
| **作品与存储底座** | 新建六大空目录、打开与无损导入旧目录、排他 `.zembla/lock`、`atomic_write` + Windows `MoveFileExW` 重试、SQLite WAL（10 张表定义，9 张活跃使用）、`op_log` 崩溃恢复、`watcher`（300ms 去抖 + 2s 自身写入过滤）与整部作品安全回收 | [work_access.rs](crates/storage/src/work_access.rs)、[atomic.rs](crates/storage/src/atomic.rs)、[index.rs](crates/storage/src/index.rs)、[watcher.rs](crates/storage/src/watcher.rs) |
| **双模无损编辑器** | Milkdown 富文本 + CodeMirror 6 源码切换、1.5s 自动保存、300ms 字数统计（中英/标点/emoji/三万字 `<10ms`）、中文 IME 保护、`PropertiesBar` 属性编辑、`AnnotationsPanel` 审稿批注栏与行号定位、`[[双链]]` 高亮、查找替换、外部修改三选一冲突处理与 5s 关窗拦截保存 | [EditorPane.tsx](src/features/editor/EditorPane.tsx)、[AnnotationsPanel.tsx](src/features/editor/AnnotationsPanel.tsx)、[store.ts](src/features/editor/store.ts)、[file_io.rs](crates/storage/src/file_io.rs)、[lib.rs](src-tauri/src/lib.rs) |
| **工作区与 Before** | 欢迎页与六大工作区平铺导航（After/Vague/Before/Forge/Preference）；Before 同级呈现「设定分类」卡片编辑浮窗与「资料档案」档案袋（Markdown 全文阅读 + PDF/DOCX/TXT/HTML/RTF 纯文本预览弹窗及助手联动）；文件树就地展开与右键新建/回收确认 | [App.tsx](src/app/App.tsx)、[FolderNavigation.tsx](src/features/workspace/FolderNavigation.tsx)、[entry-library.tsx](src/features/workspace/entry-library.tsx)、[material-library.tsx](src/features/workspace/material-library.tsx) |
| **设置与全局配色** | 多栏设置页管理多服务商（DeepSeek / OpenAI / 自定义兼容端点 + 上下文窗口/自动压缩阈值配置）、独立「联网考据」搜索设置（DuckDuckGo/Tavily/Brave/Custom）、Windows 凭据管理器存储密钥与内置三浅三深共 6 套全局配色 | [settings-dialog.tsx](src/features/settings/settings-dialog.tsx)、[model-settings.tsx](src/features/settings/model-settings.tsx)、[web-search-settings.tsx](src/features/settings/web-search-settings.tsx)、[theme.css](src/ui/theme.css)、[credentials.rs](crates/llm-proxy/src/credentials.rs) |
| **Harness（P0–P3）** | **36 项工具体系**落地：P0（10 项）通用读写检索与 `run_command` + P1（11 项：写作只读、YAML 属性编辑、`[[双链]]` 级联重命名、目录新建、`ask_user`）+ P2（10 项：快照历史与恢复、检查点、`annotations` 批注与 `AnnotationsPanel`、`PlanCard`、`navigate_to`）+ P3（5 项：`web_search`/`web_fetch` 安全外网考据、`list_materials`/`extract_material` 多格式提取、`delegate_research` 只读调研子任务，以及「上下文窗口」环形指示器/弹窗、SSE 速率/首字/缓存遥测与 `/compact` 自动/手动摘要压缩） | [registry.ts](src/features/agent/tools/registry.ts)、[harness.ts](src/features/agent/harness.ts)、[context-window-popover.tsx](src/features/agent/context-window-popover.tsx)、[subagent.ts](src/features/agent/subagent.ts)、[compaction.ts](src/features/agent/compaction.ts)、[materials.rs](crates/storage/src/agent/materials.rs)、[web.rs](crates/llm-proxy/src/web.rs) |
| **工程与调试环境** | 统一构建产物回项目内 `target/` 并关闭三方依赖 debug 符号控体积；配妥 `.vscode/` 审阅、断点调试与插件配置 | [Cargo.toml](Cargo.toml)、[settings.json](.vscode/settings.json)、[launch.json](.vscode/launch.json) |

---

## 2. 开发红线与边界提醒

- **前后端隔离**：前端不直接碰磁盘路径，所有作品与文件操作走 [client.ts](src/ipc/client.ts)；调整任何 Rust IPC 命令签名后必须运行 `pnpm bindings` 同步 [bindings.ts](src/ipc/bindings.ts)（禁止手改）。
- **权限与数据保护**：Harness 三档权限默认为严格模式，用户在界面修改权限后在后续发送、换会话和切区时持续保持，直到再次手动切换。自动模式通过 [review.ts](src/features/agent/review.ts) 发起无历史/无工具独立请求裁决，未通过或异常时交由用户单次允许或拒绝。一切修改/重命名/回收均强制校验 `base_hash` 并经 [agent_edit.rs](crates/snapshot/src/agent_edit.rs) 创建写前去重快照。
- **凭据与隐私**：API Key 仅在密码框提交瞬间传给 Rust 存入 Windows 凭据管理器，`run_command` 子进程清除环境继承（绝不透传密钥），日志不得记录书稿正文。

---

## 3. 当前占位、预留与待办边界

1. **占位工作区**：活动栏 `Forge`（除助手可读写的 `指南/` 外）与 `Preference` 主内容区仍为占位面板。
2. **数据库与事件预留**：`0001_init.sql` 中的 `proposals` 表（`work_snapshots` 与 `annotations` 已在 P2 接入）及 `events.rs` 中的 `work:validated`、`index:progress` 尚未接入界面流程；主界面暂无独立全库历史快照时间线页面。
3. **兼容旧模块**：`src/features/tree/`（除复用的 `ActivityRailView`）、`src/features/preference/` 与 `tree_*`/`hierarchy_*` 13 个命令保留以维持旧层级测试与兼容，当前主应用已改用平铺导航（`src/features/workspace/`）。
4. **后续演进**：Harness P0–P3（36 项工具 / 76 个 IPC 命令）已全部落地，后续全项目新阶段规划待统一重写。真实大模型服务商与 Windows 桌面端完整流程仍在持续联调中。

---

## 4. 验证状态与回归测试入口

- **最近一次验证结果（`2026-12-14`）**：
  - `pnpm lint`、`pnpm typecheck`、`pnpm test`（**16 个测试文件 / 147 项用例全过**）、`./scripts/check-layering.ps1`、`cargo fmt --all --check`、`cargo clippy --workspace --all-targets -- -D warnings` 全部通过。
  - `cargo test --workspace --no-fail-fast` 中 `zembla` (2)、`zembla-core` (30)、`zembla-llm-proxy` (12)、`zembla-snapshot` (8) 全部通过；`zembla-storage --lib` 通过 81 项（83 项中），集成测试 `flat_work_folders` (5)、`t2_4_fs_ops` (3)、`t2_4_hierarchy` (4)、`t3_1_file_io` (4)、`t3_5_watcher_conflict` (2) 全部通过；仅 `zembla-storage --lib` 2 项、`t2_1_scan` 2 项、`t2_1a_recovery` 2 项、`t2_5_links` 3 项（共 9 项）因本地实机测试修改了 `fixtures/示例作品/`（如新增文件使扫描计数变为 46 且将 `林晚.md` 重命名为 `林晓.md`）而未通过。**请保留用户测试现场，未经允许不要擅自还原 `fixtures/示例作品/`。**
- **核心回归入口**：
  - 前端：[App.test.tsx](src/app/App.test.tsx)、[harness.test.ts](src/features/agent/harness.test.ts)、[Editor.test.tsx](src/features/editor/Editor.test.tsx)、[Welcome.test.tsx](src/features/welcome/Welcome.test.tsx)、[roundtrip.test.ts](src/features/editor/roundtrip.test.ts)
  - 后端：[flat_work_folders.rs](crates/storage/tests/flat_work_folders.rs)、[t2_1_scan.rs](crates/storage/tests/t2_1_scan.rs)、[t2_1a_recovery.rs](crates/storage/tests/t2_1a_recovery.rs)、[t2_5_links.rs](crates/storage/tests/t2_5_links.rs)、[t3_1_file_io.rs](crates/storage/tests/t3_1_file_io.rs)、[t3_5_watcher_conflict.rs](crates/storage/tests/t3_5_watcher_conflict.rs)
