/**
 * 编辑室与作品资产管理弹窗：统一管理助手、本书岗位与任职、技能、分层记忆、旧数据迁移与 Forge 插件。
 *
 * 所有修改全部经由 `src/ipc/client.ts` 的 `harness*` 命令持久化到 `studio.db` / `project.db`，
 * 绝不使用 `localStorage`，也不把旧固定六区当成岗位身份。
 */

import { useEffect, useRef, useState } from "react";
import { X } from "lucide-react";
import { zhCN } from "../../i18n/zh-CN";
import type { WorkInfo } from "../../ipc/bindings";
import { useHarnessStore, type StudioAssetTab } from "./store";

const ta = zhCN.harness.assets;

const TABS: { id: StudioAssetTab; label: string }[] = [
  { id: "assistants", label: ta.tabs.assistants },
  { id: "roles", label: ta.tabs.roles },
  { id: "skills", label: ta.tabs.skills },
  { id: "memory", label: ta.tabs.memory },
  { id: "forge", label: ta.tabs.forge },
];

export function StudioAssetDrawer({ editorWork }: { editorWork: WorkInfo | null }) {
  const activeTab = useHarnessStore((s) => s.assetDrawerTab);
  const openAssetDrawer = useHarnessStore((s) => s.openAssetDrawer);
  const studio = useHarnessStore((s) => s.studio);
  const workOverviews = useHarnessStore((s) => s.workOverviews);
  const migrationPreview = useHarnessStore((s) => s.migrationPreview);
  const loading = useHarnessStore((s) => s.loading);
  const error = useHarnessStore((s) => s.error);
  const addAssistant = useHarnessStore((s) => s.addAssistant);
  const addWorkRole = useHarnessStore((s) => s.addWorkRole);
  const addAssignment = useHarnessStore((s) => s.addAssignment);
  const addStudioSkill = useHarnessStore((s) => s.addStudioSkill);
  const addStudioMemory = useHarnessStore((s) => s.addStudioMemory);
  const forgetStudioMemory = useHarnessStore((s) => s.forgetStudioMemory);
  const previewMigration = useHarnessStore((s) => s.previewMigration);
  const installOfficialForge = useHarnessStore((s) => s.installOfficialForge);

  const dialogRef = useRef<HTMLDialogElement>(null);

  const [assistantName, setAssistantName] = useState("");
  const [assistantInst, setAssistantInst] = useState("");
  const [roleName, setRoleName] = useState("");
  const [roleKind, setRoleKind] = useState<"standard" | "editor_in_chief">("standard");
  const [roleResp, setRoleResp] = useState("");
  const [roleDeliv, setRoleDeliv] = useState("");
  const [assignRoleId, setAssignRoleId] = useState("");
  const [assignAssistantId, setAssignAssistantId] = useState("");
  const [assignSlot, setAssignSlot] = useState("");
  const [skillName, setSkillName] = useState("");
  const [skillDesc, setSkillDesc] = useState("");
  const [skillBody, setSkillBody] = useState("");
  const [memTopic, setMemTopic] = useState("");
  const [memStatement, setMemStatement] = useState("");

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (activeTab && !dialog.open) {
      dialog.showModal();
    } else if (!activeTab && dialog.open) {
      dialog.close();
    }
  }, [activeTab]);

  if (!activeTab) return null;
  const workOverview = editorWork ? workOverviews[editorWork.id] : undefined;

  return (
    <dialog
      ref={dialogRef}
      aria-label={ta.title}
      className="studio-dialog w-[min(780px,92vw)] max-w-none"
      onCancel={(e) => {
        e.preventDefault();
        openAssetDrawer(null);
      }}
      onKeyDown={(e) => e.stopPropagation()}
    >
      <div className="mb-3 flex items-center justify-between border-b border-black/10 pb-2.5">
        <h2 className="text-[15px] font-semibold text-ink">{ta.title}</h2>
        <button
          type="button"
          aria-label={ta.close}
          className="rounded p-1 text-ink-soft hover:bg-black/5"
          onClick={() => openAssetDrawer(null)}
        >
          <X size={15} />
        </button>
      </div>

      <div role="tablist" className="mb-4 flex flex-wrap gap-1.5">
        {TABS.map((tab) => (
          <button
            key={tab.id}
            type="button"
            role="tab"
            aria-selected={activeTab === tab.id}
            className={`rounded-md px-3 py-1.5 text-[12.5px] font-medium transition ${
              activeTab === tab.id
                ? "bg-ink text-white"
                : "bg-black/5 text-ink hover:bg-black/10"
            }`}
            onClick={() => openAssetDrawer(tab.id)}
          >
            {tab.label}
          </button>
        ))}
      </div>

      {error && (
        <p role="alert" className="agent-alert mb-3">
          {error}
        </p>
      )}

      <div className="max-h-[58vh] space-y-3 overflow-y-auto pr-1 text-[13px]">
        {activeTab === "assistants" && (
          <>
            <form
              className="grid gap-2 rounded-lg border border-black/10 p-3"
              onSubmit={(e) => {
                e.preventDefault();
                if (!assistantName.trim()) return;
                void addAssistant(assistantName, assistantInst).then(() => {
                  setAssistantName("");
                  setAssistantInst("");
                });
              }}
            >
              <input
                type="text"
                value={assistantName}
                onChange={(e) => setAssistantName(e.target.value)}
                placeholder={ta.newAssistantName}
                className="rounded border border-black/15 px-2.5 py-1.5 text-[12.5px]"
              />
              <input
                type="text"
                value={assistantInst}
                onChange={(e) => setAssistantInst(e.target.value)}
                placeholder={ta.newAssistantInst}
                className="rounded border border-black/15 px-2.5 py-1.5 text-[12.5px]"
              />
              <div>
                <button type="submit" disabled={loading} className="agent-btn">
                  {ta.addAssistant}
                </button>
              </div>
            </form>
            <ul className="space-y-2">
              {(studio?.assistants ?? []).map((a) => (
                <li
                  key={a.id}
                  className="rounded-lg border border-black/10 px-3 py-2"
                >
                  <div className="flex items-center justify-between">
                    <strong>{a.display_name}</strong>
                    <span className="font-mono text-[11px] text-ink-soft">
                      {a.persona_doc_path}
                    </span>
                  </div>
                  {a.personal_instructions && (
                    <p className="mt-1 text-[12px] text-ink-soft">
                      {a.personal_instructions}
                    </p>
                  )}
                </li>
              ))}
            </ul>
          </>
        )}

        {activeTab === "roles" && (
          <>
            {!editorWork ? (
              <p className="text-ink-soft">{ta.noWorkForRoles}</p>
            ) : (
              <>
                <form
                  className="grid gap-2 rounded-lg border border-black/10 p-3"
                  onSubmit={(e) => {
                    e.preventDefault();
                    if (!roleName.trim()) return;
                    void addWorkRole(
                      editorWork.id,
                      roleName,
                      roleKind,
                      roleResp,
                      roleDeliv,
                    ).then(() => {
                      setRoleName("");
                      setRoleResp("");
                      setRoleDeliv("");
                    });
                  }}
                >
                  <div className="grid grid-cols-2 gap-2">
                    <input
                      type="text"
                      value={roleName}
                      onChange={(e) => setRoleName(e.target.value)}
                      placeholder={ta.newRoleName}
                      className="rounded border border-black/15 px-2.5 py-1.5 text-[12.5px]"
                    />
                    <select
                      value={roleKind}
                      onChange={(e) =>
                        setRoleKind(
                          e.target.value === "editor_in_chief" ? "editor_in_chief" : "standard",
                        )
                      }
                      className="rounded border border-black/15 px-2.5 py-1.5 text-[12.5px]"
                    >
                      <option value="standard">{ta.roleKindStandard}</option>
                      <option value="editor_in_chief">{ta.roleKindEditor}</option>
                    </select>
                  </div>
                  <input
                    type="text"
                    value={roleResp}
                    onChange={(e) => setRoleResp(e.target.value)}
                    placeholder={ta.newRoleResp}
                    className="rounded border border-black/15 px-2.5 py-1.5 text-[12.5px]"
                  />
                  <input
                    type="text"
                    value={roleDeliv}
                    onChange={(e) => setRoleDeliv(e.target.value)}
                    placeholder={ta.newRoleDeliverable}
                    className="rounded border border-black/15 px-2.5 py-1.5 text-[12.5px]"
                  />
                  <div>
                    <button type="submit" disabled={loading} className="agent-btn">
                      {ta.addRole}
                    </button>
                  </div>
                </form>

                {(workOverview?.roles.length ?? 0) > 0 && (studio?.assistants.length ?? 0) > 0 && (
                  <form
                    className="grid grid-cols-3 gap-2 rounded-lg border border-black/10 p-3"
                    onSubmit={(e) => {
                      e.preventDefault();
                      const rId = assignRoleId || workOverview?.roles[0]?.id || "";
                      const aId = assignAssistantId || studio?.assistants[0]?.id || "";
                      if (!rId || !aId || !assignSlot.trim()) return;
                      void addAssignment(editorWork.id, rId, aId, assignSlot, null).then(() =>
                        setAssignSlot(""),
                      );
                    }}
                  >
                    <select
                      value={assignRoleId || workOverview?.roles[0]?.id || ""}
                      onChange={(e) => setAssignRoleId(e.target.value)}
                      className="rounded border border-black/15 px-2 py-1.5 text-[12px]"
                    >
                      {(workOverview?.roles ?? []).map((r) => (
                        <option key={r.id} value={r.id}>
                          {r.name}
                        </option>
                      ))}
                    </select>
                    <select
                      value={assignAssistantId || studio?.assistants[0]?.id || ""}
                      onChange={(e) => setAssignAssistantId(e.target.value)}
                      className="rounded border border-black/15 px-2 py-1.5 text-[12px]"
                    >
                      {(studio?.assistants ?? []).map((a) => (
                        <option key={a.id} value={a.id}>
                          {a.display_name}
                        </option>
                      ))}
                    </select>
                    <div className="flex gap-1.5">
                      <input
                        type="text"
                        value={assignSlot}
                        onChange={(e) => setAssignSlot(e.target.value)}
                        placeholder={ta.assignSlotPlaceholder}
                        className="min-w-0 flex-1 rounded border border-black/15 px-2 py-1.5 text-[12px]"
                      />
                      <button type="submit" disabled={loading} className="agent-btn shrink-0">
                        {ta.assignBtn}
                      </button>
                    </div>
                  </form>
                )}

                <ul className="space-y-2">
                  {(workOverview?.roles ?? []).map((r) => {
                    const roleAssignments = (workOverview?.assignments ?? []).filter(
                      (asg) => asg.work_role_id === r.id,
                    );
                    return (
                      <li key={r.id} className="rounded-lg border border-black/10 px-3 py-2">
                        <div className="flex items-center justify-between">
                          <strong>{r.name}</strong>
                          <span className="text-[11px] text-ink-soft">{r.kind}</span>
                        </div>
                        {r.responsibilities && (
                          <p className="mt-1 text-[12px] text-ink-soft">{r.responsibilities}</p>
                        )}
                        {roleAssignments.length > 0 && (
                          <div className="mt-1.5 flex flex-wrap gap-1.5">
                            {roleAssignments.map((asg) => {
                              const holder = studio?.assistants.find(
                                (a) => a.id === asg.assistant_id,
                              );
                              return (
                                <span
                                  key={asg.id}
                                  className="rounded bg-black/5 px-2 py-0.5 text-[11px]"
                                >
                                  {holder?.display_name ?? asg.assistant_id} · {asg.slot_key}
                                </span>
                              );
                            })}
                          </div>
                        )}
                      </li>
                    );
                  })}
                </ul>
              </>
            )}
          </>
        )}

        {activeTab === "skills" && (
          <>
            <form
              className="grid gap-2 rounded-lg border border-black/10 p-3"
              onSubmit={(e) => {
                e.preventDefault();
                if (!skillName.trim()) return;
                void addStudioSkill(skillName, skillDesc, skillBody, null).then(() => {
                  setSkillName("");
                  setSkillDesc("");
                  setSkillBody("");
                });
              }}
            >
              <input
                type="text"
                value={skillName}
                onChange={(e) => setSkillName(e.target.value)}
                placeholder={ta.newSkillName}
                className="rounded border border-black/15 px-2.5 py-1.5 text-[12.5px]"
              />
              <input
                type="text"
                value={skillDesc}
                onChange={(e) => setSkillDesc(e.target.value)}
                placeholder={ta.newSkillDesc}
                className="rounded border border-black/15 px-2.5 py-1.5 text-[12.5px]"
              />
              <textarea
                rows={2}
                value={skillBody}
                onChange={(e) => setSkillBody(e.target.value)}
                placeholder={ta.newSkillBody}
                className="rounded border border-black/15 px-2.5 py-1.5 text-[12.5px]"
              />
              <div>
                <button type="submit" disabled={loading} className="agent-btn">
                  {ta.addSkill}
                </button>
              </div>
            </form>
            <ul className="space-y-2">
              {[...(studio?.skills ?? []), ...(workOverview?.skill_bindings ?? [])].map((sk) => (
                <li key={sk.id} className="rounded-lg border border-black/10 px-3 py-2">
                  <div className="flex items-center justify-between">
                    <strong>{sk.name}</strong>
                    <span className="text-[11px] text-ink-soft">
                      {sk.owner_scope_kind} · v{sk.revision} · {sk.trigger_mode}
                    </span>
                  </div>
                  {sk.description && (
                    <p className="mt-1 text-[12px] text-ink-soft">{sk.description}</p>
                  )}
                </li>
              ))}
            </ul>
          </>
        )}

        {activeTab === "memory" && (
          <>
            <form
              className="grid gap-2 rounded-lg border border-black/10 p-3"
              onSubmit={(e) => {
                e.preventDefault();
                if (!memTopic.trim() || !memStatement.trim()) return;
                void addStudioMemory("author", studio?.studio_id ?? "", memTopic, memStatement).then(
                  () => {
                    setMemTopic("");
                    setMemStatement("");
                  },
                );
              }}
            >
              <input
                type="text"
                value={memTopic}
                onChange={(e) => setMemTopic(e.target.value)}
                placeholder={ta.newMemTopic}
                className="rounded border border-black/15 px-2.5 py-1.5 text-[12.5px]"
              />
              <input
                type="text"
                value={memStatement}
                onChange={(e) => setMemStatement(e.target.value)}
                placeholder={ta.newMemStatement}
                className="rounded border border-black/15 px-2.5 py-1.5 text-[12.5px]"
              />
              <div>
                <button type="submit" disabled={loading} className="agent-btn">
                  {ta.addMemory}
                </button>
              </div>
            </form>
            <ul className="space-y-2">
              {[...(studio?.memories ?? []), ...(workOverview?.memories ?? [])].map((m) => (
                <li
                  key={m.id}
                  className="flex items-start justify-between gap-2 rounded-lg border border-black/10 px-3 py-2"
                >
                  <div>
                    <div className="flex items-center gap-2">
                      <strong>{m.topic}</strong>
                      <span className="rounded bg-black/5 px-1.5 py-0.5 text-[10.5px]">
                        {m.status === "forgotten"
                          ? ta.forgottenBadge
                          : m.status === "candidate"
                            ? ta.candidateBadge
                            : ta.activeBadge}
                      </span>
                    </div>
                    {m.statement && (
                      <p className="mt-1 text-[12px] text-ink-soft">{m.statement}</p>
                    )}
                  </div>
                  {m.status !== "forgotten" && m.scope_kind !== "work" && (
                    <button
                      type="button"
                      disabled={loading}
                      className="agent-btn shrink-0 text-[11.5px]"
                      onClick={() => void forgetStudioMemory(m.id)}
                    >
                      {ta.forgetMemory}
                    </button>
                  )}
                </li>
              ))}
            </ul>
          </>
        )}

        {activeTab === "forge" && (
          <div className="space-y-3">
            <div className="rounded-lg border border-black/10 p-3">
              <div className="flex items-center justify-between">
                <strong>{ta.migrationHeading}</strong>
                <button
                  type="button"
                  disabled={!editorWork || loading}
                  className="agent-btn"
                  onClick={() => void previewMigration()}
                >
                  {ta.previewMigrationBtn}
                </button>
              </div>
              {migrationPreview && (
                <p className="mt-2 text-[12px] text-ink-soft">
                  Markdown {migrationPreview.markdown_file_count} 份（逐字节无损） · 旧助手{" "}
                  {migrationPreview.legacy_profile_count} · 旧技能{" "}
                  {migrationPreview.legacy_skill_count} · 旧会话{" "}
                  {migrationPreview.legacy_conversation_count} · 待审记忆{" "}
                  {migrationPreview.review_item_count}
                </p>
              )}
            </div>
            <div className="rounded-lg border border-black/10 p-3">
              <div className="flex items-center justify-between">
                <strong>{ta.forgeHeading}</strong>
                <button
                  type="button"
                  disabled={!editorWork || loading}
                  className="agent-btn"
                  onClick={() => editorWork && void installOfficialForge(editorWork.id)}
                >
                  {ta.installTimelineBtn}
                </button>
              </div>
              <ul className="mt-2 space-y-1.5">
                {(workOverview?.forge_plugins ?? []).map((p) => (
                  <li
                    key={p.plugin_id}
                    className="flex items-center justify-between rounded bg-black/5 px-2.5 py-1.5 text-[12px]"
                  >
                    <span>
                      {p.name} (v{p.version})
                    </span>
                    <span>{p.status === "active" ? ta.forgeInstalledBadge : p.status}</span>
                  </li>
                ))}
              </ul>
            </div>
          </div>
        )}
      </div>
    </dialog>
  );
}
