/**
 * R3 Agent 左侧话题驱动导航。
 *
 * - 废除旧版「工作 / 编辑部 / 方法 / 记录」四分类管理后台导航与固定 `"Folio"` / `"Atlas"` 入口；
 * - 顶行：实时搜索 + 「新对话」；
 * - 「等我处理」（实时徽标聚合待审批、待确认/待对账变更、待对照候选与未决问题）；
 * - 「编辑室随谈」（无书话题）与按书折叠的话题分组（`[data-harness-works-list]` / `details[data-work-group]`）；
 * - 每本书支持快捷新建话题、打开「本书分工」浮窗卡（不切 Editor）、打开「本书偏好」与显式「去写作」；
 * - 底部紧凑入口直达设置中的助手库、方法/技能与长期目标。
 */

import { useMemo, useState } from "react";
import {
  BookOpen,
  ClipboardCheck,
  Inbox,
  MessageCircle,
  Plus,
  Search,
  SlidersHorizontal,
  Sparkles,
  Users,
  Waypoints,
  Workflow,
} from "lucide-react";
import type { RecentWorkInfo, WorkInfo } from "../../ipc/bindings";
import { zhCN } from "../../i18n/zh-CN";
import type { SettingsSectionId } from "../settings/settings-controls";
import { type AgentTargetWork, useHarnessStore } from "./store";
import { studioId, useDesk, type Ticket } from "./desk-run";

const t = zhCN.desk;
const tr = zhCN.harness.r3;

function ticketStatusTone(j: Ticket): "approval" | "reconcile" | "busy" | "draft" | "idle" {
  if (j.persistenceState === "reconcile_required" || j.unknownWriteChangeIds.length > 0) {
    return "reconcile";
  }
  if (
    j.state === "approval" ||
    j.state === "waiting" ||
    j.pendingChanges.some((c) => c.status === "pending")
  ) {
    return "approval";
  }
  if (j.state === "busy") return "busy";
  if (j.draft.trim()) return "draft";
  return "idle";
}

function ticketTitle(j: Ticket): string {
  return j.title || j.goal || j.draft || t.intents[j.req.intent];
}

