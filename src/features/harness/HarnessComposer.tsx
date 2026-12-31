import { useHarnessStore, resolveEffectiveHarnessPref } from "./store";
import { formatModelShortName, inferModelVendor, type Option } from "./model-options";
import { useState, useEffect, useMemo, useRef, type ReactNode } from "react";
import {
  ArrowUp,
  Check,
  ChevronRight,
  Eye,
  Feather,
  FolderOpen,
  Paperclip,
  TextSelect,
  SquareSlash,
  Plus,
  Search,
  Settings,
  Shield,
  ShieldAlert,
  ShieldCheck,
  Square,
} from "lucide-react";
import { open } from "@tauri-apps/plugin-dialog";
import { zhCN } from "../../i18n/zh-CN";
import {
  attachmentImageData,
  attachmentImport,
  type AgentEffort,
  type MessageAttachment,
} from "../../ipc/client";
import {
  pastedFiles,
  pasteFile,
  selectedReference,
  workReference,
} from "../agent/composer-attachments";
import {
  MAX_MESSAGE_ATTACHMENTS,
  TOTAL_EXCERPT_CHARS,
  PER_ATTACHMENT_EXCERPT_CHARS,
} from "../agent/attachments";
import { getEditorContextSnapshot, useEditorStore } from "../editor/store";
import type { AgentPermission } from "../agent/types";
import type { WorkspaceArea } from "../workspace/useWorkspaceFolder";
import { useInteractionStore } from "./interaction-state";
import { halt, studioId, useDesk, type Ticket } from "./desk-run";

const t = zhCN.desk,
  a = zhCN.agent,
  tr = zhCN.harness.r3;

function effortBarCount(level: AgentEffort): number {
  switch (level) {
    case "off":
    case "none":
      return 0;
    case "minimal":
    case "low":
      return 1;
    case "default":
    case "medium":
      return 2;
    case "high":
      return 3;
    case "xhigh":
    case "max":
    case "ultra":
      return 4;
  }
}

function hostFromEndpoint(endpoint: string): string {
  try {
    return new URL(endpoint).host;
  } catch {
    return endpoint;
  }
}

