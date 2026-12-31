/**
 * R3 圆角可移动浮窗卡片外壳重组 + Harness 美化验收测试：
 * 1. FloatingCard 支持 pointer 拖拽（GPU translate3d）、边界钳制与双击复位；
 * 2. 顶栏书名弹层打开「本书分工」浮窗卡且绝不切换 Editor 作品；
 * 3. Agent 左侧「等我处理」实时聚合待审批/待对账/候选/未决问题，点击跳回原话题；
 * 4. Editor 选区/文件引用直接进共享对话，不强弹协作选人弹窗；
 * 5. 双卡 Conversation 渲染 .wb-chat-card + .wb-composer、持久化待对账条与一键磁盘对账、换任提示条。
 */

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type * as client from "../../ipc/client";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const mocks = vi.hoisted(() => ({
  recentWorks: vi.fn(),
  listWorkFolders: vi.fn(),
  openFile: vi.fn(),
  getTheme: vi.fn(),
  appGetVersion: vi.fn(),
  appCheckUpdate: vi.fn(),
  getAgentPermissions: vi.fn(),
  getGlobalAgentNames: vi.fn(),
  getWorkAgentNames: vi.fn(),
  getAgentSettings: vi.fn(),
  agentReadFile: vi.fn(),
  harnessStudioOverview: vi.fn(),
  harnessWorkOverview: vi.fn(),
  harnessGetPreferences: vi.fn(),
  harnessListForgeItems: vi.fn(),
  harnessForgeReverseLookup: vi.fn(),
  harnessUpdateChangeSet: vi.fn(),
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
  open: vi.fn().mockResolvedValue(null),
}));

vi.mock("../../ipc/client", async (importOriginal) => {
  const actual = await importOriginal<typeof client>();
  return {
    ...actual,
    recentWorks: mocks.recentWorks,
    listWorkFolders: mocks.listWorkFolders,
    listLooseTexts: () => Promise.resolve([]),
    openFile: mocks.openFile,
    getTheme: mocks.getTheme,
    appGetVersion: mocks.appGetVersion,
    appCheckUpdate: mocks.appCheckUpdate,
    getAgentPermissions: mocks.getAgentPermissions,
    getGlobalAgentNames: mocks.getGlobalAgentNames,
    getWorkAgentNames: mocks.getWorkAgentNames,
    getAgentSettings: mocks.getAgentSettings,
    agentReadFile: mocks.agentReadFile,
    agentListSessions: () => Promise.resolve([]),
    agentLoadPapyrus: () => Promise.resolve([]),
    agentListAnnotations: () => Promise.resolve([]),
    saveDeskThread: () => Promise.resolve(),
    deskThreads: () => Promise.resolve([]),
    skillTreeGet: () => Promise.resolve({ guides_dir: "指南", root: null }),
    workPosition: () => Promise.resolve(null),
    harnessStudioOverview: mocks.harnessStudioOverview,
    harnessWorkOverview: mocks.harnessWorkOverview,
    harnessGetPreferences: mocks.harnessGetPreferences,
    harnessListForgeItems: mocks.harnessListForgeItems,
    harnessForgeReverseLookup: mocks.harnessForgeReverseLookup,
    harnessUpdateChangeSet: mocks.harnessUpdateChangeSet,
  };
});

import { App } from "../../app/App";
import { zhCN } from "../../i18n/zh-CN";
import { useEditorStore } from "../editor/store";
import { FloatingCard } from "./FloatingCard";
import { HarnessComposer } from "./HarnessComposer";
import { inferModelVendor, type Option } from "./model-options";
import { EDITOR_RAIL_SURFACE, EditorRightSidebar } from "../workspace/EditorRightSidebar";
import { SettingsDialog } from "../settings/settings-dialog";
import { openSettingsDialogEvent } from "../settings/settings-controls";
import { directRequest } from "./desk-actions";
import { useDesk } from "./desk-run";
import { assistantPickerEvent, useInteractionStore } from "./interaction-state";
import { useHarnessStore } from "./store";