export function AgentStudioSidebar({
  editorWork,
  recentWorks = [],
  agentFreeTalk = false,
  onFreeTalkChange,
  onOpenBookPreferences,
  onOpenStaffing,
  onOpenSettingsSection,
  onSwitchEditorWork,
}: {
  editorWork: WorkInfo | null;
  recentWorks?: RecentWorkInfo[];
  agentFreeTalk?: boolean;
  onFreeTalkChange?: (freeTalk: boolean) => void;
  onOpenBookPreferences: (target: AgentTargetWork) => void;
  onOpenStaffing: (target: AgentTargetWork) => void;
  onOpenSettingsSection: (section: SettingsSectionId) => void;
  onSwitchEditorWork: (path: string) => void;
}) {
  const {
    studio,
    workOverviews,
    agentTargetWork: target,
    selectAgentTargetWork: choose,
    agentStageView: view,
    setAgentStageView: go,
  } = useHarnessStore();
  const { tickets, current, select } = useDesk();
  const [query, setQuery] = useState("");

  const works = useMemo(() => {
    const map = new Map<string, AgentTargetWork>();
    for (const w of recentWorks) {
      map.set(w.id, { workId: w.id, title: w.title, path: w.path });
    }
    for (const w of studio?.works ?? []) {
      map.set(w.work_id, { workId: w.work_id, title: w.title, path: w.path });
    }
    if (editorWork) {
      map.set(editorWork.id, {
        workId: editorWork.id,
        title: editorWork.title,
        path: editorWork.path,
      });
    }
    return [...map.values()];
  }, [editorWork, recentWorks, studio?.works]);

  const activeBookId = agentFreeTalk ? studioId : (target?.workId ?? editorWork?.id ?? studioId);
  const q = query.trim().toLowerCase();

  const matchesQuery = (j: Ticket, bookTitle = "") => {
    if (!q) return true;
    return [
      bookTitle,
      j.title,
      j.goal,
      j.draft,
      j.req.path ?? "",
      ...j.req.participants.map((p) => p.name),
      ...j.turns.map((turn) => turn.goal),
    ]
      .join(" ")
      .toLowerCase()
      .includes(q);
  };

  const freeTalkTickets = useMemo(
    () =>
      Object.values(tickets)
        .filter((j) => j.req.workId === studioId && j.visibility === "normal" && matchesQuery(j, tr.freeTalkSection))
        .sort(
          (a, b) =>
            Number(b.pinned) - Number(a.pinned) ||
            b.req.createdAt.localeCompare(a.req.createdAt),
        ),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- matchesQuery only depends on q
    [tickets, q],
  );

  const inboxCount = useMemo(() => {
    let count = 0;
    for (const j of Object.values(tickets)) {
      if (j.visibility !== "normal") continue;
      if (j.state === "approval" || j.state === "waiting") count += 1;
      count += j.pendingChanges.filter(
        (c) => c.status === "pending" || c.status === "reconciling",
      ).length;
      count += j.deliveries.filter(
        (d) => (d.kind === "rewrite" || d.kind === "continue") && d.status === "ready",
      ).length;
    }
    for (const overview of Object.values(workOverviews)) {
      for (const run of overview.runs) {
        count += run.open_questions.filter((item) => item.status === "open").length;
      }
    }
    return count;
  }, [tickets, workOverviews]);

  function startNewChat(book: AgentTargetWork | null) {
    onFreeTalkChange?.(book === null);
    choose(book);
    const id = book?.workId ?? studioId;
    select(id, "");
    go("chat");
  }

  return (
    <aside className="wb-nav wb-nav-r3">
      <div className="wb-nav-top">
        <label className="wb-nav-search">
          <Search size={13} />
          <input
            data-nav-search=""
            type="search"
            placeholder={tr.searchPlaceholder}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
        </label>
        <button
          type="button"
          className="wb-nav-new-btn"
          title={tr.newChatBtn}
          aria-label={tr.newChatBtn}
          onClick={() =>
            startNewChat(
              activeBookId === studioId
                ? null
                : (works.find((w) => w.workId === activeBookId) ?? null),
            )
          }
        >
          <Plus size={14} />
          <span>{tr.newChatBtn}</span>
        </button>
      </div>

      <button
        type="button"
        className="wb-nav-inbox-btn"
        aria-current={view === "inbox" ? "page" : undefined}
        data-nav-inbox=""
        onClick={() => go("inbox")}
      >
        <Inbox size={15} />
        <span>{tr.inboxLabel}</span>
        {inboxCount > 0 && (
          <em className="wb-inbox-badge" data-inbox-count={inboxCount}>
            {inboxCount}
          </em>
        )}
      </button>

      <div className="wb-nav-scroll">
        <section className="wb-nav-section">
          <div className="wb-nav-section-head">
            <h4>
              <MessageCircle size={12} />
              {tr.freeTalkSection}
            </h4>
            <button
              type="button"
              className="wb-nav-mini-icon"
              title={tr.newChatBtn}
              aria-label={tr.freeTalkSection + " " + tr.newChatBtn}
              onClick={() => startNewChat(null)}
            >
              <Plus size={13} />
            </button>
          </div>
          {freeTalkTickets.length > 0 ? (
            <div className="wb-topic-list">
              {freeTalkTickets.slice(0, 12).map((j) => {
                const tone = ticketStatusTone(j);
                const active = view === "chat" && activeBookId === studioId && current[studioId] === j.req.id;
                return (
                  <button
                    key={j.req.id}
                    type="button"
                    className="wb-topic-item"
                    aria-current={active ? "page" : undefined}
                    onClick={() => {
                      onFreeTalkChange?.(true);
                      choose(null);
                      select(studioId, j.req.id);
                      go("chat");
                    }}
                  >
                    <i className={`wb-topic-dot is-${tone}`} aria-hidden="true" />
                    <span>{ticketTitle(j)}</span>
                  </button>
                );
              })}
            </div>
          ) : (
            !q && (
              <button
                type="button"
                className="wb-topic-empty-btn"
                onClick={() => startNewChat(null)}
              >
                {tr.newChatBtn}
              </button>
            )
          )}
        </section>

        <section className="wb-nav-section" data-harness-works-list="">
          <div className="wb-nav-section-head">
            <h4>
              <BookOpen size={12} />
              {tr.booksSection}
            </h4>
          </div>
          {works
            .filter(
              (w) =>
                !q ||
                `${w.title} ${w.path}`.toLowerCase().includes(q) ||
                Object.values(tickets).some(
                  (j) => j.req.workId === w.workId && j.visibility === "normal" && matchesQuery(j, w.title),
                ),
            )
            .map((w) => {
              const isEditorCurrent = editorWork?.id === w.workId;
              const isActive = activeBookId === w.workId;
              const bookTickets = Object.values(tickets)
                .filter(
                  (j) =>
                    j.req.workId === w.workId &&
                    j.visibility === "normal" &&
                    matchesQuery(j, w.title),
                )
                .sort(
                  (a, b) =>
                    Number(b.pinned) - Number(a.pinned) ||
                    b.req.createdAt.localeCompare(a.req.createdAt),
                );
              return (
                <details
                  key={w.workId}
                  className="wb-book-group"
                  data-work-group={w.workId}
                  open={isActive || !!q}
                >
                  <summary>
                    <button
                      type="button"
                      className="wb-book-group-title"
                      title={w.path}
                      aria-pressed={isActive}
                      onClick={(e) => {
                        e.preventDefault();
                        onFreeTalkChange?.(false);
                        choose(w);
                        select(w.workId, useDesk.getState().current[w.workId] ?? "");
                        go(isEditorCurrent ? "chat" : "tasks");
                      }}
                    >
                      <BookOpen size={13} />
                      <span>{w.title}</span>
                    </button>
                    <div className="wb-book-group-actions">
                      <button
                        type="button"
                        className="wb-nav-mini-icon"
                        title={tr.newTopicInBook(w.title)}
                        aria-label={tr.newTopicInBook(w.title)}
                        onClick={(e) => {
                          e.preventDefault();
                          e.stopPropagation();
                          startNewChat(w);
                        }}
                      >
                        <Plus size={12} />
                      </button>
                      <button
                        type="button"
                        className="wb-nav-mini-icon"
                        title={tr.openStaffingForBook(w.title)}
                        aria-label={tr.openStaffingForBook(w.title)}
                        onClick={(e) => {
                          e.preventDefault();
                          e.stopPropagation();
                          onOpenStaffing(w);
                        }}
                      >
                        <Waypoints size={12} />
                      </button>
                      {isEditorCurrent && (
                        <button
                          type="button"
                          className="wb-nav-mini-icon"
                          title={zhCN.harness.openBookPrefsTitle(w.title)}
                          aria-label={zhCN.harness.openBookPrefsTitle(w.title)}
                          onClick={(e) => {
                            e.preventDefault();
                            e.stopPropagation();
                            onOpenBookPreferences(w);
                          }}
                        >
                          <SlidersHorizontal size={12} />
                        </button>
                      )}
                    </div>
                  </summary>
                  <div className="wb-book-group-body">
                    {bookTickets.slice(0, 15).map((j) => {
                      const tone = ticketStatusTone(j);
                      const isCurrentTopic =
                        view === "chat" && activeBookId === w.workId && current[w.workId] === j.req.id;
                      return (
                        <button
                          key={j.req.id}
                          type="button"
                          className="wb-topic-item"
                          aria-current={isCurrentTopic ? "page" : undefined}
                          onClick={() => {
                            onFreeTalkChange?.(false);
                            choose(w);
                            select(w.workId, j.req.id);
                            go(isEditorCurrent ? "chat" : "tasks");
                          }}
                        >
                          <i className={`wb-topic-dot is-${tone}`} aria-hidden="true" />
                          <span>{ticketTitle(j)}</span>
                        </button>
                      );
                    })}
                    <div className="wb-book-sublinks">
                      <button
                        type="button"
                        aria-current={isActive && view === "tasks" ? "page" : undefined}
                        onClick={() => {
                          onFreeTalkChange?.(false);
                          choose(w);
                          go("tasks");
                        }}
                      >
                        <Workflow size={12} />
                        <span>{tr.goalsShortcut}</span>
                      </button>
                      <button
                        type="button"
                        aria-current={isActive && view === "records" ? "page" : undefined}
                        onClick={() => {
                          onFreeTalkChange?.(false);
                          choose(w);
                          go("records");
                        }}
                      >
                        <ClipboardCheck size={12} />
                        <span>{tr.recordsShortcut}</span>
                      </button>
                      {!isEditorCurrent && (
                        <button
                          type="button"
                          className="wb-book-write-link"
                          onClick={() => onSwitchEditorWork(w.path)}
                        >
                          <span>{tr.switchToWrite}</span>
                        </button>
                      )}
                    </div>
                  </div>
                </details>
              );
            })}
        </section>
      </div>

      <div className="wb-nav-foot-links" data-harness-studio-nav="">
        <button
          type="button"
          title={tr.assistantLibTitle}
          onClick={() => onOpenSettingsSection("assistant_lib")}
        >
          <Users size={14} />
          <span>{tr.assistantLibTitle}</span>
        </button>
        <button
          type="button"
          title={tr.assetsShortcut}
          onClick={() => onOpenSettingsSection("skills")}
        >
          <Sparkles size={14} />
          <span>{tr.assetsShortcut}</span>
        </button>
        {editorWork && (
          <button
            type="button"
            title={zhCN.harness.roleWorkbenchBtn}
            onClick={() =>
              onOpenStaffing({
                workId: editorWork.id,
                title: editorWork.title,
                path: editorWork.path,
              })
            }
          >
            <Waypoints size={14} />
            <span>{tr.openStaffing}</span>
          </button>
        )}
      </div>
    </aside>
  );
}
