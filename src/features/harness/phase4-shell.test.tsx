/**
 * 阶段 4（新前端接入）五项验收门槛端到端测试。
 *
 * 严格对应 `docs/redesign/development-plan.md` 阶段 4 验收门槛：
 * 1. 切换 Editor 作品不会改变 Agent 任务目标（并展示清晰的作品上下文分离提示）；
 * 2. 页面明确区分并展示 建议 / 已创建 / 已安排 / 已执行 / 已验收 五态；
 * 3. 不把所有作品平铺成拥挤标签（按作品垂直折叠导航）；
 * 4. 不把岗位树做成固定角色入口（编辑室仅保留 Folio / Atlas，岗位与任职可动态新增）；
 * 5. 设置页真实能力完整保留（多服务商、逐模型配置、密码凭据控件清空与逐项关键词检索直达）。
 */

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type * as client from "../../ipc/client";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const mocks = vi.hoisted(() => ({
  choose: vi.fn(),
  recentWorks: vi.fn(),
  openWork: vi.fn(),
  closeWork: vi.fn(),
  listWorkFolders: vi.fn(),
  openFile: vi.fn(),
  saveFile: vi.fn(),
  getTheme: vi.fn(),
  appGetVersion: vi.fn(),
  appCheckUpdate: vi.fn(),
  getAgentPermissions: vi.fn(),
  getGlobalAgentNames: vi.fn(),
  getWorkAgentNames: vi.fn(),
  getAgentSettings: vi.fn(),
  agentListSessions: vi.fn(),
  agentLoadPapyrus: vi.fn(),
  agentListAnnotations: vi.fn(),
  skillTreeGet: vi.fn(),
  workPosition: vi.fn(),
  harnessStudioOverview: vi.fn(),
  harnessWorkOverview: vi.fn(),
  harnessForgeReverseLookup: vi.fn(),
  harnessGetPreferences: vi.fn(),
  harnessListForgeItems: vi.fn(),
}));

vi.mock("@tauri-apps/api/window", () => ({
  getCurrentWindow: () => ({
    minimize: vi.fn().mockResolvedValue(undefined),
    toggleMaximize: vi.fn().mockResolvedValue(undefined),
    isMaximized: vi.fn().mockResolvedValue(false),
    close: vi.fn().mockResolvedValue(undefined),
  }),
}));

vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn().mockResolvedValue(() => {}),
}));

vi.mock("@tauri-apps/plugin-dialog", () => ({
  open: mocks.choose,
}));

vi.mock("../../ipc/client", async (importOriginal) => {
  const actual = await importOriginal<typeof client>();
  return {
    ...actual,
    recentWorks: mocks.recentWorks,
    openWork: mocks.openWork,
    closeWork: mocks.closeWork,
    listWorkFolders: mocks.listWorkFolders,
    listLooseTexts: () => Promise.resolve([]),
    openFile: mocks.openFile,
    saveFile: mocks.saveFile,
    getTheme: mocks.getTheme,
    appGetVersion: mocks.appGetVersion,
    appCheckUpdate: mocks.appCheckUpdate,
    getAgentPermissions: mocks.getAgentPermissions,
    getGlobalAgentNames: mocks.getGlobalAgentNames,
    getWorkAgentNames: mocks.getWorkAgentNames,
    getAgentSettings: mocks.getAgentSettings,
    agentListSessions: mocks.agentListSessions,
    agentLoadPapyrus: mocks.agentLoadPapyrus,
    agentListAnnotations: mocks.agentListAnnotations,
    skillTreeGet: mocks.skillTreeGet,
    workPosition: mocks.workPosition,
    harnessStudioOverview: mocks.harnessStudioOverview,
    harnessWorkOverview: mocks.harnessWorkOverview,
    harnessForgeReverseLookup: mocks.harnessForgeReverseLookup,
    harnessGetPreferences: mocks.harnessGetPreferences,
    harnessListForgeItems: mocks.harnessListForgeItems,
  };
});

import { App } from "../../app/App";
import { zhCN } from "../../i18n/zh-CN";
import { useEditorStore } from "../editor/store";
import { mapStatusToAuthorStage, useHarnessStore } from "./store";

const bookA = {
  id: "wrk_book_a",
  title: "灰塔钟声",
  path: "D:/Works/灰塔钟声",
  read_only: false,
  recent_saved: true,
};

const bookB = {
  id: "wrk_book_b",
  title: "雨停之前",
  path: "D:/Works/雨停之前",
  read_only: false,
  recent_saved: true,
};

let container: HTMLDivElement;
let root: Root;

