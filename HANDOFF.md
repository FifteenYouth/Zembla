# 微火开发交接

> 2026-12-30 · R0–R4 完成（含底座审查 01–13 修复与旧入口退役）。先看 [代码地图](CODEBASE.md)、[重做计划](docs/redesign/rebuild-plan.md)、[R1/R2 记录](docs/redesign/rebuild-r1-r2.md) 与 [R4 验收账本](docs/redesign/rebuild-r4.md)。

## 已完成及证据

- **底座审查 01–13 修复（commit `c85ae91`）**
  - 修复队列包路由/权限/计划隔离与中途即时转向、非当前书分工只读保护、重启提案降级 `stale`、`ApplyChangeGuard`（防取消后落盘与预览哈希校验）、盲读截止点 Fail-Closed、自动应用真实宿主回执同步、五级压缩约束保留与大工具输出折叠、`original` 去重防膨胀与保存降级防死循环、长单行 `read_file` 续读与 `search_text` 不可用标识、`awaiting_review` 零证据守卫、子任务级联停止、技能排序与七层记忆归属下拉等全部 13 项问题。
  - 新增回归测试：`src/features/harness/review-13-regressions.test.ts`（10/10 通过）。
- **R4 无损迁移验收闭环**
  - `crates/storage/src/migration.rs` 补齐 `work_decisions` → 作品级 `work_memory_entries`（`scope_kind = 'work'`，不跨书升级，原表只读保留）与完整回滚账本（`created_work_memory_ids`）。
  - `src-tauri/src/commands/harness.rs` 的 `harness_execute_migration` 在首次迁移（或回滚后重新迁移）前自动创建 `create_work_checkpoint` 备份快照并透传 `backup_checkpoint_id`，重新导出 `src/ipc/bindings.ts` 并更新 `src/ipc/client.ts`。
  - 新增全链路演练测试 `crates/snapshot/tests/r4_migration_rehearsal.rs`（预览 → 快照 → 故障双库回滚 → 执行 → BOM+CRLF 逐字节哈希一致 → 二次幂等 → 手动回滚），与 `crates/storage/tests/phase3_migration_and_forge.rs` 全部通过。
  - `WorkbenchPages.tsx` 导出 `MigrationPanel` 并新增 `LegacyConversationsArchive` 只读旧会话分页归档；`harness-settings-pages.tsx` 的 `ForgeSettingsPage` 接入完整预览/执行/回滚按钮。
- **R4 旧入口安全退役**
  - 抽离 `src/features/agent/types.ts`、`src/features/agent/settings-events.ts`，精简 `PapyrusPanel.tsx` 与 `subagent.ts`，解除 `composer-attachments.ts` 对旧 store 的依赖。
  - 移除 `AgentStageView` 的 `"tools"` 分支、`App.tsx` 的 `AgentSidebar` / `AgentRightSidebar` 挂载及 `studio.css` 中无引用的 `.agent-inspector` 样式。
  - 全局确认零外部引用后删除 `agent-sidebar.tsx`、`AgentRightSidebar.tsx`、`harness.ts`、`store.ts`、`papyrus.ts` 等 16 个旧文件，同时保留全部后端只读兼容 IPC。
  - 输出 `archive/v1`（126 命令）→ 当前（148 命令）的 26 项差集去向账本至 [rebuild-r4.md](docs/redesign/rebuild-r4.md)。

## 三维度验证结果（能配置 · 能操作 · 真生效）

| 维度 | 状态 | 证据 |
| --- | --- | --- |
| 底座审查 01–13 修复 | 已通过本地门禁 | `c85ae91`（32 文件、330 项 Vitest + 全 workspace Rust 测试 + Clippy/fmt/lint/typecheck/build） |
| 无损迁移（预览/备份/回滚/幂等） | 已通过离线测试 | `r4_migration_rehearsal`（1/1）、`phase3_migration_and_forge`（2/2） |
| 旧历史只读归档与迁移 UI | 已通过组件测试 | `src/features/harness/r4-migration-and-retirement.test.tsx` |
| R4 退役后全仓门禁 | 见本轮提交验收输出 | `cargo fmt --all --check`、`cargo clippy --workspace --all-targets -- -D warnings`、`cargo test --workspace`、`pnpm lint`、`pnpm typecheck`、`pnpm test`、`pnpm build:web` |

## 未验证与风险

- **待桌面实机验收（R5）**：真实外部服务商 API 的流式/多模态/思考档位抓包、联网考据来源核查、真实命令进程树取消、百万字级长篇性能基线与内存监测。
- **待故障注入与升级演练（R5）**：断网/超时/拒绝/撤权/外部改稿/崩溃全量故障注入，以及从旧版 Windows 安装包覆盖升级、备份恢复与回滚验证。
- **独立专题暂缓**：Forge 新插件制作与插件树（`B12.01`）、多人协作房间 UI（`B12.02`）。

## 下一步子任务

进入 **R5 · 真实桌面发布验收与独立专题接入**：
1. 在隔离测试作品与授权服务商上执行真实桌面 API 联调并留存脱敏回执。
2. 构造百万字级虚构长篇记录打开、检索、切书、索引追赶、五次压缩与内存基线。
3. 执行从旧版安装包升级、备份恢复与故障注入验收。
