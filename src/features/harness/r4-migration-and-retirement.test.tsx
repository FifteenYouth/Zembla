import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { zhCN } from "../../i18n/zh-CN";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const mocks = vi.hoisted(() => ({
  agentListSessions: vi.fn(),
  agentLoadSession: vi.fn(),
  agentLoadSessionMessages: vi.fn(),
  previewMigration: vi.fn(),
  executeMigration: vi.fn(),
  rollbackMigration: vi.fn(),
  loadMigrationRuns: vi.fn(),
  setAgentStageView: vi.fn(),
}));

const harnessState = vi.hoisted(() => ({
  error: "",
  loading: false,
  studio: null,
  workOverviews: {},
  agentTargetWork: { workId: "work-r4", title: "雨城旧书店", path: "D:/Books/rain" },
  agentStageView: "records" as const,
  migrationPreview: {
    work_id: "work-r4",
    markdown_file_count: 5,
    legacy_profile_count: 6,
    legacy_skill_count: 2,
    legacy_conversation_count: 1,
    legacy_papyrus_count: 1,
    legacy_decision_count: 2,
    review_item_count: 3,
  },
  migrationRunsByWork: {
    "work-r4": [
      {
        id: "mig_01",
        status: "completed",
        review_item_count: 3,
        created_at: "2026-12-30T01:00:00Z",
        updated_at: "2026-12-30T01:00:00Z",
      },
    ],
  },
  lastMigrationResult: {
    migration_id: "mig_01",
    work_id: "work-r4",
    markdown_files_verified: 5,
    assistants_migrated: 6,
    roles_migrated: 6,
    skills_migrated: 2,
    historical_papyrus_runs_migrated: 1,
    decisions_migrated: 2,
    backup_checkpoint_id: "cp_backup_01",
    review_item_count: 3,
    deduplicated: false,
  },
  setAgentStageView: mocks.setAgentStageView,
  previewMigration: mocks.previewMigration,
  executeMigration: mocks.executeMigration,
  rollbackMigration: mocks.rollbackMigration,
  loadMigrationRuns: mocks.loadMigrationRuns,
}));

vi.mock("../../ipc/client", () => ({
  agentListSessions: mocks.agentListSessions,
  agentLoadSession: mocks.agentLoadSession,
  agentLoadSessionMessages: mocks.agentLoadSessionMessages,
  reviseGoal: vi.fn(),
  studioSkillBody: vi.fn(),
}));

vi.mock("../forge/forge-inspector", () => ({
  ForgeInspector: () => null,
}));

vi.mock("./desk-run", () => ({
  studioId: "__studio__",
  dispatchWorkflowStep: vi.fn(),
  useDesk: () => ({
    tickets: {},
    current: {},
    select: vi.fn(),
  }),
}));

vi.mock("./desk-actions", () => ({
  pick: vi.fn(),
}));

vi.mock("./store", () => ({
  mapStatusToAuthorStage: () => "executed",
  useHarnessStore: (selector?: (s: typeof harnessState) => unknown) =>
    selector ? selector(harnessState) : harnessState,
}));

import { MigrationPanel, WorkbenchPage } from "./WorkbenchPages";

const workFixture = {
  id: "work-r4",
  title: "雨城旧书店",
  path: "D:/Books/rain",
  read_only: false,
  file_count: 5,
  missing: false,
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

function findButton(label: string | RegExp): HTMLButtonElement {
  const buttons = [...container.querySelectorAll("button")];
  const match = buttons.find((b) =>
    typeof label === "string"
      ? (b.textContent ?? "").trim() === label
      : label.test(b.textContent ?? ""),
  );
  if (!match) {
    throw new Error(`未找到按钮: ${String(label)}`);
  }
  return match;
}

describe("R4 无损迁移 UI 与旧历史只读归档", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    mocks.executeMigration.mockResolvedValue({
      ...harnessState.lastMigrationResult,
    });
    mocks.rollbackMigration.mockResolvedValue(undefined);
    mocks.loadMigrationRuns.mockResolvedValue(undefined);
    mocks.agentListSessions.mockImplementation((_workId: string, area: string) =>
      Promise.resolve(
        area === "manuscript"
          ? [
              {
                id: "legacy-s1",
                title: "旧版第一章审稿",
                updated_at: "2026-12-20T10:00:00Z",
                archived: false,
                pinned: false,
              },
            ]
          : [],
      ),
    );
    mocks.agentLoadSession.mockResolvedValue({
      summary: {
        id: "legacy-s1",
        title: "旧版第一章审稿",
        updated_at: "2026-12-20T10:00:00Z",
      },
      preferences: {
        endpoint: "https://example.com/v1/chat/completions",
        model: "legacy-model",
        effort: "default",
      },
      messages: [
        { role: "assistant", content: "第二段过渡略快，可保留一拍雨声。" },
      ],
      total_messages: 2,
      oldest_seq: 2,
      has_more: true,
    });
    mocks.agentLoadSessionMessages.mockResolvedValue({
      messages: [{ role: "user", content: "请帮我看看第一章开头节奏。" }],
      total_messages: 2,
      oldest_seq: 1,
      has_more: false,
    });
  });

  afterEach(() => {
    act(() => {
      root.unmount();
    });
    container.remove();
  });

  it("records 页已移除旧 tools 入口并提供只读旧会话归档与分页回查", async () => {
    act(() => {
      root.render(
        <WorkbenchPage
          work={workFixture}
          id="work-r4"
          view="records"
          files={[]}
          open={vi.fn()}
          initial={null}
          clear={vi.fn()}
          seed={null}
        />,
      );
    });
    await flush();

    expect(container.textContent ?? "").not.toContain("兼容旧历史会话");
    act(() => {
      findButton(zhCN.desk.legacyHistoryToggleOpen).click();
    });
    await flush();

    expect(mocks.agentListSessions).toHaveBeenCalledTimes(6);
    act(() => {
      findButton(/旧版第一章审稿/).click();
    });
    await flush();

    expect(container.textContent ?? "").toContain("第二段过渡略快，可保留一拍雨声。");
    act(() => {
      findButton(zhCN.desk.legacyHistoryLoadMore).click();
    });
    await flush();

    expect(container.textContent ?? "").toContain("请帮我看看第一章开头节奏。");
    expect(mocks.agentLoadSessionMessages).toHaveBeenCalledWith(
      "work-r4",
      "manuscript",
      "legacy-s1",
      2,
    );
  });

  it("MigrationPanel 展示旧决定计数、迁移前快照与回滚入口", async () => {
    act(() => {
      root.render(<MigrationPanel work={workFixture} />);
    });
    await flush();

    expect(mocks.loadMigrationRuns).toHaveBeenCalledWith("work-r4");
    expect(container.textContent ?? "").toContain("旧决定 2");
    expect(container.textContent ?? "").toContain("迁移前快照 cp_backup_01");
    expect(container.textContent ?? "").toContain("迁入决定 2 条");

    act(() => {
      findButton(zhCN.desk.migrationExecuteBtn).click();
    });
    await flush();
    expect(mocks.executeMigration).toHaveBeenCalledWith("work-r4");
    expect(container.textContent ?? "").toContain("建立 6 个岗位映射，迁入 2 条作品决定");

    act(() => {
      findButton(zhCN.desk.migrationRollbackBtn).click();
    });
    await flush();
    expect(mocks.rollbackMigration).toHaveBeenCalledWith("work-r4", "mig_01");
    expect(container.textContent ?? "").toContain(zhCN.desk.migrationRolledBack);
  });
});