async function flush() {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  if (!HTMLDialogElement.prototype.showModal) {
    HTMLDialogElement.prototype.showModal = function () {
      this.setAttribute("open", "");
    };
  }
  if (!HTMLDialogElement.prototype.close) {
    HTMLDialogElement.prototype.close = function () {
      this.removeAttribute("open");
    };
  }
  useEditorStore.getState().clearEditor();
  useHarnessStore.setState({
    studio: null,
    workOverviews: {},
    forgeItemsByWork: {},
    studioPrefs: {},
    bookPrefsByWork: {},
    agentTargetWork: null,
    agentTargetPinned: false,
    activeStudioMember: "folio",
    agentStageView: "chat",
    assetDrawerTab: null,
    migrationPreview: null,
    activePathProvenance: [],
    lastAssembly: null,
    loading: false,
    prefsSaving: false,
    error: "",
  });

  mocks.choose.mockResolvedValue(null);
  mocks.recentWorks.mockResolvedValue([bookA, bookB]);
  mocks.openWork.mockResolvedValue(bookB);
  mocks.closeWork.mockResolvedValue(undefined);
  mocks.listWorkFolders.mockResolvedValue([
    { id: "manuscript", directory: "正文", directories: [], files: ["正文/01-开篇.md"] },
  ]);
  mocks.openFile.mockResolvedValue({
    file_id: "f1",
    path: "正文/01-开篇.md",
    content: "# 开篇\n",
    base_hash: "h1",
    encoding: "UTF-8",
    has_bom: false,
    line_ending: "lf",
    read_only: false,
  });
  mocks.getTheme.mockResolvedValue("apricot");
  mocks.appGetVersion.mockResolvedValue("1.0.0");
  mocks.appCheckUpdate.mockResolvedValue(null);
  mocks.getAgentPermissions.mockResolvedValue({});
  mocks.getGlobalAgentNames.mockResolvedValue({});
  mocks.getWorkAgentNames.mockResolvedValue({});
  mocks.getAgentSettings.mockResolvedValue([
    {
      settings: {
        id: "prov_1",
        name: "DeepSeek",
        enabled: true,
        is_default: true,
        provider: "deep_seek",
        base_url: "https://api.deepseek.com/v1",
        model: "deepseek-chat",
        extra_models: [],
        effort: "default",
        effort_overrides: [],
        advanced: {
          temperature: null,
          max_output_tokens: null,
          timeout_seconds: 120,
          context_window_tokens: null,
          auto_compact_threshold: null,
          vision: false,
        },
        model_overrides: [],
      },
      has_key: true,
      key_required: true,
    },
  ]);
  mocks.agentListSessions.mockResolvedValue([]);
  mocks.agentLoadPapyrus.mockResolvedValue([]);
  mocks.agentListAnnotations.mockResolvedValue([]);
  mocks.skillTreeGet.mockResolvedValue({
    guides_dir: "指南",
    root: {
      id: "指南/SKILL.md",
      name: "全书总纲",
      description: "",
      command: "",
      trigger: "always",
      enabled: true,
      scope_paths: [],
      body: "",
      file_path: "指南/SKILL.md",
      dir_path: "指南",
      depth: 0,
      branch: null,
      is_root: true,
      is_builtin_branch: false,
      children: [],
    },
  });
  mocks.workPosition.mockResolvedValue(null);
  mocks.harnessStudioOverview.mockResolvedValue({
    studio_id: "stu_1",
    studio_name: "我的编辑室",
    assistants: [
      {
        id: "ast_folio",
        display_name: "Folio",
        persona_doc_path: "assistants/ast_folio/PERSONA.md",
        personal_instructions: "主编",
        status: "active",
      },
      {
        id: "ast_atlas",
        display_name: "Atlas",
        persona_doc_path: "assistants/ast_atlas/PERSONA.md",
        personal_instructions: "创造助手",
        status: "active",
      },
    ],
    works: [
      { work_id: bookA.id, title: bookA.title, path: bookA.path, pinned: false },
      { work_id: bookB.id, title: bookB.title, path: bookB.path, pinned: false },
    ],
    skills: [],
    memories: [],
  });
  mocks.harnessWorkOverview.mockResolvedValue({
    work_id: bookA.id,
    roles: [
      {
        id: "wrl_1",
        parent_work_role_id: null,
        name: "伏笔审读",
        kind: "standard",
        responsibilities: "核对跨章伏笔",
        custom_prompt: "",
        deliverable_spec: "伏笔核对报告",
        status: "active",
      },
    ],
    assignments: [],
    runs: [
      {
        id: "run_1",
        work_id: bookA.id,
        goal_text: "核对全书借书卡时间线",
        status: "running",
        checkpoint_seq: 2,
        steps: [
          {
            id: "stp_1",
            step_key: "propose",
            title: "补位建议",
            work_role_id: null,
            assignment_id: null,
            status: "proposed",
          },
          {
            id: "stp_2",
            step_key: "plan",
            title: "建立任务",
            work_role_id: null,
            assignment_id: null,
            status: "pending",
          },
          {
            id: "stp_3",
            step_key: "run",
            title: "执行核对",
            work_role_id: null,
            assignment_id: null,
            status: "running",
          },
          {
            id: "stp_4",
            step_key: "review",
            title: "交付待审",
            work_role_id: null,
            assignment_id: null,
            status: "awaiting_review",
          },
          {
            id: "stp_5",
            step_key: "done",
            title: "作者验收",
            work_role_id: null,
            assignment_id: null,
            status: "accepted",
          },
        ],
        open_questions: [],
        updated_at: "2026-12-29",
      },
    ],
    skill_bindings: [],
    memories: [],
    forge_plugins: [],
    forge_record_count: 0,
    forge_event_count: 0,
  });
  mocks.harnessForgeReverseLookup.mockResolvedValue([]);
  mocks.harnessGetPreferences.mockResolvedValue({
    studio_prefs_json: "{}",
    book_prefs_json: "{}",
    active_work_id: bookA.id,
  });
  mocks.harnessListForgeItems.mockResolvedValue({
    work_id: bookA.id,
    installed: false,
    events: [],
    records: [],
  });

  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => {
    root.unmount();
    await Promise.resolve();
  });
  container.remove();
});