const bookA = {
  id: "wrk_r3_a",
  title: "雾港",
  path: "D:/Works/雾港",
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
  useEditorStore.getState().clearEditor();
  useDesk.setState({ drafts: {}, tickets: {}, current: {}, composer: {} });
  useInteractionStore.setState({
    mode: "editor",
    editorFocus: null,
    agentFocus: { workId: null, participantIds: [] },
    activeRequest: null,
    overlay: "none",
    pickerContext: null,
  });
  useHarnessStore.setState({
    studio: null,
    workOverviews: {},
    forgeItemsByWork: {},
    studioPrefs: {},
    bookPrefsByWork: {},
    agentTargetWork: null,
    agentTargetPinned: false,
    agentStageView: "chat",
    lastAssembly: null,
    loading: false,
    prefsSaving: false,
    error: "",
  });

  mocks.recentWorks.mockResolvedValue([bookA]);
  mocks.listWorkFolders.mockResolvedValue([
    { id: "manuscript", directory: "正文", directories: [], files: ["正文/14-还书.md"] },
  ]);
  mocks.openFile.mockResolvedValue({
    file_id: "f14",
    path: "正文/14-还书.md",
    content: "# 第十四章 还书\n",
    base_hash: "hash14",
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
  mocks.getAgentSettings.mockResolvedValue([]);
  mocks.agentReadFile.mockResolvedValue({
    text: "新正文内容",
    hash: "hash_after",
    read_only: false,
    entry_refs: [],
    total_lines: 1,
    start_line: 1,
    end_line: 1,
    truncated: false,
  });
  mocks.harnessStudioOverview.mockResolvedValue({
    studio_id: "stu_r3",
    studio_name: "微火编辑室",
    default_assistant_id: "ast_lin",
    assistants: [
      {
        id: "ast_lin",
        display_name: "林夕",
        persona_doc_path: "assistants/ast_lin/PERSONA.md",
        personal_persona: "克制精准",
        personal_instructions: "先给原句出处",
        status: "active",
      },
    ],
    works: [{ work_id: bookA.id, title: bookA.title, path: bookA.path, pinned: false }],
    skills: [],
    memories: [],
  });
  mocks.harnessWorkOverview.mockResolvedValue({
    work_id: bookA.id,
    roles: [
      {
        id: "wrl_chief",
        parent_work_role_id: null,
        name: "主编",
        kind: "editor_in_chief",
        responsibilities: "全卷统筹",
        custom_prompt: "",
        deliverable_spec: "验收清单",
        status: "active",
      },
    ],
    assignments: [
      {
        id: "asg_active",
        work_role_id: "wrl_chief",
        assistant_id: "ast_lin",
        slot_key: "main",
        display_alias: "阿栀",
        status: "active",
      },
    ],
    runs: [
      {
        id: "run_oq",
        work_id: bookA.id,
        goal_text: "梳理借书卡去向",
        status: "waiting",
        checkpoint_seq: 1,
        steps: [],
        open_questions: [
          {
            id: "oq_1",
            run_id: "run_oq",
            topic_key: "card",
            prompt: "掌柜是否真的收了卡？",
            options: ["收了", "没收"],
            recommended_option: "收了",
            status: "open",
            answer_text: null,
          },
        ],
        updated_at: "2026-12-29",
      },
    ],
    skill_bindings: [],
    memories: [],
    forge_plugins: [],
    forge_record_count: 0,
    forge_event_count: 0,
  });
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
  mocks.harnessForgeReverseLookup.mockResolvedValue([]);
  mocks.harnessUpdateChangeSet.mockResolvedValue(undefined);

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

describe("R3 圆角可移动浮窗卡与外壳重组", () => {
  it("FloatingCard 支持指针拖拽（translate3d）及双击标题栏复位", async () => {
    const onClose = vi.fn();
    act(() => {
      root.render(
        <FloatingCard title="测试浮窗" testId="drag-test" onClose={onClose} resettable>
          <div>内容</div>
        </FloatingCard>,
      );
    });
    await flush();

    const card = container.querySelector<HTMLDivElement>('[data-testid="drag-test"]')!;
    const head = card.querySelector<HTMLElement>(".wb-float-head")!;
    expect(card.style.transform).toContain("translate3d(0px, 0px, 0px)");

    // 模拟 rAF 立即执行以验证拖拽更新
    const origRaf = window.requestAnimationFrame.bind(window);
    window.requestAnimationFrame = (cb) => {
      cb(0);
      return 1;
    };
    try {
      act(() => {
        head.dispatchEvent(
          new PointerEvent("pointerdown", { button: 0, pointerId: 1, clientX: 100, clientY: 100, bubbles: true }),
        );
      });
      expect(card.dataset.dragging).toBe("true");
      act(() => {
        head.dispatchEvent(
          new PointerEvent("pointermove", { pointerId: 1, clientX: 160, clientY: 140, bubbles: true }),
        );
        head.dispatchEvent(
          new PointerEvent("pointerup", { pointerId: 1, clientX: 160, clientY: 140, bubbles: true }),
        );
      });
      expect(card.dataset.dragging).toBe("false");
      expect(card.style.transform).toContain("translate3d(");

      act(() => {
        head.dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
      });
      expect(card.style.transform).toContain("translate3d(0px, 0px, 0px)");
    } finally {
      window.requestAnimationFrame = origRaf;
    }
  });

  it("顶栏书名弹层打开本书分工浮窗不切稿纸；选区引用直达共享对话且不弹强制选人表", async () => {
    act(() => {
      root.render(<App initialWork={bookA} />);
    });
    await flush();

    // 点击书名胶囊打开弹层 -> 点击「本书分工」
    const pathBtn = container.querySelector<HTMLButtonElement>(".tb-path")!;
    act(() => pathBtn.click());
    await flush();
    expect(container.querySelector("[data-book-menu-popover]")).not.toBeNull();

    const staffingBtn = Array.from(
      container.querySelectorAll<HTMLButtonElement>("[data-book-menu-popover] button"),
    ).find((b) => b.textContent?.includes(zhCN.harness.r3.openStaffing))!;
    act(() => staffingBtn.click());
    await flush();

    expect(container.querySelector('[data-testid="staffing-float-card"]')).not.toBeNull();
    expect(useInteractionStore.getState().mode).toBe("editor");

    // 关闭浮窗后触发 Editor 选区引用事件：直接展开右栏助手并挂引用，不打开协作弹窗
    const closeFloat = container.querySelector<HTMLButtonElement>(
      `[data-testid="staffing-float-card"] button[aria-label="${zhCN.settings.close}"]`,
    )!;
    act(() => closeFloat.click());
    await flush();

    act(() => {
      window.dispatchEvent(
        new CustomEvent(assistantPickerEvent, {
          detail: {
            area: "manuscript",
            path: "正文/14-还书.md",
          },
        }),
      );
    });
    await flush();

    expect(container.querySelector('[data-testid="collaboration-float-card"]')).toBeNull();
    expect(container.querySelector(".wb-chat-card")).not.toBeNull();
    expect(container.querySelector(".wb-composer")).not.toBeNull();
    expect(useDesk.getState().composer[bookA.id]?.attachments?.[0]?.path).toBe("正文/14-还书.md");
  });

  it("等我处理聚合待审批/待对账/未决问题，并支持双卡内一键磁盘对账与换任提示", async () => {
    const req = directRequest(
      bookA.id,
      {
        id: "assignment:asg_old",
        kind: "assignment",
        name: "旧任责编",
        subtitle: "责编",
        assistantId: "ast_lin",
        roleId: "wrl_chief",
        assignmentId: "asg_old",
      },
      "检查旧稿",
    );
    useDesk.getState().open(req);
    useDesk.getState().patch(req.id, {
      persistenceState: "reconcile_required",
      persistenceNotice: "写入超时，待核对磁盘",
      unknownWriteChangeIds: ["chg_1"],
      lateReceiptsBlocked: 1,
      pendingChanges: [
        {
          change: {
            id: "chg_1",
            path: "正文/14-还书.md",
            kind: "edit",
            before: "旧正文内容",
            after: "新正文内容",
          },
          area: "manuscript",
          toolCallId: "tc_1",
          toolName: "propose_edit",
          baseHash: "hash_before",
          status: "reconciling",
        },
      ],
    });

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

    // 「等我处理」徽标含 pendingChange(1) + open_question(1) = 2
    const badge = container.querySelector("[data-inbox-count]");
    expect(badge?.getAttribute("data-inbox-count")).toBe("2");

    // 打开「等我处理」聚合页
    const inboxBtn = container.querySelector<HTMLButtonElement>("[data-nav-inbox]")!;
    act(() => inboxBtn.click());
    await flush();
    expect(container.querySelector("[data-inbox-page]")).not.toBeNull();
    expect(container.textContent).toContain("掌柜是否真的收了卡？");
    expect(container.textContent).toContain("正文/14-还书.md");

    // 点击待对账条跳回原话题，核对对账条与换任提示条，并执行一键对账
    const jumpBtn = Array.from(
      container.querySelectorAll<HTMLButtonElement>("[data-inbox-page] .wb-list button"),
    ).find((b) => b.textContent?.includes("正文/14-还书.md"))!;
    act(() => jumpBtn.click());
    await flush();

    expect(container.querySelector('[data-persistence-banner="reconcile_required"]')).not.toBeNull();
    expect(container.querySelector("[data-seat-ended-banner]")).not.toBeNull();

    const reconcileBtn = Array.from(
      container.querySelectorAll<HTMLButtonElement>("[data-persistence-banner] button"),
    ).find((b) => b.textContent?.includes(zhCN.harness.r3.reconcileNowBtn))!;
    act(() => reconcileBtn.click());
    await flush();

    expect(useDesk.getState().tickets[req.id]!.persistenceState).toBe("durable");
    expect(useDesk.getState().tickets[req.id]!.pendingChanges[0]?.status).toBe("applied");
  });

  it("右侧胶囊栏支持左右收起展开，✦ 按钮默认弹出对话卡，点击「找助手」打开单栏选人卡", async () => {
    act(() => {
      root.render(<App initialWork={bookA} />);
    });
    await flush();

    // 左右收起 / 展开检查
    const rail = container.querySelector<HTMLElement>("[data-workbench-rail]")!;
    const railBody = container.querySelector<HTMLElement>(".wb-pill-dock-body")!;
    const toggle = container.querySelector<HTMLButtonElement>("[data-rail-toggle]")!;
    expect(rail.dataset.collapsed).toBe("false");
    expect(railBody.getAttribute("aria-hidden")).toBe("false");
    expect(toggle.getAttribute("aria-expanded")).toBe("true");

    act(() => toggle.click());
    expect(rail.dataset.collapsed).toBe("true");
    expect(railBody.getAttribute("aria-hidden")).toBe("true");
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    act(() => toggle.click());
    expect(rail.dataset.collapsed).toBe("false");
    expect(railBody.getAttribute("aria-hidden")).toBe("false");

    // 点击底部独立 ✦ 按钮 -> 默认弹出可拖拽双卡
    const fab = container.querySelector<HTMLButtonElement>(".wb-pill-fab")!;
    act(() => fab.click());
    await flush();
    expect(container.querySelector(".wb-assistant-popup")).not.toBeNull();
    expect(container.querySelector(".wb-chat-card")).not.toBeNull();
    expect(container.querySelector(".wb-composer")).not.toBeNull();

    const popup = container.querySelector<HTMLElement>(".wb-assistant-popup")!;
    expect(popup.querySelector(".wb-assistant-popup-head")).toBeNull();
    const recipient = popup.querySelector<HTMLButtonElement>(".wb-recipients")!;
    act(() => recipient.click());
    expect(popup.querySelector(".wb-person-row")).not.toBeNull();
    act(() => recipient.click());
    const plus = popup.querySelector<HTMLButtonElement>(".hc-plus")!;
    act(() => {
      plus.dispatchEvent(new PointerEvent("pointerdown", { button: 0, pointerId: 2, bubbles: true }));
      plus.dispatchEvent(new PointerEvent("pointermove", { clientX: 28, pointerId: 2, bubbles: true }));
    });
    expect(popup.dataset.dragging).toBe("true");
    act(() => {
      plus.dispatchEvent(new PointerEvent("pointerup", { pointerId: 2, bubbles: true }));
      plus.dispatchEvent(new MouseEvent("click", { detail: 1, bubbles: true }));
    });
    expect(popup.querySelector(".hc-menu-plus")).toBeNull();
    expect(popup.dataset.dragging).toBe("false");

    // 点击「找助手」-> 仅渲染精简单栏选人卡（无右侧表单栏）
    const findBtn = Array.from(container.querySelectorAll<HTMLButtonElement>("button")).find(
      (b) => b.textContent?.includes(zhCN.desk.find),
    )!;
    act(() => findBtn.click());
    await flush();

    const collabCard = container.querySelector<HTMLElement>(
      '[data-testid="collaboration-float-card"]',
    );
    expect(collabCard).not.toBeNull();
    expect(collabCard?.tagName).toBe("DIV");
    expect(collabCard?.hidden).toBe(false);
    expect(collabCard?.querySelector(".interaction-picker-options")).toBeNull();
  });

  it("HarnessComposer 提供按供应商折叠展开的模型选择器、能量条思考强度与盾牌权限菜单", async () => {
    const mkOption = (
      providerId: string,
      provider: string,
      endpoint: string,
      model: string,
      vision: boolean,
    ): Option => ({
      key: JSON.stringify([providerId, model, endpoint]),
      label: `${provider} · ${model}`,
      provider,
      preferred: false,
      ready: true,
      levels: ["default", "low", "medium", "high"],
      advanced: {
        temperature: null,
        max_output_tokens: 8192,
        timeout_seconds: 120,
        supports_vision: vision,
        context_window_tokens: 128000,
        auto_compact_threshold: null,
      },
      route: {
        provider_id: providerId,
        model,
        endpoint,
        effort: "default",
        native_effort: true,
      },
    });
    const options: Option[] = [
      mkOption("p1", "中转站", "https://a.example.com/v1", "gpt-5", true),
      mkOption("p1", "中转站", "https://a.example.com/v1", "gpt-5-mini", false),
      mkOption("p2", "中转站", "https://b.example.com/v1", "claude-sonnet", true),
    ];
    const choose = vi.fn();
    const permit = vi.fn();
    const settings = vi.fn();

    act(() => {
      root.render(
        <HarnessComposer
          item={undefined}
          workId={bookA.id}
          files={[]}
          area={() => "manuscript"}
          readOnly={false}
          text=""
          write={vi.fn()}
          send={vi.fn()}
          resumeQueue={vi.fn()}
          attachments={[]}
          attach={vi.fn()}
          model={options[0]}
          options={options}
          choose={choose}
          settings={settings}
          permission="strict"
          permit={permit}
          context={<div />}
          skill=""
          skills={[]}
          pickSkill={vi.fn()}
        />,
      );
    });
    await flush();

    // 1. 按供应商折叠模型选择器（同名供应商显示主机名区分）
    const modelBtn = container.querySelector<HTMLButtonElement>(".hc-model")!;
    act(() => modelBtn.click());
    await flush();

    expect(modelBtn.getAttribute("aria-expanded")).toBe("true");
    act(() => modelBtn.click());
    expect(container.querySelector(".hc-menu-model")).toBeNull();
    act(() => modelBtn.click());
    const heads = container.querySelectorAll<HTMLButtonElement>(".hc-provider-head");
    expect(heads).toHaveLength(2);
    expect(container.textContent).toContain("a.example.com");
    expect(container.textContent).toContain("b.example.com");
    // 默认只展开当前选中模型所在分组
    expect(heads[0]?.getAttribute("aria-expanded")).toBe("true");
    expect(heads[1]?.getAttribute("aria-expanded")).toBe("false");
    expect(container.querySelector(".hc-model-badge")).not.toBeNull();

    // 点击折叠/展开第二组
    act(() => heads[1]?.click());
    expect(heads[1]?.getAttribute("aria-expanded")).toBe("true");
    expect(container.textContent).toContain("claude-sonnet");
    act(() => heads[1]?.click());
    expect(heads[1]?.getAttribute("aria-expanded")).toBe("false");

    // 搜索自动展开匹配分组
    const searchInput = container.querySelector<HTMLInputElement>(".hc-model-search input")!;
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(
        searchInput,
        "claude",
      );
      searchInput.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await flush();
    expect(container.querySelectorAll(".hc-provider-head")).toHaveLength(1);
    expect(container.querySelector(".hc-provider-head")?.getAttribute("aria-expanded")).toBe(
      "true",
    );

    // 底部「管理模型」按钮
    const manageBtn = container.querySelector<HTMLButtonElement>(".hc-model-manage")!;
    act(() => manageBtn.click());
    expect(settings).toHaveBeenCalledOnce();

    // 2. 美化思考强度弹层（四格能量条）
    const effortBtn = container.querySelector<HTMLButtonElement>(".hc-effort")!;
    act(() => effortBtn.click());
    await flush();
    const effortCards = container.querySelectorAll<HTMLButtonElement>(".hc-effort-card");
    expect(effortCards).toHaveLength(4);
    expect(effortCards[3]?.textContent).toContain(zhCN.harness.r3.effortHints.high);
    expect(effortCards[3]?.querySelectorAll(".hc-effort-bars i.is-on")).toHaveLength(3);
    act(() => effortCards[3]?.click());
    expect(choose).toHaveBeenCalledWith(options[0]!.key, "high");

    // 3. 美化权限模式弹层（三张语义色盾牌卡）
    const permBtn = container.querySelector<HTMLButtonElement>(".hc-perm")!;
    act(() => permBtn.click());
    await flush();
    const permCards = container.querySelectorAll<HTMLButtonElement>(".hc-perm-card");
    expect(permCards).toHaveLength(3);
    expect(permCards[1]?.classList.contains("is-auto")).toBe(true);
    act(() => permCards[1]?.click());
    expect(permit).toHaveBeenCalledWith("auto");

    const plus = container.querySelector<HTMLButtonElement>(".hc-plus")!;
    act(() => plus.click());
    const rows = container.querySelectorAll<HTMLButtonElement>(".hc-menu-plus button");
    expect(rows).toHaveLength(4);
    act(() => rows[2]?.click());
    expect(container.textContent).toContain(zhCN.desk.noReferenceFiles);
    act(() => plus.click());
    expect(container.querySelector(".hc-menu")).toBeNull();
  });

  it("聚合渠道模型选择器按厂商自动二级折叠，且液态玻璃侧栏带可切换标识", async () => {
    expect(inferModelVendor("gemini-web/gemini-4-hydrogen")).toBe("Google");
    expect(inferModelVendor("goodapi/grok-4.7")).toBe("xAI");
    expect(inferModelVendor("workbuddy/minimax-m4")).toBe("MiniMax");
    expect(inferModelVendor("codex/gpt-6.3-astra")).toBe("OpenAI");
    expect(inferModelVendor("goodapi/gpt-6.3-astra")).toBe("OpenAI");
    expect(EDITOR_RAIL_SURFACE).toBe("liquid-glass");

    const mkOpt = (model: string): Option => ({
      key: JSON.stringify(["magpie", model, "https://magpie.example.com/v1"]),
      label: `magpie · ${model}`,
      provider: "magpie",
      preferred: false,
      ready: true,
      levels: ["default", "high"],
      advanced: {
        supports_vision: false,
        temperature: null,
        max_output_tokens: null,
        timeout_seconds: 60,
        context_window_tokens: null,
        auto_compact_threshold: null,
      },
      route: {
        provider_id: "magpie",
        model,
        endpoint: "https://magpie.example.com/v1",
        effort: "default",
        native_effort: true,
      },
    });
    const opts = [
      mkOpt("gemini-web/gemini-4-hydrogen"),
      mkOpt("goodapi/grok-4.7"),
      mkOpt("workbuddy/minimax-m4"),
      mkOpt("codex/gpt-6.3-astra"),
      mkOpt("goodapi/gpt-6.3-astra"),
    ];

    act(() => {
      root.render(
        <HarnessComposer
          item={undefined}
          workId={bookA.id}
          files={[]}
          area={() => "manuscript"}
          readOnly={false}
          text=""
          write={vi.fn()}
          send={vi.fn()}
          resumeQueue={vi.fn()}
          attachments={[]}
          attach={vi.fn()}
          model={opts[3]}
          options={opts}
          choose={vi.fn()}
          settings={vi.fn()}
          permission="strict"
          permit={vi.fn()}
          context={null}
          skill=""
          skills={[]}
          pickSkill={vi.fn()}
        />,
      );
    });
    await flush();

    act(() => {
      container.querySelector<HTMLButtonElement>(".hc-model")?.click();
    });
    await flush();

    const vendorGroups = container.querySelectorAll<HTMLElement>("[data-vendor-group]");
    expect([...vendorGroups].map((el) => el.getAttribute("data-vendor-group"))).toEqual([
      "Google",
      "MiniMax",
      "OpenAI",
      "xAI",
    ]);
    // 含当前选中模型(codex/gpt-6.3-astra)的 OpenAI 分组默认展开，其余默认折叠
    const openaiHead = container.querySelector<HTMLButtonElement>(
      '[data-vendor-group="OpenAI"] .hc-vendor-head',
    )!;
    const googleHead = container.querySelector<HTMLButtonElement>(
      '[data-vendor-group="Google"] .hc-vendor-head',
    )!;
    expect(openaiHead.getAttribute("aria-expanded")).toBe("true");
    expect(googleHead.getAttribute("aria-expanded")).toBe("false");
    expect(container.querySelectorAll(".hc-model-channel")).toHaveLength(2);

    act(() => googleHead.click());
    await flush();
    expect(googleHead.getAttribute("aria-expanded")).toBe("true");
    expect(container.textContent).toContain("gemini-4-hydrogen");

    // 校验右侧工具栏挂有可切换的 data-rail-surface="liquid-glass"
    act(() => {
      root.render(
        <EditorRightSidebar
          workId={bookA.id}
          hasWork
          files={[]}
          ask={vi.fn()}
          slot="resources"
          open={false}
          select={vi.fn()}
          close={vi.fn()}
          folders={[]}
          openFile={vi.fn()}
          searchOpen={false}
          terminalOpen={false}
          onToggleSearch={vi.fn()}
          onQuickOpen={vi.fn()}
          onOpenStaffing={vi.fn()}
          onOpenCollab={vi.fn()}
          onToggleTerminal={vi.fn()}
        >
          {null}
        </EditorRightSidebar>,
      );
    });
    await flush();
    expect(
      container.querySelector("[data-workbench-rail]")?.getAttribute("data-rail-surface"),
    ).toBe("liquid-glass");
  });

  it("本书偏好采用独立单栏暖色顶栏与水平页签，并支持一键切回全局设置", async () => {
    const dialogRef = { current: null as HTMLDialogElement | null };
    if (!HTMLDialogElement.prototype.showModal) {
      HTMLDialogElement.prototype.showModal = function showModalPolyfill(this: HTMLDialogElement) {
        this.setAttribute("open", "");
      };
    }
    act(() => {
      root.render(
        <SettingsDialog
          id="r3-book-prefs"
          dialogRef={dialogRef}
          initialScope="book"
          initialBookTarget={{ workId: bookA.id, title: bookA.title }}
          initialPage="chief"
        />,
      );
    });
    await flush();
    act(() => {
      window.dispatchEvent(
        new CustomEvent(openSettingsDialogEvent, {
          detail: {
            scope: "book",
            bookTarget: { workId: bookA.id, title: bookA.title },
            section: "chief",
          },
        }),
      );
    });
    await flush();

    const dialog = container.querySelector<HTMLDialogElement>("[data-settings]")!;
    expect(dialog.getAttribute("data-settings-scope")).toBe("book");
    expect(container.querySelector(".book-prefs-titlebar")).not.toBeNull();
    expect(container.querySelector(".book-prefs-toolbar")).not.toBeNull();
    expect(container.querySelector(".preferences-nav")?.hasAttribute("hidden")).toBe(true);
    expect(container.querySelector(".book-prefs-titlebar")?.getAttribute("title")).toBeNull();

    // 一键切回全局设置
    const globalBtn = container.querySelector<HTMLButtonElement>("[data-open-global-settings]")!;
    act(() => globalBtn.click());
    await flush();
    expect(dialog.getAttribute("data-settings-scope")).toBe("studio");
    expect(container.querySelector(".preferences-nav")?.hasAttribute("hidden")).toBe(false);
    expect(container.querySelector(".preferences-book-chrome")?.hasAttribute("hidden")).toBe(true);
  });
});
