/**
 * 无作品状态下的真实编辑室工作台（交互逻辑取自 `studio-library-lab.html` 与 `studio-experience-lab.html`，
 * 视觉严格遵循微火 Mac 原生暖白实色排版体系）。
 *
 * 未打开作品时，作者可直接：
 * 1. 选择与主编 Folio 或创造助手 Atlas 构思方向与协作习惯；
 * 2. 写下一句构思并直接创建新书（把构思无缝带入新书对话）；
 * 3. 从作品库一键进入最近作品写作或管理编辑室资产与设置。
 */

import { useState } from "react";
import { ArrowRight, BookOpen, FolderOpen, Plus, Search, Settings, Sparkles, Wrench } from "lucide-react";
import { zhCN } from "../../i18n/zh-CN";
import type { RecentWorkInfo } from "../../ipc/bindings";
import { useHarnessStore } from "./store";

const th = zhCN.harness;

export function ZeroWorkStudioStage({
  recentWorks,
  onOpenFolder,
  onCreateWork,
  onOpenRecentWork,
  onOpenSettings,
}: {
  recentWorks: RecentWorkInfo[];
  onOpenFolder: () => void;
  onCreateWork: (initialIdea?: string) => void;
  onOpenRecentWork: (path: string) => void;
  onOpenSettings: () => void;
}) {
  const activeMember = useHarnessStore((s) => s.activeStudioMember);
  const setActiveStudioMember = useHarnessStore((s) => s.setActiveStudioMember);
  const studio = useHarnessStore((s) => s.studio);
  const [idea, setIdea] = useState("");
  const [recentQuery, setRecentQuery] = useState("");
  const recent = recentWorks.filter((item) => {
    const q = recentQuery.trim().toLowerCase();
    return !q || `${item.title} ${item.path}`.toLowerCase().includes(q);
  });

  return (
    <main className="studio-editor overflow-y-auto" data-zero-work-studio="">
      <div className="zero-work-surface mx-auto flex w-full max-w-[760px] flex-1 flex-col justify-center gap-6 px-8 py-10">
        <div>
          <span className="text-[11.5px] font-semibold tracking-wide text-accent">
            {th.studioSection}
          </span>
          <h1 className="mt-1 text-[22px] font-semibold tracking-tight text-ink">
            {th.zeroWorkHeading}
          </h1>
          <p className="mt-2 text-[13px] leading-relaxed text-ink-soft">{th.zeroWorkDesc}</p>
        </div>

        <div className="grid grid-cols-2 gap-3">
          <button
            type="button"
            aria-pressed={activeMember === "folio"}
            onClick={() => setActiveStudioMember("folio")}
            className={`rounded-[12px] border p-4 text-left transition-all ${
              activeMember === "folio"
                ? "border-accent/45 bg-surface shadow-xs ring-1 ring-accent/20"
                : "border-line bg-panel/60 hover:bg-surface"
            }`}
          >
            <div className="mb-2 flex items-center gap-2">
              <span className="grid size-7 place-items-center rounded-full bg-accent-soft text-accent">
                <Sparkles size={14} />
              </span>
              <strong className="text-[13.5px] font-semibold text-ink">
                {th.zeroWorkFolioCardTitle}
              </strong>
            </div>
            <p className="text-[12px] leading-relaxed text-ink-soft">{th.zeroWorkFolioCardDesc}</p>
          </button>

          <button
            type="button"
            aria-pressed={activeMember === "atlas"}
            onClick={() => setActiveStudioMember("atlas")}
            className={`rounded-[12px] border p-4 text-left transition-all ${
              activeMember === "atlas"
                ? "border-accent/45 bg-surface shadow-xs ring-1 ring-accent/20"
                : "border-line bg-panel/60 hover:bg-surface"
            }`}
          >
            <div className="mb-2 flex items-center gap-2">
              <span className="grid size-7 place-items-center rounded-full bg-bg-muted text-ink">
                <Wrench size={14} />
              </span>
              <strong className="text-[13.5px] font-semibold text-ink">
                {th.zeroWorkAtlasCardTitle}
              </strong>
            </div>
            <p className="text-[12px] leading-relaxed text-ink-soft">{th.zeroWorkAtlasCardDesc}</p>
          </button>
        </div>

        <form
          className="rounded-[14px] border border-line bg-surface p-4 shadow-xs"
          onSubmit={(e) => {
            e.preventDefault();
            onCreateWork(idea.trim() || undefined);
          }}
        >
          <textarea
            rows={3}
            value={idea}
            onChange={(e) => setIdea(e.target.value)}
            placeholder={th.zeroWorkIdeaPlaceholder}
            className="w-full resize-none bg-transparent text-[13.5px] leading-relaxed text-ink outline-none placeholder:text-ink-faint"
          />
          <div className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-line/70 pt-3">
            <div className="flex items-center gap-2">
              <button type="button" onClick={onOpenFolder} className="agent-btn">
                <FolderOpen size={14} />
                {th.zeroWorkOpenBtn}
              </button>
              <button type="button" onClick={onOpenSettings} className="agent-btn-ghost">
                <Settings size={14} />
                {zhCN.harness.settingsRedesign.studioTitle}
              </button>
            </div>
            <button type="submit" className="agent-btn-primary">
              <Plus size={14} />
              {th.zeroWorkCreateBtn}
            </button>
          </div>
        </form>

        {recentWorks.length > 0 && (
          <div className="space-y-2">
            <div className="flex items-center justify-between gap-3 text-[12px] text-ink-faint">
              <span>{th.zeroWorkRecentHeading}</span>
              <span>
                {studio ? `${studio.assistants.length} 位助手 · ${studio.skills.length} 项技能` : ""}
              </span>
            </div>
            <label className="zero-work-search">
              <Search size={13} aria-hidden="true" />
              <input
                type="search"
                value={recentQuery}
                onChange={(event) => setRecentQuery(event.target.value)}
                placeholder="搜索最近作品…"
                aria-label="搜索最近作品"
              />
            </label>
            <div className="divide-y divide-line rounded-[12px] border border-line bg-surface">
              {recent.slice(0, 6).map((item) => (
                <div
                  key={item.id}
                  className="flex items-center justify-between gap-3 px-4 py-2.5"
                >
                  <div className="flex min-w-0 items-center gap-2.5">
                    <BookOpen size={15} className="shrink-0 text-accent" />
                    <div className="min-w-0">
                      <div className="truncate text-[13px] font-medium text-ink">{item.title}</div>
                      <div className="truncate text-[11px] text-ink-faint">{item.path}</div>
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => onOpenRecentWork(item.path)}
                    className="agent-btn agent-btn-sm shrink-0"
                  >
                    {th.zeroWorkEnterWriting}
                    <ArrowRight size={12} />
                  </button>
                </div>
              ))}
              {recent.length === 0 && (
                <p className="px-4 py-4 text-[12px] text-ink-faint">未找到匹配的作品</p>
              )}
            </div>
          </div>
        )}
      </div>
    </main>
  );
}
