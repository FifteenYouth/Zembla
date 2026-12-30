import {activeHarnessPrefs} from "../harness/store";
/**
 * 新版「编辑室设置 / 本书偏好」核心协作与工具设置页集合（基于 `docs/redesign/settings-design.md`）。
 *
 * 严格遵循：
 * - 全部使用微火原生 `.preference-group` / `.preference-row` Mac 视觉样式；
 * - 严格区分 `studio`（编辑室默认）与 `book`（仅本书覆盖）范围，单项可一键「恢复沿用编辑室」；
 * - 每一行均绑定真实持久化状态或可执行动作，绝不放空行或假数据。
 */

import { useEffect, useState } from "react";
import {
  ChevronDown,
  ChevronRight,
  Plus,
  RotateCcw,
  Search,
  Sparkles,
  Trash2,
} from "lucide-react";
import { zhCN } from "../../i18n/zh-CN";
import {
  BOOK_OVERRIDABLE_HARNESS_KEYS,
  DEFAULT_HARNESS_PREFS,
  resolveEffectiveHarnessPref,
  useHarnessStore,
  type HarnessPreferenceKey,
  type HarnessPreferenceValues,
} from "../harness/store";
import { Row } from "./preference-pages";
import {
  actionClass,
  type SettingsBookTarget,
  type SettingsScope,
  type SettingsSectionId,
} from "./settings-controls";
import { defaults as desktopDefaults, useAgentProfiles, usePreferences } from "./store";

const sr = zhCN.harness.settingsRedesign;
const ta = zhCN.harness.assets;
const controlClass =
  "rounded-md border border-line bg-bg px-2 py-1.5 text-[12.5px] text-ink disabled:opacity-50";

type ScopeProps = {
  scope: SettingsScope;
  bookTarget: SettingsBookTarget | null;
  focusedRowId: string | null;
};

function useScopedPref<K extends HarnessPreferenceKey>(
  key: K,
  scope: SettingsScope,
  bookTarget: SettingsBookTarget | null,
) {
  const studioPrefs = useHarnessStore((s) => s.studioPrefs);
  const bookPrefs = useHarnessStore((s) =>
    bookTarget ? s.bookPrefsByWork[bookTarget.workId] : undefined,
  );
  const updateStudioPref = useHarnessStore((s) => s.updateStudioPref);
  const updateBookPref = useHarnessStore((s) => s.updateBookPref);

  const resolved = resolveEffectiveHarnessPref(
    key,
    studioPrefs,
    scope === "book" ? bookPrefs : undefined,
  );
  const isOverridden =
    scope === "book"
      ? Boolean(bookPrefs && key in bookPrefs && bookPrefs[key] !== undefined)
      : key in studioPrefs && studioPrefs[key] !== undefined;

  const sourceLabel =
    scope === "book"
      ? isOverridden
        ? sr.sourceBook
        : sr.sourceInherit
      : key === "hideTitleInNotify"
        ? sr.sourceLocal
        : sr.sourceStudio;

  const setValue = (next: HarnessPreferenceValues[K] | null) => {
    if (scope === "book" && bookTarget) {
      return updateBookPref(bookTarget.workId, key, next);
    }
    return updateStudioPref(key, next);
  };

  return { value: resolved.value, isOverridden, sourceLabel, setValue };
}

function HarnessSelectRow<K extends HarnessPreferenceKey>({
  prefKey,
  label,
  hint,
  options,
  scope,
  bookTarget,
  focusedRowId,
}: ScopeProps & {
  prefKey: K;
  label: string;
  hint: string;
  options: { value: HarnessPreferenceValues[K]; label: string }[];
}) {
  const { value, isOverridden, sourceLabel, setValue } = useScopedPref(
    prefKey,
    scope,
    bookTarget,
  );
  if(!activeHarnessPrefs.has(prefKey))return null;
  return (
    <div data-pref-row={prefKey} data-hit={focusedRowId === prefKey ? "true" : undefined}>
      <Row title={label} hint={`${sourceLabel} · ${hint}`}>
        <div className="flex items-center gap-1.5">
          {isOverridden && (
            <button
              type="button"
              title={scope === "book" ? sr.resetToStudio : sr.resetToDefault}
              aria-label={scope === "book" ? sr.resetToStudio : sr.resetToDefault}
              onClick={() => void setValue(null)}
              className="grid size-7 place-items-center rounded-md text-accent hover:bg-accent-soft"
            >
              <RotateCcw size={13} />
            </button>
          )}
          <select
            aria-label={label}
            className={controlClass}
            value={String(value)}
            onChange={(e) =>
              void setValue(e.currentTarget.value as HarnessPreferenceValues[K])
            }
          >
            {options.map((opt) => (
              <option key={String(opt.value)} value={String(opt.value)}>
                {opt.label}
              </option>
            ))}
          </select>
        </div>
      </Row>
    </div>
  );
}

