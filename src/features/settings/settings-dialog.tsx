import {activeHarnessPrefs,DEFAULT_HARNESS_PREFS as harnessDefaults} from "../harness/store";
import {
  ArrowUpRight,
  BookOpen,
  Bot,
  Boxes,
  Check,
  Feather,
  Globe,
  HardDrive,
  ListFilter,
  MessageSquare,
  Moon,
  Palette,
  Plus,
  RefreshCw,
  Search,
  ShieldCheck,
  SlidersHorizontal,
  Sparkles,
  Sun,
  Users,
  Waypoints,
  X,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState, type RefObject } from "react";
import { zhCN } from "../../i18n/zh-CN";
import { useDraggableFloat } from "../harness/use-draggable-float";
import { useHarnessStore } from "../harness/store";
import { AgentSettings } from "./agent-settings";
import {
  ChangedSettingsPage,
  ChiefSettingsPage,
  ForgeSettingsPage,
  HarnessToggleRow,
  MemorySettingsPage,
  SkillsSettingsPage,
  WorkflowSettingsPage,
} from "./harness-settings-pages";
import { ModelSettings } from "./model-settings";
import {
  EditorPage,
  GeneralPage,
  PrivacyPage,
  ProtectionPage,
  UpdatesPage,
} from "./preference-pages";
import {
  actionClass,
  openSettingsDialogEvent,
  type AgentSettingsSubtab,
  type OpenSettingsDialogDetail,
  type SettingsBookTarget,
  type SettingsScope,
  type SettingsSectionId,
} from "./settings-controls";
import { usePreferences, useThemeStore } from "./store";
import { WebSearchSettings } from "./web-search-settings";

const t = zhCN.settings;
const sr = zhCN.harness.settingsRedesign;

type NavSectionDef = {
  id: SettingsSectionId;
  group: "writing" | "collaboration" | "modelTools" | "system";
  label: string;
  subtitle: string;
  bookOverridable: boolean;
  Icon: typeof SlidersHorizontal;
};

const NAV_SECTIONS: NavSectionDef[] = [
  {
    id: "general",
    group: "writing",
    label: sr.pages.general.label,
    subtitle: sr.pages.general.subtitle,
    bookOverridable: false,
    Icon: SlidersHorizontal,
  },
  {
    id: "palette",
    group: "writing",
    label: sr.pages.palette.label,
    subtitle: sr.pages.palette.subtitle,
    bookOverridable: false,
    Icon: Palette,
  },
  {
    id: "editor",
    group: "writing",
    label: sr.pages.editor.label,
    subtitle: sr.pages.editor.subtitle,
    bookOverridable: true,
    Icon: BookOpen,
  },
  {
    id: "protection",
    group: "writing",
    label: sr.pages.protection.label,
    subtitle: sr.pages.protection.subtitle,
    bookOverridable: false,
    Icon: HardDrive,
  },
  {
    id: "assistant_lib",
    group: "collaboration",
    label: sr.pages.assistant_lib.label,
    subtitle: sr.pages.assistant_lib.subtitle,
    bookOverridable: false,
    Icon: Users,
  },
  {
    id: "role_templates",
    group: "collaboration",
    label: sr.pages.role_templates.label,
    subtitle: sr.pages.role_templates.subtitle,
    bookOverridable: false,
    Icon: Waypoints,
  },
  {
    id: "chief",
    group: "collaboration",
    label: sr.pages.chief.label,
    subtitle: sr.pages.chief.subtitle,
    bookOverridable: true,
    Icon: Users,
  },
  {
    id: "workflow",
    group: "collaboration",
    label: sr.pages.workflow.label,
    subtitle: sr.pages.workflow.subtitle,
    bookOverridable: true,
    Icon: MessageSquare,
  },
  {
    id: "memory",
    group: "collaboration",
    label: sr.pages.memory.label,
    subtitle: sr.pages.memory.subtitle,
    bookOverridable: true,
    Icon: Bot,
  },
  {
    id: "skills",
    group: "collaboration",
    label: sr.pages.skills.label,
    subtitle: sr.pages.skills.subtitle,
    bookOverridable: true,
    Icon: Sparkles,
  },
  {
    id: "forge",
    group: "modelTools",
    label: sr.pages.forge.label,
    subtitle: sr.pages.forge.subtitle,
    bookOverridable: true,
    Icon: Boxes,
  },
  {
    id: "model",
    group: "modelTools",
    label: sr.pages.model.label,
    subtitle: sr.pages.model.subtitle,
    bookOverridable: false,
    Icon: Feather,
  },
  {
    id: "web_search",
    group: "modelTools",
    label: sr.pages.web_search.label,
    subtitle: sr.pages.web_search.subtitle,
    bookOverridable: false,
    Icon: Globe,
  },
  {
    id: "privacy",
    group: "system",
    label: sr.pages.privacy.label,
    subtitle: sr.pages.privacy.subtitle,
    bookOverridable: false,
    Icon: ShieldCheck,
  },
  {
    id: "updates",
    group: "system",
    label: sr.pages.updates.label,
    subtitle: sr.pages.updates.subtitle,
    bookOverridable: false,
    Icon: RefreshCw,
  },
];