function PermissionIcon({ mode, size = 14 }: { mode: AgentPermission; size?: number }) {
  if (mode === "full") return <ShieldCheck size={size} />;
  if (mode === "auto") return <ShieldAlert size={size} />;
  return <Shield size={size} />;
}
function Chip({
  workId,
  item,
  remove,
}: {
  workId: string;
  item: MessageAttachment;
  remove: () => void;
}) {
  const [src, set] = useState("");
  useEffect(() => {
    let live = true;
    if (item.kind === "image")
      void attachmentImageData(workId, item.path)
        .then((data) => {
          if (live) set(data.data_url);
        })
        .catch(() => {});
    return () => {
      live = false;
    };
  }, [workId, item]);
  return (
    <span>
      <button
        type="button"
        title={item.excerpt ?? item.path}
        onClick={() => {
          if (src) {
            const d = document.createElement("dialog");
            const img = new Image();
            img.src = src;
            img.style.maxWidth = "80vw";
            img.style.maxHeight = "80vh";
            d.append(img);
            d.onclick = () => d.close();
            d.onclose = () => d.remove();
            document.body.append(d);
            d.showModal();
          } else window.alert(item.excerpt ?? item.path);
        }}
      >
        {src && <img width="24" src={src} alt="" />}
        {item.name}
      </button>
      <button type="button" aria-label={t.remove + item.name} onClick={remove}>
        ×
      </button>
    </span>
  );
}
interface Props {
  item: Ticket | undefined;
  workId: string;
  files: string[];
  area: (path: string) => WorkspaceArea;
  readOnly: boolean;
  text: string;
  write: (s: string) => void;
  send: () => void;
  resumeQueue: () => void;
  attachments: MessageAttachment[];
  attach: (v: MessageAttachment[]) => void;
  model: Option | undefined;
  options: Option[];
  choose: (k: string, e: AgentEffort) => void;
  settings: () => void;
  permission: AgentPermission;
  permit: (mode: AgentPermission) => void;
  context: ReactNode;
  skill: string;
  skills: { id: string; name: string }[];
  pickSkill: (v: string) => void;
}
export function HarnessComposer({
  item,
  workId,
  files,
  area,
  readOnly,
  text,
  write,
  send,
  resumeQueue,
  attachments,
  attach,
  model,
  options,
  choose,
  settings,
  permission,
  permit,
  context,
  skill,
  skills,
  pickSkill,
}: Props) {
  const [menu, show] = useState(""),
    [error, fail] = useState(""),
    [loading, wait] = useState(false),
    [search, filter] = useState(""),
    [expandedProviders, setExpandedProviders] = useState<Record<string, boolean>>({}),
    [expandedVendors, setExpandedVendors] = useState<Record<string, boolean>>({});

  const cardRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!menu) return;
    const dismiss = (event: PointerEvent) => {
      const target = event.target;
      if (
        target instanceof Element &&
        cardRef.current?.contains(target) &&
        target.closest(".hc-menu, .hc-bar > button[aria-expanded]")
      ) return;
      show("");
    };
    document.addEventListener("pointerdown", dismiss);
    return () => document.removeEventListener("pointerdown", dismiss);
  }, [menu]);
  const toggle = (key: string) => {
    if (key === "model") filter("");
    show((current) => (current === key ? "" : key));
  };

  const providerGroups = useMemo(() => {
    const q = search.trim().toLowerCase();
    const map = new Map<
      string,
      {
        groupKey: string;
        provider: string;
        endpoint: string;
        host: string;
        items: Option[];
        hasSelected: boolean;
      }
    >();
    for (const o of options) {
      if (
        q &&
        !`${o.provider} ${o.label} ${o.route.model} ${o.route.endpoint}`.toLowerCase().includes(q)
      ) {
        continue;
      }
      const groupKey = `${o.route.provider_id}::${o.route.endpoint}`;
      const existing = map.get(groupKey);
      if (existing) {
        existing.items.push(o);
        if (o.key === model?.key) existing.hasSelected = true;
      } else {
        map.set(groupKey, {
          groupKey,
          provider: o.provider,
          endpoint: o.route.endpoint,
          host: hostFromEndpoint(o.route.endpoint),
          items: [o],
          hasSelected: o.key === model?.key,
        });
      }
    }
    const groups = [...map.values()];
    const nameCounts = new Map<string, number>();
    for (const g of groups) {
      nameCounts.set(g.provider, (nameCounts.get(g.provider) ?? 0) + 1);
    }
    return groups.map((g) => {
      const vendorMap = new Map<string, { vendor: string; key: string; items: Option[]; hasSelected: boolean }>();
      for (const o of g.items) {
        const vendor = inferModelVendor(o.route.model);
        const vKey = `${g.groupKey}::${vendor}`;
        const bucket = vendorMap.get(vKey);
        if (bucket) {
          bucket.items.push(o);
          if (o.key === model?.key) bucket.hasSelected = true;
        } else {
          vendorMap.set(vKey, {
            vendor,
            key: vKey,
            items: [o],
            hasSelected: o.key === model?.key,
          });
        }
      }
      const vendors = [...vendorMap.values()].sort((a, b) => a.vendor.localeCompare(b.vendor));
      return {
        ...g,
        duplicateName: (nameCounts.get(g.provider) ?? 0) > 1,
        vendors,
      };
    });
  }, [options, search, model?.key]);

  function isGroupOpen(groupKey: string, hasSelected: boolean, index: number): boolean {
    if (search.trim()) return true;
    if (groupKey in expandedProviders) return Boolean(expandedProviders[groupKey]);
    return hasSelected || (!providerGroups.some((g) => g.hasSelected) && index === 0);
  }

  function toggleGroup(groupKey: string, currentlyOpen: boolean) {
    setExpandedProviders((prev) => ({ ...prev, [groupKey]: !currentlyOpen }));
  }

  function isVendorOpen(vendorKey: string, hasSelected: boolean): boolean {
    if (search.trim()) return true;
    if (vendorKey in expandedVendors) return Boolean(expandedVendors[vendorKey]);
    return hasSelected;
  }

  function toggleVendor(vendorKey: string, currentlyOpen: boolean) {
    setExpandedVendors((prev) => ({ ...prev, [vendorKey]: !currentlyOpen }));
  }
  const patch = useDesk((s) => s.patch);
  const busy = item?.state === "busy",
    approval = item?.state === "approval",
    retry = item?.state === "failed" || item?.state === "paused",
    finished = item?.state === "accepted" || item?.state === "cancelled";
  const ready = !!text.trim() || !!attachments.length;
  const blocked = workId === studioId || !!item?.req.isolation?.storyCutoffChapter;
  const missingVision =
    attachments.some((i) => i.kind === "image") && !model?.advanced.supports_vision;
  const label = retry ? (item.state === "failed" ? t.retry : t.resume) : t.go;
  const disabled =
    finished || approval || loading || missingVision || (!ready && !retry && !!model);
  async function importItems(input?: File[] | string) {
    if (loading || blocked) return;
    wait(true);
    fail("");
    show("");
    const list = [...attachments];
    try {
      const capacity = MAX_MESSAGE_ATTACHMENTS - list.length;
      if (capacity <= 0) throw Error(a.attachmentLimit);
      if (typeof input === "string") {
        const snap = getEditorContextSnapshot();
        const ref = input
          ? await workReference(workId, area(input), input, area(input) === "material")
          : useInteractionStore.getState().editorFocus?.workId === workId
            ? selectedReference(snap)
            : undefined;
        if (!ref) throw Error(t.noSelection);
        if (!input && !snap.dirty) ref.hash = useEditorStore.getState().baseHash ?? "";
        if ((ref.excerpt?.length ?? 0) > PER_ATTACHMENT_EXCERPT_CHARS) {
          ref.excerpt = ref.excerpt!.slice(0, PER_ATTACHMENT_EXCERPT_CHARS - 1) + "…";
          fail(a.referenceClipped);
        }
        if (
          list.reduce((n, v) => n + (v.excerpt?.length ?? 0), ref.excerpt?.length ?? 0) >
          TOTAL_EXCERPT_CHARS
        )
          throw Error(a.referenceLimit);
        list.push(ref);
      } else {
        if (readOnly) throw Error(t.noBookPermission);
        const picked = input ?? (await open({ multiple: true, title: a.selectAttachments }));
        if (!picked) return;
        if (picked.length > capacity) throw Error(a.attachmentLimit);
        const paths: string[] = [];
        for (const f of picked) {
          if (typeof f === "string") paths.push(f);
          else list.push(await pasteFile(workId, f));
        }
        if (paths.length) {
          const result = await attachmentImport(workId, paths);
          list.push(...result.imported);
          fail(result.rejected.map((r) => r.name + " " + r.message).join("\n"));
        }
      }
    } catch (e) {
      fail(String(e));
    } finally {
      attach(list);
      wait(false);
    }
  }
  function intervene(append: boolean) {
    if (!item || !ready || loading || missingVision) return;
    const packet = {
      text,
      attachments,
      ...(model?.route ? { route: model.route } : {}),
      permission,
      vision: Boolean(model?.advanced.supports_vision),
      windowTokens: model?.advanced.context_window_tokens ?? null,
      reservedOutput: model?.advanced.max_output_tokens ?? null,
      threshold: model?.advanced.auto_compact_threshold ?? null,
    };
    patch(item.req.id, {
      draft: "",
      attachments: [],
      ...(append ? { additions: [...item.additions, packet] } : { queue: [...item.queue, packet] }),
    });
  }
  function submit() {
    if (busy) {
      const state = useHarnessStore.getState();
      intervene(
        resolveEffectiveHarnessPref(
          "followUpMode",
          state.studioPrefs,
          state.bookPrefsByWork[workId],
        ).value === "next_step",
      );
      return;
    }
    if (!disabled) send();
  }
  const commands = ["/compact", "/goal", "/plan", "/organize"];
  return (
    <form
      className="studio-composer wb-composer"
      onSubmit={(e) => {
        e.preventDefault();
        submit();
      }}
      onDragOver={(e) => e.preventDefault()}
      onDrop={(e) => {
        e.preventDefault();
        if (e.dataTransfer.files.length) void importItems(Array.from(e.dataTransfer.files));
      }}
      onKeyDown={(e) => {
        if (e.key === "Escape") show("");
      }}
    >
      <div className="composer-card" ref={cardRef}>
        {(error || missingVision) && <small role="alert">{error || a.visionRequired}</small>}
        {busy && ready && (
          <div className="wb-controls">
            <button
              type="button"
              disabled={loading || missingVision}
              onClick={() => intervene(true)}
            >
              {t.appendNow}
            </button>
            <button
              type="button"
              disabled={loading || missingVision}
              onClick={() => intervene(false)}
            >
              {t.queue} · {item.queue.length}
            </button>
          </div>
        )}
        {item && !!(item.queue.length + item.additions.length) && (
          <details>
            <summary>
              {t.queue} · {item.queue.length} / {t.appendNow} · {item.additions.length}
            </summary>
            {(["additions", "queue"] as const).map((key) =>
              item[key].map((p, i) => {
                const remove = () =>
                  patch(item.req.id, { [key]: item[key].filter((_, j) => i !== j) });
                return (
                  <div key={key + i}>
                    {p.text || p.attachments.map((v) => v.name).join(" ")}
                    {(p.route || p.permission) && (
                      <small className="ml-1 opacity-70">
                        {[
                          p.route ? `${p.route.model} · ${a.efforts[p.route.effort]}` : "",
                          p.permission
                            ? {
                                strict: t.permissionStrict,
                                auto: t.permissionAuto,
                                full: t.permissionFull,
                              }[p.permission]
                            : "",
                          key === "additions" ? "待送达" : "",
                        ]
                          .filter(Boolean)
                          .join(" · ")}
                      </small>
                    )}
                    <button type="button" onClick={remove}>
                      {t.remove}
                    </button>
                    <button
                      type="button"
                      disabled={ready}
                      onClick={() => {
                        remove();
                        write(p.text);
                        attach(p.attachments);
                      }}
                    >
                      {t.recover}
                    </button>
                  </div>
                );
              }),
            )}
            {item.state === "done" && !!item.queue.length && (
              <button type="button" onClick={resumeQueue}>
                {t.resumeQueue}
              </button>
            )}
          </details>
        )}
        {(!!attachments.length || skill) && (
          <div className="hc-chips">
            {attachments.map((v, i) => (
              <Chip
                key={v.path + i}
                workId={workId}
                item={v}
                remove={() => attach(attachments.filter((_, j) => i !== j))}
              />
            ))}
            {skill && (
              <button type="button" onClick={() => pickSkill("")}>
                {skills.find((s) => s.id === skill)?.name} ×
              </button>
            )}
          </div>
        )}
        <textarea
          rows={2}
          value={text}
          readOnly={finished}
          placeholder={
            item?.state === "waiting"
              ? t.authorInput
              : approval
                ? t.approval
                : item?.state === "done"
                  ? t.reply
                  : t.draft
          }
          onPaste={(e) => {
            const files = pastedFiles(e.clipboardData);
            if (files.length) {
              e.preventDefault();
              void importItems(files);
            }
          }}
          onChange={(e) => {
            write(e.target.value);
            show(e.target.value === "/" ? "commands" : "");
          }}
          onKeyDown={(e) => {
            if (
              e.key === "Enter" &&
              !e.shiftKey &&
              !e.nativeEvent.isComposing &&
              e.keyCode !== 229
            ) {
              e.preventDefault();
              submit();
            }
          }}
        />
        {menu && (
          <div
            className={`hc-menu hc-menu-${menu}`}
            role="dialog"
            aria-label={
              menu === "model"
                ? t.model
                : menu === "effort"
                  ? tr.effortPopoverTitle
                  : menu === "permission"
                    ? tr.permissionPopoverTitle
                    : t.toolsMenu
            }
          >
            {menu === "plus" && (
              <>
                {blocked && <p>{workId === studioId ? t.noBookPermission : t.noAttachments}</p>}
                <button
                  type="button"
                  disabled={blocked || loading || readOnly}
                  onClick={() => void importItems()}
                >
                  <Paperclip size={16} />
                  {a.selectAttachments}
                </button>
                <button
                  type="button"
                  disabled={blocked || loading}
                  onClick={() => void importItems("")}
                >
                  <TextSelect size={16} />
                  {t.citeSelection}
                </button>
                <button type="button" disabled={blocked || loading} onClick={() => show("files")}>
                  <FolderOpen size={16} />
                  {t.citeFile}
                  <ChevronRight size={13} />
                </button>
                <button type="button" onClick={() => show("commands")}>
                  <SquareSlash size={16} />
                  {t.commandList}
                  <ChevronRight size={13} />
                </button>
              </>
            )}
            {menu === "files" && (
              <>
                {!files.length && <p className="hc-empty-hint">{t.noReferenceFiles}</p>}
                {files.map((f) => (
                  <button type="button" key={f} onClick={() => void importItems(f)}>
                    {f}
                  </button>
                ))}
              </>
            )}
            {menu === "commands" && (
              <>
                {commands.map((c) => (
                  <button
                    type="button"
                    key={c}
                    onClick={() => {
                      write(c + " " + text.replace(/^\//, ""));
                      show("");
                    }}
                  >
                    {c}
                  </button>
                ))}
                {skills.map((s) => (
                  <button
                    type="button"
                    key={s.id}
                    onClick={() => {
                      pickSkill(s.id);
                      write(text.replace(/^\//, ""));
                      show("");
                    }}
                  >
                    {s.name}
                  </button>
                ))}
              </>
            )}
            {menu === "model" && (
              <div className="hc-model-popover">
                <label className="hc-model-search">
                  <Search size={12} />
                  <input
                    type="search"
                    placeholder={tr.searchModelPlaceholder}
                    value={search}
                    onChange={(e) => filter(e.target.value)}
                  />
                </label>
                <div className="hc-provider-list">
                  {providerGroups.map((group, idx) => {
                    const expanded = isGroupOpen(group.groupKey, group.hasSelected, idx);
                    return (
                      <div key={group.groupKey} className="hc-provider-group" data-provider-group={group.groupKey}>
                        <button
                          type="button"
                          className="hc-provider-head"
                          aria-expanded={expanded}
                          onClick={() => toggleGroup(group.groupKey, expanded)}
                        >
                          <ChevronRight
                            size={12}
                            className={`hc-provider-chevron ${expanded ? "is-open" : ""}`.trim()}
                          />
                          <span className="hc-provider-name">
                            {group.provider}
                            {group.duplicateName && (
                              <small className="hc-provider-host">{group.host}</small>
                            )}
                          </span>
                          {group.hasSelected && <i className="hc-provider-active-dot" aria-hidden="true" />}
                          <span className="hc-provider-count">{group.items.length}</span>
                        </button>
                        {expanded && (
                          <div className="hc-provider-models">
                            {group.vendors.length >= 2
                              ? group.vendors.map((vGroup) => {
                                  const vOpen = isVendorOpen(vGroup.key, vGroup.hasSelected);
                                  return (
                                    <div
                                      key={vGroup.key}
                                      className="hc-vendor-group"
                                      data-vendor-group={vGroup.vendor}
                                    >
                                      <button
                                        type="button"
                                        className="hc-vendor-head"
                                        aria-expanded={vOpen}
                                        onClick={() => toggleVendor(vGroup.key, vOpen)}
                                      >
                                        <ChevronRight
                                          size={11}
                                          className={`hc-provider-chevron ${vOpen ? "is-open" : ""}`.trim()}
                                        />
                                        <span className="hc-vendor-name">{vGroup.vendor}</span>
                                        {vGroup.hasSelected && (
                                          <i className="hc-provider-active-dot" aria-hidden="true" />
                                        )}
                                        <span className="hc-provider-count">{vGroup.items.length}</span>
                                      </button>
                                      {vOpen && (
                                        <div className="hc-vendor-models">
                                          {vGroup.items.map((o) => {
                                            const active = o.key === model?.key;
                                            const parsed = formatModelShortName(o.route.model);
                                            return (
                                              <button
                                                type="button"
                                                key={o.key}
                                                className={`hc-model-row ${active ? "is-active" : ""}`.trim()}
                                                aria-pressed={active}
                                                title={`${o.route.model} · ${o.route.endpoint}`}
                                                disabled={!o.ready}
                                                onClick={() => {
                                                  if (
                                                    model &&
                                                    model.route.endpoint !== o.route.endpoint &&
                                                    !window.confirm(t.changeEndpoint + "\n" + o.route.endpoint)
                                                  )
                                                    return;
                                                  choose(
                                                    o.key,
                                                    o.levels.includes(model?.route.effort ?? "default")
                                                      ? (model?.route.effort ?? "default")
                                                      : o.levels[0]!,
                                                  );
                                                  show("");
                                                }}
                                              >
                                                <span className="hc-model-row-name">{parsed.display}</span>
                                                {parsed.channel && (
                                                  <span className="hc-model-channel">{parsed.channel}</span>
                                                )}
                                                {o.advanced.supports_vision && (
                                                  <span className="hc-model-badge" title={tr.visionBadge} aria-label={tr.visionBadge}>
                                                    <Eye size={10} />
                                                  </span>
                                                )}
                                                {active && <Check size={11} className="hc-check-icon" />}
                                              </button>
                                            );
                                          })}
                                        </div>
                                      )}
                                    </div>
                                  );
                                })
                              : group.items.map((o) => {
                                  const active = o.key === model?.key;
                                  return (
                                    <button
                                      type="button"
                                      key={o.key}
                                      className={`hc-model-row ${active ? "is-active" : ""}`.trim()}
                                      aria-pressed={active}
                                      title={`${o.route.model} · ${o.route.endpoint}`}
                                      disabled={!o.ready}
                                      onClick={() => {
                                        if (
                                          model &&
                                          model.route.endpoint !== o.route.endpoint &&
                                          !window.confirm(t.changeEndpoint + "\n" + o.route.endpoint)
                                        )
                                          return;
                                        choose(
                                          o.key,
                                          o.levels.includes(model?.route.effort ?? "default")
                                            ? (model?.route.effort ?? "default")
                                            : o.levels[0]!,
                                        );
                                        show("");
                                      }}
                                    >
                                      <span className="hc-model-row-name">{o.route.model}</span>
                                      {o.advanced.supports_vision && (
                                        <span className="hc-model-badge" title={tr.visionBadge} aria-label={tr.visionBadge}>
                                          <Eye size={10} />
                                        </span>
                                      )}
                                      {active && <Check size={11} className="hc-check-icon" />}
                                    </button>
                                  );
                                })}
                          </div>
                        )}
                      </div>
                    );
                  })}
                  {providerGroups.length === 0 && (
                    <p className="hc-empty-hint">{tr.noMatchedModels}</p>
                  )}
                </div>
                <button
                  type="button"
                  className="hc-model-manage"
                  onClick={() => {
                    show("");
                    settings();
                  }}
                >
                  <Settings size={12} />
                  <span>{tr.manageModels}</span>
                </button>
              </div>
            )}
            {menu === "permission" && (
              <div className="hc-perm-popover">
                <div className="hc-perm-list">
                  {(["strict", "auto", "full"] as const).map((p) => {
                    const active = permission === p;
                    return (
                      <button
                        type="button"
                        key={p}
                        className={`hc-perm-card is-${p} ${active ? "is-active" : ""}`.trim()}
                        aria-pressed={active}
                        onClick={() => {
                          permit(p);
                          show("");
                        }}
                      >
                        <span className={`hc-perm-icon is-${p}`}>
                          <PermissionIcon mode={p} size={14} />
                        </span>
                        <span className="hc-perm-copy">
                          <strong>{a.permissionOptions[p].label}</strong>
                          <small>{a.permissionOptions[p].detail}</small>
                        </span>
                        {active && <Check size={13} className="hc-check-icon" />}
                      </button>
                    );
                  })}
                </div>
              </div>
            )}
            {menu === "effort" && model && (
              <div className="hc-effort-popover">
                <strong className="hc-menu-heading">{tr.effortPopoverTitle}</strong>
                <div className="hc-effort-list">
                  {model.levels.map((e) => {
                    const active = e === model.route.effort;
                    const bars = effortBarCount(e);
                    return (
                      <button
                        key={e}
                        type="button"
                        className={`hc-effort-card ${active ? "is-active" : ""}`.trim()}
                        aria-pressed={active}
                        title={tr.effortHints[e]}
                        onClick={() => {
                          choose(model.key, e);
                          show("");
                        }}
                      >
                        {e === "default" ? (
                          <Feather size={15} aria-hidden="true" />
                        ) : (
                          <span className="hc-effort-bars" aria-hidden="true">
                            {[1, 2, 3, 4].map((idx) => (
                              <i key={idx} className={idx <= bars ? "is-on" : ""} />
                            ))}
                          </span>
                        )}
                        <span className="hc-effort-label">
                          <strong>{a.efforts[e]}</strong>
                          <small>{tr.effortHints[e]}</small>
                        </span>
                        {active && <Check size={13} className="hc-check-icon" />}
                      </button>
                    );
                  })}
                </div>
              </div>
            )}
          </div>
        )}
        <div className="hc-bar wb-tools">
          <button
            className="hc-plus"
            type="button"
            aria-label={t.toolsMenu}
            title={t.toolsMenu}
            aria-expanded={["plus", "files", "commands"].includes(menu)}
            onClick={() => (menu === "files" || menu === "commands" ? show("") : toggle("plus"))}
          >
            <Plus size={16} />
          </button>
          <button
            className="hc-model"
            type="button"
            aria-label={t.model}
            title={model?.label ?? t.chooseModel}
            aria-expanded={menu === "model"}
            onClick={() => (options.length ? toggle("model") : settings())}
          >
            <span>{model?.route.model ?? t.chooseModel}</span>
          </button>
          <button
            className="hc-effort"
            type="button"
            aria-label={a.effortTitle}
            data-active={model && model.route.effort !== "default" ? "true" : "false"}
            disabled={!model || model.levels.length < 2}
            title={model && model.levels.length > 1 ? a.effortTitle : t.unsupported}
            aria-expanded={menu === "effort"}
            onClick={() => toggle("effort")}
          >
            <Feather size={13} />
            {a.efforts[model?.route.effort ?? "default"]}
          </button>
          <button
            className="hc-perm"
            type="button"
            aria-label={t.permissionLabel}
            data-perm={permission}
            disabled={workId === studioId}
            title={workId === studioId ? t.noBookPermission : t.scopeHint}
            aria-expanded={menu === "permission"}
            onClick={() => toggle("permission")}
          >
            <PermissionIcon mode={permission} size={14} />
            {
              { strict: t.permissionStrict, auto: t.permissionAuto, full: t.permissionFull }[
                permission
              ]
            }
          </button>
          <button className="hc-command" type="button" aria-expanded={menu === "commands"} onClick={() => toggle("commands")}>
            {t.slashMenu}
          </button>
          {context}
          {busy ? (
            <button
              type="button"
              className="wb-send"
              aria-label={t.stop}
              title={t.stop}
              key="stop"
              onClick={(event) => {
                event.preventDefault();
                halt(item.req.id, "paused");
              }}
            >
              <Square size={13} />
            </button>
          ) : (
            <button
              key="send"
              type="submit"
              className="wb-send"
              aria-label={label}
              title={label}
              disabled={disabled}
            >
              {retry ? label : <ArrowUp size={16} />}
            </button>
          )}
        </div>
      </div>
    </form>
  );
}