export function HarnessToggleRow({
  prefKey,
  label,
  hint,
  scope,
  bookTarget,
  focusedRowId,
  disabled = false,
}: ScopeProps & {
  prefKey: Extract<
    HarnessPreferenceKey,
    | "confirmOutlineFirst"
    | "recommendTools"
    | "expandToolTrace"
    | "citeOriginal"
    | "extractSkills"
    | "extractAutoDraft"
    | "discoverSkills"
    | "showObjectOwner"
    | "highlightGaps"
    | "hideTitleInNotify"
  >;
  label: string;
  hint: string;
  disabled?: boolean;
}) {
  const { value, isOverridden, sourceLabel, setValue } = useScopedPref(
    prefKey,
    scope,
    bookTarget,
  );
  const checked = Boolean(value);
  if(!activeHarnessPrefs.has(prefKey))return null;
  return (
    <div data-pref-row={prefKey} data-hit={focusedRowId === prefKey ? "true" : undefined}>
      <Row title={label} hint={`${sourceLabel} · ${hint}`}>
        <div className="flex items-center gap-2">
          {isOverridden && (
            <button
              type="button"
              title={scope === "book" ? sr.resetToStudio : sr.resetToDefault}
              aria-label={scope === "book" ? sr.resetToStudio : sr.resetToDefault}
              onClick={() => void setValue(null)}
              className="grid size-7 place-items-center rounded-md text-accent hover:bg-accent-soft"
            >
              <RotateCcw size={13} />
            </button>
          )}
          <button
            type="button"
            role="switch"
            disabled={disabled}
            aria-label={label}
            aria-checked={checked}
            onClick={() => void setValue(!checked)}
            className="h-5 w-9 rounded-full bg-ink-faint/50 p-0.5 aria-checked:bg-accent disabled:opacity-45"
          >
            <span
              className={
                "block size-4 rounded-full bg-white shadow-sm transition-transform " +
                (checked ? "translate-x-4" : "")
              }
            />
          </button>
        </div>
      </Row>
    </div>
  );
}