type SearchEntry = {
  id: string;
  section: SettingsSectionId;
  label: string;
  keywords: string;
  bookOverridable: boolean;
};

const searchCatalog:SearchEntry[] = [
  { id: "reopen", section: "general", label: t.reopen, keywords: "重开 启动 最近作品 reopen", bookOverridable: false },
  { id: "remember", section: "general", label: t.remember, keywords: "光标 阅读位置 进度 remember", bookOverridable: false },
  { id: "parent_dir", section: "general", label: t.parentDir, keywords: "新书 默认目录 folder", bookOverridable: false },
  { id: "palette", section: "palette", label: t.paletteHeading, keywords: "主题 外观 夜间 深色 浅色 配色 theme dark", bookOverridable: false },
  { id: "font", section: "editor", label: t.font, keywords: "正文字体 宋体 黑体 楷体 霞鹜文楷 font", bookOverridable: true },
  { id: "width", section: "editor", label: t.width, keywords: "版心 宽度 字号 行距 段距 width", bookOverridable: true },
  { id: "indent", section: "editor", label: t.indent, keywords: "首行缩进 源码 专注 打字机 indent source", bookOverridable: true },
  { id: "autosave", section: "protection", label: t.autosave, keywords: "自动保存 延迟 autosave save", bookOverridable: false },
  { id: "snapshot", section: "protection", label: t.snapshotInterval, keywords: "快照 间隔 历史 还原 snapshot backup", bookOverridable: false },
  { id: "fillVacancies", section: "chief", label: sr.chiefPrefs.fillVacancies.label, keywords: "招人 补位 空岗 缺岗 架构师 主笔 auto staff", bookOverridable: true },
  { id: "newAssistantScope", section: "chief", label: sr.chiefPrefs.newAssistantScope.label, keywords: "新建助手 常用人选 跨书", bookOverridable: true },
  { id: "confirmOutlineFirst", section: "chief", label: sr.chiefPrefs.confirmOutlineFirst.label, keywords: "大纲 规划 先看大纲 outline plan", bookOverridable: true },
  { id: "reportCadence", section: "chief", label: sr.chiefPrefs.reportCadence.label, keywords: "汇报 进度 每卷 每章 report", bookOverridable: true },
  { id: "recommendTools", section: "chief", label: sr.chiefPrefs.recommendTools.label, keywords: "推荐 工具 时间线 插件 forge", bookOverridable: true },
  { id: "independentReview", section: "chief", label: sr.chiefPrefs.independentReview.label, keywords: "独立审读 盲读 review", bookOverridable: true },
  { id: "candidateCount", section: "chief", label: sr.chiefPrefs.candidateCount.label, keywords: "候选稿 数量 variants", bookOverridable: true },
  { id: "followUpMode", section: "workflow", label: sr.workflowPrefs.followUpMode.label, keywords: "追加 排队 队列 follow queue", bookOverridable: true },
  { id: "expandToolTrace", section: "workflow", label: sr.workflowPrefs.expandToolTrace.label, keywords: "工具过程 展开 trace", bookOverridable: true },
  { id: "maxParallelRoles", section: "workflow", label: sr.workflowPrefs.maxParallelRoles.label, keywords: "并行 人数 slots", bookOverridable: true },
  { id: "maxReworkRounds", section: "workflow", label: sr.workflowPrefs.maxReworkRounds.label, keywords: "返工 上限 rework", bookOverridable: true },
  { id: "maxModelCalls", section: "workflow", label: sr.workflowPrefs.maxModelCalls.label, keywords: "模型调用 上限 预算 成本 budget limit", bookOverridable: true },
  { id: "memory_mode", section: "memory", label: t.agentMemoryModeTitle, keywords: "记忆 合作偏好 消极 主动 自由 memory", bookOverridable: false },
  { id: "adjacentScenes", section: "memory", label: sr.memoryPrefs.adjacentScenes.label, keywords: "相邻场景 取材 选区 context", bookOverridable: true },
  { id: "citeOriginal", section: "memory", label: sr.memoryPrefs.citeOriginal.label, keywords: "原句 出处 证据 cite evidence", bookOverridable: true },
  { id: "spoilerCutoff", section: "memory", label: sr.memoryPrefs.spoilerCutoff.label, keywords: "盲读 剧透 截止点 spoiler blind", bookOverridable: true },
  { id: "extractSkills", section: "skills", label: sr.skillPrefs.extractSkills.label, keywords: "提炼 技能 对话 skill extract", bookOverridable: true },
  { id: "extractThreshold", section: "skills", label: sr.skillPrefs.extractThreshold.label, keywords: "工具调用次数 门槛 threshold", bookOverridable: true },
  { id: "discoverSkills", section: "skills", label: sr.skillPrefs.discoverSkills.label, keywords: "发现技能 指南 skill guide", bookOverridable: true },
  { id: "timelineOrder", section: "forge", label: sr.forgePrefs.timelineOrder.label, keywords: "时间线 故事时间 叙述顺序 timeline forge", bookOverridable: true },
  { id: "showObjectOwner", section: "forge", label: sr.forgePrefs.showObjectOwner.label, keywords: "物件 持有人 追踪 object", bookOverridable: true },
  { id: "highlightGaps", section: "forge", label: sr.forgePrefs.highlightGaps.label, keywords: "缺失 交接 缺口 gap", bookOverridable: true },
  { id: "providers", section: "model", label: sr.pages.model.label, keywords: "服务商 API 密钥 凭据 模型 推理档位 key provider model", bookOverridable: false },
  { id: "compaction", section: "model", label: zhCN.harness.settingsSearchItems.compaction.label, keywords: "压缩 上下文 窗口 阈值 温度 compaction context window", bookOverridable: false },
  { id: "web_search", section: "web_search", label: sr.pages.web_search.label, keywords: "联网 考据 搜索 web search", bookOverridable: false },
  { id: "shell", section: "privacy", label: t.shell, keywords: "命令行 终端 shell terminal", bookOverridable: false },
  { id: "agent_request_logs", section: "privacy", label: t.requestLogs, keywords: "日志 诊断 隐私 logs", bookOverridable: false },
  { id: "hideTitleInNotify", section: "privacy", label: sr.privacyPrefs.hideTitleInNotify.label, keywords: "通知 隐藏书名 隐私 notify", bookOverridable: false },
  { id: "auto_update", section: "updates", label: t.autoUpdate, keywords: "自动更新 检查更新 版本 update", bookOverridable: false },
];

