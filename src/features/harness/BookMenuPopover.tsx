/**
 * R3 共同顶栏书名弹层（圆角浮卡）。
 *
 * 严格遵循 `control-placement.md` 与 `long-use-experience.md`：
 * - 「本书分工」直接打开可拖拽分工浮窗卡，绝不切换 Editor 正在写的稿纸；
 * - Agent 模式下点选其他书只切 `agentTargetWork`，只有显式点「去写作」才请求切换 Editor 作品；
 * - 提供无书「编辑室随谈」与「打开文件夹 / 新建作品」。
 */

import { useEffect, useMemo, useRef, useState } from "react";
import {
  BookOpen,
  FolderOpen,
  MessageCircle,
  Plus,
  Search,
  SlidersHorizontal,
  Waypoints,
} from "lucide-react";
import { zhCN } from "../../i18n/zh-CN";
import type { RecentWorkInfo, WorkInfo } from "../../ipc/bindings";
import type { AgentTargetWork } from "./store";

const tr = zhCN.harness.r3;

export interface BookMenuPopoverProps {
  open: boolean;
  onClose: () => void;
  mode: "editor" | "agent";
  editorWork: WorkInfo | null;
  agentTargetWork: AgentTargetWork | null;
  recentWorks: RecentWorkInfo[];
  studioWorks: { work_id: string; title: string; path: string; pinned?: boolean }[];
  onOpenStaffing: (target: AgentTargetWork) => void;
  onOpenBookPrefs: (target: AgentTargetWork) => void;
  onQuickOpenFile: () => void;
  onSelectAgentTarget: (target: AgentTargetWork | null) => void;
  onSwitchEditorWork: (path: string) => void;
  onOpenFolder: () => void;
  onNewWork: () => void;
}