/** 1. 主编与分工页 */
export function ChiefSettingsPage({
  scope,
  bookTarget,
  focusedRowId,
  onOpenLegacyAgents,
}: ScopeProps & { onOpenLegacyAgents: () => void }) {
  const studioPrefs = useHarnessStore((s) => s.studioPrefs);
  const bookPrefs = useHarnessStore((s) =>
    bookTarget ? s.bookPrefsByWork[bookTarget.workId] : undefined,
  );
  const studio = useHarnessStore((s) => s.studio);
  const addAssistant = useHarnessStore((s) => s.addAssistant);
  const loading = useHarnessStore((s) => s.loading);
  const [name, setName] = useState("");
  const [inst, setInst] = useState("");

  const activeBookPrefs = scope === "book" ? bookPrefs : undefined;
  const fillVal = resolveEffectiveHarnessPref("fillVacancies", studioPrefs, activeBookPrefs).value;
  const cp = sr.chiefPrefs;
  return (
    <div className="preference-groups">
      <div className="mb-4 rounded-[12px] border border-line bg-surface px-4 py-3 shadow-xs">
        <div className="flex items-center gap-2 text-[12.5px] font-medium text-ink">
          <Sparkles size={14} className="text-accent" />
          <span>{sr.chiefPreviewTitle}</span>
        </div>
        <p className="mt-1 text-[12px] text-ink-soft">
          {cp.fillVacancies.options[fillVal]}
        </p>
      </div>

      <div className="preference-group">
        <HarnessSelectRow
          prefKey="fillVacancies"
          label={cp.fillVacancies.label}
          hint={cp.fillVacancies.hint}
          options={[
            { value: "auto", label: cp.fillVacancies.options.auto },
            { value: "ask", label: cp.fillVacancies.options.ask },
            { value: "existing_only", label: cp.fillVacancies.options.existing_only },
          ]}
          scope={scope}
          bookTarget={bookTarget}
          focusedRowId={focusedRowId}
        />
        <HarnessSelectRow
          prefKey="newAssistantScope"
          label={cp.newAssistantScope.label}
          hint={cp.newAssistantScope.hint}
          options={[
            { value: "book_only", label: cp.newAssistantScope.options.book_only },
            { value: "studio_favorite", label: cp.newAssistantScope.options.studio_favorite },
          ]}
          scope={scope}
          bookTarget={bookTarget}
          focusedRowId={focusedRowId}
        />
        <HarnessToggleRow
          prefKey="confirmOutlineFirst"
          label={cp.confirmOutlineFirst.label}
          hint={cp.confirmOutlineFirst.hint}
          scope={scope}
          bookTarget={bookTarget}
          focusedRowId={focusedRowId}
        />
      </div>

      <div className="preference-group">
        <HarnessSelectRow
          prefKey="reportCadence"
          label={cp.reportCadence.label}
          hint={cp.reportCadence.hint}
          options={[
            { value: "volume", label: cp.reportCadence.options.volume },
            { value: "chapter", label: cp.reportCadence.options.chapter },
            { value: "needed", label: cp.reportCadence.options.needed },
          ]}
          scope={scope}
          bookTarget={bookTarget}
          focusedRowId={focusedRowId}
        />
        <HarnessToggleRow
          prefKey="recommendTools"
          label={cp.recommendTools.label}
          hint={cp.recommendTools.hint}
          scope={scope}
          bookTarget={bookTarget}
          focusedRowId={focusedRowId}
        />
        <HarnessSelectRow
          prefKey="independentReview"
          label={cp.independentReview.label}
          hint={cp.independentReview.hint}
          options={[
            { value: "before_delivery", label: cp.independentReview.options.before_delivery },
            { value: "chapter", label: cp.independentReview.options.chapter },
            { value: "off", label: cp.independentReview.options.off },
          ]}
          scope={scope}
          bookTarget={bookTarget}
          focusedRowId={focusedRowId}
        />
        <HarnessSelectRow
          prefKey="candidateCount"
          label={cp.candidateCount.label}
          hint={cp.candidateCount.hint}
          options={[
            { value: "1", label: cp.candidateCount.options["1"] },
            { value: "2", label: cp.candidateCount.options["2"] },
            { value: "3", label: cp.candidateCount.options["3"] },
          ]}
          scope={scope}
          bookTarget={bookTarget}
          focusedRowId={focusedRowId}
        />
      </div>

      {scope === "studio" && (
        <div className="preference-group">
          <Row
            title={`${ta.tabs.assistants}（${studio?.assistants.length ?? 0}）`}
            hint="编辑室中可跨书任职的独立助手档案"
          >
            <button type="button" className={actionClass} onClick={onOpenLegacyAgents}>
              {sr.legacyMigrationLink}
            </button>
          </Row>
          <div className="space-y-2 py-3">
            <form
              className="flex flex-wrap gap-2"
              onSubmit={(e) => {
                e.preventDefault();
                if (!name.trim()) return;
                void addAssistant(name, inst).then(() => {
                  setName("");
                  setInst("");
                });
              }}
            >
              <input
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder={ta.newAssistantName}
                className="min-w-[140px] flex-1 rounded-md border border-line bg-bg px-2.5 py-1.5 text-[12px]"
              />
              <input
                value={inst}
                onChange={(e) => setInst(e.target.value)}
                placeholder={ta.newAssistantInst}
                className="min-w-[180px] flex-[1.5] rounded-md border border-line bg-bg px-2.5 py-1.5 text-[12px]"
              />
              <button type="submit" disabled={loading} className={actionClass}>
                <Plus size={13} />
                {ta.addAssistant}
              </button>
            </form>
            {(studio?.assistants ?? []).length > 0 && (
              <div className="divide-y divide-line rounded-lg border border-line bg-bg/50">
                {(studio?.assistants ?? []).map((a) => (
                  <div key={a.id} className="flex items-center justify-between gap-2 px-3 py-2">
                    <div className="min-w-0">
                      <span className="text-[12.5px] font-medium text-ink">{a.display_name}</span>
                      {a.personal_instructions && (
                        <p className="truncate text-[11px] text-ink-faint">
                          {a.personal_instructions}
                        </p>
                      )}
                    </div>
                    <span className="shrink-0 font-mono text-[10.5px] text-ink-faint">
                      {a.persona_doc_path}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

/** 2. 对话与任务页 */
export function WorkflowSettingsPage({ scope, bookTarget, focusedRowId }: ScopeProps) {
  const wp = sr.workflowPrefs;
  return (
    <div className="preference-groups">
      <div className="preference-group">
        <HarnessSelectRow
          prefKey="followUpMode"
          label={wp.followUpMode.label}
          hint={wp.followUpMode.hint}
          options={[
            { value: "next_step", label: wp.followUpMode.options.next_step },
            { value: "queue", label: wp.followUpMode.options.queue },
          ]}
          scope={scope}
          bookTarget={bookTarget}
          focusedRowId={focusedRowId}
        />
        <HarnessToggleRow
          prefKey="expandToolTrace"
          label={wp.expandToolTrace.label}
          hint={wp.expandToolTrace.hint}
          scope={scope}
          bookTarget={bookTarget}
          focusedRowId={focusedRowId}
        />
      </div>

      <div className="preference-group">
        <HarnessSelectRow
          prefKey="maxParallelRoles"
          label={wp.maxParallelRoles.label}
          hint={wp.maxParallelRoles.hint}
          options={[
            { value: "1", label: wp.maxParallelRoles.options["1"] },
            { value: "2", label: wp.maxParallelRoles.options["2"] },
            { value: "3", label: wp.maxParallelRoles.options["3"] },
          ]}
          scope={scope}
          bookTarget={bookTarget}
          focusedRowId={focusedRowId}
        />
        <HarnessSelectRow
          prefKey="maxReworkRounds"
          label={wp.maxReworkRounds.label}
          hint={wp.maxReworkRounds.hint}
          options={[
            { value: "0", label: wp.maxReworkRounds.options["0"] },
            { value: "1", label: wp.maxReworkRounds.options["1"] },
            { value: "2", label: wp.maxReworkRounds.options["2"] },
          ]}
          scope={scope}
          bookTarget={bookTarget}
          focusedRowId={focusedRowId}
        />
        <HarnessSelectRow
          prefKey="maxModelCalls"
          label={wp.maxModelCalls.label}
          hint={wp.maxModelCalls.hint}
          options={[
            { value: "20", label: wp.maxModelCalls.options["20"] },
            { value: "60", label: wp.maxModelCalls.options["60"] },
            { value: "120", label: wp.maxModelCalls.options["120"] },
          ]}
          scope={scope}
          bookTarget={bookTarget}
          focusedRowId={focusedRowId}
        />
      </div>
    </div>
  );
}

/** 3. 记忆与材料页 */
export function MemorySettingsPage({ scope, bookTarget, focusedRowId }: ScopeProps) {
  const mp = sr.memoryPrefs;
  const memoryMode = useAgentProfiles((s) => s.memoryMode);
  const setMemoryMode = useAgentProfiles((s) => s.setMemoryMode);
  const studio = useHarnessStore((s) => s.studio);
  const addStudioMemory = useHarnessStore((s) => s.addStudioMemory);
  const forgetStudioMemory = useHarnessStore((s) => s.forgetStudioMemory);
  const loading = useHarnessStore((s) => s.loading);
  const [topic, setTopic] = useState("");
  const [statement, setStatement] = useState("");

  return (
    <div className="preference-groups">
      {scope === "studio" && (
        <div className="preference-group">
          <div data-pref-row="memory_mode" data-hit={focusedRowId === "memory_mode" ? "true" : undefined}>
            <Row
              title={zhCN.settings.agentMemoryModeTitle}
              hint={zhCN.settings.agentMemoryModes[memoryMode].desc}
            >
              <select
                aria-label={zhCN.settings.agentMemoryModeTitle}
                className={controlClass}
                value={memoryMode}
                onChange={(e) => {
                  const val = e.currentTarget.value;
                  if (val === "passive" || val === "proactive" || val === "free") {
                    void setMemoryMode(val);
                  }
                }}
              >
                <option value="passive">{zhCN.settings.agentMemoryModes.passive.label}</option>
                <option value="proactive">{zhCN.settings.agentMemoryModes.proactive.label}</option>
                <option value="free">{zhCN.settings.agentMemoryModes.free.label}</option>
              </select>
            </Row>
          </div>
        </div>
      )}

      <div className="preference-group">
        <HarnessSelectRow
          prefKey="adjacentScenes"
          label={mp.adjacentScenes.label}
          hint={mp.adjacentScenes.hint}
          options={[
            { value: "selection", label: mp.adjacentScenes.options.selection },
            { value: "prev_one", label: mp.adjacentScenes.options.prev_one },
            { value: "prev_two", label: mp.adjacentScenes.options.prev_two },
          ]}
          scope={scope}
          bookTarget={bookTarget}
          focusedRowId={focusedRowId}
        />
        <HarnessToggleRow
          prefKey="citeOriginal"
          label={mp.citeOriginal.label}
          hint={mp.citeOriginal.hint}
          scope={scope}
          bookTarget={bookTarget}
          focusedRowId={focusedRowId}
        />
        <HarnessSelectRow
          prefKey="spoilerCutoff"
          label={mp.spoilerCutoff.label}
          hint={mp.spoilerCutoff.hint}
          options={[
            { value: "current_section", label: mp.spoilerCutoff.options.current_section },
            { value: "chapter_end", label: mp.spoilerCutoff.options.chapter_end },
            { value: "custom", label: mp.spoilerCutoff.options.custom },
          ]}
          scope={scope}
          bookTarget={bookTarget}
          focusedRowId={focusedRowId}
        />
      </div>

      {scope === "studio" && (
        <div className="preference-group">
          <div className="py-3">
            <p className="text-[13px] font-medium text-ink">{mp.studioMemoriesHeading}</p>
            <form
              className="mt-2.5 flex flex-wrap gap-2"
              onSubmit={(e) => {
                e.preventDefault();
                if (!topic.trim() || !statement.trim()) return;
                void addStudioMemory("author", "", topic, statement).then(() => {
                  setTopic("");
                  setStatement("");
                });
              }}
            >
              <input
                value={topic}
                onChange={(e) => setTopic(e.target.value)}
                placeholder={ta.newMemTopic}
                className="min-w-[140px] flex-1 rounded-md border border-line bg-bg px-2.5 py-1.5 text-[12px]"
              />
              <input
                value={statement}
                onChange={(e) => setStatement(e.target.value)}
                placeholder={ta.newMemStatement}
                className="min-w-[200px] flex-[2] rounded-md border border-line bg-bg px-2.5 py-1.5 text-[12px]"
              />
              <button type="submit" disabled={loading} className={actionClass}>
                <Plus size={13} />
                {ta.addMemory}
              </button>
            </form>
            {(studio?.memories ?? []).length === 0 ? (
              <p className="mt-3 text-[12px] text-ink-faint">{mp.studioMemoriesEmpty}</p>
            ) : (
              <ul className="mt-3 divide-y divide-line rounded-lg border border-line bg-bg/50">
                {(studio?.memories ?? []).map((m) => (
                  <li key={m.id} className="flex items-start justify-between gap-2 px-3 py-2 text-[12px]">
                    <div className="min-w-0">
                      <span className="font-mono text-[11px] text-ink-faint">{m.topic}</span>
                      <span className="agent-pill ml-1.5">
                        {m.status === "forgotten" ? ta.forgottenBadge : ta.activeBadge}
                      </span>
                      {m.statement && <p className="mt-0.5 text-ink">{m.statement}</p>}
                    </div>
                    {m.status !== "forgotten" && (
                      <button
                        type="button"
                        onClick={() => void forgetStudioMemory(m.id)}
                        className="inline-flex shrink-0 items-center gap-1 rounded px-2 py-1 text-[11px] text-danger hover:bg-row-hover"
                      >
                        <Trash2 size={12} />
                        {ta.forgetMemory}
                      </button>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

const BUILTIN_SKILL_GUIDES = [
  {
    id: "builtin-commission-book",
    name: "接下整书委托",
    source: "builtin",
    role: "主编",
    description: "作者把一部书或一卷的成稿交给编辑部时核对基本岗位与分步交付计划。",
    suitable: "替我规划并起草一卷校园奇幻轻小说。",
    unsuitable: "陪我想三个书名或润色单句对白。",
  },
  {
    id: "builtin-staff-desk",
    name: "为本书补位",
    source: "builtin",
    role: "主编",
    description: "本书工作需要长期负责人且存在缺岗，或作者明确要求增设助手时使用。",
    suitable: "给架构师配一个长期跟伏笔的助手。",
    unsuitable: "临时请三位盲读者猜结局。",
  },
  {
    id: "builtin-check-timeline",
    name: "核对故事时间",
    source: "builtin",
    role: "Forge",
    description: "梳理事件先后、倒叙、相对日期或物件交接矛盾，按证据回到原句。",
    suitable: "第二章是不是发生在第一章之前？车票怎么回到日记里的？",
    unsuitable: "换时间线卡片颜色。",
  },
  {
    id: "builtin-blind-read",
    name: "隔离试读",
    source: "builtin",
    role: "审读",
    description: "按读者截止点独立猜测、审查信息披露或测试悬念，严格隔离后续剧透。",
    suitable: "只读到第三章，猜猜谁拿走了钥匙。",
    unsuitable: "对照完整谜底反查伏笔。",
  },
];

/** 4. 方法与技能页 */
export function SkillsSettingsPage({ scope, bookTarget, focusedRowId }: ScopeProps) {
  const sp = sr.skillPrefs;
  const studio = useHarnessStore((s) => s.studio);
  const addStudioSkill = useHarnessStore((s) => s.addStudioSkill);
  const loading = useHarnessStore((s) => s.loading);

  const [skillQuery, setSkillQuery] = useState("");
  const [sourceFilter, setSourceFilter] = useState<"all" | "builtin" | "studio">("all");
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [newName, setNewName] = useState("");
  const [newDesc, setNewDesc] = useState("");
  const [newBody, setNewBody] = useState("");

  const combinedSkills = [
    ...BUILTIN_SKILL_GUIDES.map((g) => ({
      id: g.id,
      name: g.name,
      source: "builtin" as const,
      sourceLabel: sp.sourceBuiltin,
      role: g.role,
      description: g.description,
      detail: `适合：${g.suitable}\n不适合：${g.unsuitable}`,
    })),
    ...(studio?.skills ?? []).map((s) => ({
      id: s.id,
      name: s.name,
      source: "studio" as const,
      sourceLabel: sp.sourceStudio,
      role: s.command_slug ? `/${s.command_slug}` : "编辑室",
      description: s.description || "跨书可复用技能",
      detail: `版本 v${s.revision} · 触发方式：${s.trigger_mode}`,
    })),
  ].filter((item) => {
    if (sourceFilter !== "all" && item.source !== sourceFilter) return false;
    const q = skillQuery.trim().toLowerCase();
    if (!q) return true;
    return `${item.name} ${item.role} ${item.description}`.toLowerCase().includes(q);
  });

  return (
    <div className="preference-groups">
      <div className="preference-group">
        <HarnessToggleRow
          prefKey="extractAutoDraft"
          label={sp.extractAutoDraft.label}
          hint={sp.extractAutoDraft.hint}
          scope={scope}
          bookTarget={bookTarget}
          focusedRowId={focusedRowId}
        />
        <HarnessToggleRow
          prefKey="discoverSkills"
          label={sp.discoverSkills.label}
          hint={sp.discoverSkills.hint}
          scope={scope}
          bookTarget={bookTarget}
          focusedRowId={focusedRowId}
        />
        <HarnessSelectRow
          prefKey="skillConflict"
          label={sp.skillConflict.label}
          hint={sp.skillConflict.hint}
          options={[
            { value: "ask", label: sp.skillConflict.options.ask },
            { value: "prefer_book", label: sp.skillConflict.options.prefer_book },
          ]}
          scope={scope}
          bookTarget={bookTarget}
          focusedRowId={focusedRowId}
        />
      </div>

      <div className="preference-group">
        <div className="space-y-3 py-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <strong className="text-[13px] font-medium text-ink">
              {sp.catalogHeading}（{combinedSkills.length}）
            </strong>
            {scope === "studio" && (
              <button type="button" className={actionClass} onClick={() => setAdding((v) => !v)}>
                <Plus size={13} />
                {ta.addSkill}
              </button>
            )}
          </div>

          {adding && scope === "studio" && (
            <form
              className="space-y-2 rounded-lg border border-line bg-bg p-3"
              onSubmit={(e) => {
                e.preventDefault();
                if (!newName.trim()) return;
                void addStudioSkill(newName, newDesc, newBody, null).then(() => {
                  setNewName("");
                  setNewDesc("");
                  setNewBody("");
                  setAdding(false);
                });
              }}
            >
              <input
                required
                value={newName}
                onChange={(e) => setNewName(e.target.value)}
                placeholder={ta.newSkillName}
                className="w-full rounded-md border border-line bg-surface px-2.5 py-1.5 text-[12px]"
              />
              <input
                value={newDesc}
                onChange={(e) => setNewDesc(e.target.value)}
                placeholder={ta.newSkillDesc}
                className="w-full rounded-md border border-line bg-surface px-2.5 py-1.5 text-[12px]"
              />
              <textarea
                rows={3}
                value={newBody}
                onChange={(e) => setNewBody(e.target.value)}
                placeholder={ta.newSkillBody}
                className="w-full rounded-md border border-line bg-surface px-2.5 py-1.5 text-[12px]"
              />
              <div className="flex justify-end gap-2">
                <button type="button" className={actionClass} onClick={() => setAdding(false)}>
                  {zhCN.workActions.cancel}
                </button>
                <button type="submit" disabled={loading} className="agent-btn-primary agent-btn-sm">
                  {ta.addSkill}
                </button>
              </div>
            </form>
          )}

          <div className="flex flex-wrap items-center gap-2">
            <label className="flex min-w-[180px] flex-1 items-center gap-2 rounded-md border border-line bg-bg px-2.5 py-1 text-[12px] text-ink-soft">
              <Search size={13} />
              <input
                type="search"
                value={skillQuery}
                onChange={(e) => setSkillQuery(e.target.value)}
                placeholder={sp.searchPlaceholder}
                className="w-full bg-transparent text-ink outline-none"
              />
            </label>
            <div className="inline-flex rounded-md border border-line bg-bg p-0.5 text-[11.5px]">
              {(
                [
                  ["all", sp.allSources],
                  ["builtin", sp.sourceBuiltin],
                  ["studio", sp.sourceStudio],
                ] as const
              ).map(([key, label]) => (
                <button
                  key={key}
                  type="button"
                  onClick={() => setSourceFilter(key)}
                  className={`rounded px-2 py-0.5 ${
                    sourceFilter === key ? "bg-accent-soft font-medium text-accent" : "text-ink-soft"
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>

          <div className="divide-y divide-line rounded-lg border border-line bg-bg/50">
            {combinedSkills.map((item) => {
              const open = expandedId === item.id;
              return (
                <div key={item.id} className="px-3 py-2 text-[12px]">
                  <button
                    type="button"
                    onClick={() => setExpandedId(open ? null : item.id)}
                    className="flex w-full items-start justify-between gap-2 text-left"
                  >
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5">
                        {open ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
                        <strong className="font-medium text-ink">{item.name}</strong>
                        <span className="agent-pill">{item.sourceLabel}</span>
                        <span className="text-[11px] text-ink-faint">{item.role}</span>
                      </div>
                      <p className="mt-0.5 pl-4 text-[11.5px] text-ink-soft">{item.description}</p>
                    </div>
                  </button>
                  {open && (
                    <pre className="mt-2 whitespace-pre-wrap rounded-md bg-surface px-3 py-2 font-sans text-[11.5px] leading-relaxed text-ink-soft">
                      {item.detail}
                    </pre>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      </div>
    </div>
  );
}

/** 5. Forge 工具页 */
export function ForgeSettingsPage({ scope, bookTarget, focusedRowId }: ScopeProps) {
  const fp = sr.forgePrefs;
  const work = usePreferences((s) => s.work);
  const effectiveWorkId = bookTarget?.workId ?? work?.id ?? null;
  const workOverview = useHarnessStore((s) =>
    effectiveWorkId ? s.workOverviews[effectiveWorkId] : undefined,
  );
  const migrationPreview = useHarnessStore((s) => s.migrationPreview);
  const migrationRunsByWork = useHarnessStore((s) => s.migrationRunsByWork);
  const lastMigrationResult = useHarnessStore((s) => s.lastMigrationResult);
  const installOfficialForge = useHarnessStore((s) => s.installOfficialForge);
  const previewMigration = useHarnessStore((s) => s.previewMigration);
  const executeMigration = useHarnessStore((s) => s.executeMigration);
  const rollbackMigration = useHarnessStore((s) => s.rollbackMigration);
  const loadMigrationRuns = useHarnessStore((s) => s.loadMigrationRuns);
  const loading = useHarnessStore((s) => s.loading);
  const [migrationNotice, setMigrationNotice] = useState("");
  const migrationRuns = effectiveWorkId ? (migrationRunsByWork[effectiveWorkId] ?? []) : [];

  useEffect(() => {
    if (effectiveWorkId) void loadMigrationRuns(effectiveWorkId);
  }, [effectiveWorkId, loadMigrationRuns]);

  return (
    <div className="preference-groups">
      <div className="preference-group">
        <HarnessSelectRow
          prefKey="timelineOrder"
          label={fp.timelineOrder.label}
          hint={fp.timelineOrder.hint}
          options={[
            { value: "story", label: fp.timelineOrder.options.story },
            { value: "narrative", label: fp.timelineOrder.options.narrative },
          ]}
          scope={scope}
          bookTarget={bookTarget}
          focusedRowId={focusedRowId}
        />
        <HarnessToggleRow
          prefKey="showObjectOwner"
          label={fp.showObjectOwner.label}
          hint={fp.showObjectOwner.hint}
          scope={scope}
          bookTarget={bookTarget}
          focusedRowId={focusedRowId}
        />
        <HarnessToggleRow
          prefKey="highlightGaps"
          label={fp.highlightGaps.label}
          hint={fp.highlightGaps.hint}
          scope={scope}
          bookTarget={bookTarget}
          focusedRowId={focusedRowId}
        />
      </div>

      {effectiveWorkId && (
        <div className="preference-group">
          <Row
            title={ta.forgeHeading}
            hint={
              workOverview?.forge_plugins.length
                ? `已启用 · ${workOverview.forge_event_count} 条事件 · ${workOverview.forge_record_count} 条记录`
                : "启用后可在 Editor 侧栏直接按故事时间或叙述顺序追踪事件与正文出处"
            }
          >
            <button
              type="button"
              disabled={loading || (workOverview?.forge_plugins.length ?? 0) > 0}
              className={actionClass}
              onClick={() => void installOfficialForge(effectiveWorkId)}
            >
              {(workOverview?.forge_plugins.length ?? 0) > 0
                ? ta.forgeInstalledBadge
                : ta.installTimelineBtn}
            </button>
          </Row>
          <Row
            title={ta.migrationHeading}
            hint={
              migrationPreview && migrationPreview.work_id === effectiveWorkId
                ? `Markdown ${migrationPreview.markdown_file_count} 篇 · 旧会话 ${migrationPreview.legacy_conversation_count} · 旧技能 ${migrationPreview.legacy_skill_count} · 旧决定 ${migrationPreview.legacy_decision_count} · 待审 ${migrationPreview.review_item_count}`
                : "只读扫描旧版档案与会话，执行前自动创建快照并逐字节校验 Markdown"
            }
          >
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                disabled={loading}
                className={actionClass}
                onClick={() => void previewMigration()}
              >
                {ta.previewMigrationBtn}
              </button>
              {!work?.read_only && (
                <button
                  type="button"
                  disabled={loading}
                  className="agent-btn-primary agent-btn-sm"
                  onClick={() =>
                    void executeMigration(effectiveWorkId).then((res) => {
                      if (res) {
                        setMigrationNotice(
                          zhCN.desk.migrationDone(
                            res.markdown_files_verified,
                            res.roles_migrated,
                            res.decisions_migrated,
                            res.deduplicated,
                          ),
                        );
                      }
                    })
                  }
                >
                  {zhCN.desk.migrationExecuteBtn}
                </button>
              )}
            </div>
          </Row>
          {(migrationNotice ||
            (lastMigrationResult && lastMigrationResult.work_id === effectiveWorkId) ||
            migrationRuns.some((r) => r.status === "completed")) && (
            <div className="space-y-1.5 border-t border-line px-1 py-2.5 text-[12px] text-ink-soft">
              {migrationNotice && <p role="status">{migrationNotice}</p>}
              {lastMigrationResult && lastMigrationResult.work_id === effectiveWorkId && (
                <p>
                  批次 {lastMigrationResult.migration_id} · 已验证{" "}
                  {lastMigrationResult.markdown_files_verified} 篇 Markdown 零字节改动 · 迁入决定{" "}
                  {lastMigrationResult.decisions_migrated} 条
                  {lastMigrationResult.backup_checkpoint_id
                    ? ` · 迁移前快照 ${lastMigrationResult.backup_checkpoint_id}`
                    : ""}
                </p>
              )}
              {migrationRuns.map((r) => (
                <div key={r.id} className="flex items-center justify-between gap-2">
                  <span>
                    {r.id} · {r.status} · 待审 {r.review_item_count}
                  </span>
                  {r.status === "completed" && !work?.read_only && (
                    <button
                      type="button"
                      disabled={loading}
                      className={actionClass}
                      onClick={() =>
                        void rollbackMigration(effectiveWorkId, r.id).then(() =>
                          setMigrationNotice(zhCN.desk.migrationRolledBack),
                        )
                      }
                    >
                      <RotateCcw size={12} />
                      {zhCN.desk.migrationRollbackBtn}
                    </button>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

/** 6. 已调整的设置汇总页 */
export function ChangedSettingsPage({
  scope,
  bookTarget,
  onJumpTo,
}: {
  scope: SettingsScope;
  bookTarget: SettingsBookTarget | null;
  onJumpTo: (section: SettingsSectionId, fieldId: string) => void;
}) {
  const studioPrefs = useHarnessStore((s) => s.studioPrefs);
  const bookPrefs = useHarnessStore((s) =>
    bookTarget ? s.bookPrefsByWork[bookTarget.workId] : undefined,
  );
  const updateStudioPref = useHarnessStore((s) => s.updateStudioPref);
  const updateBookPref = useHarnessStore((s) => s.updateBookPref);
  const desktopPrefs = usePreferences((s) => s.prefs);
  const updateDesktop = usePreferences((s) => s.update);

  const harnessLabels: Record<HarnessPreferenceKey, { label: string; section: SettingsSectionId }> =
    {
      fillVacancies: { label: sr.chiefPrefs.fillVacancies.label, section: "chief" },
      newAssistantScope: { label: sr.chiefPrefs.newAssistantScope.label, section: "chief" },
      confirmOutlineFirst: { label: sr.chiefPrefs.confirmOutlineFirst.label, section: "chief" },
      reportCadence: { label: sr.chiefPrefs.reportCadence.label, section: "chief" },
      recommendTools: { label: sr.chiefPrefs.recommendTools.label, section: "chief" },
      independentReview: { label: sr.chiefPrefs.independentReview.label, section: "chief" },
      candidateCount: { label: sr.chiefPrefs.candidateCount.label, section: "chief" },
      followUpMode: { label: sr.workflowPrefs.followUpMode.label, section: "workflow" },
      expandToolTrace: { label: sr.workflowPrefs.expandToolTrace.label, section: "workflow" },
      maxParallelRoles: { label: sr.workflowPrefs.maxParallelRoles.label, section: "workflow" },
      maxReworkRounds: { label: sr.workflowPrefs.maxReworkRounds.label, section: "workflow" },
      maxModelCalls: { label: sr.workflowPrefs.maxModelCalls.label, section: "workflow" },
      adjacentScenes: { label: sr.memoryPrefs.adjacentScenes.label, section: "memory" },
      citeOriginal: { label: sr.memoryPrefs.citeOriginal.label, section: "memory" },
      spoilerCutoff: { label: sr.memoryPrefs.spoilerCutoff.label, section: "memory" },
      extractSkills: { label: sr.skillPrefs.extractSkills.label, section: "skills" },
      extractThreshold: { label: sr.skillPrefs.extractThreshold.label, section: "skills" },
      extractAutoDraft: { label: sr.skillPrefs.extractAutoDraft.label, section: "skills" },
      discoverSkills: { label: sr.skillPrefs.discoverSkills.label, section: "skills" },
      skillConflict: { label: sr.skillPrefs.skillConflict.label, section: "skills" },
      timelineOrder: { label: sr.forgePrefs.timelineOrder.label, section: "forge" },
      showObjectOwner: { label: sr.forgePrefs.showObjectOwner.label, section: "forge" },
      highlightGaps: { label: sr.forgePrefs.highlightGaps.label, section: "forge" },
      hideTitleInNotify: { label: sr.privacyPrefs.hideTitleInNotify.label, section: "privacy" },
    };

  const activeMap = scope === "book" ? (bookPrefs ?? {}) : studioPrefs;
  const harnessKeys = (Object.keys(activeMap) as HarnessPreferenceKey[]).filter((k) => {
    if(!activeHarnessPrefs.has(k))return false;
    if (scope === "book" && !BOOK_OVERRIDABLE_HARNESS_KEYS.includes(k)) return false;
    return activeMap[k] !== undefined && (scope === "book" || activeMap[k] !== DEFAULT_HARNESS_PREFS[k]);
  });

  const desktopDiffs =
    scope === "studio"
      ? (Object.keys(desktopDefaults) as (keyof typeof desktopDefaults)[]).filter(
          (k) => desktopPrefs[k] !== desktopDefaults[k],
        )
      : [];

  if (harnessKeys.length === 0 && desktopDiffs.length === 0) {
    return (
      <div className="preference-groups">
        <p className="py-8 text-center text-[12.5px] text-ink-faint">{sr.noChangedItems}</p>
      </div>
    );
  }

  return (
    <div className="preference-groups">
      <div className="preference-group">
        {harnessKeys.map((k) => {
          const meta = harnessLabels[k];
          return (
            <Row key={k} title={meta.label} hint={`当前值：${String(activeMap[k])}`}>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  className={actionClass}
                  onClick={() => onJumpTo(meta.section, k)}
                >
                  定位
                </button>
                <button
                  type="button"
                  className={actionClass}
                  onClick={() =>
                    void (scope === "book" && bookTarget
                      ? updateBookPref(bookTarget.workId, k, null)
                      : updateStudioPref(k, null))
                  }
                >
                  <RotateCcw size={12} />
                  {scope === "book" ? sr.resetToStudio : sr.resetToDefault}
                </button>
              </div>
            </Row>
          );
        })}
        {desktopDiffs.map((k) => (
          <Row key={k} title={String(k)} hint={`当前值：${String(desktopPrefs[k])}`}>
            <button
              type="button"
              className={actionClass}
              onClick={() => void updateDesktop({ [k]: desktopDefaults[k] })}
            >
              <RotateCcw size={12} />
              {sr.resetToDefault}
            </button>
          </Row>
        ))}
      </div>
    </div>
  );
}
