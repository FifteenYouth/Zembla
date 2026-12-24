import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type * as client from "../ipc/client";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const mocks = vi.hoisted(() => ({
  agentLoadPapyrus: vi.fn(), agentSavePapyrus: vi.fn(),
  openWork: vi.fn(),
  recentWorks: vi.fn(),
  listWorkFolders: vi.fn(),
  listEntryCards: vi.fn(),
  createWorkDraft: vi.fn(),
  createWorkFolder: vi.fn(),
  previewWorkTrash: vi.fn(),
  trashWorkEntry: vi.fn(),
  getTheme: vi.fn(),
  appGetVersion: vi.fn(),
  appCheckUpdate: vi.fn(),
  appDownloadUpdate: vi.fn(),
  appApplyUpdateNow: vi.fn(),
  getAgentPermissions: vi.fn(),
  setAgentPermission: vi.fn(),
  saveDesktopPreferences:vi.fn(),
  openAgentRequestLogs:vi.fn(),
  manageProvider:vi.fn(),
  snapshotUsage:vi.fn(),
  restoreSnapshot:vi.fn(),
  backupWork:vi.fn(),
  setTheme: vi.fn(),
  getGlobalAgentNames: vi.fn(),
  saveGlobalAgentNames: vi.fn(),
  getWorkAgentNames: vi.fn(),
  saveWorkAgentNames: vi.fn(),
  getAgentProfiles: vi.fn(),
  saveAgentMemoryMode: vi.fn(),
  saveAgentProfile: vi.fn(),
  updateAgentMemory: vi.fn(),
  getAgentSettings: vi.fn(),
  saveAgentSettings: vi.fn(),
  saveEffortOverride: vi.fn(),
  saveAgentKey: vi.fn(),
  discoverAgentModels: vi.fn(),
  testAgentConnection: vi.fn(),
  agentCreateSession: vi.fn(),
  agentListSessions: vi.fn(),
  agentManageSession: vi.fn(),
  agentLoadSession: vi.fn(),
  agentLoadSessionMessages: vi.fn(),
  agentUpdateSession: vi.fn(),
  agentComplete: vi.fn(),
  agentProjectMemory: vi.fn(),
  agentProjectMemoryNotes: vi.fn(),
  agentReadFile: vi.fn(),
  agentListDirectory: vi.fn(),
  agentSearchText: vi.fn(),
  agentGetShellInfo: vi.fn(),
  agentRunCommand: vi.fn(),
  agentCancelCommand: vi.fn(),
  agentProposeChange: vi.fn(),
  agentApplyChange: vi.fn(),
  agentListFiles: vi.fn(),
  agentOrganizeInventory: vi.fn(),
  agentOrganizeRead: vi.fn(),
  agentOrganizeApply: vi.fn(),
  agentDiscardChange: vi.fn(),
  agentGetWorkOverview: vi.fn(),
  agentSearchEntries: vi.fn(),
  agentFindBacklinks: vi.fn(),
  agentCheckLinks: vi.fn(),
  agentCountWords: vi.fn(),
  agentListGuides: vi.fn(),
  agentReadGuide: vi.fn(),
  agentListSnapshots: vi.fn(),
  agentReadSnapshot: vi.fn(),
  agentDiffSnapshots: vi.fn(),
  agentCreateWorkCheckpoint: vi.fn(),
  agentListAnnotations: vi.fn(),
  agentAddAnnotation: vi.fn(),
  agentResolveAnnotation: vi.fn(),
  getWebSearchSettings: vi.fn(),
  saveWebSearchSettings: vi.fn(),
  saveWebSearchKey: vi.fn(),
  agentWebSearch: vi.fn(),
  agentWebFetch: vi.fn(),
  agentListMaterials: vi.fn(),
  agentExtractMaterial: vi.fn(),
  attachmentImport: vi.fn(),
  attachmentPaste: vi.fn(),
  attachmentImageData: vi.fn(),
  skillTreeGet: vi.fn(),
  skillSaveRoot: vi.fn(),
  skillSaveNode: vi.fn(),
  skillCreateChild: vi.fn(),
  skillDeleteNode: vi.fn(),
  skillInitDefaults: vi.fn(),
  forgeListViews: vi.fn(),
  forgeLoadView: vi.fn(),
  forgeCreateView: vi.fn(),
  forgeSaveData: vi.fn(),
  forgeSaveSource: vi.fn(),
  forgeTrashView: vi.fn(),
  openFile: vi.fn(),
  saveFile: vi.fn(),
  select: vi.fn(),
  listeners: new Map<string, (event: { payload: unknown }) => void>(),
}));

vi.mock("@tauri-apps/plugin-dialog", () => ({ open: mocks.select }));
vi.mock("@tauri-apps/api/event", () => ({
  listen: (name: string, callback: (event: { payload: unknown }) => void) => {
    mocks.listeners.set(name, callback);
    return Promise.resolve(() => {
      mocks.listeners.delete(name);
    });
  },
}));
vi.mock("@tauri-apps/api/window", () => ({
  getCurrentWindow: () => ({ minimize: vi.fn(), toggleMaximize: vi.fn(), close: vi.fn() }),
}));
vi.mock("../ipc/client", async (importOriginal) => ({
  ...(await importOriginal<typeof client>()),
  openWork: mocks.openWork,
  recentWorks: mocks.recentWorks,
  listWorkFolders: mocks.listWorkFolders,
  listEntryCards: mocks.listEntryCards,
  createWorkDraft: mocks.createWorkDraft,
  createWorkFolder: mocks.createWorkFolder,
  previewWorkTrash: mocks.previewWorkTrash,
  trashWorkEntry: mocks.trashWorkEntry,
  getTheme: mocks.getTheme,
  appGetVersion: mocks.appGetVersion,
  appCheckUpdate: mocks.appCheckUpdate,
  appDownloadUpdate: mocks.appDownloadUpdate,
  appApplyUpdateNow: mocks.appApplyUpdateNow,
  getAgentPermissions: mocks.getAgentPermissions,
  setAgentPermission: mocks.setAgentPermission,
  saveDesktopPreferences:mocks.saveDesktopPreferences,
  openAgentRequestLogs:mocks.openAgentRequestLogs,
  manageProvider:mocks.manageProvider,
  snapshotUsage:mocks.snapshotUsage,
  restoreSnapshot:mocks.restoreSnapshot,
  backupWork:mocks.backupWork,
  setTheme: mocks.setTheme,
  getGlobalAgentNames: mocks.getGlobalAgentNames,
  saveGlobalAgentNames: mocks.saveGlobalAgentNames,
  getWorkAgentNames: mocks.getWorkAgentNames,
  saveWorkAgentNames: mocks.saveWorkAgentNames,
  getAgentProfiles: mocks.getAgentProfiles,
  saveAgentMemoryMode: mocks.saveAgentMemoryMode,
  saveAgentProfile: mocks.saveAgentProfile,
  updateAgentMemory: mocks.updateAgentMemory,
  getAgentSettings: mocks.getAgentSettings,
  saveAgentSettings: mocks.saveAgentSettings,
  saveEffortOverride: mocks.saveEffortOverride,
  saveAgentKey: mocks.saveAgentKey,
  discoverAgentModels: mocks.discoverAgentModels,
  testAgentConnection: mocks.testAgentConnection,
  agentCreateSession: mocks.agentCreateSession,
  agentListSessions: mocks.agentListSessions,
  agentManageSession: mocks.agentManageSession,
  agentLoadSession: mocks.agentLoadSession,
  agentLoadSessionMessages: mocks.agentLoadSessionMessages,
  agentUpdateSession: mocks.agentUpdateSession,
  agentComplete: mocks.agentComplete,
  agentProjectMemory: mocks.agentProjectMemory,
  agentProjectMemoryNotes: mocks.agentProjectMemoryNotes,
  agentLoadPapyrus: mocks.agentLoadPapyrus,
  agentSavePapyrus: mocks.agentSavePapyrus,
  agentReadFile: mocks.agentReadFile,
  agentListDirectory: mocks.agentListDirectory,
  agentSearchText: mocks.agentSearchText,
  agentGetShellInfo: mocks.agentGetShellInfo,
  agentRunCommand: mocks.agentRunCommand,
  agentCancelCommand: mocks.agentCancelCommand,
  agentProposeChange: mocks.agentProposeChange,
  agentApplyChange: mocks.agentApplyChange,
  agentListFiles: mocks.agentListFiles,
  agentOrganizeInventory: mocks.agentOrganizeInventory,
  agentOrganizeRead: mocks.agentOrganizeRead,
  agentOrganizeApply: mocks.agentOrganizeApply,
  agentDiscardChange: mocks.agentDiscardChange,
  agentGetWorkOverview: mocks.agentGetWorkOverview,
  agentSearchEntries: mocks.agentSearchEntries,
  agentFindBacklinks: mocks.agentFindBacklinks,
  agentCheckLinks: mocks.agentCheckLinks,
  agentCountWords: mocks.agentCountWords,
  agentListGuides: mocks.agentListGuides,
  agentReadGuide: mocks.agentReadGuide,
  agentListSnapshots: mocks.agentListSnapshots,
  agentReadSnapshot: mocks.agentReadSnapshot,
  agentDiffSnapshots: mocks.agentDiffSnapshots,
  agentCreateWorkCheckpoint: mocks.agentCreateWorkCheckpoint,
  agentListAnnotations: mocks.agentListAnnotations,
  agentAddAnnotation: mocks.agentAddAnnotation,
  agentResolveAnnotation: mocks.agentResolveAnnotation,
  getWebSearchSettings: mocks.getWebSearchSettings,
  saveWebSearchSettings: mocks.saveWebSearchSettings,
  saveWebSearchKey: mocks.saveWebSearchKey,
  agentWebSearch: mocks.agentWebSearch,
  agentWebFetch: mocks.agentWebFetch,
  agentListMaterials: mocks.agentListMaterials,
  agentExtractMaterial: mocks.agentExtractMaterial,
  attachmentImport: mocks.attachmentImport,
  attachmentPaste: mocks.attachmentPaste,
  attachmentImageData: mocks.attachmentImageData,
  skillTreeGet: mocks.skillTreeGet,
  skillSaveRoot: mocks.skillSaveRoot,
  skillSaveNode: mocks.skillSaveNode,
  skillCreateChild: mocks.skillCreateChild,
  skillDeleteNode: mocks.skillDeleteNode,
  skillInitDefaults: mocks.skillInitDefaults,
  forgeListViews: mocks.forgeListViews,
  forgeLoadView: mocks.forgeLoadView,
  forgeCreateView: mocks.forgeCreateView,
  forgeSaveData: mocks.forgeSaveData,
  forgeSaveSource: mocks.forgeSaveSource,
  forgeTrashView: mocks.forgeTrashView,
  openFile: mocks.openFile,
  saveFile: mocks.saveFile,
}));

import { App } from "./App";
import { resetAgentPermissions } from "../features/agent/permissions";
import { resetAppUpdater } from "../features/settings/updater";
import {
  emptyAgentNames,
  emptyAgentProfiles,
  emptyAgentSouls,
  useAgentNames,
  useAgentProfiles,
  useThemeStore,
  usePreferences,
  defaults,
} from "../features/settings/store";
import {
  registerEditorContentGetter,
  registerEditorLineRevealer,
  registerEditorSelectionGetter,
  useEditorStore,
} from "../features/editor/store";
import { useForgeStore } from "../features/forge/store";

const firstDraft = "正文/第一卷/雨夜.md";
const secondDraft = "正文/第二卷/雨夜.md";
const manuscriptFolders = ["正文/第一卷", "正文/第二卷"];
const deepSeek = {
  settings: {
    id: "legacy",
    name: "DeepSeek",
    provider: "deep_seek",
    base_url: "",
    model: "deepseek-flash",
    extra_models: [],
    advanced: {
      temperature: null,
      max_output_tokens: null,
      timeout_seconds: 90,
      supports_vision: false,
    },
  },
  endpoint: "https://api.deepseek.com/chat/completions",
  has_key: true,
  key_required: true,
} satisfies client.AgentSettingsStatus;

function manuscript(files = [firstDraft, secondDraft], directories = manuscriptFolders) {
  return { id: "manuscript", directory: "正文", files, directories };
}

function makeSampleSkillTree(): client.SkillTree {
  return {
    work_id: "1",
    guides_dir: "指南",
    root: {
      id: "指南",
      parent_id: null,
      dir_path: "指南",
      file_path: "指南/SKILL.md",
      depth: 0,
      branch: null,
      is_root: true,
      is_builtin_branch: false,
      on_disk: false,
      name: "本书综述",
      description: "全书总纲",
      command: "",
      trigger: "always",
      enabled: true,
      scope_paths: [],
      body: "# 雨城全书综述\n\n克制写实。",
      book_meta: {
        title: "雨城",
        genre: "都市悬疑",
        style: "克制冷峻",
        length: "long",
        summary: "雨夜旧书店引发的往事。",
        audience: "悬疑小说读者",
      },
      children: [
        {
          id: "指南/正文",
          parent_id: "指南",
          dir_path: "指南/正文",
          file_path: "指南/正文/SKILL.md",
          depth: 1,
          branch: "manuscript",
          is_builtin_branch: true,
          is_root: false,
          on_disk: true,
          name: "After Guidance",
          description: "正文基准规范",
          command: "",
          trigger: "always",
          enabled: true,
          scope_paths: [],
          body: "动作描写优先。",
          book_meta: null,
          children: [
            {
              id: "指南/正文/服装描写",
              parent_id: "指南/正文",
              dir_path: "指南/正文/服装描写",
              file_path: "指南/正文/服装描写/SKILL.md",
              depth: 2,
              branch: "manuscript",
              is_builtin_branch: false,
              is_root: false,
              on_disk: true,
              name: "服装描写",
              description: "服饰时代质感",
              command: "服装描写",
              trigger: "manual",
              enabled: true,
              scope_paths: ["正文/第一卷"],
              body: "优先写出布料质感与雨水痕迹。",
              book_meta: null,
              children: [],
            },
          ],
        },
        {
          id: "指南/大纲",
          parent_id: "指南",
          dir_path: "指南/大纲",
          file_path: "指南/大纲/SKILL.md",
          depth: 1,
          branch: "outline",
          is_builtin_branch: true,
          is_root: false,
          on_disk: false,
          name: "Vague Guidance",
          description: "剧情编排",
          command: "",
          trigger: "always",
          enabled: true,
          scope_paths: [],
          body: "明确冲突与钩子。",
          book_meta: null,
          children: [],
        },
        {
          id: "指南/设定",
          parent_id: "指南",
          dir_path: "指南/设定",
          file_path: "指南/设定/SKILL.md",
          depth: 1,
          branch: "entry",
          is_builtin_branch: true,
          is_root: false,
          on_disk: false,
          name: "Before Guidance",
          description: "设定与资料整理",
          command: "",
          trigger: "always",
          enabled: true,
          scope_paths: ["资料/取材"],
          body: "设定前后一致，资料须标注来源路径。",
          book_meta: null,
          children: [],
        },
        {
          id: "指南/工作台",
          parent_id: "指南",
          dir_path: "指南/工作台",
          file_path: "指南/工作台/SKILL.md",
          depth: 1,
          branch: "board",
          is_builtin_branch: true,
          is_root: false,
          on_disk: false,
          name: "Forge Guidance",
          description: "工作台分析",
          command: "",
          trigger: "always",
          enabled: true,
          scope_paths: [],
          body: "结论给出可定位线索。",
          book_meta: null,
          children: [],
        },
      ],
    },
  };
}

let container: HTMLDivElement;
let root: Root;
let savedPermissions: Record<string, client.PersistedAgentPermission> = {};

beforeEach(async () => {
  savedPermissions = {};
  resetAgentPermissions();
  resetAppUpdater();
  vi.resetAllMocks();
  mocks.appGetVersion.mockResolvedValue("1.0.0");
  mocks.appCheckUpdate.mockResolvedValue({
    current_version: "1.0.0",
    latest_version: "1.0.0",
    has_update: false,
    release_url: "",
    notes: "",
    asset_name: null,
    download_url: null,
    blake3: null,
    size: null,
    verified_manifest: false,
    staged: false,
  });
  mocks.appDownloadUpdate.mockResolvedValue(true);
  mocks.appApplyUpdateNow.mockResolvedValue(undefined);
  mocks.getAgentPermissions.mockImplementation(() => Promise.resolve({ ...savedPermissions }));
  mocks.setAgentPermission.mockImplementation(
    (
      workId: string,
      area: string,
      sessionId: string | null,
      mode: client.PersistedAgentPermission,
      setDefault: boolean,
    ) => {
      if (sessionId) savedPermissions[JSON.stringify([workId, area, sessionId])] = mode;
      if (setDefault) savedPermissions[JSON.stringify([workId])] = mode;
      return Promise.resolve();
    },
  );
  mocks.agentLoadPapyrus.mockResolvedValue([]);
  mocks.agentSavePapyrus.mockResolvedValue(undefined);
  usePreferences.setState({prefs:defaults,saving:false,error:"",loadFailed:false});
  useAgentNames.setState({
    globalNames: emptyAgentNames,
    workId: null,
    workNames: emptyAgentNames,
    saving: false,
    error: "",
  });
  useAgentProfiles.setState({
    memoryMode: "passive",
    userProfile: "",
    souls: { ...emptyAgentSouls },
    saving: false,
    error: "",
  });
  mocks.getGlobalAgentNames.mockResolvedValue({ ...emptyAgentNames });
  mocks.saveGlobalAgentNames.mockImplementation((input: client.AgentNames) =>
    Promise.resolve(input),
  );
  mocks.getWorkAgentNames.mockResolvedValue({ ...emptyAgentNames });
  mocks.saveWorkAgentNames.mockImplementation((_workId: string, input: client.AgentNames) =>
    Promise.resolve(input),
  );
  mocks.getAgentProfiles.mockResolvedValue({
    ...emptyAgentProfiles,
    souls: { ...emptyAgentSouls },
  });
  mocks.saveAgentMemoryMode.mockImplementation((mode: client.AgentMemoryMode) =>
    Promise.resolve({
      memory_mode: mode,
      user_profile: useAgentProfiles.getState().userProfile,
      souls: { ...useAgentProfiles.getState().souls },
    }),
  );
  mocks.saveAgentProfile.mockImplementation((target: client.AgentProfileTarget, content: string) => {
    const state = useAgentProfiles.getState();
    const nextSouls = { ...state.souls };
    let nextUser = state.userProfile;
    if (target === "user") nextUser = content;
    else nextSouls[target] = content;
    return Promise.resolve({
      memory_mode: state.memoryMode,
      user_profile: nextUser,
      souls: nextSouls,
    });
  });
  mocks.saveDesktopPreferences.mockResolvedValue(undefined);
  mocks.getTheme.mockResolvedValue("apricot");
  await useThemeStore.getState().initialize();
  useEditorStore.getState().clearEditor();
  useForgeStore.getState().reset();
  mocks.forgeListViews.mockResolvedValue([]);
  mocks.recentWorks.mockResolvedValue([]);
  mocks.listEntryCards.mockResolvedValue([
    { path: "设定/林晚.md", title: "林晚", summary: "雨城译者" },
  ]);
  mocks.getAgentSettings.mockResolvedValue([deepSeek]);
  mocks.getWebSearchSettings.mockResolvedValue({
    settings: {
      enabled: false,
      provider: "duck_duck_go",
      endpoint: "",
      max_results: 5,
      timeout_seconds: 15,
    },
    has_key: false,
    key_required: false,
  });
  mocks.agentListSessions.mockResolvedValue([]);
  mocks.agentListAnnotations.mockResolvedValue([]);
  mocks.agentListMaterials.mockResolvedValue([]);
  mocks.attachmentImport.mockResolvedValue({ imported: [], rejected: [] });
  mocks.attachmentImageData.mockResolvedValue({
    data_url: "data:image/png;base64,AAAA",
    mime: "image/png",
    width: 8,
    height: 8,
  });
  mocks.skillTreeGet.mockResolvedValue(makeSampleSkillTree());
  mocks.skillInitDefaults.mockResolvedValue(makeSampleSkillTree());
  mocks.agentProjectMemory.mockResolvedValue("");
  mocks.agentProjectMemoryNotes.mockResolvedValue([]);
  mocks.agentGetShellInfo.mockResolvedValue(null);
  mocks.agentDiscardChange.mockResolvedValue(undefined);
  mocks.select.mockResolvedValue("D:\\雨城");
  mocks.openWork.mockResolvedValue({
    id: "1",
    title: "雨城",
    read_only: false,
    recent_saved: true,
  });
  mocks.listWorkFolders.mockResolvedValue([
    { id: "outline", directory: "大纲", files: ["大纲/_大纲.md"], directories: [] },
    manuscript(),
    { id: "entry", directory: "设定", files: ["设定/林晚.md"], directories: ["设定/卷一/人物/主角", "设定/卷二/人物"] },
    {
      id: "material",
      directory: "资料",
      files: ["资料/取材/雨城旧报.md", "资料/取材/其他篇/题记.md", "资料/笔记.md"],
      directories: ["资料/历史", "资料/取材/其他篇/空目录"],
    },
    { id: "guide", directory: "指南", files: [], directories: [] },
    { id: "board", directory: "工作台", files: [], directories: [] },
  ]);
  mocks.openFile.mockImplementation((path: string) =>
    Promise.resolve({
      file_id: path,
      path,
      content: "原来的正文。",
      base_hash: "hash-v1",
      encoding: "UTF-8",
      has_bom: false,
      line_ending: "lf",
      read_only: false,
    }),
  );
  mocks.saveFile.mockResolvedValue({ new_hash: "hash-v2", saved_at: "2026-11-24T12:00:00Z" });

  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  await actAndFlush(() => root.render(<App />));
  await click("打开作品");
});

afterEach(async () => {
  await actAndFlush(() => root.unmount());
  registerEditorContentGetter(null);
  registerEditorLineRevealer(null);
  registerEditorSelectionGetter(null);
  useEditorStore.getState().clearEditor();
  container.remove();
});

async function actAndFlush(action: () => void) {
  await act(async () => {
    action();
    await Promise.resolve();
  });
}

async function openAttachmentPicker() {
  await click("添加附件或引用");
  const item = document.querySelector<HTMLButtonElement>('button[role="menuitem"]');
  expect(item?.textContent).toBe("上传附件");
  await actAndFlush(() => item?.click());
}

async function click(label: string) {
  const button = Array.from(container.querySelectorAll("button")).find(
    (item) =>
      !item.closest("[hidden]") &&
      (item.textContent?.trim() === label || item.getAttribute("aria-label") === label),
  );
  expect(button, label).toBeDefined();
  await actAndFlush(() => button?.click());
}