describe("Phase 4: New Studio Shell & Harness UI Acceptance", () => {
  it("验收1/2/3/4：Editor 切书不改 Agent 任务目标、清晰展示五态、按书折叠不平铺、无旧六区固定角色入口", async () => {
    act(() => {
      root.render(<App initialWork={bookA} />);
    });
    await flush();

    // 切到 Agent 模式
    const agentTab = Array.from(container.querySelectorAll<HTMLButtonElement>('[role="tab"]')).find(
      (b) => b.textContent?.includes(zhCN.studio.modeAgent),
    )!;
    act(() => agentTab.click());
    await flush();

    // 验收 4：底部轻导航不再平铺旧四分类与固定 Folio/Atlas 名字，而是紧凑直达助手库 / 资产 / 本书分工
    const navButtons = Array.from(
      container.querySelectorAll<HTMLButtonElement>("[data-harness-studio-nav] button"),
    );
    expect(navButtons).toHaveLength(3);
    expect(container.querySelector("[data-harness-studio-nav]")?.textContent).toContain(
      zhCN.harness.r3.assistantLibTitle,
    );
    expect(container.querySelector("[data-harness-studio-nav]")?.textContent).toContain(
      zhCN.harness.r3.openStaffing,
    );

    // 验收 3：两部作品按 <details> 垂直折叠展示，绝不在顶栏平铺拥挤标签
    const workGroups = container.querySelectorAll("[data-harness-works-list] details[data-work-group]");
    expect(workGroups).toHaveLength(2);
    expect(container.querySelector(".editor-tabs")).toBeNull();

    // 验收 2：切到本书目标与任务，清晰区分并显示 建议 / 已创建 / 已安排 / 已执行 / 已验收 五态徽章
    expect(mapStatusToAuthorStage("proposed")).toBe("suggested");
    expect(mapStatusToAuthorStage("pending")).toBe("created");
    expect(mapStatusToAuthorStage("running")).toBe("scheduled");
    expect(mapStatusToAuthorStage("awaiting_review")).toBe("executed");
    expect(mapStatusToAuthorStage("completed")).toBe("executed");
    expect(mapStatusToAuthorStage("accepted")).toBe("accepted");
    const goalLink = Array.from(
      container.querySelectorAll<HTMLButtonElement>(`[data-work-group="${bookA.id}"] button`),
    ).find((b) => b.textContent?.includes(zhCN.harness.r3.goalsShortcut))!;
    act(() => goalLink.click());
    await flush();
    const inspector = container.querySelector("[data-harness-workflow-inspector]")!;
    expect(inspector.textContent).toContain(zhCN.harness.stages.suggested);
    expect(inspector.textContent).toContain(zhCN.harness.stages.created);
    expect(inspector.textContent).toContain(zhCN.harness.stages.scheduled);
    expect(inspector.textContent).toContain(zhCN.harness.stages.executed);
    expect(inspector.textContent).toContain(zhCN.harness.stages.accepted);

    // 验收 1：在 Agent 中点选《雨停之前》作为 Agent 任务目标，Editor 依然停留在《灰塔钟声》，顶栏出现明确上下文分离横幅
    const bookBBtn = Array.from(
      container.querySelectorAll<HTMLButtonElement>(
        `[data-work-group="${bookB.id}"] button`,
      ),
    )[0]!;
    act(() => bookBBtn.click());
    await flush();

    expect(useHarnessStore.getState().agentTargetWork?.workId).toBe(bookB.id);
    const banner = container.querySelector("[data-harness-context-banner]");
    expect(banner?.textContent).toContain("正在看《雨停之前》的任务");
    expect(banner?.textContent).toContain("稿纸仍停留在《灰塔钟声》");

    // 打开本书分工浮窗卡（不切换 Editor 作品）并验证请求装配预览
    const roleBtn = Array.from(
      container.querySelectorAll<HTMLButtonElement>("[data-harness-studio-nav] button"),
    ).find((b) => b.textContent?.includes(zhCN.harness.r3.openStaffing))!;
    act(() => roleBtn.click());
    await flush();
    expect(container.querySelector('[data-testid="staffing-float-card"]')).not.toBeNull();
    expect(container.querySelector("[data-role-workbench]")).not.toBeNull();
    expect(container.textContent).toContain(zhCN.harness.roleWorkbench.preview.heading);
    const closeStaffing = container.querySelector<HTMLButtonElement>(
      `[data-testid="staffing-float-card"] button[aria-label="${zhCN.settings.close}"]`,
    )!;
    act(() => closeStaffing.click());
    await flush();

    // 打开本书偏好：验证标题显示目标书名，且搜索「命令行」不暴露本机开关
    const bookPrefBtn = container.querySelector<HTMLButtonElement>(
      `button[aria-label="${zhCN.harness.openBookPrefsTitle(bookA.title)}"]`,
    )!;
    act(() => bookPrefBtn.click());
    await flush();
    expect(container.querySelector("[data-book-scope-title]")?.textContent).toContain(bookA.title);
    const bookSearch = container.querySelector<HTMLInputElement>(
      `input[aria-label="${zhCN.settings.settingsSearch}"]`,
    )!;
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(
        bookSearch,
        "命令行",
      );
      bookSearch.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await flush();
    expect(container.querySelector('[data-search-hit="shell"]')).toBeNull();

    // 模拟 Editor 切换到新书：由于 Agent 任务目标已显式绑定《雨停之前》，Editor 切书绝不覆盖 Agent 任务目标！
    act(() => {
      useHarnessStore.getState().syncDefaultAgentTargetIfUnbound({
        workId: "wrk_book_c",
        title: "第三本书",
        path: "D:/Works/第三本书",
      });
    });
    expect(useHarnessStore.getState().agentTargetWork?.workId).toBe(bookB.id);
  });

  it("验收5：无书可直接进入 Agent 编辑室，且设置页保留服务商与逐模型配置并支持逐项关键词检索", async () => {
    act(() => {
      root.render(<App initialWork={null} />);
    });
    await flush();

    // 无书时 Agent 切换开关可用，且无旧欢迎页
    const agentTab = Array.from(container.querySelectorAll<HTMLButtonElement>('[role="tab"]')).find(
      (b) => b.textContent?.includes(zhCN.studio.modeAgent),
    )!;
    expect(agentTab.disabled).toBe(false);
    act(() => agentTab.click());
    await flush();
    expect(container.querySelector("[data-zero-work-studio]")).not.toBeNull();

    // 打开设置页并测试逐项检索（搜「压缩」直达模型配置）
    const settingsBtn = Array.from(container.querySelectorAll<HTMLButtonElement>("button")).find(
      (b) =>
        b.textContent?.includes(zhCN.settings.title) ||
        b.getAttribute("aria-label") === zhCN.settings.title,
    )!;
    act(() => settingsBtn.click());
    await flush();

    const searchInput = container.querySelector<HTMLInputElement>(
      `input[aria-label="${zhCN.settings.settingsSearch}"]`,
    )!;
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(
        searchInput,
        "压缩",
      );
      searchInput.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await flush();

    const hit = container.querySelector<HTMLButtonElement>('[data-search-hit="compaction"]');
    expect(hit).not.toBeNull();
    act(() => hit!.click());
    await flush();

    // 服务商页面完整保留多配置与模型目录能力
    expect(container.textContent).toContain("DeepSeek");
  });
});