export function BookMenuPopover({
  open,
  onClose,
  mode,
  editorWork,
  agentTargetWork,
  recentWorks,
  studioWorks,
  onOpenStaffing,
  onOpenBookPrefs,
  onQuickOpenFile,
  onSelectAgentTarget,
  onSwitchEditorWork,
  onOpenFolder,
  onNewWork,
}: BookMenuPopoverProps) {
  const [query, setQuery] = useState("");
  const containerRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (!open) return;
    requestAnimationFrame(() => inputRef.current?.focus());
    function handleOutside(e: MouseEvent) {
      const target = e.target;
      if (
        target instanceof Node &&
        !containerRef.current?.contains(target) &&
        !(target instanceof Element && target.closest(".tb-path"))
      ) {
        onClose();
      }
    }
    function handleKey(e: KeyboardEvent) {
      if (e.key === "Escape") {
        e.stopPropagation();
        onClose();
      }
    }
    window.addEventListener("mousedown", handleOutside);
    window.addEventListener("keydown", handleKey);
    return () => {
      window.removeEventListener("mousedown", handleOutside);
      window.removeEventListener("keydown", handleKey);
    };
  }, [open, onClose]);

  const books = useMemo(() => {
    const map = new Map<string, AgentTargetWork & { pinned?: boolean }>();
    for (const w of recentWorks) {
      map.set(w.id, { workId: w.id, title: w.title, path: w.path });
    }
    for (const w of studioWorks) {
      map.set(w.work_id, {
        workId: w.work_id,
        title: w.title,
        path: w.path,
        ...(w.pinned ? { pinned: true } : {}),
      });
    }
    if (editorWork) {
      map.set(editorWork.id, {
        workId: editorWork.id,
        title: editorWork.title,
        path: editorWork.path,
      });
    }
    const q = query.trim().toLowerCase();
    return [...map.values()]
      .filter((b) => !q || `${b.title} ${b.path}`.toLowerCase().includes(q))
      .sort((a, b) => Number(Boolean(b.pinned)) - Number(Boolean(a.pinned)));
  }, [editorWork, recentWorks, studioWorks, query]);

  if (!open) return null;

  const focusBook: AgentTargetWork | null =
    mode === "agent"
      ? agentTargetWork
      : editorWork
        ? { workId: editorWork.id, title: editorWork.title, path: editorWork.path }
        : null;

  return (
    <div
      ref={containerRef}
      className="wb-book-popover"
      role="dialog"
      aria-label={tr.bookMenuTitle}
      data-book-menu-popover=""
    >
      <label className="wb-book-popover-search">
        <Search size={12} />
        <input
          ref={inputRef}
          type="search"
          value={query}
          placeholder={zhCN.desk.workSearch}
          onChange={(e) => setQuery(e.target.value)}
        />
      </label>

      {focusBook && (
        <div className="wb-book-popover-actions">
          <div className="wb-book-section-label">{zhCN.harness.settingsRedesign.bookMenuActionsLabel}</div>
          <button
            type="button"
            onClick={() => {
              onOpenStaffing(focusBook);
              onClose();
            }}
          >
            <Waypoints size={13} />
            <span>{tr.openStaffing}</span>
          </button>
          <button
            type="button"
            onClick={() => {
              onOpenBookPrefs(focusBook);
              onClose();
            }}
          >
            <SlidersHorizontal size={13} />
            <span>{tr.openBookPrefs}</span>
          </button>
          {mode === "editor" && editorWork && (
            <button
              type="button"
              onClick={() => {
                onQuickOpenFile();
                onClose();
              }}
            >
              <Search size={13} />
              <span>{tr.quickOpenFile}</span>
            </button>
          )}
        </div>
      )}

      <div className="wb-book-popover-list">
        <div className="wb-book-section-label">{zhCN.harness.settingsRedesign.bookMenuWorksLabel}</div>
        {mode === "agent" && (
          <button
            type="button"
            className="wb-book-item"
            aria-pressed={!agentTargetWork}
            onClick={() => {
              onSelectAgentTarget(null);
              onClose();
            }}
          >
            <MessageCircle size={14} />
            <span className="wb-book-item-title">{tr.studioFreeTalk}</span>
          </button>
        )}

        {books.map((book) => {
          const isEditorCurrent = editorWork?.id === book.workId;
          const isAgentCurrent = mode === "agent" && agentTargetWork?.workId === book.workId;
          return (
            <div key={book.workId} className="wb-book-row">
              <button
                type="button"
                className="wb-book-item"
                aria-pressed={mode === "agent" ? isAgentCurrent : isEditorCurrent}
                title={book.path}
                onClick={() => {
                  if (mode === "agent") {
                    onSelectAgentTarget({
                      workId: book.workId,
                      title: book.title,
                      path: book.path,
                    });
                  } else if (!isEditorCurrent) {
                    onSwitchEditorWork(book.path);
                  }
                  onClose();
                }}
              >
                <BookOpen size={14} />
                <span className="wb-book-item-copy">
                  <span className="wb-book-item-title">{book.title}</span>
                  <small>{book.path}</small>
                </span>
                {isEditorCurrent && <span className="wb-pill-soft">{tr.currentBookBadge}</span>}
              </button>
              {mode === "agent" && !isEditorCurrent && (
                <button
                  type="button"
                  className="wb-book-write-btn"
                  onClick={() => {
                    onSwitchEditorWork(book.path);
                    onClose();
                  }}
                >
                  {tr.switchToWrite}
                </button>
              )}
            </div>
          );
        })}

        {books.length === 0 && <p className="wb-book-empty">{tr.noRecentWorks}</p>}
      </div>

      <div className="wb-book-popover-foot">
        <button
          type="button"
          onClick={() => {
            onOpenFolder();
            onClose();
          }}
        >
          <FolderOpen size={13} />
          <span>{tr.openFolderAction}</span>
        </button>
        <button
          type="button"
          onClick={() => {
            onNewWork();
            onClose();
          }}
        >
          <Plus size={13} />
          <span>{tr.newWorkAction}</span>
        </button>
      </div>
    </div>
  );
}