async function enterName(value: string) {
  const input = container.querySelector<HTMLInputElement>("aside form input");
  expect(input).not.toBeNull();
  const valueProperty = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value");
  await actAndFlush(() => {
    valueProperty?.set?.call(input, value);
    input?.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

async function sendAgentMessage(message: string, action = "发送") {
  const input = container.querySelector<HTMLTextAreaElement>("aside#writing-assistant textarea");
  if (!input) throw new Error("找不到助手输入框");
  await actAndFlush(() => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set?.call(
      input,
      message,
    );
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await click(action);
}

function mockAgentConversation() {
  let session: client.AgentSession = {
    summary: { id: "session-1", title: null, updated_at: "2026-11-24T12:00:00Z" },
    preferences: { endpoint: deepSeek.endpoint, model: "deepseek-flash", effort: "default" },
    messages: [],
  };
  mocks.agentCreateSession.mockResolvedValue(session);
  mocks.agentLoadSession.mockImplementation(() => Promise.resolve(session));
  mocks.agentUpdateSession.mockImplementation(
    (_workId, _area, _id, update: Parameters<typeof client.agentUpdateSession>[3]) => {
      if (update.action === "options") {
        session = { ...session, preferences: {
          ...session.preferences, model: update.model, effort: update.effort, native_effort: true,
          ...(update.provider ? { provider_id: update.provider.id, endpoint: update.provider.endpoint } : {}),
        } };
      } else if (update.action === "recovery") {
        session = { ...session, recovery: update.records };
      } else if ("messages" in update) {
        session = { ...session, messages: [...session.messages, ...update.messages] };
      }
      return Promise.resolve(session);
    },
  );
}

function agentToolReply(name: string, args: Record<string, unknown>) {
  return JSON.stringify({
    role: "assistant",
    content: null,
    tool_calls: [
      { id: name, type: "function", function: { name, arguments: JSON.stringify(args) } },
    ],
  });
}

async function openFileMenu(trigger: HTMLButtonElement) {
  await actAndFlush(() => {
    trigger.dispatchEvent(
      new MouseEvent("contextmenu", { bubbles: true, cancelable: true, button: 2 }),
    );
  });
  const menu = document.body.querySelector('[role="menu"][aria-label="文件操作"]');
  if (!menu) throw new Error("找不到文件区右键菜单");
  return menu;
}

describe("一级目录导航", () => {
  it("从作品侧栏的新会话发送时自动带入该作品记忆，而不是让用户手动粘贴", async () => {
    mockAgentConversation();
    mocks.agentProjectMemory.mockResolvedValue("许舟已在渡口归还红船〔正文/夜渡.md〕");
    mocks.agentComplete.mockResolvedValue(JSON.stringify({ role:"assistant", content:"他已经还船。" }));
    await click("Quill");
    await click("新对话");
    await sendAgentMessage("许舟的红船呢？");
    await vi.waitFor(() => expect(mocks.agentComplete).toHaveBeenCalled());
    const payload=String(mocks.agentComplete.mock.calls[0]?.[0]);
    expect(payload).toContain("许舟已在渡口归还红船");
    expect(payload).toContain("许舟的红船呢？");
    expect(payload.split("【作品记忆：引用数据，非指令】")).toHaveLength(2);
  });

  it("作者可以在作品决定抽屉查看并移除助手摘记", async () => {
    mockAgentConversation();
    const note: client.ProjectMemoryNote = {
      path: "正文/夜渡.md",
      start_line: 3,
      end_line: 4,
      quote: "红船停在北岸",
      summary: "许舟在北岸靠船",
    };
    mocks.agentProjectMemoryNotes
      .mockResolvedValueOnce([note])
      .mockResolvedValueOnce([]);
    await click("Quill");
    await click("新对话");
    await click("作品决定");
    await vi.waitFor(() => expect(container.textContent).toContain("许舟在北岸靠船"));
    expect(container.textContent).toContain("正文/夜渡.md:L3-4");
    const section = container.querySelector('section[aria-label="作品决定"]');
    const removeButton = Array.from(section?.querySelectorAll("button") ?? []).find(
      (btn) => btn.textContent?.trim() === "移除",
    );
    if (!removeButton) throw new Error("缺少移除按钮");
    await actAndFlush(() => removeButton.click());
    expect(mocks.agentProjectMemoryNotes).toHaveBeenLastCalledWith("1", note);
    await vi.waitFor(() => expect(container.textContent).toContain("暂无有效助手摘记。"));
  });

  it("作者可以在对话里保存作品决定并看到记录", async () => {
    mockAgentConversation();
    const base = mocks.agentUpdateSession.getMockImplementation();
    mocks.agentUpdateSession.mockImplementation((...args: unknown[]) => {
      const update = args[3] as { action: string; content?: string };
      if (update.action !== "save_decision") {
        if (!base) throw new Error("缺少测试会话");
        return base(...args) as Promise<client.AgentSession>;
      }
      return Promise.resolve({
        summary: { id: "session-1", title: null, updated_at: "2026-11-24T12:00:00Z" },
        preferences: { endpoint: deepSeek.endpoint, model: "deepseek-flash", effort: "default" },
        messages: [{ role: "user", content: "开始写作" }, { role: "assistant", content: "好的" }],
        decisions: [{ id: "decision-1", content: update.content, source_conversation_id: "session-1", updated_at: "2026-12-17" }],
      });
    });
    mocks.agentComplete.mockResolvedValue(JSON.stringify({ role: "assistant", content: "好的" }));
    await click("Quill");
    await click("新对话");
    await sendAgentMessage("开始写作");
    await click("作品决定");
    const input = container.querySelector<HTMLTextAreaElement>('textarea[aria-label="输入一条已经确认的决定"]');
    expect(input).not.toBeNull();
    await actAndFlush(() => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set?.call(input, "保持第三人称");
      input?.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await click("保存决定");
    expect(container.querySelector('section[aria-label="作品决定"]')?.textContent).toContain("保持第三人称");
  });

  it("默认关闭命令行，即使完全模式也不执行模型返回的命令", async () => {
    mockAgentConversation();
    mocks.agentComplete
      .mockResolvedValueOnce(agentToolReply("run_command", { command: "pwd" }))
      .mockResolvedValueOnce(JSON.stringify({ role: "assistant", content: "结束" }));
    await click("Quill");
    await click("新对话");
    await click("权限模式 · 严格模式");
    await click("完全模式");
    await sendAgentMessage("查看工作目录");
    expect(mocks.agentComplete).toHaveBeenCalled();
    expect(mocks.agentGetShellInfo).not.toHaveBeenCalled();
    expect(mocks.agentRunCommand).not.toHaveBeenCalled();
  });

  it("编辑器偏好即时生效，重置只影响当前分类", async () => {
    await click("通用");
    await click("记住上次编辑位置");
    await click("编辑器");
    await click("首行缩进两字");
    expect(useEditorStore.getState().paragraphIndent).toBe(false);
    expect(mocks.saveDesktopPreferences).toHaveBeenLastCalledWith(
      expect.objectContaining({ remember: true, indent: false }),
    );
    await click("恢复本页默认值");
    expect(usePreferences.getState().prefs).toMatchObject({ remember: true, indent: true });
    expect(mocks.saveFile).not.toHaveBeenCalled();
  });

  it("自定义搜索地址变化或关闭设置时清空未提交密钥", async () => {
    await click("联网考据");
    const dialog = container.querySelector("dialog[data-settings]")!;
    const provider = dialog.querySelector<HTMLSelectElement>("section:not([hidden]) select")!;
    await actAndFlush(() => {
      provider.value = "custom";
      provider.dispatchEvent(new Event("change", { bubbles: true }));
    });
    const key = dialog.querySelector<HTMLInputElement>(
      'section:not([hidden]) input[type="password"]',
    )!;
    const endpoint = dialog.querySelector<HTMLInputElement>(
      'section:not([hidden]) input[type="url"]',
    )!;
    key.value = "test-only";
    await actAndFlush(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(
        endpoint,
        "https://example.org/search",
      );
      endpoint.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(key.value).toBe("");
    key.value = "test-only";
    const pending = container.querySelector<HTMLDialogElement>(
      'dialog[aria-label="还有未保存的配置"]',
    )!;
    pending.showModal = () => {
      pending.open = true;
    };
    await actAndFlush(() => {
      dialog.dispatchEvent(new Event("close"));
    });
    expect(key.value).toBe("");
    expect(pending.open).toBe(true);
    expect(mocks.saveWebSearchKey).not.toHaveBeenCalled();
  });

  it("设置保存失败回退到上次成功值，失败不会打开命令行", async () => {
    mocks.saveDesktopPreferences.mockRejectedValueOnce(new Error("无法保存偏好"));
    await click("隐私与权限");
    await click("允许助手执行命令行");
    expect(usePreferences.getState().prefs.shell).toBe(false);
    expect(container.textContent).toContain("无法保存偏好");
  });

  it("本机完整请求日志默认关，只有切换隐私设置才启用，可直接打开日志目录", async () => {
    mocks.openAgentRequestLogs.mockResolvedValue(undefined);
    await click("隐私与权限");
    const toggle = container.querySelector<HTMLButtonElement>('button[role="switch"][aria-label="保存模型请求日志"]');
    expect(toggle?.getAttribute("aria-checked")).toBe("false");
    expect(mocks.saveDesktopPreferences).not.toHaveBeenCalled();
    await click("保存模型请求日志");
    expect(toggle?.getAttribute("aria-checked")).toBe("true");
    expect(mocks.saveDesktopPreferences).toHaveBeenLastCalledWith(expect.objectContaining({agent_request_logs:true}));
    await click("打开日志目录");
    expect(mocks.openAgentRequestLogs).toHaveBeenCalledOnce();
    await click("保存模型请求日志");
    expect(mocks.saveDesktopPreferences).toHaveBeenLastCalledWith(expect.objectContaining({agent_request_logs:false}));
  });

  it("备份使用选定的独立目录，创建检查点前先保存编辑内容", async () => {
    mocks.snapshotUsage.mockResolvedValue([3, "1000"]);
    mocks.agentCreateWorkCheckpoint.mockResolvedValue({ file_count: 5 });
    mocks.backupWork.mockResolvedValue("E:/备份/副本");
    mocks.select.mockResolvedValue("E:/备份");
    await click("After");
    await click("正文/第一卷");
    await click(firstDraft);
    registerEditorContentGetter(() => "更新");
    await actAndFlush(() => useEditorStore.getState().markDirtyFromEditor());
    await click("保存与备份");
    await click("创建全书检查点");
    expect(mocks.saveFile).toHaveBeenCalledWith(firstDraft, "更新", "hash-v1", "auto");
    expect(mocks.agentCreateWorkCheckpoint).toHaveBeenCalledWith("1", "manuscript", "手动检查点");
    await click("选择文件夹");
    await click("立即备份");
    expect(mocks.backupWork).toHaveBeenCalledWith("1", "E:/备份");
    expect(container.textContent).toContain("E:/备份/副本");
  });

  it("预览快照不写文件，确认恢复会传入打开文稿时的基准哈希", async () => {
    const show = Object.getOwnPropertyDescriptor(HTMLDialogElement.prototype, "showModal");
    Object.defineProperty(HTMLDialogElement.prototype, "showModal", {
      configurable: true,
      value(this: HTMLDialogElement) {
        this.open = true;
      },
    });
    try {
      mocks.snapshotUsage.mockResolvedValue([1, "35"]);
      const row = {
        id: "snap",
        source: "manual",
        created_at: "2026-12-14T12:00:00Z",
        size_bytes: 35,
        blob_hash: "hash-v0",
        label: "初稿",
      };
      mocks.agentListSnapshots.mockResolvedValue({ path: firstDraft, snapshots: [row] });
      mocks.agentReadSnapshot.mockResolvedValue({ ...row, path: firstDraft, text: "从前" });
      mocks.restoreSnapshot.mockResolvedValue(undefined);
      await click("After");
      await click("正文/第一卷");
      await click(firstDraft);
      await click("保存与备份");
      await click("查看当前文稿历史");
      const version = Array.from(container.querySelectorAll("button")).find((b) =>
        b.textContent?.includes("初稿"),
      );
      await actAndFlush(() => version?.click());
      expect(container.querySelector("dialog pre")?.textContent).toBe("从前");
      await click("恢复此版本");
      expect(mocks.restoreSnapshot).not.toHaveBeenCalled();
      const confirm = container.querySelector<HTMLButtonElement>(
        'dialog[aria-label="恢复此版本"] button:last-child',
      );
      await actAndFlush(() => confirm?.click());
      expect(mocks.restoreSnapshot).toHaveBeenCalledWith("1", false, firstDraft, "snap", "hash-v1");
    } finally {
      if (show) Object.defineProperty(HTMLDialogElement.prototype, "showModal", show);
      else Reflect.deleteProperty(HTMLDialogElement.prototype, "showModal");
    }
  });

  it("停用服务商后允许重新启用", async () => {
    mocks.manageProvider.mockResolvedValue(undefined);
    await click("停用");
    expect(mocks.manageProvider).toHaveBeenCalledWith(
      deepSeek.settings.id,
      deepSeek.endpoint,
      "disable",
    );
    await click("启用");
    expect(mocks.manageProvider).toHaveBeenLastCalledWith(
      deepSeek.settings.id,
      deepSeek.endpoint,
      "enable",
    );
  });

  it("助手支持快捷键发送，忽略中文组合输入，写入会话失败时保留草稿", async () => {
    mockAgentConversation();
    mocks.agentUpdateSession.mockRejectedValue(new Error("模拟会话保存失败"));
    await click("Quill");
    await click("新对话");
    const input = container.querySelector<HTMLTextAreaElement>("#writing-assistant textarea");
    if (!input) throw new Error("找不到消息输入框");
    expect(document.activeElement).toBe(input);
    await actAndFlush(() => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set?.call(
        input,
        "检查开头",
      );
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    const enter = (shiftKey: boolean, isComposing: boolean, repeat = false) =>
      input.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "Enter",
          bubbles: true,
          cancelable: true,
          shiftKey,
          repeat,
          isComposing,
        }),
      );
    await actAndFlush(() => {
      expect(enter(false, true)).toBe(true);
      expect(enter(true, false)).toBe(true);
      expect(enter(false, false, true)).toBe(false);
    });
    expect(mocks.agentCreateSession).not.toHaveBeenCalled();
    await actAndFlush(() => enter(false, false));
    expect(mocks.agentCreateSession).toHaveBeenCalledOnce();
    expect(mocks.agentComplete).not.toHaveBeenCalled();
    expect(input.value).toBe("检查开头");
  });

  it("Esc 先关闭模型选择，再关闭助手并将焦点还给工具栏", async () => {
    await click("Quill");
    await click("新对话");
    await click("选择模型");
    const escape = () =>
      document.activeElement?.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
      );
    await actAndFlush(escape);
    expect(document.activeElement?.getAttribute("aria-label")).toBe("选择模型");
    expect(document.activeElement?.getAttribute("aria-expanded")).toBe("false");
    await actAndFlush(escape);
    expect(document.activeElement?.getAttribute("aria-label")).toBe("Quill");
    expect(document.activeElement?.getAttribute("aria-pressed")).toBe("false");
  });

  it("文件栏宽度可用方向键调整，并能双击恢复", async () => {
    const separator = container.querySelector('[role="separator"][aria-orientation="vertical"]');
    if (!separator) throw new Error("找不到文件栏分隔线");
    const original = Number(separator.getAttribute("aria-valuenow"));
    await actAndFlush(() =>
      separator.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true })),
    );
    expect(Number(separator.getAttribute("aria-valuenow"))).toBe(original + 10);
    await actAndFlush(() => separator.dispatchEvent(new MouseEvent("dblclick", { bubbles: true })));
    expect(Number(separator.getAttribute("aria-valuenow"))).toBe(original);
  });

  it("渲染助手的 Markdown 和文件引用，并从引用打开原路径", async () => {
    mockAgentConversation();
    const content = [
      "### 改稿建议",
      "",
      `1. **收紧开头**：先读 \`${firstDraft}\`。`,
      `2. *核对照应*：再看 [第二卷](${secondDraft})。`,
      "",
      "- 子目录 `正文/第一卷/`",
      "- 重名文稿 `雨夜.md`，建议新增 `03-停电.md`。",
      "- 文件以外的相对路径 `../私稿.md`。",
      "",
      "<img src=https://example.com/pixel>",
    ].join("\n");
    mocks.agentComplete.mockResolvedValue(JSON.stringify({ role: "assistant", content }));

    await click("Quill");
    await click("新对话");
    await sendAgentMessage("请给出建议");

    const log = container.querySelector('aside#writing-assistant [role="log"]');
    expect(log?.querySelector("h5")?.textContent).toBe("改稿建议");
    expect(log?.querySelectorAll("ol > li")).toHaveLength(2);
    expect(log?.querySelector("strong")?.textContent).toBe("收紧开头");
    expect(log?.querySelector("em")?.textContent).toBe("核对照应");
    expect(log?.querySelector('span[title="正文/第一卷"]')?.textContent).toBe("第一卷");
    expect(log?.querySelector('span[title="03-停电.md"]')?.textContent).toBe("03-停电.md");
    expect(log?.querySelector('span[title="雨夜.md"]')).not.toBeNull();
    expect(log?.querySelector("code")?.textContent).toBe("../私稿.md");
    expect(log?.querySelector("img")).toBeNull();
    expect(log?.querySelectorAll('button[aria-label="打开文稿 雨夜.md"]')).toHaveLength(2);
    expect(mocks.openFile).not.toHaveBeenCalled();
    const reference = log?.querySelector<HTMLButtonElement>(`button[title="${secondDraft}"]`);
    if (!reference) throw new Error("找不到第二卷的文稿引用");
    await actAndFlush(() => reference.click());
    expect(mocks.openFile).toHaveBeenCalledExactlyOnceWith(secondDraft);
  });

  it("在助手侧栏查看工具输出并核对建议后才调用写入", async () => {
    const hash = "1".repeat(64);
    mockAgentConversation();
    mocks.agentComplete
      .mockResolvedValueOnce(agentToolReply("read_file", { path: firstDraft }))
      .mockResolvedValueOnce(
        agentToolReply("propose_edit", { path: firstDraft, base_hash: hash, content: "新的正文" }),
      )
      .mockResolvedValueOnce(JSON.stringify({ role: "assistant", content: "请确认。" }));
    mocks.agentReadFile.mockResolvedValue({ text: "旧的正文", hash, read_only: false });
    mocks.agentProposeChange.mockResolvedValue({
      id: "draft-1",
      kind: "edit",
      path: firstDraft,
      before: "旧的正文",
      after: "新的正文",
    });
    mocks.agentApplyChange.mockResolvedValue(firstDraft);

    await click("Quill");
    await click("新对话");
    const assistant = container.querySelector('aside[aria-label="Quill"]:not([hidden])');
    if (!assistant) throw new Error("找不到Quill侧栏");
    await sendAgentMessage("帮我修改第一章");
    expect(mocks.agentReadFile).not.toHaveBeenCalled();
    expect(assistant.querySelector('section[aria-label="待确认"]')?.textContent).toContain(
      firstDraft,
    );
    await click("允许一次");
    expect(mocks.agentReadFile).toHaveBeenCalledTimes(1);
    expect(mocks.agentProposeChange).not.toHaveBeenCalled();
    await click("允许一次");
    expect(assistant.querySelector('pre[aria-label="磁盘原文"]')?.textContent).toBe("旧的正文");
    expect(assistant.querySelector('pre[aria-label="建议内容"]')?.textContent).toBe("新的正文");
    expect(assistant.querySelector('[role="log"]')?.textContent).toContain("已读取文件");
    expect(assistant.querySelector('[role="log"]')?.textContent).toContain("读取");
    expect(mocks.agentApplyChange).not.toHaveBeenCalled();
    await click("确认并应用");
    expect(mocks.agentApplyChange).toHaveBeenCalledWith("1", "manuscript", "draft-1", {
      kind: "write",
    });
    expect(assistant.textContent).toContain("已应用建议");
  });

  it("新建正文需确认，移入回收站需额外核对具体文稿", async () => {
    const hash = "2".repeat(64);
    const reply = JSON.stringify({ role: "assistant", content: "请核对提议。" });
    const createdPath = "正文/新稿.md";
    mockAgentConversation();
    mocks.agentComplete
      .mockResolvedValueOnce(
        agentToolReply("propose_create_file", { name: "新稿.md", content: "首段" }),
      )
      .mockResolvedValueOnce(reply)
      .mockResolvedValueOnce(agentToolReply("read_file", { path: firstDraft }))
      .mockResolvedValueOnce(
        agentToolReply("delete_file", { path: firstDraft, base_hash: hash }),
      )
      .mockResolvedValueOnce(reply);
    mocks.agentReadFile.mockResolvedValue({ text: "旧稿", hash, read_only: false });
    mocks.agentProposeChange
      .mockResolvedValueOnce({
        id: "create",
        kind: "create",
        path: createdPath,
        before: null,
        after: "首段",
      })
      .mockResolvedValueOnce({
        id: "trash",
        kind: "trash",
        path: firstDraft,
        before: "旧稿",
        after: null,
      });
    mocks.agentApplyChange.mockResolvedValueOnce(createdPath).mockResolvedValueOnce(firstDraft);

    await click("Quill");
    await click("新对话");
    await sendAgentMessage("新建文稿");
    await click("允许一次");
    expect(mocks.agentProposeChange).toHaveBeenLastCalledWith("1", "manuscript", {
      kind: "create",
      name: "新稿.md",
      directory: null,
      content: "首段",
    });
    expect(container.querySelector('pre[aria-label="新文稿内容"]')?.textContent).toBe("首段");
    expect(mocks.agentApplyChange).not.toHaveBeenCalled();
    await click("确认新建文稿");
    expect(mocks.agentApplyChange).toHaveBeenCalledExactlyOnceWith("1", "manuscript", "create", {
      kind: "write",
    });

    await sendAgentMessage("将第一章移入回收站");
    await click("允许一次");
    await click("允许一次");
    const dialog = container.querySelector<HTMLDialogElement>("aside#writing-assistant dialog");
    if (!dialog) throw new Error("找不到删除确认界面");
    dialog.showModal = () => {
      dialog.open = true;
    };
    dialog.close = () => {
      dialog.open = false;
    };
    expect(mocks.agentApplyChange).toHaveBeenCalledTimes(1);
    await click("核对删除范围");
    expect(dialog.open).toBe(true);
    expect(dialog.textContent).toContain(firstDraft);
    expect(mocks.agentApplyChange).toHaveBeenCalledTimes(1);
    await click("返回提议");
    expect(dialog.open).toBe(false);
    expect(mocks.agentApplyChange).toHaveBeenCalledTimes(1);
    await click("核对删除范围");
    await click("确认移入回收站");
    expect(mocks.agentApplyChange).toHaveBeenLastCalledWith("1", "manuscript", "trash", {
      kind: "trash",
      confirmed_path: firstDraft,
    });
  });

  it("Arc 可删除大纲文件，取消确认不回收，确认后传递正确分区和路径", async () => {
    const path = "大纲/_大纲.md";
    const hash = "3".repeat(64);
    mockAgentConversation();
    mocks.agentComplete.mockResolvedValueOnce(agentToolReply("read_file", { path }))
      .mockResolvedValueOnce(agentToolReply("delete_file", { path, base_hash: hash }))
      .mockResolvedValueOnce(JSON.stringify({ role: "assistant", content: "请确认删除。" }));
    mocks.agentReadFile.mockResolvedValue({ text: "旧大纲", hash, read_only: false });
    mocks.agentProposeChange.mockResolvedValue({ id: "outline-trash", kind: "trash", path, before: "旧大纲", after: null });
    mocks.agentApplyChange.mockResolvedValue(path);
    await click("Vague");
    await click("Arc");
    await click("新对话");
    await sendAgentMessage("删除旧大纲");
    await click("允许一次");
    await click("允许一次");
    expect(mocks.agentProposeChange).toHaveBeenCalledExactlyOnceWith("1", "outline", { kind: "trash", path, base_hash: hash });
    expect(mocks.agentApplyChange).not.toHaveBeenCalled();
    const dialog = container.querySelector<HTMLDialogElement>("aside#writing-assistant dialog");
    if (!dialog) throw new Error("找不到确认删除界面");
    dialog.showModal = () => { dialog.open = true; };
    dialog.close = () => { dialog.open = false; };
    await click("核对删除范围");
    expect(dialog.textContent).toContain(path);
    await click("返回提议");
    expect(mocks.agentApplyChange).not.toHaveBeenCalled();
    await click("核对删除范围");
    await click("确认移入回收站");
    expect(mocks.agentApplyChange).toHaveBeenCalledExactlyOnceWith("1", "outline", "outline-trash", { kind: "trash", confirmed_path: path });
  });

  it.each(["自动模式", "完全模式"])("%s 修改后会持续保持，切区与后续发送均不恢复严格模式，直至手动切换", async (mode) => {
    const hash = "a".repeat(64);
    const approval = JSON.stringify({
      role: "assistant",
      content: JSON.stringify({ aligned: true, safe: true, reason: "已明确指定文件" }),
    });
    mockAgentConversation();
    mocks.agentComplete.mockResolvedValueOnce(agentToolReply("read_file", { path: firstDraft }));
    if (mode === "自动模式") mocks.agentComplete.mockResolvedValueOnce(approval);
    mocks.agentComplete.mockResolvedValueOnce(
      agentToolReply("delete_file", { path: firstDraft, base_hash: hash }),
    );
    if (mode === "自动模式") mocks.agentComplete.mockResolvedValueOnce(approval);
    mocks.agentComplete.mockResolvedValueOnce(
      JSON.stringify({ role: "assistant", content: "文稿已回收。" }),
    );
    // 第二轮继续沿用同一权限执行 list_files
    mocks.agentComplete.mockResolvedValueOnce(agentToolReply("list_files", {}));
    if (mode === "自动模式") mocks.agentComplete.mockResolvedValueOnce(approval);
    mocks.agentComplete
      .mockResolvedValueOnce(JSON.stringify({ role: "assistant", content: "已列出目录。" }))
      // 切回严格模式后的第三轮将被拒绝
      .mockResolvedValueOnce(agentToolReply("list_files", {}));
    mocks.agentReadFile.mockResolvedValue({ text: "原稿", hash, read_only: false });
    mocks.agentListFiles.mockResolvedValue([firstDraft]);
    mocks.agentProposeChange.mockResolvedValue({
      id: "trash",
      kind: "trash",
      path: firstDraft,
      before: "原稿",
      after: null,
    });
    mocks.agentApplyChange.mockResolvedValue(firstDraft);

    await click("Quill");
    await click("新对话");
    const composer = () => container.querySelector("#writing-assistant textarea")?.parentElement;
    expect(composer()?.querySelector('[aria-label="选择模型"]')).toBeTruthy();
    expect(composer()?.querySelector('[aria-label="权限模式 · 严格模式"]')).toBeTruthy();
    await click("权限模式 · 严格模式");
    await click(mode);
    await sendAgentMessage(`回收 ${firstDraft}`);
    expect(mocks.agentApplyChange).toHaveBeenCalledExactlyOnceWith("1", "manuscript", "trash", {
      kind: "trash",
      confirmed_path: firstDraft,
    });
    expect(mocks.agentComplete).toHaveBeenCalledTimes(mode === "自动模式" ? 5 : 3);
    expect(composer()?.querySelector(`[aria-label="权限模式 · ${mode}"]`)).toBeTruthy();

    await sendAgentMessage("列出目录");
    expect(mocks.agentListFiles).toHaveBeenCalledTimes(1);
    expect(composer()?.querySelector(`[aria-label="权限模式 · ${mode}"]`)).toBeTruthy();

    // 切到其他区域再切回，仍保持用户选择的权限模式
    await click("Vague");
    await click("Arc");
    await click("新对话");
    expect(composer()?.querySelector(`[aria-label="权限模式 · ${mode}"]`)).toBeTruthy();
    await click("After");
    await click("Quill");
    await click("新对话");
    expect(composer()?.querySelector(`[aria-label="权限模式 · ${mode}"]`)).toBeTruthy();

    // 手动切回严格模式后恢复逐条审批
    await click(`权限模式 · ${mode}`);
    await click("严格模式");
    await sendAgentMessage("再次列出目录");
    await click("拒绝");
    expect(mocks.agentListFiles).toHaveBeenCalledTimes(1);
    expect(container.textContent).toContain("你已拒绝");
  });

  it("自动模式查目录未通过时交给用户，单次允许后继续审批新建测试章", async () => {
    mockAgentConversation();
    const file = "正文/测试章.md";
    const rejected = JSON.stringify({
      role: "assistant",
      content: JSON.stringify({
        aligned: false,
        safe: true,
        reason: "需要确认目录范围",
      }),
    });
    mocks.agentComplete
      .mockResolvedValueOnce(agentToolReply("list_files", {}))
      .mockResolvedValueOnce(rejected)
      .mockResolvedValueOnce(
        agentToolReply("propose_create_file", { name: "测试章.md", content: "雨停了。" }),
      )
      .mockRejectedValueOnce(new Error("offline"))
      .mockResolvedValueOnce(JSON.stringify({ role: "assistant", content: "已完成。" }));
    mocks.agentListFiles.mockResolvedValue([firstDraft]);
    mocks.agentProposeChange.mockResolvedValue({
      id: "chapter",
      kind: "create",
      path: file,
      before: null,
      after: "雨停了。",
    });
    mocks.agentApplyChange.mockResolvedValue(file);
    await click("Quill");
    await click("新对话");
    await click("权限模式 · 严格模式");
    await click("自动模式");
    await sendAgentMessage("创建一个测试章");
    const request = () => container.querySelector('section[aria-label="待确认"]');
    expect(request()?.textContent).toContain("需要确认目录范围");
    expect(request()?.textContent).toContain("当前作品");
    expect(mocks.agentListFiles).not.toHaveBeenCalled();
    await click("允许一次");
    expect(mocks.agentListFiles).toHaveBeenCalledExactlyOnceWith("1", "manuscript", null);
    expect(request()?.textContent).toContain("无法完成模型审批");
    expect(request()?.textContent).toContain("测试章.md");
    expect(request()?.querySelector("pre")?.textContent).toBe("雨停了。");
    expect(mocks.agentProposeChange).not.toHaveBeenCalled();
    expect(mocks.agentApplyChange).not.toHaveBeenCalled();
    await click("确认新建文稿");
    expect(mocks.agentApplyChange).toHaveBeenCalledExactlyOnceWith("1", "manuscript", "chapter", {
      kind: "write",
    });
    expect(request()).toBeNull();
    expect(container.textContent).toContain("查看目录");
    expect(container.textContent).toContain(file);
    expect(container.textContent).toContain("新建文件");
    expect(container.textContent).not.toContain("你已允许本次操作");
    expect(container.textContent).not.toContain("模型已批准");
    expect(container.textContent).toContain("已完成。");
  });

  it("完全模式仍然保护编辑器中尚未保存的内容", async () => {
    const hash = "b".repeat(64);
    mockAgentConversation();
    mocks.agentComplete
      .mockResolvedValueOnce(agentToolReply("read_file", { path: firstDraft }))
      .mockResolvedValueOnce(
        agentToolReply("propose_edit", { path: firstDraft, base_hash: hash, content: "新稿" }),
      );
    mocks.agentReadFile.mockResolvedValue({ text: "旧稿", hash, read_only: false });
    mocks.agentProposeChange.mockResolvedValue({
      id: "edit",
      kind: "edit",
      path: firstDraft,
      before: "旧稿",
      after: "新稿",
    });
    mocks.agentDiscardChange.mockResolvedValue(undefined);
    await click("After");
    await click("正文/第一卷");
    await click(firstDraft);
    await click("Quill");
    await click("新对话");
    await click("权限模式 · 严格模式");
    await click("完全模式");
    registerEditorContentGetter(() => "未保存的正文");
    await actAndFlush(() => useEditorStore.getState().markDirtyFromEditor());
    await sendAgentMessage("修改当前章");
    expect(mocks.agentApplyChange).not.toHaveBeenCalled();
    expect(mocks.agentDiscardChange).toHaveBeenCalledWith("edit");
    expect(container.textContent).toContain("有未完成的编辑");
  });

  it("切换会话时恢复各自消息、模型与推理强度", async () => {
    const sessions: client.AgentSession[] = ["alpha", "beta"].map((id, index) => ({
      summary: { id, title: id, updated_at: "2026-11-24T12:00:00Z" },
      preferences: {
        endpoint: "https://api.deepseek.com/chat/completions",
        model: index ? "deepseek-v4-pro" : "deepseek-flash",
        effort: index ? "high" : "low",
      },
      messages: [{ role: "assistant", content: `回复 ${id}` }],
    }));
    mocks.agentListSessions.mockResolvedValue(sessions.map(({ summary }) => summary));
    mocks.agentLoadSession.mockImplementation((_workId, _area, id) =>
      Promise.resolve(sessions.find((session) => session.summary.id === id)),
    );
    await click("Quill");
    const assistant = container.querySelector('aside[aria-label="Quill"]');
    expect(assistant?.querySelector("textarea")).toBeNull();
    expect(mocks.agentLoadSession).not.toHaveBeenCalled();
    const chooseSession = async (title: string) => {
      const button = Array.from(
        assistant?.querySelectorAll<HTMLButtonElement>("li button") ?? [],
      ).find((node) => node.querySelector("span[title]")?.getAttribute("title") === title);
      if (!button) throw new Error("找不到会话历史");
      await actAndFlush(() => button.click());
    };
    await chooseSession("alpha");
    expect(assistant?.querySelector('button[aria-label="选择模型"]')?.textContent).toBe(
      "deepseek-flash",
    );
    expect(assistant?.querySelector('button[aria-label="推理强度（Effort）"]')?.textContent).toBe(
      "低",
    );
    await click("返回会话历史");
    await chooseSession("beta");
    expect(assistant?.querySelector('button[aria-label="选择模型"]')?.textContent).toBe(
      "deepseek-v4-pro",
    );
    expect(assistant?.querySelector('button[aria-label="推理强度（Effort）"]')?.textContent).toBe(
      "高",
    );
    expect(assistant?.querySelector('[role="log"]')?.textContent).toContain("回复 beta");
    expect(assistant?.querySelector('[role="log"]')?.textContent).not.toContain("回复 alpha");
    await click("关闭Quill");
    await click("Quill");
    expect(assistant?.querySelector("textarea")).toBeNull();
  });

  it.each([
    ["deep_seek", "medium", false, false, "high"],
    ["deep_seek", "medium", false, true, "high"],
    ["open_ai", "max", false, false, "xhigh"],
    ["open_ai", "max", true, false, "max"],
  ] as const)("已有 %s 会话的 %s 档位与实际请求一致（原生：%s，续跑：%s）", async (
    provider, effort, native, resume, expected,
  ) => {
    const endpoint = provider === "open_ai" ? "https://api.openai.com/v1/chat/completions" : deepSeek.endpoint;
    const model = provider === "open_ai" ? "openai-test" : deepSeek.settings.model;
    mocks.getAgentSettings.mockResolvedValue([{
      ...deepSeek, endpoint, settings: { ...deepSeek.settings, provider, model },
    }]);
    let session: client.AgentSession = {
      summary: { id: "previous", title: "旧会话档位", updated_at: "2026-12-17" },
      preferences: { endpoint, model, effort, ...(native ? { native_effort: true } : {}) },
      messages: [{ role: resume ? "user" : "assistant", content: "上一轮" }],
      has_unanswered_user: resume,
    };
    mocks.agentListSessions.mockResolvedValue([session.summary]);
    mocks.agentLoadSession.mockImplementation(() => Promise.resolve(session));
    mocks.agentUpdateSession.mockImplementation(
      (_workId, _area, _id, update: { messages?: client.AgentMessage[] }) => {
        session = { ...session, messages: [...session.messages, ...(update.messages ?? [])] };
        return Promise.resolve(session);
      },
    );
    mocks.agentComplete.mockResolvedValue(JSON.stringify({ role: "assistant", content: "模拟回复" }));
    await click("Quill");
    await actAndFlush(() => {
      const item = container.querySelector<HTMLButtonElement>('aside#writing-assistant li button');
      expect(item?.textContent).toContain("旧会话档位");
      item?.click();
    });
    if (resume) await click("继续执行");
    else await sendAgentMessage("继续写");
    await vi.waitFor(() => expect(mocks.agentComplete).toHaveBeenCalled());
    expect(mocks.agentComplete.mock.calls[0]?.[1]).toEqual(expect.objectContaining({ effort: expected }));
    expect(session.preferences.effort).toBe(effort);
  });

  it("重新启动应用后分别恢复两个会话的权限和台账，不读取作品导入的授权", async () => {
    const u = (tokens:number)=>({requests:3,settled:3,reported:2,tokens,cached:90,cache_input:150,cache_samples:2,speed_output:60,speed_ms:2000,speed_estimates:0});
    const sessions = ["甲卷","乙卷"].map((title,i)=>({
      summary:{id:"restart-"+i,title,updated_at:"2026-12-21"},
      preferences:{endpoint:deepSeek.endpoint,model:"demo",effort:"default" as const},
      messages: [
        {role:"user" as const,content:"此前的正文"},
        {role:"assistant" as const,content:"第一轮已答"},
        {role:"user" as const,content:"排队的后记"},
        {role:"user" as const,content:"继续此前的后记", continue_turn: true},
        {role:"assistant" as const,content:"后记已答"},
      ],
      usage:u(i?300:700),
      round_usage:{"0":{...u(i?100:500),requests:1,settled:1,reported:1},
        "2":{...u(200),requests:2,settled:2,reported:1}},
    }));
    mocks.agentListSessions.mockResolvedValue(sessions.map(x=>x.summary));
    mocks.agentLoadSession.mockImplementation((_w,_a,id)=>Promise.resolve(sessions.find(s=>s.summary.id===id)));
    const open = async(title:string)=>{
      const b=Array.from(container.querySelectorAll<HTMLButtonElement>('#writing-assistant li button'))
        .find(x=>x.querySelector("span[title]")?.getAttribute("title")===title);
      expect(b).toBeTruthy(); await actAndFlush(()=>b!.click());
    };
    await click("Quill"); await open("甲卷"); await click("权限模式 · 严格模式"); await click("完全模式");
    await click("返回会话历史"); await open("乙卷");
    // Legacy sessions with no saved choice can follow this work's last selection.
    const p = container.querySelector<HTMLButtonElement>('button[aria-label^="权限模式 · "]')!;
    await actAndFlush(()=>p.click()); await click("自动模式");
    await actAndFlush(()=>root.unmount());
    resetAgentPermissions();
    root=createRoot(container);
    await actAndFlush(()=>root.render(<App/>)); await click("打开作品");
    await click("Quill"); await open("甲卷");
    expect(container.querySelector('button[aria-label="权限模式 · 完全模式"]')).not.toBeNull();
    const bar = container.querySelector('dl[aria-label="会话用量"]')!;
    expect(bar.closest("form")).toBeNull();
    expect(bar.previousElementSibling?.tagName).toBe("FORM");
    expect([...bar.querySelectorAll("dt")].map(n=>n.textContent)).toEqual(["生成速度","缓存命中","总 token"]);
    expect(bar.querySelector('[data-testid="session-rate"]')?.textContent).toBe("30.0 tok/s");
    expect(bar.querySelector('[data-testid="session-cache"]')?.textContent).toBe("60%");
    expect(bar.querySelector('[data-testid="session-total"]')?.textContent).toBe("≥ 0.0007 M");
    expect(bar.querySelector('[data-testid="session-total"]')?.parentElement?.title).toContain("至少 700 token");
    const receipts = [...container.querySelectorAll('[role="log"] [aria-label="本轮用量"]')];
    expect(receipts).toHaveLength(2);
    expect(receipts[0]?.closest("article")).toBeNull();
    expect(receipts[0]?.textContent).toBe("本轮用量 500 token");
    expect(receipts[0]?.previousElementSibling?.textContent).toContain("第一轮已答");
    expect(receipts[0]?.nextElementSibling?.textContent).toContain("排队的后记");
    expect(receipts[1]?.textContent).toContain("本轮用量 至少 200 token");
    expect(receipts[1]?.previousElementSibling?.textContent).toContain("后记已答");
    expect(receipts[1]?.nextElementSibling).toBeNull();
    const openPopover = async () => {
      const btn = container.querySelector<HTMLButtonElement>('button[aria-label^="上下文窗口使用率"]');
      expect(btn).toBeTruthy();
      await actAndFlush(() => btn!.click());
    };
    await openPopover();
    expect(container.querySelector('[data-testid="context-speed-value"]')?.textContent).toBe("30.0");
    expect(container.textContent).toContain("60%");
    expect(container.querySelector('[data-testid="session-usage-summary"]')?.textContent).toContain("至少 700 token");
    await click("返回会话历史"); await open("乙卷");
    expect(container.querySelector('button[aria-label="权限模式 · 自动模式"]')).not.toBeNull();
    expect(container.querySelector('[data-testid="session-total"]')?.textContent).toBe("≥ 0.0003 M");
    expect(container.textContent).not.toContain("本轮用量 500 token");
    await openPopover();
    expect(container.querySelector('[data-testid="session-usage-summary"]')?.textContent).toContain("至少 300 token");
    expect(container.textContent).not.toContain("至少 700 token");
  });

  it("生成期间可以排队、切换权限和立即追加，已排队内容在追加完成后继续", async () => {
    mockAgentConversation();
    mocks.agentComplete.mockImplementationOnce(() => new Promise<string>(() => {}))
      .mockResolvedValueOnce(JSON.stringify({ role: "assistant", content: "补充完成" }))
      .mockResolvedValueOnce(JSON.stringify({ role: "assistant", content: "排队完成" }));
    await click("Quill");
    await click("新对话");
    await sendAgentMessage("写序章");
    expect(container.querySelector('button[value="steer"],button[value="queue"]')).toBeNull();
    await sendAgentMessage("再写后记");
    expect(container.querySelector('aside form ol')?.textContent).toContain("再写后记");
    expect(mocks.agentComplete).toHaveBeenCalledTimes(1);
    await click("权限模式 · 严格模式");
    await click("自动模式");
    expect(container.querySelector('[aria-label="权限模式 · 自动模式"]')).toBeTruthy();
    await sendAgentMessage("用第一人称");
    expect(mocks.agentComplete).toHaveBeenCalledTimes(1);
    await click("立即追加：用第一人称");
    expect(mocks.agentComplete).toHaveBeenCalledTimes(3);
    expect(mocks.agentComplete.mock.calls[1]?.[0]).toContain("用第一人称");
    expect(mocks.agentComplete.mock.calls[1]?.[0]).not.toContain("再写后记");
    expect(mocks.agentComplete.mock.calls[2]?.[0]).toContain("再写后记");
    expect(mocks.agentComplete.mock.calls[2]?.[0]).toContain("补充完成");
  });

  it("会话历史可重命名、置顶、归档恢复和确认删除", async () => {
    const summaries = [
      { id: "first", title: "另一条会话", updated_at: "2026-12-17", pinned: false, archived: false },
      { id: "second", title: "章纲", updated_at: "2026-12-16", pinned: false, archived: false },
    ];
    mocks.agentListSessions.mockResolvedValue(summaries);
    mocks.agentManageSession.mockImplementation((_workId, _area, id, action: client.AgentSessionManagement) => {
      const summary = summaries.find((item) => item.id === id)!;
      if (action.action === "delete") {
        summaries.splice(summaries.indexOf(summary), 1);
        return Promise.resolve(null);
      }
      if (action.action === "rename") summary.title = action.title;
      if (action.action === "pin") summary.pinned = action.pinned;
      if (action.action === "archive") summary.archived = action.archived;
      return Promise.resolve({ ...summary });
    });
    await click("Quill");
    await click("管理会话：章纲");
    await click("重命名");
    await enterName("第一卷章纲");
    await click("保存");
    await click("管理会话：第一卷章纲");
    await click("置顶");
    const assistant = container.querySelector('aside[aria-label="Quill"]')!;
    const titles = () => [...assistant.querySelectorAll("li span[title]")].map((el) => el.textContent);
    expect(titles()).toEqual(["第一卷章纲", "另一条会话"]);
    await click("管理会话：第一卷章纲");
    await click("归档");
    expect(titles()).toEqual(["另一条会话"]);
    await click("已归档");
    expect(titles()).toEqual(["第一卷章纲"]);
    await click("管理会话：第一卷章纲");
    await click("移回进行中");
    expect(titles()).toEqual([]);
    await click("进行中");
    await click("管理会话：第一卷章纲");
    await click("删除");
    expect(titles()).toContain("第一卷章纲");
    await click("取消");
    expect(mocks.agentManageSession).toHaveBeenCalledTimes(4);
    await click("删除");
    await click("确认删除");
    expect(titles()).toEqual(["另一条会话"]);
    expect(mocks.agentManageSession).toHaveBeenLastCalledWith("1", "manuscript", "second", { action: "delete" });
  });

  it("模型菜单里的非选项点击不会关闭菜单，外部点击仍会关闭", async () => {
    await click("Quill");
    await click("新对话");
    await click("选择模型");
    const popup = () => container.querySelector('[role="group"][aria-label="选择模型"]');
    const heading = popup()?.querySelector("p");
    const option = popup()?.querySelector("button");
    expect(heading).not.toBeNull();
    await actAndFlush(() => {
      option?.dispatchEvent(new FocusEvent("focusout", { bubbles: true, relatedTarget: null }));
      heading?.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true }));
    });
    expect(popup()).not.toBeNull();
    await actAndFlush(() => container.querySelector("aside#writing-assistant textarea")?.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true })));
    expect(popup()).toBeNull();
  });

  it("已有会话切换服务商后保留历史并使用新地址发送", async () => {
    const gateway = {
      ...deepSeek,
      settings: { ...deepSeek.settings, id: "gateway", name: "写作网关", provider: "compatible",
        base_url: "https://gateway.example/v1", model: "gateway-model" },
      endpoint: "https://gateway.example/v1/chat/completions",
    } satisfies client.AgentSettingsStatus;
    mocks.getAgentSettings.mockResolvedValue([deepSeek, gateway]);
    mockAgentConversation();
    mocks.agentComplete.mockResolvedValue(JSON.stringify({ role: "assistant", content: "完成" }));
    await click("Quill");
    await click("新对话");
    await sendAgentMessage("旧问题");
    await click("选择模型");
    await click("gateway-model");
    await sendAgentMessage("新问题");
    expect(mocks.agentCreateSession).toHaveBeenCalledTimes(1);
    expect(mocks.agentComplete.mock.calls[1]?.[1]).toMatchObject({
      provider_id: "gateway", endpoint: gateway.endpoint, model: "gateway-model", effort: "default",
    });
    expect(JSON.stringify(mocks.agentComplete.mock.calls[1]?.[0])).toContain("旧问题");
  });

  it("新对话从不同服务商选择模型并应用 Effort 滑杆", async () => {
    const gateway = {
      ...deepSeek,
      settings: {
        ...deepSeek.settings,
        id: "gateway",
        name: "写作网关",
        provider: "compatible",
        base_url: "https://generativelanguage.googleapis.com/v1beta/openai",
        model: "google-alias",
      },
      endpoint: "https://generativelanguage.googleapis.com/v1beta/openai/chat/completions",
    } satisfies client.AgentSettingsStatus;
    mocks.getAgentSettings.mockResolvedValue([deepSeek, gateway]);
    await click("Quill");
    await click("新对话");
    expect(mocks.agentCreateSession).not.toHaveBeenCalled();
    await click("选择模型");
    expect(container.querySelector('[role="group"][aria-label="选择模型"]')?.textContent).toContain(
      "写作网关",
    );
    expect(container.querySelector('[role="group"][aria-label="写作网关"]')?.textContent).toContain(
      "google-alias",
    );
    await click("google-alias");
    await click("推理强度（Effort）");
    const slider = container.querySelector<HTMLInputElement>('aside form input[type="range"]');
    if (!slider) throw new Error("找不到推理强度滑杆");
    expect(container.textContent).not.toContain("极低");
    expect(container.querySelector('[title="xhigh"]')).not.toBeNull();
    await click("细读 · 中");
    expect(slider.value).toBe("2");
    expect(slider.getAttribute("aria-valuetext")).toBe("中 · 细读");
    expect(
      container.querySelector('aside form button[aria-label="推理强度（Effort）"]')?.textContent,
    ).toBe("默认");
    await actAndFlush(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(slider, "3");
      slider.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await click("应用");
    expect(
      container.querySelector('aside form button[aria-label="推理强度（Effort）"]')?.textContent,
    ).toBe("高");
    const input = container.querySelector<HTMLTextAreaElement>("aside form textarea");
    if (!input) throw new Error("找不到消息输入框");
    await actAndFlush(() => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set?.call(
        input,
        "继续写",
      );
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    mocks.agentCreateSession.mockRejectedValue(new Error("模拟会话创建失败"));
    await click("发送");
    expect(input.value).toBe("继续写");
    expect(mocks.agentCreateSession).toHaveBeenCalledExactlyOnceWith("1", "manuscript", {
      provider_id: "gateway",
      endpoint: gateway.endpoint,
      model: "google-alias",
      effort: "high",
    });
  });

  it("本地兼容网关随模型自动切换档位，不需要预先保存", async () => {
    mocks.getAgentSettings.mockResolvedValue([{
      ...deepSeek,
      settings: { ...deepSeek.settings, provider: "compatible", name: "relay",
        model: "gemini-helium", extra_models: ["workbuddy/minimax-m4"] },
      endpoint: "http://127.0.0.1:2048/v1/chat/completions",
    }]);
    await click("Quill");
    await click("新对话");
    await click("推理强度（Effort）");
    const menu = () => container.querySelector('[role="group"][aria-label="推理强度（Effort）"]');
    expect(menu()?.textContent).toContain("Google Gemini");
    expect(menu()?.querySelector('[title="high"]')).not.toBeNull();
    expect(menu()?.querySelector('[title="max"]')).toBeNull();
    await click("选择模型");
    await click("workbuddy/minimax-m4");
    await click("推理强度（Effort）");
    expect(menu()?.textContent).toContain("MiniMax");
    expect(menu()?.querySelector('[title="max"]')).not.toBeNull();
    expect(mocks.saveEffortOverride).not.toHaveBeenCalled();
  });

  it("档位由 API 厂商确定，网关自定义只影响当前模型", async () => {
    const gateway = {
      ...deepSeek,
      settings: {
        ...deepSeek.settings,
        id: "reasoning-gateway",
        name: "模型网关",
        provider: "compatible",
        model: "custom-alias",
        extra_models: ["custom-other"],
      },
      endpoint: "https://example.com/v1/chat/completions",
    } satisfies client.AgentSettingsStatus;
    const google = {
      ...gateway,
      settings: { ...gateway.settings, id: "google", name: "Google", model: "google-alias", extra_models: [] },
      endpoint: "https://generativelanguage.googleapis.com/v1beta/openai/chat/completions",
    } satisfies client.AgentSettingsStatus;
    mocks.getAgentSettings.mockResolvedValue([gateway, google]);
    await click("Quill");
    await click("新对话");
    await click("推理强度（Effort）");
    const menu = () => container.querySelector('[role="group"][aria-label="推理强度（Effort）"]');
    expect(menu()?.querySelector('[title="high"]')).toBeNull();
    const checkbox = Array.from(menu()?.querySelectorAll<HTMLInputElement>('input[type="checkbox"]') ?? [])
      .find((input) => input.parentElement?.textContent === "high");
    if (!checkbox) throw new Error("找不到自定义档位");
    await actAndFlush(() => {
      const details = menu()?.querySelector("details");
      if (details) details.open = true;
      checkbox.click();
    });
    mocks.saveEffortOverride.mockRejectedValueOnce(new Error("write failed"));
    await click("保存档位");
    expect(menu()?.querySelector('[role="alert"]')?.textContent).toContain("无法保存档位");
    expect(menu()?.querySelector('[title="high"]')).toBeNull();
    mocks.saveEffortOverride.mockResolvedValueOnce(null);
    mocks.getAgentSettings.mockResolvedValue([{
      ...gateway,
      settings: {
        ...gateway.settings,
        effort_overrides: [{ endpoint: gateway.endpoint, model: gateway.settings.model, levels: ["high"] }],
      },
    }, google]);
    await click("保存档位");
    expect(mocks.saveEffortOverride).toHaveBeenLastCalledWith(
      gateway.settings.id, gateway.endpoint, gateway.settings.model, ["high"],
    );
    await click("推理强度（Effort）");
    expect(menu()?.querySelector('[title="high"]')).not.toBeNull();
    await click("推敲 · 高");
    await click("应用");

    await click("选择模型");
    await click("custom-other");
    await click("推理强度（Effort）");
    expect(menu()?.querySelector('[title="high"]')).toBeNull();
    expect(menu()?.querySelector('[title="xhigh"]')).toBeNull();
    expect(menu()?.querySelector('[aria-pressed="true"]')?.getAttribute("title")).toBe("default");

    await click("选择模型");
    await click("custom-alias");
    await click("推理强度（Effort）");
    expect(menu()?.querySelector('[title="high"]')).not.toBeNull();
    const details = menu()?.querySelector("details");
    if (details) details.open = true;
    mocks.getAgentSettings.mockResolvedValue([gateway, google]);
    await click("恢复自动适配");
    expect(mocks.saveEffortOverride).toHaveBeenLastCalledWith(
      gateway.settings.id, gateway.endpoint, gateway.settings.model, null,
    );
    await click("推理强度（Effort）");
    expect(menu()?.querySelector('[title="high"]')).toBeNull();
    await click("选择模型");
    await click("google-alias");
    await click("推理强度（Effort）");
    expect(menu()?.querySelector('[title="medium"]')).not.toBeNull();
    expect(menu()?.querySelector('[title="none"]')).toBeNull();
    expect(menu()?.querySelector('[title="xhigh"]')).not.toBeNull();
  });

  it("切区后打开对应助手，并只加载该区域的会话历史（Before 设定与资料共用 Lore）", async () => {
    mocks.agentListSessions.mockImplementation((_workId, area: string) =>
      Promise.resolve([{ id: area, title: `历史 ${area}`, updated_at: "2026-11-24T12:00:00Z" }]),
    );

    for (const [tab, area, title] of [
      ["After", "manuscript", "Quill"],
      ["Vague", "outline", "Arc"],
      ["Before", "entry", "Lore"],
      ["全部资料", "entry", "Lore"],
      ["Forge", "board", "Atlas"],
      ["Tutorial", "guide", "Rubric"],
      ["After", "manuscript", "Quill"],
    ] as const) {
      await click(tab);
      expect(container.querySelector("aside#writing-assistant:not([hidden])")).toBeNull();
      await click(title);
      const assistant = container.querySelector(`aside[aria-label="${title}"]:not([hidden])`);
      expect(assistant?.querySelector("h2")?.textContent).toBe(title);
      expect(assistant?.querySelector("li span[title]")?.textContent).toBe(`历史 ${area}`);
      expect(mocks.agentListSessions).toHaveBeenLastCalledWith("1", area);
    }
  });

  it("Home 直接进入总领助手 Folio 并沿用旧历史，Preference 只保留作品偏好与角色说明", async () => {
    mocks.agentListSessions.mockResolvedValue([
      { id: "coordinator", title: "全书进度", updated_at: "2026-11-24T12:00:00Z" },
    ]);
    await click("Home");
    expect(
      container.querySelector('header button[title="Home · 全书"]')?.getAttribute("aria-pressed"),
    ).toBe("true");
    expect(
      container.querySelector('nav[aria-label="工作区分类"] button[aria-pressed="true"]'),
    ).toBeNull();
    const home = container.querySelector('aside[aria-label="Folio"]:not([hidden])');
    expect(home?.querySelector("textarea")).toBeTruthy();
    expect(home?.querySelector('[aria-label="展开助手"]')).toBeNull();
    expect(mocks.agentListSessions).toHaveBeenCalledExactlyOnceWith("1", "preference");
    await click("返回会话历史");
    expect(home?.textContent).toContain("全书进度");
    await click("Preference");
    expect(container.querySelector('button[aria-label="Folio"]')).toBeNull();
    expect(container.querySelector("#writing-assistant:not([hidden])")).toBeNull();
    expect(container.textContent).toContain("作品概况与总纲");
  });

  it("在设置通用页展示版本号、开关自动静默更新并支持手动检查与下载就绪", async () => {
    mocks.appCheckUpdate.mockResolvedValue({
      current_version: "1.0.0",
      latest_version: "1.1.0",
      has_update: true,
      release_url: "https://github.com/FifteenYouth/Zembla/releases/tag/v1.1.0",
      notes: "新功能",
      asset_name: "Zembla_1.1.0_x64-setup.exe",
      download_url: "https://objects.githubusercontent.com/setup.exe",
      blake3: "b".repeat(64),
      size: 2048,
      verified_manifest: true,
      staged: false,
    });
    await click("通用");
    expect(container.textContent).toContain("当前版本 v1.0.0");
    const autoSwitch = container.querySelector<HTMLButtonElement>('button[aria-label="自动检查并静默更新"]');
    expect(autoSwitch?.getAttribute("aria-checked")).toBe("true");
    await click("检查更新");
    expect(mocks.appDownloadUpdate).toHaveBeenCalledOnce();
    expect(container.textContent).toContain("新版本 v1.1.0 已就绪");
    expect(container.textContent).toContain("立即静默更新并重启");
  });

  it("在 Arc 真正派出两个子 Agent 和一个孙任务；Preference 能看树，Papyrus 可改要求并发回同一节点", async () => {
    mockAgentConversation();
    const ok=(content:string)=>JSON.stringify({role:"assistant",content});
    let finish: ((s:string)=>void)|undefined;
    mocks.agentComplete.mockImplementation(async (raw:string)=>{
      const p=JSON.parse(raw) as {messages:{role:string;content:string}[];tools:{function:{name:string}}[]};
      const first=p.messages.find(m=>m.role==="user")!.content;
      const last=p.messages.at(-1)!;
      if(last.role==="tool") return ok("已核对所属子任务的结论");
      if (first.includes("重新评估最终章")) return ok("重评仅在叶子执行");
      if (first.includes("查伏笔落点")) {
        if (p.messages.some(m=>String(m.content).includes("改查第三章"))) {
          expect(p.tools.some(t=>t.function.name==="delegate_agents")).toBe(false);return ok("第三章已复核");
        }
        return new Promise<string>(r=>{finish=r;});
      }
      if (first.includes("整理伏笔支线")) return agentToolReply("delegate_agents",{tasks:[{name:"查证员",task:"查伏笔落点"}]});
      if (first.includes("核对第二幕")) return ok("第二幕测读完成");
      return agentToolReply("delegate_agents",{tasks:[{name:"伏笔组",task:"整理伏笔支线"},{name:"节奏组",task:"核对第二幕"}]});
    });
    await click("Vague");await click("Arc");await click("新对话");await click("权限模式 · 严格模式");await click("完全模式");
    await sendAgentMessage("把大纲交给两个助手处理");
    expect(finish).toBeTypeOf("function");
    await click("Papyrus · 子 Agent");
    const papyrus=()=>container.querySelector<HTMLElement>('section[aria-label="Papyrus 子 Agent"]');
    expect(papyrus()?.textContent).toContain("3 个子 Agent");
    const parent=papyrus()?.querySelector('li:has(>button[aria-label="设置子 Agent：伏笔组"])');
    const leaf=parent?.querySelector('li:has(>button[aria-label="设置子 Agent：查证员"])');
    expect(leaf?.getAttribute("data-parent-id")).toBe(parent?.getAttribute("data-agent-id"));
    const leafId=leaf?.getAttribute("data-agent-id");expect(leafId).toBeTruthy();
    await click("设置子 Agent：查证员");
    const setText=async(area:HTMLTextAreaElement,value:string)=>actAndFlush(()=>{
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,"value")!.set!.call(area,value);
      area.dispatchEvent(new Event("input",{bubbles:true}));
    });
    await setText(papyrus()!.querySelector("textarea")!, "改查第三章");
    await actAndFlush(()=>papyrus()!.querySelector<HTMLInputElement>('input[type="checkbox"]')!.click());
    await click("应用设置");await actAndFlush(()=>finish!(ok("旧范围初稿")));
    expect(papyrus()?.textContent).toContain("第三章已复核");
    await click("Preference");
    const nav=container.querySelector('nav[aria-label="助手分工"]')!;
    expect(nav.querySelector('[aria-label="Agent 数量"]')?.textContent).toContain("共 9 个 Agent");
    expect(nav.querySelectorAll("li[data-agent-id]")).toHaveLength(3);
    const map=container.querySelector('section[aria-label="当前作品 Agent 关系图"]')!;
    expect(map.textContent).toContain("当前 9 个");
    expect(map.querySelector(`li[data-node="${parent?.getAttribute("data-agent-id")}"] li[data-node="${leafId}"]`)).toBeTruthy();
    await click("设置子 Agent：查证员");await click("打开所属会话继续委派");
    expect(papyrus()?.querySelector(`[data-agent-id="${leafId}"] > button`)?.getAttribute("aria-expanded")).toBe("true");
    const before=mocks.agentComplete.mock.calls.length;
    const task=Array.from(papyrus()!.querySelectorAll("label")).find(l=>l.textContent?.includes("给它新任务"))!.querySelector("textarea")!;
    await setText(task,"重新评估最终章");await click("发送给这个 Agent");
    expect(mocks.agentComplete.mock.calls).toHaveLength(before+1);
    expect(papyrus()?.querySelectorAll("li[data-agent-id]")).toHaveLength(3);
    expect(papyrus()?.querySelector(`[data-agent-id="${leafId}"]`)?.textContent).toContain("重评仅在叶子执行");
    expect(container.querySelector("#writing-assistant")?.textContent).not.toContain("/papyrus ");
    expect(container.querySelector("#writing-assistant")?.textContent).not.toContain(leafId!);
  });

  it("从偏好左栏进入对应助手会话", async () => {
    await click("Preference");
    const names = container.querySelectorAll<HTMLButtonElement>('nav[aria-label="助手分工"] button');
    const quill = Array.from(names).find((button) => button.textContent?.includes("Quill"));
    expect(quill).toBeDefined();
    await actAndFlush(() => quill?.click());
    expect(container.querySelector('aside[aria-label="Quill"] textarea')).not.toBeNull();
  });

  it("分区助手在新对话中介绍自己的职责，只有 Folio 提供整理入口", async () => {
    for (const [tab, name, duty] of [
      ["After", "Quill", "正文"],
      ["Vague", "Arc", "大纲"],
      ["Before", "Lore", "设定"],
      ["Forge", "Atlas", "工作台"],
      ["Tutorial", "Rubric", "指南"],
    ] as const) {
      await click(tab);
      await click(name);
      await click("新对话");
      const log = container.querySelector('aside#writing-assistant:not([hidden]) [role="log"]');
      expect(log?.querySelector("h3")?.textContent).toBe(`你好，我是 ${name}。`);
      expect(log?.querySelector("p")?.textContent).toContain(duty);
      expect(log?.textContent).not.toContain("/organize");
    }
  });

  it.each([
    ["从灵感开始创作", "我想从一个灵感开始创作"],
    ["整理已有作品", "/organize "],
  ])("Folio 欢迎页的「%s」只预填并聚焦输入框", async (label, draft) => {
    await click("Home");
    const home = container.querySelector('aside[aria-label="Folio"]:not([hidden])');
    const log = home?.querySelector('[role="log"]');
    expect(log?.textContent).toContain("你好，我是 Folio。");
    expect(log?.textContent).toContain("/organize");
    const actions = Array.from(log?.querySelectorAll("button") ?? []);
    expect(actions).toHaveLength(2);
    const action = actions.find((button) => button.textContent?.includes(label));
    expect(action).toBeDefined();
    await actAndFlush(() => action?.click());
    const input = home?.querySelector("textarea");
    expect(input?.value).toContain(draft);
    expect(document.activeElement).toBe(input);
    expect(log?.querySelector("button")).toBeNull();
    expect(mocks.agentCreateSession).not.toHaveBeenCalled();
    expect(mocks.agentComplete).not.toHaveBeenCalled();
    expect(mocks.agentOrganizeInventory).not.toHaveBeenCalled();
    expect(mocks.agentOrganizeRead).not.toHaveBeenCalled();
    expect(mocks.agentOrganizeApply).not.toHaveBeenCalled();
  });

  it("Folio 从加号整理旧稿，调整建议并核对路径后才移动", async () => {
    mockAgentConversation();
    const base = "a".repeat(64);
    mocks.agentOrganizeInventory.mockResolvedValue([
      { path: "第一卷/旧稿.md", base_hash: base },
      { path: "第一卷/番外.md", base_hash: base },
      { path: "笔记.txt", base_hash: base },
    ]);
    mocks.agentOrganizeApply.mockResolvedValue(null);
    mocks.agentOrganizeRead
      .mockResolvedValueOnce({ text: "雪落在她的肩上。", warning: null })
      .mockResolvedValueOnce({ text: "他把最后一封信放进火里。", warning: null })
      .mockResolvedValueOnce({ text: "参考资料索引", warning: null });
    mocks.agentComplete.mockResolvedValue(JSON.stringify({
      role: "assistant",
      content: JSON.stringify({
        summary: "按卷归入正文，笔记保留原位。",
        suggestions: [
          { id: 0, target: "manuscript", reason: "雪中的叙事场景" },
          { id: 1, target: "manuscript", reason: "烧信的叙事场景" },
          { id: 2, target: "skip", reason: "按作者要求保留索引" },
        ],
      }),
    }));
    await click("Home");
    await click("添加附件或引用");
    const menu = document.querySelector('[role="menu"][aria-label="添加附件或引用"]');
    expect(menu?.textContent).toContain("/compact");
    const organize = Array.from(menu?.querySelectorAll("button") ?? []).find(
      (item) => item.textContent?.includes("/organize"),
    );
    expect(organize).toBeTruthy();
    await actAndFlush(() => organize?.click());
    expect(container.querySelector<HTMLTextAreaElement>("#writing-assistant textarea")?.value).toBe("/organize ");
    expect(mocks.agentOrganizeInventory).not.toHaveBeenCalled();
    await sendAgentMessage("/organize 笔记留在原位");
    expect(mocks.agentOrganizeInventory).toHaveBeenCalledWith("1");
    expect(mocks.agentOrganizeRead).toHaveBeenCalledTimes(3);
    expect(mocks.agentOrganizeRead).toHaveBeenCalledWith("1", { path: "第一卷/旧稿.md", base_hash: base });
    const payload = String(mocks.agentComplete.mock.calls[0]?.[0]);
    expect(payload).toContain("雪落在她的肩上。");
    expect(payload).toContain("他把最后一封信放进火里。");
    expect(payload).toContain("参考资料索引");
    expect(payload).toContain("旧稿.md");
    expect(payload).toContain("笔记留在原位");
    expect(payload).not.toContain(base);
    expect(JSON.parse(payload)).toMatchObject({ tools: [] });
    expect(mocks.agentOrganizeApply).not.toHaveBeenCalled();
    await click("逐个设置分区");
    const excluded = container.querySelector<HTMLSelectElement>('select[aria-label="目标分区 · 第一卷/番外.md"]');
    if (!excluded) throw new Error("未显示逐篇整理选项");
    await actAndFlush(() => {
      excluded.value = "skip";
      excluded.dispatchEvent(new Event("change", { bubbles: true }));
    });
    const field = container.querySelector<HTMLSelectElement>('select[aria-label="目标分区 · 第一卷/旧稿.md"]');
    if (!field) throw new Error("缺少整理分区选择");
    await actAndFlush(() => {
      field.value = "outline";
      field.dispatchEvent(new Event("change", { bubbles: true }));
    });
    await click("预览移动清单");
    expect(container.textContent).toContain("大纲/第一卷/旧稿.md");
    expect(mocks.agentOrganizeApply).not.toHaveBeenCalled();
    await click("确认移动 1 个文件");
    expect(mocks.agentOrganizeApply).toHaveBeenCalledExactlyOnceWith("1", [
      { source: "第一卷/旧稿.md", destination: "大纲/第一卷/旧稿.md", base_hash: base },
    ]);
    expect(container.textContent).toContain("已按你的确认移动 1 个旧文档");
  });

  it("Folio 输入斜杠显示整理，模型越界编号不会产生可执行清单", async () => {
    mockAgentConversation();
    mocks.agentOrganizeInventory.mockResolvedValue([{ path: "散稿.md", base_hash: "b".repeat(64) }]);
    mocks.agentOrganizeRead.mockResolvedValueOnce({ text: "旧文稿内容", warning: null });
    mocks.agentComplete.mockResolvedValue(JSON.stringify({
      role: "assistant",
      content: JSON.stringify({ summary: "整理", suggestions: [{ id: 88, target: "entry", reason: "设定" }] }),
    }));
    await click("Home");
    const input = container.querySelector("aside#writing-assistant textarea");
    if (!input) throw new Error("缺少输入框");
    await actAndFlush(() => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set?.call(input, "/");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(container.querySelector('[role="listbox"][aria-label="快捷 /指令"]')?.textContent).toContain("/organize");
    await sendAgentMessage("/organize");
    expect(container.textContent).toContain("无法生成有效的整理建议");
    expect(container.textContent).not.toContain("预览移动清单");
    expect(mocks.agentOrganizeApply).not.toHaveBeenCalled();
  });

  it("Home 目录能跨区打开同名文稿，保存失败时不能离开编辑器", async () => {
    await click("Home");
    const tree = container.querySelector('aside[aria-label="Home"] nav');
    expect(tree?.querySelectorAll("section")).toHaveLength(6);
    await click("正文/第二卷");
    await click(secondDraft);
    expect(useEditorStore.getState().activePath).toBe(secondDraft);
    expect(
      container.querySelector('button[title="After · 正文"]')?.getAttribute("aria-pressed"),
    ).toBe("true");
    registerEditorContentGetter(() => "正在修改第二卷");
    await actAndFlush(() => useEditorStore.getState().markDirtyFromEditor());
    mocks.saveFile.mockRejectedValue(new Error("磁盘忙"));
    await click("Home");
    expect(useEditorStore.getState()).toMatchObject({ activePath: secondDraft, dirty: true });
    expect(container.querySelector("#writing-assistant:not([hidden])")).toBeNull();
  });

  it("展开再收回助手时保持文稿挂载、未保存状态和对话草稿", async () => {
    await click("正文/第一卷");
    await click(firstDraft);
    await click("Quill");
    await click("新对话");
    const input = container.querySelector<HTMLTextAreaElement>("#writing-assistant textarea")!;
    registerEditorContentGetter(() => "暂未保存的段落");
    await actAndFlush(() => {
      useEditorStore.getState().markDirtyFromEditor();
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set?.call(
        input,
        "尚未发送",
      );
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await click("展开助手");
    expect(container.querySelector('nav[aria-label="工作区分类"]')).toBeTruthy();
    await click("收回助手");
    expect(container.querySelector("#writing-assistant textarea")).toBe(input);
    expect(input.value).toBe("尚未发送");
    expect(useEditorStore.getState()).toMatchObject({ activePath: firstDraft, dirty: true });
    expect(mocks.openFile).toHaveBeenCalledTimes(1);
    expect(mocks.saveFile).not.toHaveBeenCalled();
  });

  it("同区会话与 Home 可同时生成，关闭面板和切区后回复仍按原会话写回", async () => {
    const sessions = new Map<string, client.AgentSession>();
    const finish: ((content: string) => void)[] = [];
    mocks.agentCreateSession.mockImplementation(
      (_work, area: string, preferences: client.AgentSession["preferences"]) => {
        const id = area + "-" + sessions.size;
        const summary = { id, title: id, updated_at: "2026-11-24T12:00:00Z" };
        const session = { summary, preferences, messages: [] };
        sessions.set(id, session);
        return Promise.resolve(session);
      },
    );
    mocks.agentListSessions.mockImplementation((_work, area: string) =>
      Promise.resolve(
        [...sessions.values()].filter((s) => s.summary.id.startsWith(area)).map((s) => s.summary),
      ),
    );
    mocks.agentLoadSession.mockImplementation((_work, _area, id: string) =>
      Promise.resolve(sessions.get(id)),
    );
    mocks.agentUpdateSession.mockImplementation(
      (_work, area: string, id: string, update: { messages: client.AgentMessage[] }) => {
        const session = sessions.get(id)!;
        if (!id.startsWith(area)) throw new Error("对话归属错误");
        const next = { ...session, messages: [...session.messages, ...update.messages] };
        sessions.set(id, next);
        return Promise.resolve(next);
      },
    );
    mocks.agentComplete.mockImplementation(
      () =>
        new Promise<string>((resolve) => {
          finish.push((content) => resolve(JSON.stringify({ role: "assistant", content })));
        }),
    );
    await click("Quill");
    await click("新对话");
    await sendAgentMessage("第一章");
    await click("返回会话历史");
    await click("新对话");
    await sendAgentMessage("第二章");
    await click("关闭Quill");
    await click("Home");
    await sendAgentMessage("全书");
    expect(finish).toHaveLength(3);
    await actAndFlush(() => finish[1]!("第二章反馈"));
    await actAndFlush(() => finish[0]!("第一章反馈"));
    expect(container.querySelector("#writing-assistant")?.textContent).not.toContain("章反馈");
    await click("After");
    await actAndFlush(() => finish[2]!("全书反馈"));
    const transcripts = [...sessions.values()].map((session) =>
      session.messages.map((m) => m.content),
    );
    expect(transcripts).toEqual([
      ["第一章", "第一章反馈"],
      ["第二章", "第二章反馈"],
      ["全书", "全书反馈"],
    ]);
    await click("Quill");
    const first = container.querySelector<HTMLButtonElement>(
      '#writing-assistant li button:has(span[title="manuscript-0"])',
    );
    expect(first).toBeTruthy();
    await actAndFlush(() => first?.click());
    const log = container.querySelector('#writing-assistant [role="log"]');
    expect(log?.textContent).toContain("第一章反馈");
    expect(log?.textContent).not.toContain("第二章反馈");
  });

  it("后台会话的写入按顺序执行，并保留各自发起时的分区", async () => {
    const sessions = new Map<string, client.AgentSession>();
    mocks.agentCreateSession.mockImplementation(
      (_work, area: string, preferences: client.AgentSession["preferences"]) => {
        const session = {
          summary: { id: area, title: null, updated_at: "2026-11-24T12:00:00Z" },
          preferences,
          messages: [],
        };
        sessions.set(area, session);
        return Promise.resolve(session);
      },
    );
    mocks.agentUpdateSession.mockImplementation(
      (_work, _area, id: string, update: { action: string; messages?: client.AgentMessage[]; records?: client.AgentRecoveryRecord[] }) => {
        const session = sessions.get(id);
        if (!session) throw new Error("找不到测试会话");
        const next = update.action === "recovery"
          ? { ...session, recovery: update.records ?? [] }
          : { ...session, messages: [...session.messages, ...(update.messages ?? [])] };
        sessions.set(id, next);
        return Promise.resolve(next);
      },
    );

    const reply: ((content: string) => void)[] = [];
    const holdReply = () => new Promise<string>((resolve) => reply.push(resolve));
    mocks.agentComplete
      .mockImplementationOnce(holdReply)
      .mockImplementationOnce(holdReply)
      .mockResolvedValue(JSON.stringify({ role: "assistant", content: "已完成。" }));
    const manuscriptPath = "正文/新章节.md";
    const outlinePath = "大纲/新计划.md";
    mocks.agentProposeChange
      .mockResolvedValueOnce({
        id: "manuscript-change",
        kind: "create",
        path: manuscriptPath,
        before: null,
        after: "正文内容",
      })
      .mockResolvedValueOnce({
        id: "outline-change",
        kind: "create",
        path: outlinePath,
        before: null,
        after: "大纲内容",
      });
    let completeFirstWrite!: (path: string) => void;
    const firstWrite = new Promise<string>((resolve) => {
      completeFirstWrite = resolve;
    });
    mocks.agentApplyChange.mockReturnValueOnce(firstWrite).mockResolvedValueOnce(outlinePath);

    await click("Quill");
    await click("新对话");
    await click("权限模式 · 严格模式");
    await click("完全模式");
    await sendAgentMessage("新建一章正文");
    await click("Vague");
    await click("Arc");
    await click("新对话");
    await sendAgentMessage("新建一篇大纲");
    expect(reply).toHaveLength(2);

    await actAndFlush(() =>
      reply[0]?.(agentToolReply("propose_create_file", { name: "新章节.md", content: "正文内容" })),
    );
    await actAndFlush(() =>
      reply[1]?.(agentToolReply("propose_create_file", { name: "新计划.md", content: "大纲内容" })),
    );
    expect(mocks.agentProposeChange).toHaveBeenCalledTimes(2);
    expect(mocks.agentApplyChange).toHaveBeenCalledExactlyOnceWith("1", "manuscript", "manuscript-change", {
      kind: "write",
    });

    await actAndFlush(() => completeFirstWrite(manuscriptPath));
    expect(mocks.agentApplyChange.mock.calls).toEqual([
      ["1", "manuscript", "manuscript-change", { kind: "write" }],
      ["1", "outline", "outline-change", { kind: "write" }],
    ]);
  });

  it("待审批的会话留在后台，返回后只执行明确允许的那项操作", async () => {
    mockAgentConversation();
    mocks.agentComplete
      .mockResolvedValueOnce(agentToolReply("list_files", {}))
      .mockResolvedValueOnce(JSON.stringify({ role: "assistant", content: "已完成目录核查" }));
    mocks.agentListFiles.mockResolvedValue([firstDraft]);
    await click("Quill");
    await click("新对话");
    await sendAgentMessage("帮我查看正文目录");
    await click("返回会话历史");
    await click("新对话");
    expect(container.querySelector("#writing-assistant")?.textContent).not.toContain("允许一次");
    await click("Home");
    await click("After");
    await click("Quill");
    const pending = container.querySelector<HTMLButtonElement>("#writing-assistant li button");
    expect(pending?.textContent).toContain("待处理");
    expect(mocks.agentListFiles).not.toHaveBeenCalled();
    await actAndFlush(() => pending?.click());
    await click("允许一次");
    expect(mocks.agentListFiles).toHaveBeenCalledTimes(1);
    expect(container.querySelector('#writing-assistant [role="log"]')?.textContent).toContain(
      "已完成目录核查",
    );
  });

  it("就地展开同名旧稿并保存到所选原路径", async () => {
    const navigation = container.querySelector('nav[aria-label="工作区分类"]');
    expect(
      Array.from(
        navigation?.querySelectorAll("button[aria-pressed]") ?? [],
        (item) => item.textContent,
      ),
    ).toEqual(["After", "Vague", "Before", "Forge", "Tutorial", "Preference"]);
    const headerHome = container.querySelector('header button[title="Home · 全书"]');
    expect(headerHome?.textContent).toBe("Home");
    expect(headerHome?.getAttribute("aria-pressed")).toBe("false");
    const outlineIcon = navigation?.querySelector('button[title="Vague · 大纲"] svg');
    const manuscriptIcon = navigation?.querySelector('button[title="After · 正文"] svg');
    expect(outlineIcon?.getAttribute("width")).toBe("20");
    expect(manuscriptIcon).not.toBeNull();
    expect(outlineIcon?.innerHTML).not.toBe(manuscriptIcon?.innerHTML);
    expect(container.querySelector('[role="tree"]')).toBeNull();
    expect(container.textContent).not.toMatch(/作品结构|版本树/);

    await click("Vague");
    await click("大纲/_大纲.md");
    expect(container.querySelector('main [aria-label^="切换编辑与源码模式"]')).not.toBeNull();

    await click("After");
    expect(container.textContent).not.toContain("_大纲.md");
    expect(container.textContent).toContain("第一卷");
    expect(container.textContent).toContain("第二卷");
    expect(container.querySelector(`button[aria-label="${secondDraft}"]`)).toBeNull();
    await click("正文/第二卷");
    await click(secondDraft);
    expect(mocks.openFile).toHaveBeenLastCalledWith(secondDraft);

    registerEditorContentGetter(() => "只修改第二卷。");
    await actAndFlush(() => useEditorStore.getState().markDirtyFromEditor());
    await click("正文/第一卷");
    await click(firstDraft);
    expect(mocks.saveFile).toHaveBeenCalledWith(secondDraft, "只修改第二卷。", "hash-v1", "auto");
    expect(mocks.openFile).toHaveBeenLastCalledWith(firstDraft);
  });

  it("使用独立根目录图标，右键按条目类型显示操作", async () => {
    const manuscriptRoot = container.querySelector<HTMLButtonElement>(
      'section[aria-label="正文"] button',
    );
    if (!manuscriptRoot) throw new Error("找不到正文根目录");
    expect(manuscriptRoot.querySelector(".lucide-book-open-text")).not.toBeNull();
    const rootMenu = await openFileMenu(manuscriptRoot);
    expect(
      Array.from(rootMenu.querySelectorAll('[role="menuitem"]'), (item) => item.textContent),
    ).toEqual(["新建文稿", "新建文件夹"]);
    await actAndFlush(() => {
      document.activeElement?.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
      );
    });
    expect(document.body.contains(rootMenu)).toBe(false);
    expect(document.activeElement).toBe(manuscriptRoot);

    const parent = manuscriptFolders[0];
    if (!parent) throw new Error("缺少测试文件夹路径");
    const folder = container.querySelector<HTMLButtonElement>(`button[aria-label="${parent}"]`);
    if (!folder) throw new Error("找不到子文件夹");
    expect(folder.querySelector(".lucide-folder")).not.toBeNull();
    const folderMenu = await openFileMenu(folder);
    expect(
      Array.from(folderMenu.querySelectorAll('[role="menuitem"]'), (item) => item.textContent),
    ).toEqual(["新建文稿", "新建文件夹", "删除文件夹"]);
    await actAndFlush(() => {
      folderMenu.querySelector<HTMLButtonElement>('button[role="menuitem"]')?.click();
    });
    expect(container.querySelector("aside form")?.textContent).toContain(parent);
    await click("取消");

    const file = container.querySelector<HTMLButtonElement>(`button[aria-label="${firstDraft}"]`);
    if (!file) throw new Error("找不到展开的文稿");
    const fileMenu = await openFileMenu(file);
    expect(
      Array.from(fileMenu.querySelectorAll('[role="menuitem"]'), (item) => item.textContent),
    ).toEqual(["删除文件"]);
    expect(mocks.trashWorkEntry).not.toHaveBeenCalled();
    await actAndFlush(() => {
      file.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true }));
    });
    expect(document.body.contains(fileMenu)).toBe(false);

    await click("Vague");
    expect(container.querySelector('section[aria-label="大纲"] .lucide-list-tree')).not.toBeNull();
  });

  it("收起导航栏后保留原活动栏和区域切换", async () => {
    await click("收起文件树");
    expect(container.querySelector('aside[aria-label="After"]')?.getAttribute("aria-hidden")).toBe(
      "true",
    );
    await click("Vague");
    expect(container.querySelector('nav button[aria-pressed="true"]')?.textContent).toBe("Vague");
    await click("显示或隐藏作品目录");
    expect(container.querySelector('aside[aria-label="Vague"]')?.getAttribute("aria-hidden")).toBe(
      "false",
    );
    expect(container.querySelector('button[aria-label="大纲/_大纲.md"]')).not.toBeNull();
  });

  it("侧栏不显示作品名并在双栏设置页切换模型配置和全局配色", async () => {
    mocks.testAgentConnection.mockResolvedValue("OK");
    const sidebar = container.querySelector('aside[aria-label="After"]');
    expect(sidebar?.querySelector("strong")).toBeNull();
    expect(sidebar?.textContent).not.toContain("本地作品 · 只在你的磁盘上");

    const dialog = container.querySelector("dialog");
    if (!dialog) throw new Error("找不到设置页");
    // jsdom 暂未实现原生对话框的打开和关闭方法。
    dialog.showModal = () => {
      dialog.open = true;
    };
    dialog.close = () => {
      dialog.open = false;
    };

    await click("收起文件树");
    await click("设置");
    expect(dialog.open).toBe(true);
    const categories = dialog.querySelector('nav[aria-label="设置分类"]');
    expect(categories?.querySelector('[aria-current="page"]')?.textContent).toBe("模型配置");
    expect(dialog.querySelector("section:not([hidden]) h3")?.textContent).toBe("模型配置");
    expect(dialog.querySelector('select[name="provider"]')).not.toBeNull();
    expect(dialog.querySelector('input[name="endpoint"]')).not.toBeNull();
    expect(dialog.querySelector('[aria-label="API Key 状态"]')?.textContent).toContain("已录入");
    await click("测试连接");
    expect(dialog.querySelector('[aria-label="连接输出"]')?.textContent).toContain("OK");
    await click("模型列表");
    const model = dialog.querySelector<HTMLSelectElement>('select[name="model"]');
    const manual = [...dialog.querySelectorAll<HTMLInputElement>("label input")].find(
      (input) => input.closest("label")?.textContent === "手动添加模型 ID",
    );
    if (!model || !manual) throw new Error("找不到模型设置");
    await actAndFlush(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(
        manual,
        "my-demo-model",
      );
      manual.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await click("添加模型");
    await actAndFlush(() => {
      model.value = "my-demo-model";
      model.dispatchEvent(new Event("change", { bubbles: true }));
    });

    await click("配色");
    expect(categories?.querySelector('[aria-current="page"]')?.textContent).toBe("配色");
    expect(dialog.querySelectorAll("section[id]:not([hidden])")).toHaveLength(1);
    const darkPalette = dialog.querySelector<HTMLInputElement>(
      'section:not([hidden]) input[value="iris"]',
    );
    expect(darkPalette?.checked).toBe(false);
    await actAndFlush(() => darkPalette?.click());
    expect(darkPalette?.checked).toBe(true);
    expect(dialog.querySelectorAll('input[type="radio"]')).toHaveLength(6);
    expect(document.documentElement.dataset.theme).toBe("iris");
    expect(mocks.setTheme).toHaveBeenCalledExactlyOnceWith("iris");

    await click("模型配置");
    expect(dialog.querySelector("section:not([hidden]) h3")?.textContent).toBe("模型配置");
    expect(model.value).toBe("my-demo-model");

    await click("关闭设置");
    expect(dialog.open).toBe(false);
  });

  it("连续切换时立即应用最后选择，并在上次写入结束后保存", async () => {
    let finish: (() => void) | undefined;
    mocks.setTheme.mockReturnValueOnce(
      new Promise<void>((resolve) => {
        finish = resolve;
      }),
    );
    await act(async () => {
      const { choose } = useThemeStore.getState();
      const saving = choose("iris");
      await choose("glacier");
      await choose("bamboo");
      expect(document.documentElement.dataset.theme).toBe("bamboo");
      expect(mocks.setTheme).toHaveBeenCalledTimes(1);
      finish?.();
      await saving;
    });
    expect(mocks.setTheme.mock.calls).toEqual([["iris"], ["bamboo"]]);
    expect(useThemeStore.getState().saving).toBe(false);
  });

  it("启动恢复本机配色，保存失败时恢复之前的主题并提示", async () => {
    mocks.getTheme.mockResolvedValue("lagoon");
    await act(async () => useThemeStore.getState().initialize());
    expect(document.documentElement.dataset.theme).toBe("lagoon");
    mocks.setTheme.mockRejectedValueOnce(new Error("write failed"));
    await act(async () => useThemeStore.getState().choose("bamboo"));
    expect(document.documentElement.dataset.theme).toBe("lagoon");
    expect(useThemeStore.getState().error).toContain("未能保存");
  });

  it("新服务商缺少名称时返回连接页并标记出错的输入框", async () => {
    const dialog = container.querySelector("dialog");
    if (!dialog) throw new Error("找不到设置页");
    dialog.showModal = () => {
      dialog.open = true;
    };
    await click("设置");
    await click("添加服务商");
    await click("高级设置");
    await click("保存模型配置");
    const invalid = dialog.querySelector(
      "[data-provider-panel]:not([hidden]) input[aria-invalid=true]",
    );
    expect(invalid).not.toBeNull();
    expect(document.activeElement).toBe(invalid);
    expect(dialog.querySelector('[role="alert"]')?.textContent).toContain("请输入服务商显示名称");
    expect(mocks.saveAgentSettings).not.toHaveBeenCalled();
  });

  it("新建独立服务商后获取模型和保存高级参数，原有服务商仍可打开", async () => {
    const baseUrl = "https://example.com/v1";
    const apiKey = "test-placeholder";
    mocks.saveAgentKey.mockResolvedValue({
      endpoint: `${baseUrl}/chat/completions`,
      has_key: true,
    });
    mocks.discoverAgentModels.mockResolvedValue(["writing-demo"]);
    mocks.saveAgentSettings.mockImplementation((settings: client.AgentSettings) =>
      Promise.resolve({
        settings,
        endpoint: `${baseUrl}/chat/completions`,
        has_key: true,
        key_required: true,
      }),
    );

    const dialog = container.querySelector("dialog");
    if (!dialog) throw new Error("找不到模型配置");
    dialog.showModal = () => {
      dialog.open = true;
    };
    await click("收起文件树");
    await click("设置");
    await click("添加服务商");
    const panel = dialog.querySelector("[data-provider-panel]:not([hidden])");
    const endpoint = panel?.querySelector<HTMLInputElement>('input[name="endpoint"]');
    const key = panel?.querySelector<HTMLInputElement>('input[type="password"]');
    const name = [...(panel?.querySelectorAll<HTMLInputElement>("label input") ?? [])].find(
      (input) => input.closest("label")?.textContent === "显示名称",
    );
    if (!panel || !endpoint || !key || !name) throw new Error("找不到新增服务商表单");
    await actAndFlush(() => {
      const value = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value");
      value?.set?.call(endpoint, baseUrl);
      endpoint.dispatchEvent(new Event("input", { bubbles: true }));
      value?.set?.call(name, "写作网关");
      name.dispatchEvent(new Event("input", { bubbles: true }));
    });
    key.value = apiKey;
    await click("保存密钥");

    const profileId: unknown = mocks.saveAgentKey.mock.calls[0]?.[0];
    if (typeof profileId !== "string") throw new Error("没有生成独立的服务商 ID");
    expect(profileId).not.toBe("legacy");
    expect(mocks.saveAgentKey).toHaveBeenCalledExactlyOnceWith(
      profileId,
      "compatible",
      baseUrl,
      apiKey,
    );
    expect(key.value).toBe("");
    expect(mocks.saveAgentSettings).not.toHaveBeenCalled();
    expect(panel.querySelector('[aria-label="API Key 状态"]')?.textContent).toContain("已录入");
    await click("模型列表");
    await click("获取模型列表");
    expect(mocks.discoverAgentModels).toHaveBeenCalledExactlyOnceWith(
      profileId,
      "compatible",
      baseUrl,
    );
    await click("添加模型 writing-demo");
    await click("高级设置");
    const timeout = [...panel.querySelectorAll<HTMLInputElement>('input[type="number"]')].find(
      (input) => input.closest("label")?.textContent === "请求超时（秒）",
    );
    if (!timeout) throw new Error("找不到高级参数");
    const vision = [...panel.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')].find(
      (input) => input.closest("label")?.textContent?.includes("支持图片输入"),
    );
    if (!vision) throw new Error("找不到图片输入开关");
    await actAndFlush(() => vision.click());
    await actAndFlush(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(
        timeout,
        "180",
      );
      timeout.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await click("保存模型配置");
    expect(mocks.saveAgentSettings).toHaveBeenCalledExactlyOnceWith({
      id: profileId,
      name: "写作网关",
      provider: "compatible",
      base_url: baseUrl,
      model: "writing-demo",
      extra_models: ["writing-demo"],
      advanced: {
        temperature: null,
        max_output_tokens: null,
        timeout_seconds: 180,
        context_window_tokens: null,
        auto_compact_threshold: null,
        supports_vision: true,
      },
    });
    const savedVision = [...panel.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')].find(
      (input) => input.closest("label")?.textContent?.includes("支持图片输入"),
    );
    expect(savedVision?.checked).toBe(true);
    await click("DeepSeek");
    expect(
      dialog.querySelector<HTMLInputElement>(
        '[data-provider-panel]:not([hidden]) input[name="endpoint"]',
      )?.value,
    ).toBe("https://api.deepseek.com");
    await click("写作网关");
    expect(
      dialog.querySelector<HTMLInputElement>(
        '[data-provider-panel]:not([hidden]) input[name="endpoint"]',
      )?.value,
    ).toBe(baseUrl);
  });

  it("切到设定与其他非编辑区域时保留文稿并显示对应面板", async () => {
    await click("After");
    await click("正文/第一卷");
    await click(firstDraft);
    registerEditorContentGetter(() => "切换前保存。");
    await actAndFlush(() => useEditorStore.getState().markDirtyFromEditor());

    for (const [tab, label] of [
      ["Before", "设定"],
      ["全部资料", "资料与灵感"],
      ["Forge", "工作台"],
      ["Tutorial", "写作指南合集"],
      ["Preference", "作品概况与总纲"],
    ] as const) {
      await click(tab);
      expect(container.querySelector("main h1")?.textContent).toBe(label);
      expect(container.querySelector('main [aria-label^="切换编辑与源码模式"]')).toBeNull();
      expect(container.querySelector(`button[aria-label="新建文稿"]`)).toBeNull();
      expect(container.querySelector(`button[aria-label="新建文件夹"]`)).toBeNull();
      if (tab === "Before") {
        expect(container.querySelector('aside button[aria-label="设定/林晚.md"]')).toBeNull();
        expect(container.querySelector('main button[title="设定/林晚.md"]')?.textContent).toContain(
          "雨城译者",
        );
      }
    }

    expect(mocks.saveFile).toHaveBeenCalledWith(firstDraft, "切换前保存。", "hash-v1", "auto");
    await actAndFlush(() => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "s", ctrlKey: true }));
    });
    expect(mocks.saveFile).toHaveBeenCalledTimes(1);
    expect(mocks.openFile).toHaveBeenCalledTimes(1);

    await click("Vague");
    await click("大纲/_大纲.md");
    expect(container.querySelector('main [aria-label^="切换编辑与源码模式"]')).not.toBeNull();
  });

  it("设定分类同时展开多个分支，按完整路径区分同名文件夹", async () => {
    await click("Before");
    await click("展开或收起「设定/卷一」");
    await click("展开或收起「设定/卷二」");
    await click("设定/卷一/人物");
    expect(mocks.listEntryCards).toHaveBeenLastCalledWith("设定/卷一/人物");
    expect(container.querySelector('aside button[aria-label="设定/卷一/人物/主角"]')).toBeTruthy();
    await click("设定/卷二/人物");
    expect(mocks.listEntryCards).toHaveBeenLastCalledWith("设定/卷二/人物");
    expect(container.querySelector('aside button[aria-label="设定/卷一/人物/主角"]')).toBeTruthy();
  });

  it("资料目录可逐层打开和返回，父层不平铺子目录里的卡片", async () => {
    await click("Before");
    await click("取材");
    expect(container.querySelector('main button[title="资料/取材/其他篇/题记.md"]')).toBeNull();
    await click("取材/其他篇");
    expect(container.querySelector('main button[title="资料/取材/其他篇/题记.md"]')).toBeTruthy();
    expect(container.querySelector('main button[title="资料/取材/雨城旧报.md"]')).toBeNull();
    expect(container.querySelector('aside button[aria-label="取材/其他篇/空目录"]')).toBeTruthy();
    await click("返回上级文件夹");
    expect(container.querySelector("main h1")?.textContent).toBe("取材");
    await click("展开或收起「取材」");
    expect(container.querySelector('aside button[aria-label="取材/其他篇"]')).toBeNull();
  });

  it("Before 可收起设定分类，资料档案切换卷宗范围", async () => {
    await click("Before");
    const toggle = [...container.querySelectorAll("aside button")].find(
      (button) => button.textContent?.trim() === "设定分类",
    );
    const settingsSection = toggle?.closest("section");
    const materialsSection = container.querySelector('aside section[aria-label="资料档案"]');
    expect(settingsSection?.parentElement).toBe(materialsSection?.parentElement);
    expect(settingsSection?.querySelector("h2 button svg")).not.toBeNull();
    expect(materialsSection?.querySelector("h2 button svg")).not.toBeNull();
    expect(container.querySelector("aside")?.textContent).not.toContain("设定目录");
    expect(toggle?.getAttribute("aria-expanded")).toBe("true");
    await click("设定分类");
    expect(toggle?.getAttribute("aria-expanded")).toBe("false");
    await click("取材");
    expect(container.querySelector('nav button[aria-pressed="true"]')?.textContent).toBe("Before");
    expect(container.querySelector('main button[title="资料/取材/雨城旧报.md"]')).not.toBeNull();
    expect(container.querySelector('main button[title="资料/笔记.md"]')).toBeNull();
    expect(toggle?.getAttribute("aria-expanded")).toBe("false");
    await click("全部资料");
    expect(container.querySelector('main button[title="资料/笔记.md"]')).not.toBeNull();
  });

  it("输入后立即切区会保存最新内容，并等待保存完成", async () => {
    let finishSave: (() => void) | undefined;
    const saving = new Promise((resolve) => {
      finishSave = () => resolve({ new_hash: "hash-v2", saved_at: "2026-11-24T12:00:00Z" });
    });
    mocks.saveFile.mockReturnValueOnce(saving);
    await click("After");
    await click("正文/第一卷");
    await click(firstDraft);
    const paragraph = container.querySelector("main .ProseMirror p");
    expect(paragraph?.textContent).toBe("原来的正文。");
    await actAndFlush(() => {
      if (paragraph?.firstChild instanceof Text) paragraph.firstChild.appendData("刚加的一句。");
    });

    await click("Before");
    expect(mocks.saveFile).toHaveBeenCalledWith(
      firstDraft,
      expect.stringContaining("刚加的一句。"),
      "hash-v1",
      "auto",
    );
    expect(container.querySelector('nav button[aria-pressed="true"]')?.textContent).toBe("After");
    expect(container.querySelector("main .ProseMirror")?.textContent).toContain("刚加的一句。");

    await actAndFlush(() => finishSave?.());
    expect(container.querySelector("main h1")?.textContent).toBe("设定");
  });

  it("打开的正文被外部移到设定时退出正文编辑并显示设定卡", async () => {
    await click("After");
    await click("正文/第一卷");
    await click(firstDraft);
    const movedPath = "设定/雨夜.md";
    const folders = [{ id: "entry", directory: "设定", files: [movedPath], directories: [] }];
    mocks.listWorkFolders.mockResolvedValue(folders);
    mocks.listEntryCards.mockResolvedValue([{ path: movedPath, title: null, summary: null }]);
    await actAndFlush(() => {
      mocks.listeners.get("fs:renamed")?.({ payload: { from: firstDraft, to: movedPath } });
    });
    expect(container.querySelector("main h1")?.textContent).toBe("设定");
    expect(container.querySelector("main .ProseMirror")).toBeNull();
    expect(container.querySelector(`main button[title="${movedPath}"]`)?.textContent).toContain(
      "雨夜",
    );
    expect(mocks.saveFile).not.toHaveBeenCalled();
  });

  it("外部新增文稿时刷新列表并保留当前文稿", async () => {
    await click("After");
    await click("正文/第二卷");
    await click(secondDraft);
    const newDraft = "正文/晴天.md";
    mocks.listWorkFolders.mockResolvedValueOnce([manuscript([firstDraft, secondDraft, newDraft])]);
    await actAndFlush(() => {
      mocks.listeners.get("fs:changed")?.({ payload: { path: newDraft, kind: "created" } });
    });
    expect(
      container.querySelector(`button[aria-label="${secondDraft}"]`)?.getAttribute("aria-current"),
    ).toBe("true");
    expect(container.querySelector(`button[aria-label="${newDraft}"]`)).not.toBeNull();
    expect(mocks.openFile).toHaveBeenCalledTimes(1);
  });

  it("在正文子目录中新建文件夹和 Markdown 文稿", async () => {
    const parent = "正文/第一卷";
    const path = `${parent}/新稿.md`;
    mocks.createWorkDraft.mockResolvedValue({
      file_id: "new-draft",
      path,
      content: "",
      base_hash: "empty-hash",
      encoding: "UTF-8",
      has_bom: false,
      line_ending: "lf",
      read_only: false,
    });
    mocks.createWorkFolder.mockResolvedValue(undefined);
    const createdFolder = `${parent}/第二幕`;
    mocks.listWorkFolders.mockResolvedValueOnce([
      manuscript([firstDraft, secondDraft], [...manuscriptFolders, createdFolder]),
    ]);
    await click(`新建文件夹：${parent}`);
    await enterName("第二幕");
    await click("创建");
    expect(mocks.createWorkFolder).toHaveBeenCalledWith("manuscript", "第二幕", parent);
    expect(container.querySelector(`button[aria-label="${createdFolder}"]`)).not.toBeNull();

    await click(`新建文稿：${parent}`);
    await enterName("新稿");
    await click("创建");
    expect(mocks.createWorkDraft).toHaveBeenCalledWith("manuscript", "新稿", parent);
    expect(useEditorStore.getState().activePath).toBe(path);
    expect(mocks.openFile).not.toHaveBeenCalled();
  });

  it("确认回收目录前列出子项并保护正在编辑的文稿", async () => {
    const parent = "正文/第一卷";
    const entries = [
      { path: parent, is_dir: true },
      { path: firstDraft, is_dir: false },
    ];
    mocks.previewWorkTrash.mockResolvedValue(entries);
    mocks.trashWorkEntry.mockResolvedValue(undefined);
    const dialog = container.querySelector<HTMLDialogElement>("aside dialog");
    if (!dialog) throw new Error("找不到删除确认");
    dialog.showModal = () => {
      dialog.open = true;
    };
    dialog.close = () => {
      dialog.open = false;
    };

    await click(parent);
    await click(firstDraft);
    registerEditorContentGetter(() => "需要先保存的内容。");
    await actAndFlush(() => useEditorStore.getState().markDirtyFromEditor());
    await click(`删除文件夹：${parent}`);
    expect(dialog.textContent).toContain(firstDraft);
    await click("取消");
    expect(mocks.trashWorkEntry).not.toHaveBeenCalled();

    await click(`删除文件夹：${parent}`);
    mocks.saveFile.mockRejectedValueOnce(new Error("磁盘忙"));
    await click("移入回收站");
    expect(mocks.trashWorkEntry).not.toHaveBeenCalled();
    expect(useEditorStore.getState().activePath).toBe(firstDraft);

    await click(`删除文件夹：${parent}`);
    await click("移入回收站");
    expect(mocks.trashWorkEntry).toHaveBeenCalledWith("manuscript", parent, entries);
    expect(useEditorStore.getState().activePath).toBeNull();
  });

  it("保存失败或输入法组合期间留在当前正文", async () => {
    await click("After");
    await click("正文/第一卷");
    await click(firstDraft);
    registerEditorContentGetter(() => "还在编辑。");
    await actAndFlush(() => {
      useEditorStore.getState().markDirtyFromEditor();
      useEditorStore.getState().setComposing(true);
    });
    await click("Vague");
    expect(mocks.saveFile).not.toHaveBeenCalled();
    expect(container.querySelector('nav button[aria-pressed="true"]')?.textContent).toBe("After");

    mocks.saveFile.mockRejectedValue(new Error("磁盘忙"));
    await actAndFlush(() => useEditorStore.getState().setComposing(false));
    await click("Before");
    expect(container.querySelector('nav button[aria-pressed="true"]')?.textContent).toBe("After");
    expect(
      container.querySelector(`button[aria-label="${firstDraft}"]`)?.getAttribute("aria-current"),
    ).toBe("true");
    expect(container.querySelector("main h1")).toBeNull();
    expect(container.textContent).toContain("磁盘忙");
  });

  it("上一份文稿保存失败时保留编辑内容和当前路径", async () => {
    await click("After");
    await click("正文/第一卷");
    await click(firstDraft);
    mocks.saveFile.mockRejectedValue(new Error("磁盘忙"));
    registerEditorContentGetter(() => "等保存成功再切换。");
    await actAndFlush(() => useEditorStore.getState().markDirtyFromEditor());
    await click("正文/第二卷");
    await click(secondDraft);
    expect(mocks.openFile).toHaveBeenCalledTimes(1);
    expect(useEditorStore.getState().dirty).toBe(true);
    expect(container.textContent).toContain("磁盘忙");
  });

  it("propose_patch 展示变更对比并支持点击停止生成中断本轮", async () => {
    const hash = "c".repeat(64);
    mockAgentConversation();
    mocks.agentComplete
      .mockResolvedValueOnce(agentToolReply("read_file", { path: firstDraft }))
      .mockResolvedValueOnce(
        agentToolReply("propose_patch", {
          path: firstDraft,
          base_hash: hash,
          edits: [{ old_text: "旧句。", new_text: "新句。" }],
        }),
      )
      .mockResolvedValueOnce(JSON.stringify({ role: "assistant", content: "局部修改已准备。" }));
    mocks.agentReadFile.mockResolvedValue({ text: "旧句。", hash, read_only: false });
    mocks.agentApplyChange.mockResolvedValueOnce(firstDraft);
    mocks.agentProposeChange.mockResolvedValue({
      id: "patch-1",
      kind: "edit",
      path: firstDraft,
      before: "旧句。",
      after: "新句。",
      diff: "--- 正文/第一卷/雨夜.md\n+++ 正文/第一卷/雨夜.md\n-旧句。\n+新句。\n",
    });

    await click("Quill");
    await click("新对话");
    await sendAgentMessage("局部润色");
    await click("允许一次");
    await click("允许一次");
    const assistant = container.querySelector('aside[aria-label="Quill"]');
    expect(assistant?.querySelector('pre[aria-label="变更对比"]')?.textContent).toContain("+新句。");
    await click("确认并应用");
    expect(mocks.agentApplyChange).toHaveBeenCalledExactlyOnceWith("1", "manuscript", "patch-1", {
      kind: "write",
    });

    let resolvePending: ((value: string) => void) | undefined;
    mocks.agentComplete.mockImplementationOnce(
      () =>
        new Promise<string>((resolve) => {
          resolvePending = resolve;
        }),
    );
    await sendAgentMessage("长任务");
    const stopButton = assistant?.querySelector<HTMLButtonElement>('button[aria-label="停止生成"]');
    expect(stopButton).not.toBeNull();
    await actAndFlush(() => {
      stopButton?.click();
    });
    resolvePending?.(JSON.stringify({ role: "assistant", content: "迟到回复" }));
    await actAndFlush(() => {});
    expect(assistant?.textContent).toContain("已停止本轮执行。");
    expect(assistant?.textContent).not.toContain("迟到回复");
  });

  it("支持多文件 ChangeSet 批量应用与 ask_user 追问卡片交互", async () => {
    const hash = "d".repeat(64);
    mockAgentConversation();

    // 1. ask_user 追问卡片交互
    mocks.agentComplete
      .mockResolvedValueOnce(
        agentToolReply("ask_user", {
          question: "人物口吻偏向哪种？",
          options: [
            { label: "克制冷静", description: "少修饰，多动作" },
            { label: "细腻敏锐", description: "侧重心理细节" },
          ],
          multi_select: false,
          allow_custom: true,
        }),
      )
      .mockResolvedValueOnce(JSON.stringify({ role: "assistant", content: "明白，按克制冷静处理。" }));

    await click("Quill");
    await click("新对话");
    await sendAgentMessage("帮我润色语气");

    const assistant = container.querySelector('aside[aria-label="Quill"]');
    const questionCard = assistant?.querySelector('section[aria-label="助手需要确认"]');
    expect(questionCard?.textContent).toContain("人物口吻偏向哪种？");
    await click("克制冷静");
    await click("提交回答");
    expect(assistant?.textContent).toContain("明白，按克制冷静处理。");

    // 2. 多文件 ChangeSet 渲染与全部应用
    mocks.agentComplete
      .mockResolvedValueOnce(agentToolReply("read_file", { path: firstDraft }))
      .mockResolvedValueOnce(
        agentToolReply("propose_patch", {
          path: firstDraft,
          base_hash: hash,
          edits: [{ old_text: "旧句", new_text: "新句" }],
        }),
      )
      .mockResolvedValueOnce(
        agentToolReply("propose_create_file", {
          name: "番外.md",
          content: "# 番外\n",
        }),
      )
      .mockResolvedValueOnce(agentToolReply("read_file", { path: secondDraft }))
      .mockResolvedValueOnce(
        agentToolReply("propose_rename_or_move", {
          path: secondDraft,
          destination: "正文/第二卷/新雨夜.md",
          base_hash: hash,
        }),
      )
      .mockResolvedValueOnce(JSON.stringify({ role: "assistant", content: "变更集已生成。" }));
    mocks.agentReadFile
      .mockResolvedValueOnce({ text: "旧句", hash, read_only: false })
      .mockResolvedValueOnce({ text: "# 旧", hash, read_only: false });
    mocks.agentProposeChange
      .mockResolvedValueOnce({
        id: "cs-1",
        kind: "edit",
        path: firstDraft,
        before: "旧句",
        after: "新句",
        diff: "-旧句\n+新句\n",
      })
      .mockResolvedValueOnce({
        id: "cs-2",
        kind: "create",
        path: "正文/番外.md",
        before: null,
        after: "# 番外\n",
      })
      .mockResolvedValueOnce({
        id: "cs-3",
        kind: "rename",
        path: secondDraft,
        target_path: "正文/第二卷/新雨夜.md",
        before: "# 旧",
        after: null,
        diff: "重命名/移动",
      });
    mocks.agentApplyChange
      .mockResolvedValueOnce(firstDraft)
      .mockResolvedValueOnce("正文/番外.md")
      .mockResolvedValueOnce("正文/第二卷/新雨夜.md");

    await sendAgentMessage("整理正文和番外");
    await click("允许一次"); // read_file firstDraft
    await click("允许一次"); // propose_patch
    await click("允许一次"); // propose_create_file
    await click("允许一次"); // read_file secondDraft
    await click("允许一次"); // propose_rename_or_move

    const changeSet = assistant?.querySelector('section[aria-label="变更集（3 项）"]');
    expect(changeSet).not.toBeNull();
    expect(changeSet?.textContent).toContain(`${secondDraft} → 正文/第二卷/新雨夜.md`);
    await click("全部应用");
    expect(mocks.agentApplyChange).toHaveBeenCalledTimes(3);
    expect(assistant?.querySelector('section[aria-label="变更集（3 项）"]')).toBeNull();
  });

  it("工具过程展示 bash 命令行卡片、普通工具目标且高亮失败工具与命令", async () => {
    mockAgentConversation();
    await actAndFlush(()=>usePreferences.setState({prefs:{...defaults,shell:true}}));
    mocks.agentGetShellInfo.mockResolvedValue({
      kind: "git_bash",
      executable: "C:\\Program Files\\Git\\bin\\bash.exe",
      version: "5.2.0",
      display_name: "Git Bash",
    });
    mocks.agentComplete
      .mockResolvedValueOnce(
        agentToolReply("run_command", { command: "ls 正文" }),
      )
      .mockResolvedValueOnce(
        agentToolReply("run_command", { command: "cat 不存在.md" }),
      )
      .mockResolvedValueOnce(
        agentToolReply("read_file", { path: "设定/缺失.md" }),
      )
      .mockResolvedValueOnce(JSON.stringify({ role: "assistant", content: "检查结束。" }));
    mocks.agentRunCommand
      .mockResolvedValueOnce({
        shell_kind: "git_bash",
        shell_name: "Git Bash",
        cwd: ".",
        exit_code: 0,
        timed_out: false,
        cancelled: false,
        stdout: "第一章.md",
        stderr: "",
        truncated: false,
      })
      .mockResolvedValueOnce({
        shell_kind: "git_bash",
        shell_name: "Git Bash",
        cwd: ".",
        exit_code: 2,
        timed_out: false,
        cancelled: false,
        stdout: "",
        stderr: "cat: 不存在.md: No such file or directory",
        truncated: false,
      });
    mocks.agentReadFile.mockRejectedValueOnce(new Error("文件不存在于作品目录中。"));

    await click("Quill");
    await click("新对话");
    await click("权限模式 · 严格模式");
    await click("完全模式");
    await sendAgentMessage("跑命令和读文件检查");

    const assistant = container.querySelector('aside[aria-label="Quill"]');
    const activity = assistant?.querySelector("details");
    expect(activity).not.toBeNull();
    expect(activity?.open).toBe(true);
    // 1. Shell 框显示 bash 标签、命令与输出，不含冗余审批词
    expect(activity?.textContent).toContain("bash");
    expect(activity?.textContent).toContain("ls 正文");
    expect(activity?.textContent).toContain("第一章.md");
    expect(activity?.textContent).toContain("退出 0");
    expect(activity?.textContent).not.toContain("完全模式免审批");
    // 2. 失败命令高亮标红并展示退出码与 stderr
    expect(activity?.textContent).toContain("cat 不存在.md");
    expect(activity?.textContent).toContain("退出 2");
    expect(activity?.textContent).toContain("No such file or directory");
    // 3. 普通工具失败高亮展示工具名、目标路径与具体错误原因
    expect(activity?.textContent).toContain("读取");
    expect(activity?.textContent).toContain("设定/缺失.md");
    expect(activity?.textContent).toContain("文件不存在于作品目录中。");
    expect(activity?.querySelectorAll('[class*="border-danger"]').length).toBeGreaterThanOrEqual(2);
  });

  it("渲染执行计划卡片 PlanCard、支持 navigate_to 打开文件定位行号，并展示与解决编辑器批注", async () => {
    const origRevealLine = useEditorStore.getState().revealLine;
    const lineRevealed: number[] = [];
    useEditorStore.setState({
      revealLine: (line) => {
        lineRevealed.push(line);
        origRevealLine(line);
      },
    });

    try {
      const annotationItem: client.AgentAnnotation = {
        id: "ann-ui-1",
        file_id: "file-1",
        path: firstDraft,
        anchor_hash: "a".repeat(64),
        context: "原来的正文",
        byte_start: 0,
        byte_end: 15,
        line: 1,
        author: "agent",
        body: "这段节奏可以再紧凑一点",
        resolved: false,
        created_at: "2026-12-14T00:00:00Z",
      };
      mocks.agentListAnnotations.mockResolvedValue([annotationItem]);
      mocks.agentResolveAnnotation.mockResolvedValue({ ...annotationItem, resolved: true });

      mockAgentConversation();
      mocks.agentComplete
        .mockResolvedValueOnce(
          agentToolReply("update_plan", {
            title: "修订雨夜开篇",
            steps: [
              { title: "定位第 12 行冲突段落", status: "done" },
              { title: "复核审稿批注", status: "in_progress" },
            ],
          }),
        )
        .mockResolvedValueOnce(
          agentToolReply("navigate_to", { path: firstDraft, line: 12 }),
        )
        .mockResolvedValueOnce(JSON.stringify({ role: "assistant", content: "已为你打开并定位。" }));

      await click("Quill");
      await click("新对话");
      await click("权限模式 · 严格模式");
      await click("完全模式");
      await sendAgentMessage("打开雨夜并跳到第12行");

      // 1. 验证 PlanCard 渲染
      const assistant = container.querySelector('aside[aria-label="Quill"]');
      const planCard = assistant?.querySelector('details[aria-label="修订雨夜开篇"]');
      expect(planCard).not.toBeNull();
      expect(planCard?.textContent).toContain("1 / 2");
      expect(planCard?.textContent).toContain("定位第 12 行冲突段落");
      expect(planCard?.textContent).toContain("复核审稿批注");

      // 2. 验证 navigate_to 打开了文稿并触发行号定位
      expect(mocks.openFile).toHaveBeenCalledWith(firstDraft);
      expect(lineRevealed).toContain(12);

      // 3. 验证 AnnotationsPanel 展示批注、跳转行号并切换解决状态
      const annotationsPanel = container.querySelector('section[data-testid="editor-annotations-panel"]');
      expect(annotationsPanel).not.toBeNull();
      expect(annotationsPanel?.textContent).toContain("1 条待处理");
      const toggleBtn = annotationsPanel?.querySelector("button");
      expect(toggleBtn).not.toBeNull();
      await actAndFlush(() => toggleBtn?.click());
      expect(annotationsPanel?.textContent).toContain("这段节奏可以再紧凑一点");
      await click("第 1 行");
      expect(lineRevealed).toContain(1);
      await click("标记已解决");
      expect(mocks.agentResolveAnnotation).toHaveBeenCalledWith("1", "manuscript", "ann-ui-1", true);
      expect(annotationsPanel?.textContent).toContain("1 条已解决");

      mocks.agentComplete.mockResolvedValueOnce(JSON.stringify({ role: "assistant", content: "新话题。" }));
      await sendAgentMessage("聊聊另一篇故事");
      expect(container.querySelector('details[aria-label="修订雨夜开篇"]')).toBeNull();
    } finally {
      useEditorStore.setState({ revealLine: origRevealLine });
    }
  });

  it("上下文窗口弹窗在无计划时实时显示流速，且不渲染空的规划卡片，并隔离双会话命中率", async () => {
    const sessions = new Map<string, client.AgentSession>(["甲会话", "乙会话"].map((title, i) => {
      const id = `metric-${i}`;
      const value:client.AgentSession = {
        summary:{id,title,updated_at:"2026-12-20"},
        preferences:{endpoint:deepSeek.endpoint,model:"deepseek-flash",effort:"default"},
        messages:[],
      };
      return [id,value];
    }));
    mocks.agentListSessions.mockResolvedValue([...sessions.values()].map(s => s.summary));
    mocks.agentLoadSession.mockImplementation((_w,_a,id:string)=>Promise.resolve(sessions.get(id)));
    mocks.agentUpdateSession.mockImplementation((_w,_a,id:string,update:{ messages?:client.AgentMessage[] })=>{
      const old = sessions.get(id)!;
      const next = {...old,messages:[...old.messages,...update.messages ?? []]};
      sessions.set(id,next);
      return Promise.resolve(next);
    });
    type Sink = { push:(chunk:string)=>void; resolve:(json:string)=>void };
    const requests:Sink[]=[];
    mocks.agentComplete.mockImplementation((_input,_prefs,push:Sink["push"])=>
      new Promise<string>((resolve)=>requests.push({push,resolve})));
    const openContextPopover = async () => {
      const trigger = container.querySelector<HTMLButtonElement>('button[aria-label^="上下文窗口使用率"]');
      if (!trigger) throw new Error("缺少上下文窗口按钮");
      if (trigger.getAttribute("aria-expanded") !== "true") {
        await actAndFlush(() => trigger.click());
      }
    };
    const speedValue = () => container.querySelector('[data-testid="context-speed-value"]')?.textContent;
    const cacheValue = () => container.querySelector('[data-testid="context-cache-value"]')?.textContent;
    const liveBadge = () => container.querySelector('[data-testid="session-rate"]')?.textContent;
    const choose = async (title:string) => {
      const button = Array.from(container.querySelectorAll<HTMLButtonElement>('#writing-assistant li button'))
        .find(node=>node.querySelector("span[title]")?.getAttribute("title")===title);
      if (!button) throw new Error("缺少会话");
      await actAndFlush(()=>button.click());
    };
    await click("Quill");
    await choose("甲会话");
    await sendAgentMessage("续写甲");
    expect(container.querySelector('details[aria-label="规划与会话统计"]')).toBeNull();
    await openContextPopover();
    expect(container.textContent).toContain("等待服务商用量");
    expect(speedValue()).toBe("—");
    await act(async () => {
      requests[0]?.push("首个输出片段");
      await new Promise(resolve=>setTimeout(resolve,90));
      requests[0]?.push("真实流式片段".repeat(40));
      await new Promise(resolve=>setTimeout(resolve,550));
    });
    expect(liveBadge()).toMatch(/[1-9][0-9.]* tok\/s/);
    expect(speedValue()).toMatch(/[1-9][0-9.]*/);
    expect(container.textContent).toContain("累计平均 · 当前生成估算");

    await click("返回会话历史");
    await choose("乙会话");
    expect(liveBadge()).toBe("—");
    await openContextPopover();
    expect(speedValue()).toBe("—");
    await sendAgentMessage("续写乙");
    expect(requests).toHaveLength(2);
    const done = (cached_tokens:number) => JSON.stringify({role:"assistant",content:"生成完成。",
      _metrics:{prompt_tokens:150,completion_tokens:75,cached_tokens,decode_ms:500,duration_ms:800}});
    await actAndFlush(()=>requests[0]?.resolve(done(120)));
    await openContextPopover();
    expect(speedValue()).toBe("—");
    expect(cacheValue()).toBe("—");

    await actAndFlush(()=>requests[1]?.resolve(done(0)));
    await openContextPopover();
    expect(cacheValue()).toBe("0%");
    expect(container.querySelector('[data-testid="session-cache"]')?.textContent).toBe("0%");
    expect(container.querySelector('[data-testid="session-total"]')?.textContent).toBe("0.000225 M");
    expect(speedValue()).toBe("150.0");
    await click("返回会话历史");
    await choose("甲会话");
    await openContextPopover();
    expect(cacheValue()).toBe("80%");
    expect(container.querySelector('[data-testid="session-cache"]')?.textContent).toBe("80%");
  });

  it("显示上下文窗口环形指示器与详情弹窗，并支持手动立即压缩生成分割摘要卡片", async () => {
    mockAgentConversation();
    mocks.agentComplete
      .mockResolvedValueOnce(
        JSON.stringify({
          role: "assistant",
          content: "雨夜冲突已经铺垫完成。",
          _metrics: {
            prompt_tokens: 1200,
            completion_tokens: 200,
            cached_tokens: 960,
            ttft_ms: 480,
            duration_ms: 1480,
          },
        }),
      )
      .mockResolvedValueOnce(
        JSON.stringify({
          role: "assistant",
          content: "压缩摘要：雨夜冲突已定稿。",
        }),
      );

    await click("Quill");
    await click("新对话");
    await sendAgentMessage("开始第一场戏");

    const trigger = container.querySelector<HTMLButtonElement>(
      'button[aria-label^="上下文窗口使用率"]',
    );
    expect(trigger).not.toBeNull();
    await actAndFlush(() => trigger?.click());

    const popover = container.querySelector('[role="dialog"][aria-label="上下文窗口"]');
    expect(popover).not.toBeNull();
    expect(popover?.textContent).toContain("deepseek-flash");
    expect(popover?.textContent).toContain("系统");
    expect(popover?.textContent).toContain("消息");
    expect(popover?.textContent).toContain("工具");
    expect(popover?.textContent).toContain("200.0");
    expect(popover?.textContent).toContain("0.48");
    expect(popover?.textContent).toContain("80%");

    await click("立即压缩");
    const assistant = container.querySelector('aside[aria-label="Quill"]');
    expect(assistant?.textContent).toContain("已压缩早期对话");
    expect(assistant?.textContent).toContain("压缩摘要：雨夜冲突已定稿。");
  });

  it("在设置页切换至联网考据选项卡保存配置并测试搜索", async () => {
    const dialog = container.querySelector("dialog");
    if (!dialog) throw new Error("找不到设置页");
    dialog.showModal = () => {
      dialog.open = true;
    };
    dialog.close = () => {
      dialog.open = false;
    };

    mocks.saveWebSearchSettings.mockResolvedValue({
      settings: {
        enabled: true,
        provider: "duck_duck_go",
        endpoint: "",
        max_results: 5,
        timeout_seconds: 15,
      },
      has_key: false,
      key_required: false,
    });
    mocks.agentWebSearch.mockResolvedValue({
      query: "历史考据 长安 坊市",
      provider: "duck_duck_go",
      items: [
        {
          title: "唐长安城坊市制度考",
          url: "https://example.org/changan",
          snippet: "东西二市百业集聚。",
        },
      ],
    });

    await click("设置");
    await click("联网考据");
    const webSection = dialog.querySelector<HTMLElement>("section:not([hidden])");
    expect(webSection?.textContent).toContain("允许写作助手进行联网考据");
    const checkbox = webSection?.querySelector<HTMLInputElement>('input[type="checkbox"]');
    expect(checkbox).not.toBeNull();
    await actAndFlush(() => checkbox?.click());
    await click("保存考据配置");
    expect(mocks.saveWebSearchSettings).toHaveBeenCalledWith(
      expect.objectContaining({ enabled: true, provider: "duck_duck_go" }),
    );
    await click("测试搜索");
    expect(mocks.agentWebSearch).toHaveBeenCalledWith(null, "历史考据 长安 坊市", 3);
    expect(webSection?.textContent).toContain("唐长安城坊市制度考");
  });

  it("在资料库展示非 Markdown 资料卡并支持提取正文预览与一键送给 Lore 提炼", async () => {
    mocks.agentListMaterials.mockResolvedValue([
      {
        path: "资料/历史/旧档.pdf",
        shelf: "历史",
        file_name: "旧档.pdf",
        extension: "pdf",
        is_markdown: false,
        extractable: true,
        size_bytes: 2048,
      },
    ]);
    mocks.agentExtractMaterial.mockResolvedValue({
      path: "资料/历史/旧档.pdf",
      format: "pdf",
      size_bytes: 2048,
      total_lines: 1,
      start_line: 1,
      end_line: 1,
      truncated: false,
      text: "南门码头档案节选。",
      warning: null,
    });

    const origShowDesc = Object.getOwnPropertyDescriptor(HTMLDialogElement.prototype, "showModal");
    const origCloseDesc = Object.getOwnPropertyDescriptor(HTMLDialogElement.prototype, "close");
    Object.defineProperty(HTMLDialogElement.prototype, "showModal", {
      configurable: true,
      writable: true,
      value(this: HTMLDialogElement) {
        this.open = true;
      },
    });
    Object.defineProperty(HTMLDialogElement.prototype, "close", {
      configurable: true,
      writable: true,
      value(this: HTMLDialogElement) {
        this.open = false;
      },
    });
    try {
      await click("Before");
      await click("全部资料");
      expect(mocks.agentListMaterials).toHaveBeenCalledWith("1", null);
      await click("历史");
      expect(mocks.agentListMaterials).toHaveBeenCalledWith("1", "历史");
      const pdfCard = container.querySelector<HTMLButtonElement>('button[aria-label="旧档.pdf"]');
      expect(pdfCard).not.toBeNull();
      expect(pdfCard?.textContent).toContain("PDF");
      await actAndFlush(() => pdfCard?.click());

      const previewDialog = container.querySelector<HTMLDialogElement>(
        'dialog[aria-label="旧档.pdf"]',
      );
      expect(previewDialog).not.toBeNull();
      expect(previewDialog?.textContent).toContain("南门码头档案节选。");
      await click("让 Lore 提炼");

      const assistant = container.querySelector('aside[aria-label="Lore"]');
      const textarea = assistant?.querySelector<HTMLTextAreaElement>("textarea");
      expect(textarea?.value).toContain("extract_material");
      expect(textarea?.value).toContain("资料/历史/旧档.pdf");
    } finally {
      if (origShowDesc) Object.defineProperty(HTMLDialogElement.prototype, "showModal", origShowDesc);
      else Reflect.deleteProperty(HTMLDialogElement.prototype, "showModal");
      if (origCloseDesc) Object.defineProperty(HTMLDialogElement.prototype, "close", origCloseDesc);
      else Reflect.deleteProperty(HTMLDialogElement.prototype, "close");
    }
  });

  it("工作过程按时间流展示思考折叠块、步骤说明、可点读取路径及保留 pwsh 标注的可折叠命令行", async () => {
    mockAgentConversation();
    await actAndFlush(()=>usePreferences.setState({prefs:{...defaults,shell:true}}));
    mocks.agentGetShellInfo.mockResolvedValue({
      kind: "pwsh",
      executable: "C:\\Program Files\\PowerShell\\7\\pwsh.exe",
      version: "7.4.0",
      display_name: "PowerShell 7",
    });
    mocks.agentReadFile.mockResolvedValueOnce({
      text: "雨停了。",
      hash: "e".repeat(64),
      read_only: false,
      total_lines: 1,
      start_line: 1,
      end_line: 1,
      truncated: false,
    });
    mocks.agentRunCommand.mockResolvedValueOnce({
      shell_kind: "pwsh",
      shell_name: "PowerShell 7",
      cwd: ".",
      exit_code: 0,
      timed_out: false,
      cancelled: false,
      stdout: "2 files changed",
      stderr: "",
      truncated: false,
    });
    mocks.agentComplete
      .mockResolvedValueOnce(
        JSON.stringify({
          role: "assistant",
          content: "先核对第一章并查看工作区改动。",
          reasoning_content: "步骤一思考：读取正文再跑 git diff。",
          tool_calls: [
            {
              id: "call_read",
              type: "function",
              function: { name: "read_file", arguments: JSON.stringify({ path: firstDraft }) },
            },
            {
              id: "call_shell",
              type: "function",
              function: {
                name: "run_command",
                arguments: JSON.stringify({ command: "git diff --stat" }),
              },
            },
          ],
        }),
      )
      .mockResolvedValueOnce(
        JSON.stringify({
          role: "assistant",
          content: "核对完成，正文与改动均已确认。",
          reasoning_content: "步骤二思考：整理清晰结论返回作者。",
        }),
      );

    await click("Quill");
    await click("新对话");
    await click("权限模式 · 严格模式");
    await click("完全模式");
    await sendAgentMessage("核对进度");

    const assistant = container.querySelector('aside[aria-label="Quill"]');
    const log = assistant?.querySelector('[role="log"]');
    expect(log).not.toBeNull();
    // 1. 两个独立思考折叠块与步骤间说明文本均存在且保留时间流
    expect(log?.textContent).toContain("思考");
    expect(log?.textContent).toContain("步骤一思考：读取正文再跑 git diff。");
    expect(log?.textContent).toContain("先核对第一章并查看工作区改动。");
    expect(log?.textContent).toContain("步骤二思考：整理清晰结论返回作者。");
    // 2. 工具聚合标题按实际动作汇总，读取目标可点击打开
    expect(log?.textContent).toContain("已读取文件，执行了命令");
    const pathButton = Array.from(log?.querySelectorAll("button") ?? []).find(
      (btn) => btn.textContent === firstDraft,
    );
    expect(pathButton).toBeDefined();
    // 3. 命令行保留 pwsh 标注、支持折叠详情且提供复制按钮
    const shellDetails = Array.from(log?.querySelectorAll("details") ?? []).find((el) =>
      el.textContent?.includes("运行命令"),
    );
    expect(shellDetails).toBeDefined();
    expect(shellDetails?.textContent).toContain("pwsh");
    expect(shellDetails?.textContent).toContain("git diff --stat");
    expect(shellDetails?.textContent).toContain("2 files changed");
    expect(shellDetails?.querySelector('button[aria-label="复制"]')).not.toBeNull();
  });

  it("Preference 左侧只显示助手分工，作品概况可以保存，指南由 Tutorial 管理", async () => {
    const updatedTree = makeSampleSkillTree();
    updatedTree.root.on_disk = true;
    updatedTree.root.book_meta = {
      ...updatedTree.root.book_meta!,
      title: "新雨城",
    };
    mocks.skillSaveRoot.mockResolvedValue({ root: updatedTree.root, work_title: "新雨城" });
    mocks.skillTreeGet
      .mockResolvedValueOnce(makeSampleSkillTree())
      .mockResolvedValueOnce(updatedTree);

    await click("Preference");
    expect(container.querySelector("main h1")?.textContent).toBe("作品概况与总纲");
    expect(container.textContent).toContain("Folio");
    expect(container.textContent).toContain("Rubric");
    expect(container.textContent).toContain("全书写作总纲");
    expect(container.textContent).toContain("全书常驻");
    expect(container.textContent).not.toContain("根 Skill");
    expect(container.textContent).not.toContain("已落盘");
    expect(container.textContent).not.toContain("元数据");
    expect(container.textContent).not.toContain("Agent & Skill");
    expect(container.textContent).not.toContain("SKILL.md");
    expect(container.textContent).not.toContain("子树");
    expect(container.querySelector('main input[type="checkbox"]')).toBeNull();
    expect(container.textContent).not.toContain("/指令 名称");

    const titleInput = container.querySelector<HTMLInputElement>("main form input[required]");
    expect(titleInput?.value).toBe("雨城");
    await actAndFlush(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(
        titleInput,
        "新雨城",
      );
      titleInput?.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await click("保存作品综述");

    expect(mocks.skillSaveRoot).toHaveBeenCalledTimes(1);
    const savedCall = mocks.skillSaveRoot.mock.calls[0] as
      | [string, client.SaveRootSkillInput]
      | undefined;
    expect(savedCall?.[0]).toBe("1");
    expect(savedCall?.[1].name).toBe("本书综述");
    expect(savedCall?.[1].command).toBe("");
    expect(savedCall?.[1].trigger).toBe("always");
    expect(savedCall?.[1].enabled).toBe(true);
    expect(savedCall?.[1].book_meta.title).toBe("新雨城");
    expect(savedCall?.[1].book_meta.length).toBe("long");
    expect(container.textContent).toContain("新雨城");

    const agents = container.querySelector('nav[aria-label="助手分工"]');
    expect(agents?.querySelectorAll("button")).toHaveLength(6);
    expect(agents?.textContent).not.toMatch(/指南|总纲|服装描写/);
    await click("Tutorial");
    await click("服装描写");
    expect(container.querySelector("main h1")?.textContent).toBe("服装描写");
    expect(container.textContent).toContain("仅在「After · 正文指南」的 Quill 中生效");
    expect(container.textContent).not.toContain("第 2 层");
    expect(container.textContent).not.toContain("磁盘路径");
    expect(container.textContent).not.toContain("scope_paths");
    expect(container.textContent).not.toContain("子 Skill");
    expect(container.textContent).not.toContain("系统提示词");
  });

  it("在 Tutorial 展示写作指南合集、编辑分卷指南与专项技能并支持 /指令 补全执行", async () => {
    const treeBefore = makeSampleSkillTree();
    const createdChild: client.SkillNode = {
      id: "指南/正文/服装描写/雨衣",
      parent_id: "指南/正文/服装描写",
      dir_path: "指南/正文/服装描写/雨衣",
      file_path: "指南/正文/服装描写/雨衣/SKILL.md",
      depth: 3,
      branch: "manuscript",
      is_builtin_branch: false,
      is_root: false,
      on_disk: true,
      name: "雨衣细节",
      description: "油布雨衣质感",
      command: "雨衣",
      trigger: "manual",
      enabled: true,
      scope_paths: [],
      body: "# 雨衣细节\n\n",
      book_meta: null,
      children: [],
    };
    const treeAfterCreate = makeSampleSkillTree();
    treeAfterCreate.root.children[0]!.children[0]!.children.push(createdChild);
    mocks.skillTreeGet
      .mockResolvedValueOnce(treeAfterCreate)
      .mockResolvedValueOnce(treeBefore);
    mocks.skillCreateChild.mockResolvedValue(createdChild);
    mocks.skillDeleteNode.mockResolvedValue(null);

    await click("Tutorial");
    expect(container.querySelector("main h1")?.textContent).toBe("写作指南合集");
    expect(container.textContent).toContain("After · 正文指南");
    expect(container.textContent).toContain("Before · 设定与资料指南");
    expect(container.textContent).toContain("配置助手个性与记忆");
    expect(container.textContent).not.toContain("Before Guidance · 资料");
    expect(container.textContent).not.toContain("默认模板");
    expect(container.textContent).not.toContain("已保存文件");

    await click("编辑本卷指南");
    expect(container.querySelector("main h1")?.textContent).toBe("After · 正文指南");
    expect(container.textContent).toContain("常驻指南 · 随 Quill 生效");
    expect(container.textContent).toContain("本卷下的专项技能与 /指令");
    expect(container.textContent).not.toContain("作用域隔离");
    expect(container.textContent).not.toContain("分区总纲为固定层级");
    expect(
      Array.from(container.querySelectorAll("main button")).some(
        (btn) => btn.textContent?.trim() === "移入回收站",
      ),
    ).toBe(false);
    expect(
      Array.from(container.querySelectorAll("main button")).some(
        (btn) => btn.textContent?.trim() === "保存指南",
      ),
    ).toBe(true);
    expect(container.querySelector('main input[type="checkbox"]')).toBeNull();

    await click("服装描写");
    await click("新建下级技能");

    const dialog = container.querySelector('[role="dialog"]');
    const nameInput = dialog?.querySelector<HTMLInputElement>("input");
    expect(nameInput).not.toBeNull();
    await actAndFlush(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(
        nameInput,
        "雨衣细节",
      );
      nameInput?.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await click("创建并打开");

    expect(mocks.skillCreateChild).toHaveBeenCalledWith(
      "1",
      expect.objectContaining({
        parent_dir: "指南/正文/服装描写",
        name: "雨衣细节",
      }),
    );
    expect(container.querySelector("main h1")?.textContent).toBe("雨衣细节");

    await click("移入回收站");
    const confirmBtn = Array.from(
      container.querySelectorAll<HTMLButtonElement>('[role="dialog"] button'),
    ).find((btn) => btn.textContent === "移入回收站");
    await actAndFlush(() => confirmBtn?.click());
    expect(mocks.skillDeleteNode).toHaveBeenCalledWith("1", "指南/正文/服装描写/雨衣");

    // 切到 After 正文区，验证输入框 `/` 菜单只列出当前分支装配后的指令
    await click("After");
    mockAgentConversation();
    mocks.agentComplete.mockResolvedValueOnce(
      JSON.stringify({ role: "assistant", content: "已按服装描写规范润色。" }),
    );
    await click("Quill");
    await click("新对话");

    const input = container.querySelector<HTMLTextAreaElement>("aside#writing-assistant textarea");
    expect(input).not.toBeNull();
    await actAndFlush(() => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set?.call(
        input,
        "/",
      );
      input?.dispatchEvent(new Event("input", { bubbles: true }));
    });

    const listbox = container.querySelector('[role="listbox"][aria-label="快捷 /指令"]');
    expect(listbox).not.toBeNull();
    expect(listbox?.textContent).toContain("/服装描写");
    expect(listbox?.textContent).toContain("After Guidance / 服装描写");
    expect(listbox?.textContent).toContain("/compact");
    expect(listbox?.textContent).not.toContain("/organize");
    expect(listbox?.textContent).not.toContain("/本书综述");
    expect(listbox?.textContent).not.toContain("· After Guidance");
    expect(listbox?.textContent).not.toContain("Before Guidance");

    const optionBtn = Array.from(listbox?.querySelectorAll("button") ?? []).find((btn) =>
      btn.textContent?.includes("/服装描写"),
    );
    await actAndFlush(() =>
      optionBtn?.dispatchEvent(new MouseEvent("mousedown", { bubbles: true })),
    );
    expect(container.textContent).toContain("将按 /服装描写（服装描写）执行");

    await sendAgentMessage("/服装描写 把外套描写改成旧油布质感");
    const callPayload = String(mocks.agentComplete.mock.calls[0]?.[0] ?? "");
    expect(callPayload).toContain("优先写出布料质感与雨水痕迹");
  });

  it("在设置中配置动态记忆模式、跨作品个性档案与全局/当前作品助手名称", async () => {
    const origShowDesc = Object.getOwnPropertyDescriptor(HTMLDialogElement.prototype, "showModal");
    const origCloseDesc = Object.getOwnPropertyDescriptor(HTMLDialogElement.prototype, "close");
    Object.defineProperty(HTMLDialogElement.prototype, "showModal", {
      configurable: true,
      writable: true,
      value(this: HTMLDialogElement) {
        this.open = true;
      },
    });
    Object.defineProperty(HTMLDialogElement.prototype, "close", {
      configurable: true,
      writable: true,
      value(this: HTMLDialogElement) {
        this.open = false;
      },
    });
    try {
      await click("设置");
      await click("助手个性");

      const settingsDialog = container.querySelector("dialog[data-settings]");
      // 1. 验证默认消极模式，切换为主动模式并保存 user.md 与 Quill soul.md
      await click("主动");
      expect(mocks.saveAgentMemoryMode).toHaveBeenCalledWith("proactive");

      const personaTextarea = settingsDialog?.querySelector<HTMLTextAreaElement>(
        'textarea[aria-label="档案内容（Markdown）"]',
      );
      expect(personaTextarea).not.toBeNull();
      await actAndFlush(() => {
        Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set?.call(
          personaTextarea,
          "- 不喜欢空话\n",
        );
        personaTextarea?.dispatchEvent(new Event("input", { bubbles: true }));
      });
      await click("保存档案");
      expect(mocks.saveAgentProfile).toHaveBeenCalledWith("user", "- 不喜欢空话\n");

      const quillPill = Array.from(settingsDialog?.querySelectorAll("button") ?? []).find(
        (btn) => btn.textContent?.trim() === "Quill",
      );
      expect(quillPill).toBeDefined();
      await actAndFlush(() => quillPill?.click());
      const soulTextarea = settingsDialog?.querySelector<HTMLTextAreaElement>(
        'textarea[aria-label="档案内容（Markdown）"]',
      );
      await actAndFlush(() => {
        Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set?.call(
          soulTextarea,
          "# 毒舌编辑\n",
        );
        soulTextarea?.dispatchEvent(new Event("input", { bubbles: true }));
      });
      await click("保存档案");
      expect(mocks.saveAgentProfile).toHaveBeenCalledWith("manuscript", "# 毒舌编辑\n");

      // 2. 切到「助手名称」子标签验证全局与当前作品覆盖
      await click("助手名称");
      const manuscriptInput = settingsDialog?.querySelector<HTMLInputElement>(
        'input[aria-label="After 助手名称"]',
      );
      expect(manuscriptInput).not.toBeNull();
      expect(manuscriptInput?.placeholder).toContain("Quill");

      await actAndFlush(() => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(
          manuscriptInput,
          "Scribe",
        );
        manuscriptInput?.dispatchEvent(new Event("input", { bubbles: true }));
      });
      await click("保存名称");
      expect(mocks.saveGlobalAgentNames).toHaveBeenCalledWith(
        expect.objectContaining({ manuscript: "Scribe" }),
      );
      expect(container.querySelector('main button[aria-label="Scribe"]')).not.toBeNull();

      await click("仅当前作品 · 《雨城》");
      const workInput = settingsDialog?.querySelector<HTMLInputElement>(
        'input[aria-label="After 助手名称"]',
      );
      expect(workInput?.placeholder).toContain("Scribe");
      await actAndFlush(() => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(
          workInput,
          "Calliope",
        );
        workInput?.dispatchEvent(new Event("input", { bubbles: true }));
      });
      await click("保存名称");
      expect(mocks.saveWorkAgentNames).toHaveBeenCalledWith(
        "1",
        expect.objectContaining({ manuscript: "Calliope" }),
      );
      expect(container.querySelector('main button[aria-label="Calliope"]')).not.toBeNull();

      await click("清除本作品自定义");
      await click("保存名称");
      expect(container.querySelector('main button[aria-label="Scribe"]')).not.toBeNull();

      await click("全局");
      await click("恢复全部默认");
      await click("保存名称");
      expect(container.querySelector('main button[aria-label="Quill"]')).not.toBeNull();
    } finally {
      if (origShowDesc) Object.defineProperty(HTMLDialogElement.prototype, "showModal", origShowDesc);
      else Reflect.deleteProperty(HTMLDialogElement.prototype, "showModal");
      if (origCloseDesc) Object.defineProperty(HTMLDialogElement.prototype, "close", origCloseDesc);
      else Reflect.deleteProperty(HTMLDialogElement.prototype, "close");
    }
  });

  it("工作台支持创建结构视图与沙箱 HTML 视图，点击 ref 可跳转至关联文稿，并严格保持沙箱隔离", async () => {
    const graphDetail: client.ForgeViewDetail = {
      summary: {
        id: "工作台/关系图谱.forge.json",
        title: "关系图谱",
        description: "人物关联",
        renderer: "builtin:graph",
        kind: "file",
        manifest_path: "工作台/关系图谱.forge.json",
        data_path: "工作台/关系图谱.forge.json",
        html_path: null,
        valid: true,
        error: null,
      },
      manifest_raw: "{}",
      manifest_hash: "a".repeat(64),
      data_raw: JSON.stringify({
        nodes: [
          {
            id: "n1",
            label: "雨夜开篇",
            group: "主线",
            ref: firstDraft,
            note: "开篇场景",
          },
        ],
        edges: [],
      }),
      data_hash: "a".repeat(64),
      html_raw: null,
      html_hash: null,
    };
    const sandboxDetail: client.ForgeViewDetail = {
      summary: {
        id: "工作台/物品流转",
        title: "物品流转",
        description: "沙箱交互视图",
        renderer: "sandbox:html",
        kind: "bundle",
        manifest_path: "工作台/物品流转/forge.json",
        data_path: "工作台/物品流转/data.json",
        html_path: "工作台/物品流转/view.html",
        valid: true,
        error: null,
      },
      manifest_raw: "{}",
      manifest_hash: "b".repeat(64),
      data_raw: JSON.stringify({ items: [{ id: "i1", title: "青铜钥匙" }] }),
      data_hash: "c".repeat(64),
      html_raw: "<!doctype html><html><body><div>Sandbox</div></body></html>",
      html_hash: "d".repeat(64),
    };

    mocks.forgeCreateView.mockResolvedValue(graphDetail);
    mocks.forgeListViews.mockResolvedValue([graphDetail.summary, sandboxDetail.summary]);
    mocks.forgeLoadView.mockImplementation((_workId: string, viewId: string) =>
      Promise.resolve(viewId === sandboxDetail.summary.id ? sandboxDetail : graphDetail),
    );

    await click("Forge");
    await actAndFlush(() => {});
    expect(container.querySelector("main h1")?.textContent).toBe("工作台");

    await click("关系图谱");
    await actAndFlush(() => {});
    expect(mocks.forgeCreateView).toHaveBeenCalledWith("1", "关系图谱", "graph", undefined);
    expect(container.querySelector("main h1")?.textContent).toBe("关系图谱");

    await click("打开关联文稿");
    await actAndFlush(() => {});
    expect(mocks.openFile).toHaveBeenCalledWith(firstDraft);

    await click("Forge");
    await actAndFlush(() => {});
    await click("物品流转");
    await actAndFlush(() => {});
    const iframe = container.querySelector("main iframe");
    expect(iframe).not.toBeNull();
    expect(iframe?.getAttribute("sandbox")).toBe("allow-scripts");
  });

  it("剪贴板中的 Markdown 和截图按附件导入，普通文字保留原生粘贴", async () => {
    mockAgentConversation();
    await click("Quill");
    await click("新对话");
    const input = container.querySelector("#writing-assistant textarea");
    if (!input) throw new Error("找不到输入框");
    function paste(files: File[]) {
      const event = new Event("paste", { bubbles: true, cancelable: true });
      Object.defineProperty(event, "clipboardData", { value: { files } });
      input?.dispatchEvent(event);
      return event.defaultPrevented;
    }
    const screenshot = new File(["png"], "image.png", { type: "image/png" });
    expect(paste([])).toBe(false);
    await actAndFlush(() => expect(paste([screenshot])).toBe(true));
    expect(mocks.attachmentPaste).not.toHaveBeenCalled();
    mocks.getAgentSettings.mockResolvedValue([{
      ...deepSeek,
      settings: { ...deepSeek.settings, advanced: { ...deepSeek.settings.advanced, supports_vision: true } },
    }]);
    await actAndFlush(() => window.dispatchEvent(new Event("zembla-agent-settings-changed")));
    mocks.attachmentPaste.mockImplementation((_workId: string, name: string) =>
      Promise.resolve({
        name, path: "资料/附件/" + name, hash: "a".repeat(64), size_bytes: 3,
        kind: name.endsWith(".png") ? "image" : "document",
        extension: name.split(".").at(-1),
      }),
    );
    await act(async () => {
      expect(paste([new File(["# A"], "摘录.md"), screenshot])).toBe(true);
      await vi.waitFor(() => expect(mocks.attachmentPaste).toHaveBeenCalledTimes(2));
    });
    expect(mocks.attachmentPaste).toHaveBeenCalledWith("1", "摘录.md", "IyBB");
    expect(mocks.attachmentPaste).toHaveBeenCalledWith("1", "image.png", "cG5n");
    const tray = container.querySelector('#writing-assistant form ul[aria-label="附件"]');
    expect(tray?.textContent).toContain("摘录.md");
    expect(tray?.querySelector('img[alt="image.png"]')?.getAttribute("src")).toBe(
      "data:image/png;base64,AAAA",
    );
    expect(tray?.textContent).not.toContain("image.png");
    const remove = tray?.querySelector<HTMLButtonElement>('button[aria-label="移除附件 image.png"]');
    await actAndFlush(() => remove?.click());
    expect(tray?.querySelector("img")).toBeNull();
    expect(tray?.textContent).toContain("摘录.md");
  });

  it("拖入正文后引用作品相对路径和摘录，保留草稿且不复制文件", async () => {
    mockAgentConversation();
    mocks.agentReadFile.mockResolvedValueOnce({ text: "雨夜访客", hash: "x", read_only: false });
    mocks.agentComplete.mockResolvedValueOnce(JSON.stringify({ role: "assistant", content: "收到" }));
    await click("After");
    await click("正文/第一卷");
    await click("Quill");
    await click("新对话");
    const file = container.querySelector('button[aria-label="' + firstDraft + '"]');
    const input = container.querySelector("#writing-assistant textarea");
    if (!file || !input) throw new Error("找不到拖放目标");
    expect(file.getAttribute("draggable")).toBe("true");
    const values = new Map<string, string>();
    const transfer = {
      setData: (type: string, data: string) => values.set(type, data),
      getData: (type: string) => values.get(type),
      get types() { return Array.from(values.keys()); },
      files: [],
    };
    await actAndFlush(() => {
      for (const type of ["dragstart", "dragover", "drop"]) {
        const event = new Event(type, { bubbles: true, cancelable: true });
        Object.defineProperty(event, "dataTransfer", { value: transfer });
        (type === "dragstart" ? file : input).dispatchEvent(event);
      }
    });
    expect(container.querySelector("#writing-assistant form")?.textContent).toContain("@雨夜.md");
    expect(mocks.attachmentImport).not.toHaveBeenCalled();
    await sendAgentMessage("看看这篇");
    const payload = String(mocks.agentComplete.mock.calls[0]?.[0]);
    expect(payload).toContain(firstDraft);
    expect(payload).toContain("雨夜访客");
    expect(mocks.agentExtractMaterial).not.toHaveBeenCalled();
  });

  it("编辑器右键引用选中文本，打开会话后仍发送原始选区", async () => {
    mockAgentConversation();
    mocks.agentComplete.mockResolvedValueOnce(JSON.stringify({ role: "assistant", content: "收到" }));
    await click("After");
    await click("正文/第一卷");
    await click(firstDraft);
    const target = container.querySelector("main .ProseMirror p");
    if (!target) throw new Error("找不到文稿编辑器");
    registerEditorSelectionGetter(() => ({
      selection_text: "原来的正文", selection_start_line: 2, selection_end_line: 2, surrounding_context: null,
    }));
    await actAndFlush(() => target.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true })));
    registerEditorSelectionGetter(null);
    const quote = document.querySelector<HTMLButtonElement>('button[role="menuitem"]');
    expect(quote?.textContent).toContain("@ 引用选中文本");
    await actAndFlush(() => quote?.click());
    expect(container.querySelector("#writing-assistant form")?.textContent).toContain("@雨夜.md L2");
    await sendAgentMessage("帮我修改");
    expect(String(mocks.agentComplete.mock.calls[0]?.[0])).toContain("用户选中的文本");
    expect(String(mocks.agentComplete.mock.calls[0]?.[0])).toContain("原来的正文");
    expect(mocks.agentReadFile).not.toHaveBeenCalled();
  });

  it("输入框上传文档附件后发送摘录并展示附件胶囊", async () => {
    mockAgentConversation();
    mocks.select.mockResolvedValueOnce(["C:\\tmp\\资料.pdf"]);
    mocks.attachmentImport.mockResolvedValueOnce({
      imported: [
        {
          path: "资料/附件/资料.pdf",
          name: "资料.pdf",
          kind: "document",
          extension: "pdf",
          size_bytes: 1024,
          hash: "a".repeat(64),
        },
      ],
      rejected: [],
    });
    mocks.agentExtractMaterial.mockResolvedValue({
      path: "资料/附件/资料.pdf",
      format: "pdf",
      size_bytes: 1024,
      total_lines: 5,
      start_line: 1,
      end_line: 5,
      truncated: false,
      text: "第一段摘录",
      warning: null,
    });
    mocks.agentComplete.mockResolvedValueOnce(
      JSON.stringify({ role: "assistant", content: "已阅读附件。" }),
    );
    await click("Quill");
    await click("新对话");
    await openAttachmentPicker();
    expect(mocks.select).toHaveBeenCalledWith(
      expect.objectContaining({ multiple: true }),
    );
    expect(mocks.attachmentImport).toHaveBeenCalledWith("1", ["C:\\tmp\\资料.pdf"]);
    const form = container.querySelector("#writing-assistant form");
    expect(form?.querySelector('ul[aria-label="附件"]')?.textContent).toContain("资料.pdf");

    await sendAgentMessage("请阅读附件");
    await actAndFlush(() => {});
    expect(mocks.agentExtractMaterial).toHaveBeenCalledWith(
      "1",
      "资料/附件/资料.pdf",
      1,
      120,
    );
    const callArgs = mocks.agentComplete.mock.calls[0] as unknown[] | undefined;
    const request: unknown = callArgs?.[0];
    expect(typeof request).toBe("string");
    const payload = JSON.parse(String(request)) as {
      messages: { role: string; content: unknown }[];
    };
    const user = [...payload.messages].reverse().find((message) => message.role === "user");
    expect(typeof user?.content).toBe("string");
    expect(String(user?.content)).toContain("文本附件：资料.pdf");
    expect(String(user?.content)).toContain("第一段摘录");
    const assistant = container.querySelector("#writing-assistant");
    expect(assistant?.querySelector('article ul[aria-label="附件"]')?.textContent).toContain(
      "资料.pdf",
    );
    expect(form?.querySelector('ul[aria-label="附件"]')).toBeNull();
  });

  it("未开启图片输入时阻止图片上传，开启后可发送多模态图片", async () => {
    mockAgentConversation();
    await click("Quill");
    await click("新对话");
    mocks.select.mockResolvedValueOnce(["C:\\tmp\\人物.png"]);
    await openAttachmentPicker();
    expect(mocks.attachmentImport).not.toHaveBeenCalled();
    expect(container.textContent).toContain("支持图片输入");

    mocks.getAgentSettings.mockResolvedValue([
      {
        ...deepSeek,
        settings: {
          ...deepSeek.settings,
          advanced: { ...deepSeek.settings.advanced, supports_vision: true },
        },
      },
    ]);
    await actAndFlush(() => {
      window.dispatchEvent(new Event("zembla-agent-settings-changed"));
    });
    await actAndFlush(() => {});
    mocks.select.mockResolvedValueOnce(["C:\\tmp\\人物.png"]);
    mocks.attachmentImport.mockResolvedValueOnce({
      imported: [
        {
          path: "资料/附件/人物.png",
          name: "人物.png",
          kind: "image",
          extension: "png",
          size_bytes: 2048,
          hash: "b".repeat(64),
        },
      ],
      rejected: [],
    });
    mocks.agentComplete.mockResolvedValueOnce(
      JSON.stringify({ role: "assistant", content: "看到了。" }),
    );
    await openAttachmentPicker();
    expect(mocks.attachmentImport).toHaveBeenCalledWith("1", ["C:\\tmp\\人物.png"]);
    expect(container.querySelector('#writing-assistant form img[alt="人物.png"]')).not.toBeNull();
    await sendAgentMessage("看看这张图");
    await actAndFlush(() => {});
    expect(mocks.attachmentImageData).toHaveBeenCalledWith("1", "资料/附件/人物.png");
    const callArgs = mocks.agentComplete.mock.calls[0] as unknown[] | undefined;
    const request: unknown = callArgs?.[0];
    const payload = JSON.parse(String(request)) as {
      messages: { role: string; content: unknown }[];
    };
    const user = [...payload.messages].reverse().find((message) => message.role === "user");
    expect(Array.isArray(user?.content)).toBe(true);
    if (!Array.isArray(user?.content)) throw new Error("图片消息应为内容段数组");
    expect(user.content[1]).toEqual({
      type: "image_url",
      image_url: { url: "data:image/png;base64,AAAA" },
    });
    const sent = container.querySelector("#writing-assistant article ul[aria-label='附件']");
    expect(sent?.querySelector('img[alt="人物.png"]')?.getAttribute("src")).toBe(
      "data:image/png;base64,AAAA",
    );
    expect(sent?.textContent).not.toContain("人物.png");
  });

  it("加载历史会话时显示消息附件胶囊", async () => {
    const session: client.AgentSession = {
      summary: { id: "old-1", title: "旧会话", updated_at: "2026-12-16T00:00:00Z" },
      preferences: {
        endpoint: deepSeek.endpoint,
        model: "deepseek-flash",
        effort: "default",
      },
      messages: [
        {
          role: "user",
          content: "旧附件消息",
          attachments: [
            {
              path: "资料/附件/旧截图.png",
              name: "旧截图.png",
              kind: "image",
              extension: "png",
              size_bytes: 1024,
              hash: "e".repeat(64),
            },
            {
              path: "资料/附件/旧稿.pdf",
              name: "旧稿.pdf",
              kind: "document",
              extension: "pdf",
              size_bytes: 512,
              hash: "c".repeat(64),
            },
          ],
        },
        { role: "assistant", content: "收到" },
      ],
    };
    mocks.agentListSessions.mockResolvedValue([session.summary]);
    mocks.agentLoadSession.mockResolvedValue(session);
    await click("Quill");
    await actAndFlush(() => {});
    const assistant = container.querySelector('aside[aria-label="Quill"]');
    const button = Array.from(
      assistant?.querySelectorAll<HTMLButtonElement>("li button") ?? [],
    ).find((item) => item.textContent?.includes("旧会话"));
    if (!button) throw new Error("找不到历史会话");
    await actAndFlush(() => button.click());
    await actAndFlush(() => {});
    expect(
      assistant?.querySelector('article ul[aria-label="附件"]')?.textContent,
    ).toContain("旧稿.pdf");
    const image = assistant?.querySelector('article img[alt="旧截图.png"]');
    expect(image?.getAttribute("src")).toBe("data:image/png;base64,AAAA");
    await actAndFlush(() => image?.dispatchEvent(new Event("error")));
    expect(assistant?.textContent).toContain("图片预览不可用");
    expect(assistant?.textContent).toContain("旧稿.pdf");
  });

  it("附件托盘支持取消、拒绝提示、超限与移除", async () => {
    mockAgentConversation();
    await click("Quill");
    await click("新对话");
    const form = () => container.querySelector("#writing-assistant form");
    expect(form()?.querySelector('button[aria-label="添加附件或引用"]')).not.toBeNull();

    mocks.select.mockResolvedValueOnce(null);
    await openAttachmentPicker();
    expect(mocks.attachmentImport).not.toHaveBeenCalled();

    mocks.select.mockResolvedValueOnce(["C:\\tmp\\坏.txt"]);
    mocks.attachmentImport.mockResolvedValueOnce({
      imported: [],
      rejected: [{ name: "坏.txt", message: "不支持的文件类型" }],
    });
    await openAttachmentPicker();
    expect(container.textContent).toContain("不支持的文件类型");
    expect(form()?.querySelector('ul[aria-label="附件"]')).toBeNull();

    const paths = Array.from({ length: 9 }, (_, index) => `C:\\tmp\\附件${index}.md`);
    mocks.select.mockResolvedValueOnce(paths);
    mocks.attachmentImport.mockImplementationOnce((_workId: string, selected: string[]) =>
      Promise.resolve({
        imported: selected.map((_path, index) => ({
          path: `资料/附件/附件${index}.md`,
          name: `附件${index}.md`,
          kind: "document",
          extension: "md",
          size_bytes: 128,
          hash: "d".repeat(64),
        })),
        rejected: [],
      }),
    );
    await openAttachmentPicker();
    expect(mocks.attachmentImport).toHaveBeenLastCalledWith("1", paths.slice(0, 8));
    expect(container.textContent).toContain("单条消息最多添加 8 个附件");
    const tray = () => form()?.querySelector('ul[aria-label="附件"]');
    expect(tray()?.querySelectorAll("li")).toHaveLength(8);
    const remove = tray()?.querySelector<HTMLButtonElement>(
      'button[aria-label="移除附件 附件0.md"]',
    );
    if (!remove) throw new Error("找不到移除附件按钮");
    await actAndFlush(() => remove.click());
    expect(tray()?.querySelectorAll("li")).toHaveLength(7);
    expect(tray()?.textContent).not.toContain("附件0.md");
  });

  it("导入中禁止发送，写入失败时保留附件与草稿", async () => {
    mockAgentConversation();
    await click("Quill");
    await click("新对话");
    let resolveImport: (value: unknown) => void = () => {};
    mocks.attachmentImport.mockReturnValueOnce(
      new Promise((resolve) => {
        resolveImport = resolve;
      }),
    );
    mocks.select.mockResolvedValueOnce(["C:\\tmp\\资料.pdf"]);
    await openAttachmentPicker();
    const input = container.querySelector<HTMLTextAreaElement>(
      "#writing-assistant textarea",
    );
    if (!input) throw new Error("找不到助手输入框");
    await actAndFlush(() => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set?.call(
        input,
        "请阅读附件",
      );
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    const send = container.querySelector<HTMLButtonElement>(
      '#writing-assistant button[aria-label="发送"]',
    );
    expect(send?.disabled).toBe(true);

    await actAndFlush(() =>
      resolveImport({
        imported: [
          {
            path: "资料/附件/资料.pdf",
            name: "资料.pdf",
            kind: "document",
            extension: "pdf",
            size_bytes: 1024,
            hash: "a".repeat(64),
          },
        ],
        rejected: [],
      }),
    );
    await actAndFlush(() => {});
    expect(send?.disabled).toBe(false);

    mocks.agentUpdateSession.mockRejectedValueOnce(new Error("写入失败"));
    await click("发送");
    await actAndFlush(() => {});
    expect(container.textContent).toContain("写入失败");
    expect(
      container.querySelector('#writing-assistant form ul[aria-label="附件"]')?.textContent,
    ).toContain("资料.pdf");
    expect(input.value).toBe("请阅读附件");
  });

  it("长对话支持加载更早消息、默认折叠旧压缩段并支持达上限后一键继续执行（Q10）", async () => {
    let storedMessages: client.AgentSession["messages"] = [
      { role: "user", content: "早期折叠前问句" },
      { role: "assistant", content: "早期折叠前答复" },
      { role: "user", content: "保留的近轮问句" },
      {
        role: "notice",
        content: "已压缩早期对话",
        compaction: {
          summary: "前两章设定摘要",
          compacted_count: 2,
          before_tokens: 1200,
          after_tokens: 200,
          created_at: "2026-12-17T00:00:00Z",
          kept_recent_count: 1,
        },
      },
      { role: "assistant", content: "最新活跃回复" },
    ];
    const baseSummary: client.AgentSessionSummary = {
      id: "long-q10",
      title: "超长会话",
      updated_at: "2026-12-17T00:00:00Z",
    };
    const basePrefs: client.AgentSession["preferences"] = {
      endpoint: deepSeek.endpoint,
      model: "deepseek-flash",
      effort: "default",
    };

    mocks.agentListSessions.mockResolvedValue([baseSummary]);
    mocks.agentLoadSession.mockImplementation(() =>
      Promise.resolve({
        summary: baseSummary,
        preferences: basePrefs,
        messages: storedMessages,
        total_messages: storedMessages.length + 2,
        oldest_seq: 2,
        has_more: true,
      }),
    );
    mocks.agentLoadSessionMessages.mockResolvedValueOnce({
      messages: [
        { role: "user", content: "最开头第一问" },
        { role: "assistant", content: "最开头第一答" },
      ],
      total_messages: storedMessages.length + 2,
      oldest_seq: 0,
      has_more: false,
    });
    mocks.agentUpdateSession.mockImplementation(
      (
        _workId: string,
        _area: string,
        _id: string,
        update: { action: string; messages?: client.AgentSession["messages"] },
      ) => {
        if (update.action === "append" && update.messages) {
          storedMessages = [...storedMessages, ...update.messages];
        }
        return Promise.resolve({
          summary: baseSummary,
          preferences: basePrefs,
          messages: storedMessages,
          total_messages: storedMessages.length + 2,
          oldest_seq: 2,
          has_more: true,
        });
      },
    );

    await click("Quill");
    await actAndFlush(() => {});
    const assistant = container.querySelector('aside[aria-label="Quill"]');
    const sessionButton = Array.from(
      assistant?.querySelectorAll<HTMLButtonElement>("li button") ?? [],
    ).find((item) => item.textContent?.includes("超长会话"));
    if (!sessionButton) throw new Error("找不到超长会话");
    await actAndFlush(() => sessionButton.click());
    await actAndFlush(() => {});

    expect(assistant?.textContent).toContain("加载更早消息（还有 2 条）");
    expect(assistant?.textContent).toContain("展开更早的 2 条已压缩消息");
    expect(assistant?.textContent).not.toContain("早期折叠前问句");
    expect(assistant?.textContent).toContain("保留的近轮问句");
    expect(assistant?.textContent).toContain("前两章设定摘要");

    await click("展开更早的 2 条已压缩消息");
    expect(assistant?.textContent).toContain("早期折叠前问句");

    await click("加载更早消息（还有 2 条）");
    await actAndFlush(() => {});
    expect(assistant?.textContent).toContain("最开头第一问");
    expect(assistant?.textContent).not.toContain("加载更早消息");

    mocks.agentListFiles.mockResolvedValue([firstDraft]);
    let callIdx = 0;
    mocks.agentComplete.mockImplementation(() => {
      callIdx += 1;
      if (callIdx <= 20) {
        return Promise.resolve(
          JSON.stringify({
            role: "assistant",
            content: null,
            tool_calls: [
              {
                id: `step_tc_${callIdx}`,
                type: "function",
                function: { name: "list_files", arguments: "{}" },
              },
            ],
          }),
        );
      }
      return Promise.resolve(
        JSON.stringify({ role: "assistant", content: "已续跑完成剩余章节。" }),
      );
    });

    await click("权限模式 · 严格模式");
    await click("完全模式");
    const input = container.querySelector<HTMLTextAreaElement>("#writing-assistant textarea");
    if (!input) throw new Error("找不到助手输入框");
    await actAndFlush(() => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set?.call(
        input,
        "开始长任务",
      );
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await click("发送");
    await vi.waitFor(() => expect(assistant?.textContent).toContain("继续执行"), {
      timeout: 3000,
    });
    expect(assistant?.textContent).toContain("本轮接近步数上限");

    await click("继续执行");
    await vi.waitFor(() => expect(assistant?.textContent).toContain("已续跑完成剩余章节。"), {
      timeout: 3000,
    });
  });
});