const SEARCH_ENTRIES=searchCatalog.filter(e=>!(e.id in harnessDefaults)||activeHarnessPrefs.has(e.id));
const palettes = [
  { label: t.light, Icon: Sun, ids: ["apricot", "bamboo", "glacier"] },
  { label: t.dark, Icon: Moon, ids: ["ember", "lagoon", "iris"] },
] as const;

export function SettingsDialog({
  id,
  dialogRef,
  initialPage = "general",
  initialScope = "studio",
  initialBookTarget = null,
}: {
  initialPage?: SettingsSectionId;
  initialScope?: SettingsScope;
  initialBookTarget?: SettingsBookTarget | null;
  id: string;
  dialogRef: RefObject<HTMLDialogElement | null>;
}) {
  const [scope, setScope] = useState<SettingsScope>(initialScope);
  const [bookTarget, setBookTarget] = useState<SettingsBookTarget | null>(initialBookTarget);
  const [section, setSection] = useState<SettingsSectionId>(
    initialScope === "book" && initialPage === "general" ? "chief" : initialPage,
  );
  const [changedOnly, setChangedOnly] = useState(false);
  const [query, setQuery] = useState("");
  const [focusedRowId, setFocusedRowId] = useState<string | null>(null);
  const [agentsMounted, setAgentsMounted] = useState(false);
  const [agentSubtab, setAgentSubtab] = useState<AgentSettingsSubtab>("persona");
  const [generation, reset] = useState(0);
  const pending = useRef<HTMLDialogElement>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const saving = usePreferences((s) => s.saving);
  const prefsSaving = useHarnessStore((s) => s.prefsSaving);
  const { cardRef: floatRef, dragging, transformStyle, handleProps } = useDraggableFloat({
    enabled: true,
    padding: 8,
  });

  useEffect(() => {
    void useHarnessStore.getState().loadPreferences();
    void useHarnessStore.getState().loadStudio();
  }, []);

  const visibleSections = useMemo(
    () => (scope === "book" ? NAV_SECTIONS.filter((s) => s.bookOverridable) : NAV_SECTIONS),
    [scope],
  );

  const searchHits = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return [];
    const terms = q.split(/\s+/);
    return SEARCH_ENTRIES.filter((entry) => {
      if (scope === "book" && !entry.bookOverridable) return false;
      const hay = `${entry.label} ${entry.keywords}`.toLowerCase();
      return terms.every((term) => hay.includes(term));
    });
  }, [query, scope]);

  function jumpToRow(targetSection: SettingsSectionId, rowId?: string) {
    setChangedOnly(false);
    setSection(targetSection);
    if (targetSection === "agents") setAgentsMounted(true);
    setFocusedRowId(rowId ?? null);
    if (rowId) {
      requestAnimationFrame(() => {
        const el = dialogRef.current?.querySelector<HTMLElement>(`[data-pref-row="${rowId}"]`);
        el?.scrollIntoView?.({ block: "center" });
        const focusable = el?.querySelector<HTMLElement>(
          "select:not(:disabled), input:not(:disabled), button[role='switch']:not(:disabled), button:not(:disabled)",
        );
        focusable?.focus({ preventScroll: true });
      });
    }
  }

  function close() {
    const dialog = dialogRef.current;
    if (!dialog) return;
    dialog.querySelectorAll<HTMLInputElement>('input[type="password"]').forEach((field) => {
      field.value = "";
    });
    if (dialog.querySelector('[data-settings-busy="true"]') || saving || prefsSaving) {
      dialog.showModal();
      return;
    }
    const unsaved = dialog.querySelector('[data-unsaved="true"]');
    if (unsaved) pending.current?.showModal();
  }

  const titleId = `${id}-title`;

  useEffect(() => {
    function handleOpen(event: Event) {
      const detail = (event as CustomEvent<OpenSettingsDialogDetail>).detail;
      const nextScope: SettingsScope = detail?.scope ?? "studio";
      setScope(nextScope);
      setBookTarget(nextScope === "book" ? (detail?.bookTarget ?? null) : null);
      setChangedOnly(false);
      setQuery("");
      setFocusedRowId(detail?.focusFieldId ?? null);
      if (detail?.section) {
        setSection(detail.section);
        if (detail.section === "agents") {
          setAgentsMounted(true);
          if (detail.subtab) setAgentSubtab(detail.subtab);
        }
      } else {
        setSection(nextScope === "book" ? "chief" : "general");
      }
      void useHarnessStore.getState().loadPreferences();
      if (dialogRef.current && !dialogRef.current.open) {
        dialogRef.current.showModal();
      }
      if (detail?.focusFieldId) {
        requestAnimationFrame(() => {
          const el = dialogRef.current?.querySelector<HTMLElement>(
            `[data-pref-row="${detail.focusFieldId}"]`,
          );
          el?.scrollIntoView?.({ block: "center" });
        });
      }
    }
    window.addEventListener(openSettingsDialogEvent, handleOpen);
    return () => window.removeEventListener(openSettingsDialogEvent, handleOpen);
  }, [dialogRef]);

  const activeMeta =
    section === "agents"
      ? { label: t.agentSectionHeading, subtitle: t.agentSectionSubtitle }
      : (NAV_SECTIONS.find((s) => s.id === section) ?? {
          label: sr.pages.general.label,
          subtitle: sr.pages.general.subtitle,
        });

  return (
    <>
      <dialog
        data-settings=""
        data-settings-scope={scope}
        onClose={(event) => {
          if (event.target === event.currentTarget) close();
        }}
        ref={dialogRef}
        id={id}
        aria-labelledby={titleId}
        onKeyDown={(event) => {
          event.stopPropagation();
          if (event.key === "Escape" && query.trim()) {
            event.preventDefault();
            setQuery("");
            searchInputRef.current?.focus();
          }
        }}
        className="preferences-window wb-settings-float"
        data-dragging={dragging ? "true" : "false"}
        style={transformStyle}
      >
        <div className="preferences-book-chrome" hidden={scope !== "book"} aria-hidden={scope !== "book"}>
          <header
            className="book-prefs-header"
            aria-label={zhCN.harness.r3.dragHint}
            ref={(el) => {
              if (scope === "book" && el?.closest("dialog")) {
                floatRef.current = el.closest("dialog") as unknown as HTMLDivElement;
              }
            }}
            {...handleProps}
          >
            <div className="book-prefs-head-left">
              <button
                type="button"
                className="book-prefs-close"
                aria-label={t.close}
                title={t.close}
                disabled={saving || prefsSaving}
                onClick={() => dialogRef.current?.close()}
              >
                <X size={9} />
              </button>
              <span className="book-prefs-icon" aria-hidden="true">
                <BookOpen size={13} />
              </span>
              <div className="book-prefs-title-wrap" data-book-scope-title="">
                <h2 id={scope === "book" ? titleId : undefined} className="truncate">
                  {bookTarget?.title ?? sr.bookTitle}
                </h2>
                <span className="book-prefs-badge">
                  {sr.bookOnlyBadge}
                </span>
              </div>
            </div>
            <div className="book-prefs-head-right" data-no-drag="">
              <label className="book-prefs-search">
                <Search size={12} />
                <input
                  ref={scope === "book" ? searchInputRef : undefined}
                  type="search"
                  aria-label={t.settingsSearch}
                  placeholder={t.settingsSearch}
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  onKeyDown={(e) => {
                    if (!e.nativeEvent.isComposing && e.key === "Enter" && searchHits[0]) {
                      e.preventDefault();
                      jumpToRow(searchHits[0].section, searchHits[0].id);
                    }
                  }}
                />
              </label>
              <button
                type="button"
                className="book-prefs-global-btn"
                data-open-global-settings=""
                onClick={() => {
                  setScope("studio");
                  setBookTarget(null);
                  setSection("general");
                  setChangedOnly(false);
                  setQuery("");
                  setFocusedRowId(null);
                }}
              >
                <span>{sr.openGlobalSettings}</span>
                <ArrowUpRight size={12} />
              </button>
            </div>
          </header>

          {scope === "book" && query.trim() && (
            <div className="book-prefs-search-hits" data-settings-search-results="">
              {searchHits.length === 0 ? (
                <span className="book-prefs-no-hit">{t.noSetting}</span>
              ) : (
                searchHits.map((hit) => {
                  const sec = NAV_SECTIONS.find((s) => s.id === hit.section);
                  return (
                    <button
                      type="button"
                      key={hit.id}
                      data-search-hit={hit.id}
                      data-section={hit.section}
                      aria-current={focusedRowId === hit.id ? "page" : undefined}
                      onClick={() => jumpToRow(hit.section, hit.id)}
                    >
                      <strong>{hit.label}</strong>
                      <small>{sec?.label}</small>
                    </button>
                  );
                })
              )}
            </div>
          )}

          <nav aria-label={t.categories} className="book-prefs-tabs">
            {visibleSections.map(({ id: secId, label, Icon }) => (
              <button
                type="button"
                key={secId}
                aria-current={!changedOnly && secId === section ? "page" : undefined}
                aria-controls={`${id}-${secId}`}
                data-section={secId}
                onClick={() => {
                  setChangedOnly(false);
                  setSection(secId);
                  setFocusedRowId(null);
                }}
              >
                <Icon size={12.5} strokeWidth={1.85} />
                <span>{label}</span>
              </button>
            ))}
            <button
              type="button"
              className="book-prefs-changed-tab"
              data-changed-filter=""
              aria-current={changedOnly ? "page" : undefined}
              onClick={() => {
                setChangedOnly((v) => !v);
                setFocusedRowId(null);
              }}
            >
              <ListFilter size={12.5} strokeWidth={1.85} />
              <span>{sr.changedOnly}</span>
            </button>
          </nav>
        </div>

        <nav aria-label={t.categories} className="preferences-nav" hidden={scope === "book"}>
          <div
            className="preferences-title"
            aria-label={zhCN.harness.r3.dragHint}
            ref={(el) => {
              if (scope !== "book" && el?.closest("dialog")) {
                floatRef.current = el.closest("dialog") as unknown as HTMLDivElement;
              }
            }}
            {...handleProps}
          >
            <button
              type="button"
              aria-label={t.close}
              title={t.close}
              disabled={saving || prefsSaving}
              onClick={() => dialogRef.current?.close()}
            >
              <X size={9} />
            </button>
            <h2 id={scope !== "book" ? titleId : undefined} className="truncate">
              {sr.studioTitle}
            </h2>
          </div>

          <label className="preferences-search">
            <Search size={14} />
            <input
              ref={scope !== "book" ? searchInputRef : undefined}
              type="search"
              aria-label={t.settingsSearch}
              placeholder={t.settingsSearch}
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={(e) => {
                if (!e.nativeEvent.isComposing && e.key === "Enter" && searchHits[0]) {
                  e.preventDefault();
                  jumpToRow(searchHits[0].section, searchHits[0].id);
                }
              }}
            />
          </label>

          <div className="preferences-links">
            {query.trim() ? (
              searchHits.length === 0 ? (
                <p>{t.noSetting}</p>
              ) : (
                <div data-settings-search-results="">
                  {searchHits.map((hit) => {
                    const sec = NAV_SECTIONS.find((s) => s.id === hit.section);
                    const Icon = sec?.Icon ?? SlidersHorizontal;
                    return (
                      <button
                        type="button"
                        key={hit.id}
                        data-search-hit={hit.id}
                        data-section={hit.section}
                        aria-current={focusedRowId === hit.id ? "page" : undefined}
                        onClick={() => jumpToRow(hit.section, hit.id)}
                      >
                        <span>
                          <Icon size={13} strokeWidth={1.85} />
                        </span>
                        <div className="min-w-0 flex-1">
                          <div className="truncate">{hit.label}</div>
                          <div className="truncate text-[10.5px] opacity-70">{sec?.label}</div>
                        </div>
                      </button>
                    );
                  })}
                </div>
              )
            ) : (
              <>
                <button
                  type="button"
                  data-changed-filter=""
                  aria-current={changedOnly ? "page" : undefined}
                  onClick={() => {
                    setChangedOnly((v) => !v);
                    setFocusedRowId(null);
                  }}
                >
                  <span>
                    <ListFilter size={13} strokeWidth={1.85} />
                  </span>
                  {sr.changedOnly}
                </button>
                {(["writing", "collaboration", "modelTools", "system"] as const).map((groupKey) => {
                  const groupItems = visibleSections.filter((s) => s.group === groupKey);
                  if (!groupItems.length) return null;
                  return (
                    <div key={groupKey}>
                      <h4>{sr.groups[groupKey]}</h4>
                      {groupItems.map(({ id: secId, label, Icon }) => (
                        <button
                          type="button"
                          key={secId}
                          aria-current={!changedOnly && secId === section ? "page" : undefined}
                          aria-controls={`${id}-${secId}`}
                          data-section={secId}
                          onClick={() => {
                            setChangedOnly(false);
                            setSection(secId);
                            setFocusedRowId(null);
                          }}
                        >
                          <span>
                            <Icon size={13} strokeWidth={1.85} />
                          </span>
                          {label}
                        </button>
                      ))}
                    </div>
                  );
                })}
              </>
            )}
          </div>
        </nav>

        <div key={generation} className="preferences-content">
          {changedOnly ? (
            <section className="preferences-page">
              <div className="preferences-heading">
                <h3 className="preferences-label">{sr.changedOnly}</h3>
                <p className="mt-1 text-[12px] text-ink-soft">
                  {scope === "book" && bookTarget
                    ? sr.bookScopeBanner(bookTarget.title)
                    : sr.studioScopeHint}
                </p>
              </div>
              <ChangedSettingsPage
                scope={scope}
                bookTarget={bookTarget}
                onJumpTo={(sec, fieldId) => jumpToRow(sec, fieldId)}
              />
            </section>
          ) : (
            <>
              {/* 常驻挂载 model 与 web_search，确保未提交草稿与 data-unsaved 保护跨页完好 */}
              {scope === "studio" && (
                <section
                  id={`${id}-model`}
                  aria-labelledby={`${id}-model-heading`}
                  hidden={section !== "model"}
                  className="preferences-page"
                >
                  <div className="preferences-heading">
                    <h3 id={`${id}-model-heading`} className="preferences-label">
                      {sr.pages.model.label}
                    </h3>
                    <p className="mt-1 text-[12px] text-ink-soft">{sr.pages.model.subtitle}</p>
                  </div>
                  <ModelSettings groupId={`${id}-model`} />
                </section>
              )}

              {scope === "studio" && (
                <section
                  id={`${id}-web_search`}
                  aria-labelledby={`${id}-web_search-heading`}
                  hidden={section !== "web_search"}
                  className="preferences-page"
                >
                  <div className="preferences-heading">
                    <h3 id={`${id}-web_search-heading`} className="preferences-label">
                      {sr.pages.web_search.label}
                    </h3>
                    <p className="mt-1 text-[12px] text-ink-soft">
                      {sr.pages.web_search.subtitle}
                    </p>
                  </div>
                  <WebSearchSettings groupId={`${id}-web_search`} />
                </section>
              )}

              {section !== "model" && section !== "web_search" && (
                <section
                  id={`${id}-${section}`}
                  aria-labelledby={`${id}-${section}-heading`}
                  className="preferences-page"
                >
                  <div className="preferences-heading">
                    <h3 id={`${id}-${section}-heading`} className="preferences-label">
                      {activeMeta.label}
                    </h3>
                    <p className="mt-1 text-[12px] text-ink-soft">
                      {scope === "book" && bookTarget
                        ? sr.bookScopeBanner(bookTarget.title)
                        : activeMeta.subtitle}
                    </p>
                  </div>

                  {section === "general" && <GeneralPage />}
                  {section === "palette" && <PaletteSettings groupId={`${id}-palette`} />}
                  {section === "editor" && <EditorPage />}
                  {section === "protection" && <ProtectionPage />}
                  {section === "chief" && (
                    <ChiefSettingsPage
                      scope={scope}
                      bookTarget={bookTarget}
                      focusedRowId={focusedRowId}
                      onOpenLegacyAgents={() => {
                        setAgentsMounted(true);
                        setSection("agents");
                      }}
                    />
                  )}
                  {section === "workflow" && (
                    <WorkflowSettingsPage
                      scope={scope}
                      bookTarget={bookTarget}
                      focusedRowId={focusedRowId}
                    />
                  )}
                  {section === "memory" && (
                    <MemorySettingsPage
                      scope={scope}
                      bookTarget={bookTarget}
                      focusedRowId={focusedRowId}
                    />
                  )}
                  {section === "skills" && (
                    <SkillsSettingsPage
                      scope={scope}
                      bookTarget={bookTarget}
                      focusedRowId={focusedRowId}
                    />
                  )}
                  {section === "forge" && (
                    <ForgeSettingsPage
                      scope={scope}
                      bookTarget={bookTarget}
                      focusedRowId={focusedRowId}
                    />
                  )}
                  {section === "privacy" && (
                    <PrivacyPage
                      extraRows={
                        <HarnessToggleRow
                          prefKey="hideTitleInNotify"
                          label={sr.privacyPrefs.hideTitleInNotify.label}
                          hint={sr.privacyPrefs.hideTitleInNotify.hint}
                          scope="studio"
                          bookTarget={null}
                          focusedRowId={focusedRowId}
                        />
                      }
                    />
                  )}
                  {section === "updates" && <UpdatesPage />}
                  {section === "assistant_lib" && <AssistantLibrarySettingsPage />}
                  {section === "role_templates" && <RoleTemplatesSettingsPage />}
                  {section === "agents" && agentsMounted && (
                    <AgentSettings subtab={agentSubtab} onSubtabChange={setAgentSubtab} />
                  )}
                </section>
              )}
            </>
          )}
        </div>
      </dialog>

      <dialog
        data-pending-settings=""
        onKeyDown={(event) => event.stopPropagation()}
        ref={pending}
        aria-label={t.pendingTitle}
        className="studio-dialog max-w-sm"
        onCancel={(e) => {
          e.preventDefault();
          pending.current?.close();
          dialogRef.current?.showModal();
        }}
      >
        <h3>{t.pendingTitle}</h3>
        <p className="studio-dialog-desc">{t.pendingBody}</p>
        <div className="studio-dialog-actions">
          <button
            className="agent-btn"
            onClick={() => {
              pending.current?.close();
              setAgentsMounted(false);
              reset((v) => v + 1);
            }}
          >
            {t.discard}
          </button>
          <button
            className="agent-btn-primary"
            onClick={() => {
              pending.current?.close();
              const target = dialogRef.current?.querySelector('[data-unsaved="true"]');
              const ownerId = target?.closest("section")?.id;
              setChangedOnly(false);
              setSection(
                ownerId === id + "-web_search"
                  ? "web_search"
                  : ownerId === id + "-agents"
                    ? "agents"
                    : "model",
              );
              dialogRef.current?.showModal();
            }}
          >
            {t.back}
          </button>
        </div>
      </dialog>
    </>
  );
}

