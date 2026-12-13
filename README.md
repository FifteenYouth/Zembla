# Zembla（微火）

面向小说、散文与长文创作的 Windows 桌面写作应用。作品以本地文件夹和普通 Markdown（`.md`）文件保存，编辑器提供所见即所得和源码两种模式。

在 Before 中，按分类浏览设定卡片，打开卡片即可编辑。资料按目录归档，点击档案袋阅读 Markdown 全文。

在「设置 → 模型配置」添加 DeepSeek、OpenAI API 或自定义 OpenAI 兼容服务商。新对话可在输入框下方按服务商选择模型，已有会话沿用绑定的服务商。推理强度分为随笔、速写、细读、推敲、深思五档，其中随笔沿用模型默认设置。

写作助手每轮默认使用严格模式，逐项询问是否允许执行命令、修改或回收文稿。自动模式由模型检查操作是否符合本轮目标并且安全，未通过或无法判断时交给你决定。完全模式在当前作品的授权范围内免审批执行，包括回收文稿。下一轮恢复严格模式。

在「设置 → 配色」选择浅色的杏笺、竹影、汀雪，或深色的灯下、深潭、星河。配色立即在全局生效，并在下次启动时恢复。

## 代码阅读指南

接手项目时，先读 [HANDOFF.md](HANDOFF.md) 核对当前进度和待验证事项，再从 [CODEBASE.md](CODEBASE.md) 查源码入口、调用链和验证命令。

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
