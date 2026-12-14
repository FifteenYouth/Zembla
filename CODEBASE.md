# Zembla 代码阅读指南

面向接手 Zembla 的大模型和开发者。主界面和调用链核对于 2026-12-13。先读 [交接状态](HANDOFF.md)，再用 `git status --short` 核对当前修改与提交基线。

Zembla（微火）是 Windows 桌面写作应用。一个作品对应一个普通文件夹，文稿是 Markdown，作品清单、索引、锁和历史记录各有自己的存放位置。前端使用 React、TypeScript 和 Zustand，Tauri 把请求交给 Rust，磁盘与 SQLite 操作集中在 `zembla-storage`。

## 1. 第一次接手的阅读顺序

1. 先读项目规则和术语。数据安全、分层、测试、提交约定见 [AGENTS.md](AGENTS.md)，作品区域名称见 [CONTEXT.md](CONTEXT.md)。规划目录随本地工作区提供，相关规格从 [计划索引](docs/plan/00-索引.md) 查起。
2. 从 [前端入口](src/main.tsx) 跳到 [App](src/app/App.tsx)。先找 `work` 为空和有值时各自挂载的组件，再找应用级快捷键、文件监听、切区和关窗。
3. 过一遍 [IPC 客户端](src/ipc/client.ts) 和 [Tauri 命令注册](src-tauri/src/lib.rs#L201)。用同一条功能路径定位 TypeScript 包装、生成绑定、Rust 命令和存储实现。
4. 顺着当前任务选读第 3–6 节，并查阅第 8 节对应的测试。修改前尤其留意原路径、只读、保存冲突和中文输入法。

一条端到端路径就能串起主要模块。建议用「打开现有作品 → After 打开正文 → 输入并保存 → 切到 Vague」跟读。创建、导入和外部改名各有自己的分支。

## 2. 仓库地图

```text
src/
  main.tsx                 React 入口，加载全局主题
  app/                     App、标题栏、文档栏所在的布局、状态栏
  features/welcome/        欢迎页、新建、打开、导入、最近作品
  features/workspace/      当前侧栏、文稿目录、设定卡片、资料档案与卷宗
  features/agent/          区域助手、会话、工具循环与变更确认
  features/editor/         编辑器组件、编辑状态、保存和冲突处理
  features/outline/        大纲目录块解析，供 Markdown 编辑往返使用
  features/tree/           共享活动栏视图、旧文件树及其状态
  features/preference/     旧层级设置组件与模板
  ipc/                     tauri-specta 生成绑定与手写客户端
  ui/                      Tailwind 主题、字体、颜色和编辑器样式
  i18n/                    简体中文文案
src-tauri/                 桌面入口、权限、命令、事件和会话服务
crates/core/               纯领域逻辑和格式解析
crates/storage/            作品会话、文件系统、索引、监听和迁移
crates/snapshot/           快照策略和查询接口
crates/llm-proxy/          Chat Completions 代理与 Windows 凭据
fixtures/                  示例作品及共享测试数据
scripts/                   分层依赖检查
.github/workflows/         Windows 检查和安装包打包
```

- **前端状态。** [App](src/app/App.tsx) 管当前 `WorkInfo`、侧栏可见性、列表刷新版本和提示。[工作区 hook](src/features/workspace/useWorkspaceFolder.ts) 管当前区域和文件动作互斥。[编辑器 store](src/features/editor/store.ts) 管活动文稿及保存生命周期。旧树有独立的 [store](src/features/tree/store.ts)。
- **后端依赖。** `core` 无内部依赖，`storage` 依赖 `core`，`snapshot` 依赖 `core` 和 `storage`，`llm-proxy` 无内部依赖，Tauri 可以依赖这四个 crate。具体约束由 [Cargo workspace](Cargo.toml) 和 [分层检查](scripts/check-layering.ps1) 维护。
- **视觉基线。** 工作区外壳在 [App](src/app/App.tsx)，窗口控件在 [TitleBar](src/app/TitleBar.tsx)，状态信息在 [StatusBar](src/app/StatusBar.tsx)，设计变量和编辑器样式在 [theme.css](src/ui/theme.css)。仓库里的 [静态样稿](design/zembla-mockup.html) 可查设计脉络，实际界面沿 React 挂载链定位。

## 3. 应用入口和 IPC

### 前端

[main.tsx](src/main.tsx) 先调用 `useThemeStore.initialize()` 读取本机配色，再把 `App` 挂到 `#root`。[App](src/app/App.tsx) 在没有作品时渲染 [Welcome](src/features/welcome/Welcome.tsx)。作品就绪后，布局由左侧导航、右侧文档栏与内容区、底部状态栏组成。`App` 通过回调接收 `WorkInfo`，处理打开或新建文稿、关闭作品及应用级事件。

### 桌面端

[Rust main](src-tauri/src/main.rs) 调用 `zembla_lib::run`。[Tauri 初始化](src-tauri/src/lib.rs) 注册窗口状态、对话框、外部链接等插件，也负责 Windows 窗口图标与关闭拦截。[WorkServices](src-tauri/src/state.rs#L31) 持有作品管理器、最近作品设置、监听器和允许关窗的标志。追踪活动作品操作时先找 `WorkServices` 和 `WorkManager`，旧 `AppState.work` 是另一处保留的类型字段。

[窗口与构建配置](src-tauri/tauri.conf.json) 声明开发 URL、窗口尺寸、CSP 和 NSIS 打包。[主窗口权限](src-tauri/capabilities/main.json) 覆盖窗口控制、文件夹选择和外部 URL，文件操作由 Rust 命令执行。

### 新增或追踪命令

```text
React / Zustand → src/ipc/client.ts → src/ipc/bindings.ts
               → Tauri build_bindings → commands/{work,file,tree,system}.rs
               → storage / snapshot / core
```

- [client.ts](src/ipc/client.ts) 把生成绑定的结果转换为业务调用，使用 `AppErrorException` 暴露错误，并对相应文件结果和事件负载做 Zod 校验。看错误时一起检查 [Rust 错误映射](src-tauri/src/error.rs)。
- [build_bindings](src-tauri/src/lib.rs#L201) 同时决定实际命令注册和类型导出。[导出程序](src-tauri/src/bin/export-bindings.rs) 复用它。命令签名或返回类型变化时运行 `pnpm bindings`，提交生成的 [bindings.ts](src/ipc/bindings.ts)。Debug 启动也会导出绑定。
- 原生推送事件的名字在 [events.rs](src-tauri/src/events.rs)。`fs:changed` 与 `fs:renamed` 从作品监听回调发出，`app:close-requested` 由窗口关闭事件发出。真正的订阅、释放和编辑器行为在 [App](src/app/App.tsx)。

## 4. 从界面追到存储

### 新建、打开、导入和关闭作品

1. [Welcome](src/features/welcome/Welcome.tsx) 用 Tauri 对话框选择目录。`openPath` 调 `openWork`。没有作品清单时，存储层返回 `AccessError::ImportRequired`，经 IPC 映射为 `NOT_FOUND`。界面先收集作品名，请用户确认导入。`submit` 按场景调用 `importWork`，或 `createWork` 后再 `openWork`。最近作品通过 `recentWorks` 获取。
2. [客户端包装](src/ipc/client.ts#L84) 把新建作品的层级参数传为空数组。Rust 的 [work 命令](src-tauri/src/commands/work.rs) 校验绝对路径，把耗时操作移到 `spawn_blocking`。新建进入 [storage/work.rs](crates/storage/src/work.rs)，初始化六个空内容目录和清单。已存在作品不需要重建目录结构。
3. [work_access.rs](crates/storage/src/work_access.rs) 区分已存在清单与确认导入。普通打开遇到缺少清单就返回导入提示。导入在指定目录建立应用元数据，保留已有文稿。`WorkManager::open_with_db` 先完成新会话再替换原会话，近期列表写入失败通过 `recent_saved` 表示。[会话管理](crates/storage/src/work_manager.rs)
4. [WorkSession](crates/storage/src/work_session.rs) 持有作品锁、清单和数据库，验证格式与版本。高于当前支持版本的清单进入只读，仍会初始化数据库。数据库打开后先恢复待处理文件操作，再扫描索引。`work_open`、`work_import` 成功后重启监听器，`work_close` 停止监听并释放会话。最近作品放在 `config_dir()/Zembla/settings.json`，实现见 [recent.rs](crates/storage/src/recent.rs) 和 [work 命令](src-tauri/src/commands/work.rs#L86)。
5. **整部作品回收。** 欢迎页确认后通过 `trashRecentWork` 调用 `work_trash_recent`。[work_access.rs](crates/storage/src/work_access.rs) 检查当前会话、最近记录中的 ID 和路径、规范化后的路径、作品锁以及清单 ID，再通过 `trash` 交给 Windows 回收站。磁盘回收成功后才清理最近记录，返回值表示清理记录是否成功。`work_close` 在阻塞线程内等待 `WorkWatcher::stop` 结束并释放数据库后再关闭会话。Shell 的拒绝访问和占用映射为不同提示，原始错误保留在 `AppError.detail`。

### 当前活动栏和文件列表

| 活动区 | `WorkspaceArea` | 左侧目录 | 右侧 |
|---|---|---|---|
| After | `manuscript` | 正文 | 文稿编辑器 |
| Vague | `outline` | 大纲 | 文稿编辑器 |
| Before | `entry` | 设定分类 | 设定卡片、全文编辑浮窗 |
| Before · 资料档案 | `material` | 按资料目录分组的档案袋 | 档案袋和全文阅读浮窗 |
| Forge | `board` | 指南、工作台 | 暂定面板 |
| Preference | `preference` | 无内容目录 | 暂定面板 |

Before 的「设定分类」和「资料档案」共用 [侧栏区块标题](src/features/workspace/sidebar-section-heading.tsx)，分别折叠。活动栏只有一个 Before 入口，选择资料档案时复用同一侧栏并切换至 `material` 区域。资料助手和创作助手各自保存会话。

- **设定。** [卡片列表](src/features/workspace/entry-library.tsx) 经 `file_list_entry_cards` 读取当前分类直属 Markdown 的名称和概述。名称用作字段值，直属文件夹名用作字段属性。缺少概述时仅在卡片上展示开头正文摘录，不参与校验和写回。根目录直存的设定会显示在「未分类」中。首次进入时如果根目录没有直属设定，`App` 优先选中第一个有内容的分类。[卡片浮窗](src/features/workspace/entry-dialog.tsx) 经 `file_open` 和 `file_save` 查看、编辑全文，新卡由 `file_create_entry` 校验名称和概述后排他创建。[设定格式](crates/core/src/entry.rs) · [前端往返](src/features/workspace/entry-format.ts)
- **资料。** [资料档案](src/features/workspace/material-shelf.tsx) 按资料目录直接下属的文件夹聚合，显示全部资料或选中分组。[档案袋列表](src/features/workspace/material-library.tsx) 使用作品相对路径定位文件，复用浮窗的 Markdown 阅读分支。

- **布局和标签。** [FolderNavigation](src/features/workspace/FolderNavigation.tsx) 渲染共享的 [ActivityRailView](src/features/tree/ActivityRail.tsx)，加上可折叠、可拖宽的导航栏。默认选中 After。活动栏仍可在导航栏收起时切换。分隔线聚焦后可用方向键调整宽度，双击恢复默认宽度。活动栏底部的设置按钮打开[双栏设置页](src/features/settings/settings-dialog.tsx)，可管理多个模型服务商并切换全局配色。[主题状态](src/features/settings/store.ts) 启动时读取 `settings_get_theme`，通过 `settings_set_theme` 将选择写入全局设置的 `uiTheme`。缺少该字段时沿用默认杏笺。六套配色由 [theme.css](src/ui/theme.css) 提供，切换时立即应用，串行保存，当前选择写入失败时回退至上次保存的配色。区域显示名与目录中文名放在 [zh-CN.ts](src/i18n/zh-CN.ts)。`Vague` 对应 `outline`，磁盘目录仍由作品清单决定。
- **列表。** `useWorkFolders` → `listWorkFolders` → `file_list_folders` → `work_folders::list_folders`。存储层按 `Manifest.groups` 分组，并枚举大纲、正文和设定的磁盘子目录。[WritingFileTree](src/features/workspace/writing-file-tree.tsx) 就地展开文件夹，打开文稿时仍传完整作品相对路径。文件变化后用 `folderRevision` 更新列表。[文件命令](src-tauri/src/commands/file.rs) · [目录存储](crates/storage/src/work_folders.rs)
- **切区。** `App.onSelectFolder` → `selectFolder` → `openTargetFile(null)`。编辑器必须通过保存和输入法检查并清除活动文稿，区域才会切换。`isWritingFolder` 将编辑器、编辑操作与应用级编辑快捷键限制在 After、Vague。当前区域内打开文稿由 `App.onOpenFile` 调 `openTargetFile(path)`。[区域状态](src/features/workspace/useWorkspaceFolder.ts) · [App](src/app/App.tsx)
- **文件管理。** 一级目录和子目录都可排他新建 Markdown 文件或文件夹。删除通过 `file_preview_trash` 展示磁盘条目，再由 `file_trash_entry` 比对确认清单并走操作日志回收。若目标包含当前文稿，前端先保存并退出该文稿。兼容旧树的 `file_create_manuscript` 和层级操作仍走原有命令。[App](src/app/App.tsx) · [文件区存储](crates/storage/src/work_folders.rs)

### 编辑器加载与内容往返

- `openTargetFile` 经 IPC 请求 `file_open`，后端 `open_file` 从磁盘读取字节、计算 BLAKE3 哈希、检测编码和行尾并确保存在索引，返回 `file_id`、路径、可用文本、`base_hash`、BOM、换行与只读信息。前端统一用 LF 处理文本，磁盘写回由 Rust 负责恢复编码相关信息。[编辑器状态](src/features/editor/store.ts#L365) · [文件读取](crates/storage/src/file_io.rs#L67)
- [EditorPane](src/features/editor/EditorPane.tsx) 按模式挂载 [EditEditor](src/features/editor/EditEditor.tsx) 或 [SourceEditor](src/features/editor/SourceEditor.tsx)，集成 [PropertiesBar](src/features/editor/PropertiesBar.tsx) 与冲突操作。当前正文由编辑器的 getter 提供，`initialContent` 用于初始化。`loadSeq` 表示新加载，打开请求用序号避免迟到响应覆盖新文稿。模式切换先取实时文本，外部改名可以更新路径并保留编辑缓冲。
- 富文本使用 Milkdown、ProseMirror 与 CommonMark/GFM，ProseMirror 文档变更同步标脏。源码使用 CodeMirror，带独立的源码搜索接入。处理双向切换时一起查 [markdown.ts](src/features/editor/markdown.ts)、[markdown-source.ts](src/features/editor/markdown-source.ts) 和 [往返测试](src/features/editor/roundtrip.test.ts)。未改动的文本应保留原有格式。段首缩进仅控制显示。
- [frontmatter.ts](src/features/editor/frontmatter.ts) 用 YAML 与 Zod 解析属性，保留原始前缀，回写时重新组装正文和属性。[outline.ts](src/features/outline/outline.ts) 读大纲目录块并保留段落约定，[Rust 大纲解析](crates/core/src/outline.rs) 服务后端的格式和层级操作。双链前端装饰在 [wikilink-decorations.ts](src/features/editor/wikilink-decorations.ts)，后端识别和解析目标在 [core/links.rs](crates/core/src/links.rs) 与 [storage/index.rs](crates/storage/src/index.rs)。显示层装饰与存储索引分别有各自的入口。
- 富文本挂载 [FindBar](src/features/editor/FindBar.tsx)，源码用 CodeMirror 的搜索面板。[store](src/features/editor/store.ts) 根据模式分派查找操作，替换切到源码模式。字数规则前后端都实现，修改时同时核对 [前端统计](src/features/editor/wordcount.ts)、[Rust 统计](crates/core/src/wordcount.rs) 和 [前端共享用例](src/features/editor/wordcount.test.ts)。

### 保存、外部改动与退出

1. **保存请求。** 输入触发标脏，空闲自动保存的延时为 1.5 秒，字数统计另有 300 毫秒防抖。`saveCurrent` 合并并发保存，读取实时正文，与 frontmatter 重新组装，再带当前 `base_hash` 调 `saveFile`。保存返回后仅在活动文稿仍匹配时更新对应状态，并检查保存期间是否有新输入。中文 IME 组合期间暂缓相关操作。[保存状态](src/features/editor/store.ts#L635)
2. **写盘。** `file_save` 检查作品可写，解析 `WorkPath`，调用存储层。`save_file` 用磁盘原始字节的 BLAKE3 校验 `base_hash`。冲突返回错误。文本未改变时保留原字节，改动时根据原 BOM 和换行重建内容，经 `WorkRoot::write` 原子替换，再更新哈希与链接索引。命令层随后按策略生成快照。磁盘已经写入后，后续索引或快照仍可能报告失败，诊断时逐步确认实际状态。[保存命令](src-tauri/src/commands/file.rs#L211) · [写入实现](crates/storage/src/file_io.rs#L91)
3. **外部事件。** [watcher.rs](crates/storage/src/watcher.rs) 用 `notify` 的防抖监听和 `SelfWriteRegistry` 过滤自身写入及忽略路径。每批外部事件先尝试同步索引，再回调 Tauri 发事件。同步失败时记警告，事件仍会发送。[App](src/app/App.tsx) 据此更新文件名单。活动稿可根据修改、删除或重命名转为重读、冲突提醒、保留缓冲区或跟随新路径。[编辑器外部改动](src/features/editor/store.ts#L523) · [跨区改名](src/features/workspace/useWorkspaceFolder.ts)
4. **冲突和转换。** 编辑器提供保留两份、用编辑器内容或用磁盘版本，调用 `file_resolve_conflict`。非 UTF-8 文稿按可识别程度只读预览，显式转换走 `file_convert_to_utf8`，先备份原始字节。相关分支在 [EditorPane](src/features/editor/EditorPane.tsx)、[file 命令](src-tauri/src/commands/file.rs) 和 [文件 I/O](crates/storage/src/file_io.rs)。
5. **关作品与关窗口。** `App.onCloseWork` 在保存成功后走 `work_close`。系统窗口关闭先由 Tauri 拦截，发 `app:close-requested`，前端最多等待保存 5 秒，超时或失败显示确认提示，最后经 `app_confirm_close` 放行。保留稿件内容比切换成功更重要。[前端关闭路径](src/features/editor/store.ts) · [原生拦截](src-tauri/src/lib.rs#L33) · [放行命令](src-tauri/src/commands/file.rs#L328)

## 5. 磁盘结构与安全边界

```text
作品根目录/
  zembla.json              作品 ID、名称、版本、目录映射、兼容层级字段
  大纲/ 正文/ 设定/ 资料/ 指南/ 工作台/   默认名称，已有作品可自定义
  .zembla/
    lock                   作品会话排他锁
    project.db             SQLite 及运行时 WAL 等伴随文件
    cache/                 新建作品时初始化的私有目录
```

- **领域模型。** [core/work.rs](crates/core/src/work.rs) 定义 `Manifest`、`Groups`、`LevelDef`、`FileKind` 与分组规则。新建作品的 `levels` 可为空，旧清单和旧文件路径仍需兼容。`WorkPath` 是用 `/` 分隔的作品内相对路径，入口校验见 [core/path.rs](crates/core/src/path.rs)。名称转换、Windows 保留名、Unicode 和不区分大小写的比较键见 [core/naming.rs](crates/core/src/naming.rs)。
- **文件系统。** [WorkRoot](crates/storage/src/work_fs.rs) 是受管路径的 I/O 入口，逐层检查目录与目标，处理符号链接、Windows junction 和重解析点的边界。常规替换与排他创建走 [atomic.rs](crates/storage/src/atomic.rs)，先写临时数据再发布，留意落盘同步、Windows 临时占用重试和出现部分成功时的错误语义。用户文件删除沿 `trash_entry` 入系统回收站并遵守交互确认。
- **索引与身份。** [scan_work](crates/storage/src/index.rs#L536) 遍历作品，把路径、种类、内容哈希、mtime、软删除和双链更新到索引。`files.id` 是索引生成的 ULID。重扫按既有路径保留 ID，受管改名与移动由操作层更新映射。监听器在成对文件改名事件中尝试迁移 ID，再扫描，两种行为分别核对。[SQLite 初始化](crates/storage/src/db.rs) 配置 WAL、外键与 `user_version` 迁移。
- **磁盘操作与恢复。** [fs_ops.rs](crates/storage/src/fs_ops.rs) 负责旧树的创建、移动、重命名、回收和层级变更，包括连带的目录块或双链调整。[op_log.rs](crates/storage/src/op_log.rs) 执行带日志的文件操作及恢复，作品打开时运行 `recover_pending_ops`。改此链路要验证中途失败、进程中断、重复恢复和仅大小写改名。
- **快照。** [zembla-snapshot](crates/snapshot/src/lib.rs) 提供创建、读取和列举接口，自动快照间隔为 300 秒。快照 blob 按内容哈希复用，压缩和数据库写入在 [storage/snapshots.rs](crates/storage/src/snapshots.rs)。保存快照、编码转换前备份和重命名批处理的备份分别沿自己的调用链。普通 `file_save` 的快照策略不能直接充当未来 Agent 写作的授权与写前备份流程。
- **数据演进。** [0001_init.sql](crates/storage/migrations/0001_init.sql) 定义文件、双链、快照等表，并预留会话、批注、提案表。[0002_file_ops_log.sql](crates/storage/migrations/0002_file_ops_log.sql) 定义可恢复操作记录。结构变化新增迁移。Markdown 保持普通文件，文件 ID、索引和历史元数据放在应用私有存储。

## 6. 兼容组件、占位区域与 Harness

- **旧树代码仍编译并有测试。** [FileTree](src/features/tree/FileTree.tsx)、[树 store](src/features/tree/store.ts)、[PreferencePanel](src/features/preference/PreferencePanel.tsx) 和 [层级模板](src/features/preference/templates.ts) 保留早期层级交互。主应用现在挂载平铺导航。复用的是 `ActivityRailView` 和旧树模块中的宽度约定，旧 `ActivityRail` 的 store 接线仍服务 `FileTree`。找当前界面以 `App` 的挂载关系为准。
- **旧 IPC 仍注册。** `tree_*`、`hierarchy_*`、`file_create_manuscript` 在注册表内。层级算法和数据格式兼容仍值得维护。当前的独立新建和浏览走 `file_create_draft`、`file_list_folders`。[注册表](src-tauri/src/lib.rs#L201) · [旧树命令](src-tauri/src/commands/tree.rs) · [层级存储](crates/storage/src/tree.rs)
- **快照已用于保存和保护流程。** 当前注册表没有独立的快照浏览命令，主界面也没有历史浏览页。数据库预留表、类型、依赖声明和旧计划都要通过命令注册及组件挂载确认实际接入程度。
- **Harness。** [助手右侧栏](src/features/agent/agent-sidebar.tsx) 从当前区域的历史列表进入对话，显示实时回复、工具状态、diff 对比与停止中止按钮。会话的列出、创建、读取和更新命令接收 `area`。[会话存储](crates/storage/src/agent/conversations.rs) 使用现有 `conversations.mode` 按区域区分记录，原有 `harness` 会话归 After。模型、推理强度和服务商绑定保存在 [0003 迁移](crates/storage/migrations/0003_harness_session_settings.sql) 添加的设置列。[工具循环](src/features/agent/harness.ts) 接入 [工具注册表](src/features/agent/tools/registry.ts) 与 [输出截断器](src/features/agent/tools/truncate.ts)，提供 10 项 P0 工具、20 步循环上限与 `AbortSignal` 中止。默认严格模式逐条询问，自动模式由[独立模型请求](src/features/agent/review.ts)逐项核对目标与安全性，未通过时交给用户单次决定，完全模式免审批。改稿（`propose_edit`/`propose_patch`）均核对基准哈希、生成 unified diff 并创建快照。
- **对话输入。** [模型与推理强度](src/features/agent/composer-options.tsx) 在新对话中按服务商分组，已有会话只列出绑定服务商的模型。[权限选择器](src/features/agent/permission-select.tsx) 的选择仅对本轮有效。自动审批遇到请求失败或无效响应也交给用户，允许一次后继续逐项审批。
- **正文助手文件与命令行工具。** [文件工具](crates/storage/src/agent.rs) 与 [全文检索](crates/storage/src/agent/search.rs) 可列出目录元数据（`agent_list_directory`）、检索受管文稿（`agent_search_text`）、按行分页读取最大 2 MiB 的 Markdown（`agent_read_file`），编辑器通过 [editor store](src/features/editor/store.ts) 提供当前选区上下文（`get_editor_context`）。变更限制在正文区（或大纲已有文稿的编辑），`agent_propose_change` 支持 `create`、`edit`、`patch` 与 `trash`，`agent_apply_change` 核对作品会话、区域和批准方式后原子落盘并保留快照。[命令行引擎](crates/storage/src/agent/shell.rs) 按 `Git Bash > PowerShell 7 > PowerShell 5` 优先级探测并经 Job Object 受控执行，配合 `agent_cancel_command` 支持即时取消。[Harness 命令](src-tauri/src/commands/agent.rs) · [快照与应用](crates/snapshot/src/agent_edit.rs)
- **设定引用。** `agent_read_file` 读取正文或大纲时，从 frontmatter 的 `pov`、`characters`、`places` 双链生成 `entry_refs`，每条包含原字段、目标和候选路径。索引仅搜索设定区。短名有歧义时，人物和视角优先匹配「人物」目录，地点优先匹配「地点」目录。助手可再调用 `read_file` 读取唯一候选，剩余歧义交由用户确认。[提取字段](crates/core/src/entry.rs) · [解析入口](crates/storage/src/agent.rs)
- **模型配置。** [设置界面](src/features/settings/model-settings.tsx) 通过 `agent_get_settings` 读取配置列表，通过 `agent_save_settings` 按服务商 ID 保存配置。`agent_save_key` 将页面临时录入的密钥写入 Windows 凭据管理器。`agent_discover_models` 使用该服务商的 `/models`，`agent_test_connection` 发出独立测试请求，`agent_complete` 通过 IPC 通道交付 Chat Completions 文本增量。[Harness 命令](src-tauri/src/commands/agent.rs) · [模型代理](crates/llm-proxy/src/lib.rs)
- **工作面板基础。** [WorkspacePanel](src/features/workspace/WorkspacePanel.tsx) 有独立组件测试，现行 Forge 和 Preference 由 [App](src/app/App.tsx) 渲染占位面板。[面板切换保护](src/features/workspace/panel-switch.ts) 供旧文件树的 store 使用，现行工作区走 `FolderNavigation` 和 `useWorkspaceFolder`。

## 7. 按任务找入口

| 要改的行为 | 先读 | 再检查 |
|---|---|---|
| 活动栏图标、区域与侧栏 | [FolderNavigation](src/features/workspace/FolderNavigation.tsx)、[ActivityRail](src/features/tree/ActivityRail.tsx) | [App](src/app/App.tsx)、[区域切换](src/features/workspace/useWorkspaceFolder.ts)、[主题](src/ui/theme.css) |
| 欢迎页、导入或最近作品 | [Welcome](src/features/welcome/Welcome.tsx) | [work 命令](src-tauri/src/commands/work.rs)、[作品接入](crates/storage/src/work_access.rs)、[最近作品](crates/storage/src/recent.rs) |
| Before 分类、设定卡、资料档案袋 | [工作区导航](src/features/workspace/FolderNavigation.tsx)、[卡片](src/features/workspace/entry-library.tsx)、[档案袋](src/features/workspace/material-library.tsx) | [浮窗](src/features/workspace/entry-dialog.tsx)、[设定存储](crates/storage/src/work_folders.rs)、[工作区测试](src/app/App.test.tsx) |
| 配色、启动恢复与保存失败 | [设置页](src/features/settings/settings-dialog.tsx)、[主题状态](src/features/settings/store.ts) | [设置命令](src-tauri/src/commands/system.rs)、[本机存储](crates/storage/src/recent.rs)、[界面回归](src/app/App.test.tsx) |
| 助手读取范围、设定引用及确认 | [工具循环](src/features/agent/harness.ts)、[Agent 命令](src-tauri/src/commands/agent.rs) | [存储工具](crates/storage/src/agent.rs)、[工具测试](src/features/agent/harness.test.ts) |
| 新建独立文稿、展示旧稿 | [App](src/app/App.tsx)、[目录浏览](src/features/workspace/FolderNavigation.tsx) | [work_folders.rs](crates/storage/src/work_folders.rs)、[新旧作品测试](crates/storage/tests/flat_work_folders.rs) |
| 编辑／源码、IME、查找、排版 | [EditorPane](src/features/editor/EditorPane.tsx)、[编辑状态](src/features/editor/store.ts) | [富文本](src/features/editor/EditEditor.tsx)、[源码](src/features/editor/SourceEditor.tsx)、[往返测试](src/features/editor/roundtrip.test.ts) |
| 保存不成功、乱码、外部修改 | [编辑状态](src/features/editor/store.ts)、[file 命令](src-tauri/src/commands/file.rs) | [file_io.rs](crates/storage/src/file_io.rs)、[encoding.rs](crates/storage/src/encoding.rs)、[watcher.rs](crates/storage/src/watcher.rs) |
| 路径越界、文件命名、原子替换 | [path.rs](crates/core/src/path.rs)、[naming.rs](crates/core/src/naming.rs) | [work_fs.rs](crates/storage/src/work_fs.rs)、[atomic.rs](crates/storage/src/atomic.rs) |
| 双链、改名、旧层级迁移 | [index.rs](crates/storage/src/index.rs)、[fs_ops.rs](crates/storage/src/fs_ops.rs) | [双链测试](crates/storage/tests/t2_5_links.rs)、[层级测试](crates/storage/tests/t2_4_hierarchy.rs)、[恢复测试](crates/storage/tests/t2_1a_recovery.rs) |
| IPC 类型、错误、权限 | [命令注册](src-tauri/src/lib.rs#L201)、[client.ts](src/ipc/client.ts) | [error.rs](src-tauri/src/error.rs)、[能力配置](src-tauri/capabilities/main.json)、[客户端测试](src/ipc/client.test.ts) |

## 8. 运行、测试与核对

### 常用命令

环境是 Windows x64、WebView2 Runtime、MSVC Build Tools 和 Rust stable。Node 最低 22，本地版本见 [.nvmrc](.nvmrc)，项目使用 pnpm 9.15.9。脚本的实际定义见 [package.json](package.json) 和 [Vite 配置](vite.config.ts)。

```powershell
pnpm install --frozen-lockfile
pnpm dev
```

`pnpm dev` 启动 Tauri 和 Vite，Vite 开发端口固定为 1420。只看渲染时可以单开 Vite，打开作品、保存、原生对话框和窗口等端到端行为需要 Tauri 或显式注入 mock。`pnpm build:web` 构建前端资源，`pnpm build` 构建桌面包。[Tauri 配置](src-tauri/tauri.conf.json)

```powershell
pnpm lint
pnpm typecheck
pnpm test
cargo fmt --all --check
cargo clippy --workspace --all-targets -- -D warnings
cargo test --workspace
```

IPC 或依赖方向变更时，再核对下面两项。`pnpm bindings` 会重新生成绑定，检查差异并确认每一处变更对应预期签名。

```powershell
pnpm bindings
git diff -- src/ipc/bindings.ts
./scripts/check-layering.ps1
```

[Windows CI](.github/workflows/ci.yml) 会执行前后端检查、核对绑定是否陈旧并运行分层校验。`v*` 标签触发 NSIS 打包。[Git hooks](lefthook.yml) 按改动范围检查 lint、类型、Rust 格式，以及推送前的前端测试。

### 选择有代表性的测试

- [App.test.tsx](src/app/App.test.tsx) 从打开作品走真实 React 挂载，mock IPC 和监听。覆盖活动栏、平铺旧稿、独立新建、立即切区时的写入、失败和 IME、外部事件和收起导航栏。加区域或改工作区行为时优先读这里。
- [Welcome.test.tsx](src/features/welcome/Welcome.test.tsx) 覆盖欢迎页流程。[Editor.test.tsx](src/features/editor/Editor.test.tsx) 覆盖编辑器和 store。[frontmatter.test.ts](src/features/editor/frontmatter.test.ts)、[roundtrip.test.ts](src/features/editor/roundtrip.test.ts)、[outline.test.ts](src/features/outline/outline.test.ts) 保护文档往返。
- [FileTree.test.tsx](src/features/tree/FileTree.test.tsx) 与 [PreferencePanel.test.tsx](src/features/preference/PreferencePanel.test.tsx) 各自挂载旧组件，测试通过代表这些组件的行为仍在。
- [flat_work_folders.rs](crates/storage/tests/flat_work_folders.rs) 覆盖空白作品、并发创建、导入旧路径。[读写测试](crates/storage/tests/t3_1_file_io.rs) 验证 BOM、CRLF、字节保真、旧哈希和编码转换。[监听和冲突](crates/storage/tests/t3_5_watcher_conflict.rs) 覆盖自身写入过滤和三种冲突策略。[扫描测试](crates/storage/tests/t2_1_scan.rs) 验证索引重建和文件识别。[恢复测试](crates/storage/tests/t2_1a_recovery.rs) 覆盖被中断的文件操作。
- [fixtures/README.md](fixtures/README.md) 解释示例作品及基准。需要写入的用例应复制到临时目录。若断言依赖固定旧路径，先查夹具和工作树差异，分清夹具改动、运行环境与功能回归。

可以先跑窄测试验证定位，再按项目要求跑完整检查。遇到资源或并发 worker 问题时可串行运行前端用例。

```powershell
pnpm exec vitest run src/app/App.test.tsx --pool=threads --maxWorkers=1 --no-file-parallelism
cargo test -p zembla-storage --test flat_work_folders
```

## 9. 交接时需要记住的约定

- 用户稿件优先。跨文件、跨区域、退出作品和关窗都要检查编辑器缓冲、IME、保存结果及保存期间的新输入。涉及外部改名时核对活动路径、内容状态和目录归属。
- 前端经现有 IPC 客户端进入 Rust，文件系统操作沿 `WorkPath`、`WorkRoot` 和原子写入链。目录归属查清单映射，兼容存量正文的字节、路径和双链。
- 用户文件删除走系统回收站。手动操作需用户确认，助手回收遵从本轮权限。Agent 变更既有正文或大纲时须先校验基准哈希并创建写前快照。密钥和书稿正文遵守本地项目规则的存储及日志边界。
- 界面文案走 [zh-CN.ts](src/i18n/zh-CN.ts)，同一区域同时检查活动栏、导航栏和文档栏。工作区局部需求沿用 [主题](src/ui/theme.css) 和现有组件样式。
- `docs/` 与根目录的 [AGENTS.md](AGENTS.md) 默认由 [gitignore](.gitignore) 忽略，已跟踪的历史文件除外。新检出可能缺少本地规格。以当前代码确认已接入行为，以本地规则和规格确认业务约束。将本指南作为阅读索引，常量、接口和测试断言仍回到对应源码核对。