function PaletteSettings({ groupId }: { groupId: string }) {
  const { theme, choose, saving, error } = useThemeStore();
  return (
    <div className="appearance-pane">
      <div role="radiogroup" aria-busy={saving} aria-labelledby={groupId + "-heading"}>
        {palettes.map(({ label, Icon, ids }) => (
          <div key={label}>
            <h4>
              <Icon size={14} />
              {label}
            </h4>
            <div className="appearance-choices">
              {ids.map((id) => (
                <label key={id}>
                  <input
                    className="sr-only"
                    type="radio"
                    name={groupId}
                    value={id}
                    checked={theme === id}
                    onChange={() => void choose(id)}
                  />
                  <span className="appearance-display" data-theme={id} aria-hidden="true">
                    <span>
                      <i />
                      <i />
                      <i />
                    </span>
                    <span />
                    <span>
                      <strong>Aa</strong>
                      <i />
                      <i />
                    </span>
                    <span />
                  </span>
                  <span className="appearance-name">
                    {t.palettes[id]}
                    {theme === id && <Check size={14} />}
                  </span>
                </label>
              ))}
            </div>
          </div>
        ))}
      </div>
      <div className="appearance-reset">
        <span role="status">{error}</span>
        <button
          type="button"
          className={actionClass}
          disabled={saving || theme === "apricot"}
          onClick={() => void choose("apricot")}
        >
          {t.resetTheme}
        </button>
      </div>
    </div>
  );
}

