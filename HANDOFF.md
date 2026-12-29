# 微火开发交接

## 2026-12-29 · 阶段 4A–4E 统一编辑室双工作台收尾

先看 [代码地图](CODEBASE.md)、[领域术语](CONTEXT.md) 与 [开发计划书](docs/redesign/development-plan.md)。

### 已完成交付

- **4A 统一 Harness 执行路径与恢复**
  - 新对话主循环（`src/features/harness/desk-run.ts`）已接入统一工具目录与三档审批（`src/features/harness/desk-tools.ts`：严格逐次批准 + 写入二次确认；自动模式经 `reviewOperation` 逐项核验，失败/无效/未通过均退回作者单次决定；完全模式免审批但全量经 Rust 边界、写前快照、基准哈希校验与 `atomic_write`）。
  - 选区委托审读在 Editor 发起、经授权工具核读后，切至 Agent 保持同一份委托、同一位责编、同一份工具回执与交付结果。
  - 支持多人并行独立审读（受 `maxParallelRoles` 并发槽约束，等作者/审批释放槽位）、调用预算上限（`maxModelCalls`）与调用深度限制，缺席/失败成员显式记入 `absentMembers` 绝不计入同意。
  - Rust 侧补齐 `harness_reconcile_runs`、`harness_start_step_attempt`、`harness_finish_step_attempt`、`harness_reassign_step`、`harness_record_approval`、`harness_decide_approval`、`harness_record_change_set`、`harness_update_change_set` 与 `harness_list_run_records`，打开作品自动核对前进程遗留运行，拦截过期/中断尝试的迟到回执，重启恢复绝不重复写盘。
- **4B 身份、七层记忆、多作用域技能与五级压缩**
  - `runtime-prompt-adapter.ts` 与 `desk-run.ts` 接入完整七层记忆（作者、助手、作品、本书岗位、任职、委托目标、话题草稿），支持采纳、排除、替代更正与遗忘（清空正文并阻断旧缓存回注）。
  - 技能支持编辑室与本书多作用域过滤、去重、修订版本解析、启停切换与按需正文加载；共享池检索附加过期覆盖提示。
  - 接入 `runCompactionPipeline` 五级压缩与实报/估算用量标识，连续五次压缩后保留禁改原句、作者否定、已核实证据、待答问题与剩余预算。
- **4C 主编主动协作、内置指南与 Atlas 创造预览**
  - `folio-protocol.ts` 区分构思讨论、局部改稿、界面引导与整书正式创作，优先复用现有有效岗位，支持作者自任岗位（`authorKeeps`），未获真实宿主回执前仅标示「建议」态。
  - 补齐 7 套内置协作指南与 Rust 幂等补位命令（`harness_staff_role_idempotent`，按 `work_id + need_id + slot_key` 去重）。
  - 支持 Atlas 无书创建助手、可复用岗位模板与技能，保存前强制展示作用范围、输入输出与权限声明预览（明确技能不自动获得执行授权）。
- **4D 双工作台与设置收尾**
  - 保持 Editor / Agent 双焦点独立隔离与五态展示；统一对话集成工具轨迹、思考流、三档审批、变更差异确认、压缩圆环与主编分工建议卡；工作台视图集成步骤派遣、步骤改派、持久化运行审计记录、七层记忆与多作用域技能管理。
  - 完整保留多服务商、兼容地址、Windows 凭据管理器密钥隔离、连接测试、目录拉取、逐模型推理档位与高级参数。
- **4E 旧数据无损迁移与旧入口退役**
  - 暴露 `harness_execute_migration`、`harness_rollback_migration` 与 `harness_list_migration_runs`，在 Forge/迁移面板提供只读预览、幂等无损执行（迁移前后逐字节校验全部 Markdown 哈希）、迁移记录查看与一键回滚。
  - 旧「工具会话」入口已退出 Agent 主工作导航，仅保留在「交付记录 → 兼容旧历史会话」供回查旧对话与 `/organize` 兼容路径。

### 测试与验证证据

- 前端单元测试与端到端验收：`src/features/harness/phase4a-4e.test.ts`、`src/features/harness/desk-run.test.ts`、`src/features/harness/phase4-shell.test.tsx`、`src/app/App.test.tsx`。
- Rust 持久化与迁移验证：`crates/storage/src/harness_store.rs`（含幂等补位与重启核对）、`crates/storage/tests/phase3_migration_and_forge.rs`。
- 全量验证门禁：`pnpm lint`、`pnpm typecheck`、`pnpm test`、`pnpm build:web`、`cargo fmt --all --check`、`cargo clippy --workspace --all-targets -- -D warnings`、`cargo test --workspace`。

### 尚未验证项与下一步

- **待桌面实机验收（阶段 6）**：真实外部服务商 API 流式调用、百万字级长篇性能基线、Windows 原生文件对话框与高 DPI 缩放视觉核验。
- **下一阶段（阶段 5）**：自定义协作流程定义、无书试跑、三种创建入口（手编/提炼/Atlas 自然语言）与跨书安全复用。
