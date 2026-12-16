# Zembla（微火）

面向小说、散文与长文创作的 Windows 桌面写作应用。作品以本地文件夹和普通 Markdown（`.md`）文件保存，编辑器提供所见即所得和源码两种模式。

## 浏览作品

点击活动栏顶部的 **Home**，左侧可以展开大纲、正文、设定、资料、指南和工作台六个目录。点击文件可进入对应工作区或打开预览。右侧是总领助手，原先在 Preference 中创建的对话也能在这里继续。

在 **After** 写正文，在 **Vague** 整理大纲。在 **Before** 中，按分类浏览和编辑设定卡片，打开资料档案袋阅读或预览资料。**Tutorial** 用于管理分区写作指南，**Preference** 保留作品概况、全书总纲和助手分工说明。

## 使用写作助手

在「设置 → 模型配置」添加 DeepSeek、OpenAI API 或自定义 OpenAI 兼容服务商。新对话可在输入框下方按服务商选择模型，已有会话沿用绑定的服务商。推理强度分为随笔、速写、细读、推敲、深思五档，其中随笔沿用模型默认设置。

1. 在分区工具栏打开助手，选择「新对话」。点击面板右上角的「展开助手」可占满右侧工作区，点击「收回助手」即可回到编辑器。未发送的消息会保留。
2. 发送后，点击左上角的「返回会话历史」再开一个对话，或切到其他分区继续工作。同一作品的多个对话可以同时运行，切换页面或关闭助手面板不会中断生成。
3. 在原分区的会话历史中查看「运行中」和「待处理」标记。打开对应会话即可审批操作、回答追问或确认文稿变更。点击「停止生成」只影响当前会话。

后台任务在作品打开期间运行。关闭作品或退出应用会结束本地任务。停止后，应用会忽略迟到的模型回复，服务商仍可能完成已收到的请求。

应用启动时默认使用严格模式，逐项询问是否允许执行工具，写入前另行确认变更。自动模式由模型检查操作是否符合本轮目标并且安全，未通过或无法判断时交给你决定。完全模式在当前作品的授权范围内免审批执行，包括回收文稿。**手动选择的权限模式会沿用到后续发送，切换对话或分区也会保留，直到再次调整。** 已经运行的任务沿用发送时的权限。

## 配色

在「设置 → 配色」选择浅色的杏笺、竹影、汀雪，或深色的灯下、深潭、星河。配色立即在全局生效，并在下次启动时恢复。

## 代码阅读指南

接手项目时，先读 [开发交接](HANDOFF.md) 核对当前进度和待验证事项，再通过 [领域术语](CONTEXT.md) 和 [代码阅读指南](CODEBASE.md) 查工作区映射、源码入口、调用链和验证命令。

## 技术栈

- **桌面壳与后端**：Tauri 2 + Rust（Cargo Workspace：`core` / `storage` / `snapshot` / `llm-proxy` / `src-tauri`）
- **前端**：React 19 + TypeScript + Tailwind CSS v4 + Zustand
- **前后端通信**：`tauri-specta` 自动生成类型绑定（`src/ipc/bindings.ts`）

## 目录结构

```text
├── crates/
│   ├── core/          # 纯领域逻辑（路径、命名、大纲、链接、校验等）
│   ├── storage/       # 原子写入、文件监听、SQLite 索引与作品锁
│   ├── snapshot/      # 文件与作品快照、diff
│   └── llm-proxy/     # 模型流式代理、凭据存取
├── src-tauri/         # Tauri 应用入口、IPC 命令注册与权限配置
├── src/               # React 前端界面、状态与 IPC 客户端
├── fixtures/          # 测试用示例作品基准
└── scripts/           # 工程辅助校验脚本
```

## 环境要求

- Windows 10 1809+ / Windows 11（x64）
- Node.js >= 22（仓库 `.nvmrc` 锁定 `24.16.0`）与 `pnpm@9.15.9`
- Rust stable（`x86_64-pc-windows-msvc`）与 Visual Studio Build Tools（MSVC 链接器）
- Microsoft Edge WebView2 Runtime

## 常用命令

```bash
# 安装依赖
pnpm install

# 启动桌面开发模式
pnpm dev

# 前端检查与测试
pnpm lint
pnpm typecheck
pnpm fmt:check
pnpm test
pnpm build:web

# Rust 检查与测试
cargo fmt --all --check
cargo clippy --workspace --all-targets -- -D warnings
cargo test --workspace

# 导出前后端 IPC 类型绑定
pnpm bindings
```