function AssistantLibrarySettingsPage() {
  const tr = zhCN.harness.r3;
  const studio = useHarnessStore((s) => s.studio);
  const workOverviews = useHarnessStore((s) => s.workOverviews);
  const addAssistant = useHarnessStore((s) => s.addAssistant);
  const editAssistant = useHarnessStore((s) => s.editAssistant);
  const loading = useHarnessStore((s) => s.loading);
  const assistants = studio?.assistants ?? [];
  const [editingId, setEditingId] = useState<string | null>(null);
  const [name, setName] = useState("");
  const [persona, setPersona] = useState("");
  const [instructions, setInstructions] = useState("");

  function countSeatedBooks(astId: string): number {
    let count = 0;
    for (const overview of Object.values(workOverviews)) {
      if (overview.assignments.some((a) => a.assistant_id === astId && a.status === "active")) {
        count += 1;
      }
    }
    return count;
  }

  function startCreate(seed?: { name: string; persona: string; instructions: string }) {
    setEditingId("");
    setName(seed ? `${seed.name} · 副本` : "");
    setPersona(seed?.persona ?? "");
    setInstructions(seed?.instructions ?? "");
  }

  function startEdit(astId: string) {
    const ast = assistants.find((a) => a.id === astId);
    if (!ast) return;
    setEditingId(ast.id);
    setName(ast.display_name);
    setPersona(ast.personal_persona ?? "");
    setInstructions(ast.personal_instructions ?? "");
  }

  async function save() {
    if (!name.trim()) return;
    if (editingId) {
      await editAssistant(editingId, name.trim(), instructions, persona);
    } else {
      await addAssistant(name.trim(), instructions);
    }
    if (!useHarnessStore.getState().error) setEditingId(null);
  }

  return (
    <div className="wb-settings-assets">
      <div className="wb-settings-assets-head">
        <button type="button" className="agent-btn-primary" onClick={() => startCreate()}>
          <Plus size={14} />
          {tr.assistantLibCreate}
        </button>
      </div>

      {editingId !== null && (
        <form
          className="wb-settings-asset-form"
          onSubmit={(e) => {
            e.preventDefault();
            void save();
          }}
        >
          <label>
            {zhCN.desk.personName}
            <input
              required
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder={zhCN.desk.personName}
            />
          </label>
          {editingId && (
            <small className="text-ink-faint">
              {tr.assistantLibEditImpact(countSeatedBooks(editingId))}
            </small>
          )}
          <label>
            {tr.assistantLibPersona}
            <textarea
              rows={3}
              value={persona}
              onChange={(e) => setPersona(e.target.value)}
              placeholder={tr.assistantLibPersona}
            />
          </label>
          <label>
            {tr.assistantLibInstructions}
            <textarea
              rows={3}
              value={instructions}
              onChange={(e) => setInstructions(e.target.value)}
              placeholder={zhCN.desk.voice}
            />
          </label>
          <div className="wb-controls justify-end">
            <button type="button" className="agent-btn" onClick={() => setEditingId(null)}>
              {zhCN.desk.cancel}
            </button>
            <button type="submit" className="agent-btn-primary" disabled={!name.trim() || loading}>
              {zhCN.desk.save}
            </button>
          </div>
        </form>
      )}

      <div className="wb-library">
        {assistants.map((ast) => {
          const isDefault = studio?.default_assistant_id === ast.id;
          const bookCount = countSeatedBooks(ast.id);
          return (
            <article key={ast.id}>
              <i>{ast.display_name.slice(0, 1)}</i>
              <div>
                <strong>
                  {ast.display_name}
                  {isDefault && <span className="wb-pill-soft ml-2">{tr.assistantLibDefault}</span>}
                </strong>
                <small>{tr.assistantLibEditImpact(bookCount)}</small>
                <p>{ast.personal_persona || ast.personal_instructions || tr.noBioYet}</p>
              </div>
              <div className="wb-controls">
                <button type="button" onClick={() => startEdit(ast.id)}>
                  {zhCN.desk.edit}
                </button>
                <button
                  type="button"
                  onClick={() =>
                    startCreate({
                      name: ast.display_name,
                      persona: ast.personal_persona ?? "",
                      instructions: ast.personal_instructions ?? "",
                    })
                  }
                >
                  {tr.assistantLibDuplicate}
                </button>
              </div>
            </article>
          );
        })}
        {assistants.length === 0 && <p>{tr.assistantLibEmpty}</p>}
      </div>
    </div>
  );
}

function RoleTemplatesSettingsPage() {
  const tr = zhCN.harness.r3;
  const templates = useHarnessStore((s) => s.roleTemplates);
  const loadRoleTemplates = useHarnessStore((s) => s.loadRoleTemplates);
  const addRoleTemplate = useHarnessStore((s) => s.addRoleTemplate);
  const loading = useHarnessStore((s) => s.loading);
  const [creating, setCreating] = useState(false);
  const [name, setName] = useState("");
  const [resp, setResp] = useState("");
  const [deliv, setDeliv] = useState("");
  const [prompt, setPrompt] = useState("");

  useEffect(() => {
    void loadRoleTemplates();
  }, [loadRoleTemplates]);

  return (
    <div className="wb-settings-assets">
      <div className="wb-settings-assets-head">
        <button type="button" className="agent-btn-primary" onClick={() => setCreating(true)}>
          <Plus size={14} />
          {tr.roleTemplatesCreate}
        </button>
      </div>

      {creating && (
        <form
          className="wb-settings-asset-form"
          onSubmit={(e) => {
            e.preventDefault();
            if (!name.trim()) return;
            void addRoleTemplate(name.trim(), "standard", resp, prompt, deliv).then(() => {
              if (!useHarnessStore.getState().error) {
                setCreating(false);
                setName("");
                setResp("");
                setDeliv("");
                setPrompt("");
              }
            });
          }}
        >
          <label>
            {zhCN.harness.roleWorkbench.fields.roleName}
            <input required value={name} onChange={(e) => setName(e.target.value)} />
          </label>
          <label>
            {zhCN.harness.roleWorkbench.fields.roleResp}
            <textarea rows={2} value={resp} onChange={(e) => setResp(e.target.value)} />
          </label>
          <label>
            {zhCN.harness.roleWorkbench.fields.roleDeliverable}
            <input value={deliv} onChange={(e) => setDeliv(e.target.value)} />
          </label>
          <label>
            {zhCN.harness.roleWorkbench.fields.rolePrompt}
            <textarea rows={3} value={prompt} onChange={(e) => setPrompt(e.target.value)} />
          </label>
          <div className="wb-controls justify-end">
            <button type="button" className="agent-btn" onClick={() => setCreating(false)}>
              {zhCN.desk.cancel}
            </button>
            <button type="submit" className="agent-btn-primary" disabled={!name.trim() || loading}>
              {zhCN.desk.save}
            </button>
          </div>
        </form>
      )}

      <div className="wb-library">
        {templates.map((tpl) => (
          <article key={tpl.id}>
            <i>{tpl.name.slice(0, 1)}</i>
            <div>
              <strong>{tpl.name}</strong>
              <small>
                {tpl.source} · v{tpl.revision}
              </small>
              <p>{tpl.responsibilities}</p>
            </div>
          </article>
        ))}
        {templates.length === 0 && <p>{tr.roleTemplatesEmpty}</p>}
      </div>
    </div>
  );
}
