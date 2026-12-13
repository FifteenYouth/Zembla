import { useState, type ReactNode } from "react";
import { AlertCircle, ChevronDown, ChevronRight, Code2, MapPin, Tag, User } from "lucide-react";
import { zhCN } from "../../i18n/zh-CN";
import {
  hasAnyFrontmatterField,
  parseWikilinkDisplay,
  type ParsedFrontmatter,
} from "./frontmatter";

const tp = zhCN.editor.properties;

const DOC_STATUS_KEYS = ["draft", "revising", "done"] as const;
const FRAGMENT_STATUS_KEYS = ["inbox", "archived"] as const;

function statusDotClass(status: string): string {
  switch (status) {
    case "done":
    case "archived":
      return "bg-ok";
    case "revising":
    case "inbox":
      return "bg-accent";
    default:
      return "bg-ink-faint";
  }
}

function statusDisplayLabel(status: string): string {
  const map = tp.statusOptions as Record<string, string>;
  return map[status] ?? status;
}

function formatIsoTime(raw: string): string {
  const dt = new Date(raw);
  if (Number.isNaN(dt.getTime())) return raw;
  const y = dt.getFullYear();
  const m = String(dt.getMonth() + 1).padStart(2, "0");
  const d = String(dt.getDate()).padStart(2, "0");
  const hh = String(dt.getHours()).padStart(2, "0");
  const mm = String(dt.getMinutes()).padStart(2, "0");
  return `${y}-${m}-${d} ${hh}:${mm}`;
}

function summarizeLinks(items: readonly string[], limit = 3): string {
  const names = items.map((item) => parseWikilinkDisplay(item).label);
  if (names.length <= limit) {
    return names.join(" · ");
  }
  return `${names.slice(0, limit).join(" · ")} +${names.length - limit}`;
}

interface PropertiesBarProps {
  frontmatter: ParsedFrontmatter;
  readOnly: boolean;
  onChangeStatus: (nextStatus: string) => void;
}

export function PropertiesBar({ frontmatter, readOnly, onChangeStatus }: PropertiesBarProps) {
  const [expanded, setExpanded] = useState(false);
  const [showRawYaml, setShowRawYaml] = useState(false);

  if (frontmatter.status === "none") {
    return null;
  }

  if (frontmatter.status === "invalid") {
    return (
      <div className="shrink-0 px-8 pt-4">
        <div
          role="status"
          className="mx-auto flex max-w-[68ch] items-center gap-2 rounded-[8px] border border-accent/25 bg-accent-soft/75 px-3.5 py-2 text-[12px] text-ink"
        >
          <AlertCircle size={14} strokeWidth={1.6} className="shrink-0 text-accent" />
          <span>{tp.invalidNotice}</span>
        </div>
      </div>
    );
  }

  const { fields } = frontmatter;
  const hasFields = hasAnyFrontmatterField(fields);
  const povDisplay = fields.pov ? parseWikilinkDisplay(fields.pov) : null;

  const isDocStatus =
    fields.status !== undefined &&
    (DOC_STATUS_KEYS as readonly string[]).includes(fields.status);
  const isFragmentStatus =
    fields.status !== undefined &&
    (FRAGMENT_STATUS_KEYS as readonly string[]).includes(fields.status);
  const statusChoices = isDocStatus
    ? DOC_STATUS_KEYS
    : isFragmentStatus
      ? FRAGMENT_STATUS_KEYS
      : null;

  return (
    <section
      aria-label={tp.heading}
      data-testid="frontmatter-properties-bar"
      className="max-h-[42%] shrink-0 overflow-y-auto overscroll-contain px-4 pt-5 pb-1 @min-[440px]/document:px-8"
    >
      <div className="mx-auto max-w-[68ch]">
        <div className="border-b border-line/80 pb-2.5">
          <button
            type="button"
            aria-expanded={expanded}
            onClick={() => setExpanded((prev) => !prev)}
            className="group flex w-full items-center justify-between gap-3 rounded-[6px] px-2 py-1.5 text-left transition-colors hover:bg-panel/80"
          >
            <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-3 gap-y-1 wrap-anywhere [&>span]:max-w-full">
              <span className="inline-flex shrink-0 items-center gap-1 text-[11.5px] font-medium tracking-[0.03em] text-ink-soft">
                {expanded ? (
                  <ChevronDown size={13} strokeWidth={1.6} className="text-ink-faint" />
                ) : (
                  <ChevronRight size={13} strokeWidth={1.6} className="text-ink-faint" />
                )}
                <span>{tp.heading}</span>
              </span>

              <span aria-hidden="true" className="h-3 w-px shrink-0 bg-line" />

              {!hasFields && (
                <span className="text-[12px] text-ink-faint">{tp.emptyHint}</span>
              )}

              {fields.status && (
                <span className="inline-flex items-center gap-1.5 text-[12px] text-ink">
                  <span
                    className={`h-1.5 w-1.5 shrink-0 rounded-full ${statusDotClass(fields.status)}`}
                  />
                  <span>{statusDisplayLabel(fields.status)}</span>
                </span>
              )}

              {povDisplay && (
                <span className="inline-flex items-center gap-1.5 text-[12px]">
                  <span className="text-[11px] text-ink-faint">{tp.summaryLabels.pov}</span>
                  <span
                    title={povDisplay.target}
                    className="rounded-[5px] bg-accent-soft/85 px-1.5 py-[1px] text-[11.5px] font-medium text-accent"
                  >
                    {povDisplay.label}
                  </span>
                </span>
              )}

              {fields.characters && fields.characters.length > 0 && (
                <span className="inline-flex items-center gap-1.5 text-[12px] text-ink-soft">
                  <span className="text-[11px] text-ink-faint">{tp.summaryLabels.characters}</span>
                  <span className="truncate">{summarizeLinks(fields.characters, 3)}</span>
                </span>
              )}

              {fields.places && fields.places.length > 0 && (
                <span className="inline-flex items-center gap-1.5 text-[12px] text-ink-soft">
                  <span className="text-[11px] text-ink-faint">{tp.summaryLabels.places}</span>
                  <span className="truncate">{summarizeLinks(fields.places, 2)}</span>
                </span>
              )}

              {fields.tags && fields.tags.length > 0 && (
                <span className="inline-flex items-center gap-1.5 text-[12px] text-ink-soft">
                  <span className="text-[11px] text-ink-faint">{tp.summaryLabels.tags}</span>
                  <span className="truncate">
                    {fields.tags.slice(0, 3).map((tag) => `#${tag}`).join(" ")}
                  </span>
                </span>
              )}

              {fields.relations && fields.relations.length > 0 && (
                <span className="inline-flex items-center gap-1 text-[12px] text-ink-soft">
                  <span className="text-[11px] text-ink-faint">{tp.summaryLabels.relations}</span>
                  <span>
                    {fields.relations.length} {tp.relationsCount}
                  </span>
                </span>
              )}

              {fields.archived_to && fields.archived_to.length > 0 && (
                <span className="inline-flex items-center gap-1.5 text-[12px] text-ink-soft">
                  <span className="text-[11px] text-ink-faint">{tp.summaryLabels.archived_to}</span>
                  <span className="truncate">{summarizeLinks(fields.archived_to, 2)}</span>
                </span>
              )}
            </div>

            <span className="shrink-0 text-[11px] text-ink-faint group-hover:text-ink-soft">
              {expanded ? tp.collapse : tp.expand}
            </span>
          </button>

          {expanded && (
            <div className="mt-2.5 rounded-[8px] border border-line/90 bg-panel/75 px-4 py-3.5">
              <dl className="space-y-2.5 text-[12.5px]">
                {fields.title && (
                  <PropertyRow label={tp.labels.title}>
                    <span className="font-[family-name:var(--font-serif)] text-[13.5px] font-semibold text-ink">
                      {fields.title}
                    </span>
                  </PropertyRow>
                )}

                {fields.status && (
                  <PropertyRow label={tp.labels.status}>
                    {statusChoices && !readOnly ? (
                      <div
                        role="radiogroup"
                        aria-label={tp.labels.status}
                        className="inline-flex flex-wrap items-center gap-0.5 rounded-[6px] bg-bg-muted/80 p-[2px]"
                      >
                        {statusChoices.map((opt) => {
                          const active = fields.status === opt;
                          return (
                            <button
                              key={opt}
                              type="button"
                              role="radio"
                              aria-checked={active}
                              onClick={() => onChangeStatus(opt)}
                              className={`inline-flex h-[24px] items-center gap-1.5 rounded-[5px] px-2.5 text-[11.5px] transition-colors ${
                                active
                                  ? "bg-bg font-medium text-ink"
                                  : "text-ink-soft hover:text-ink"
                              }`}
                            >
                              <span
                                className={`h-1.5 w-1.5 rounded-full ${statusDotClass(opt)}`}
                              />
                              <span>{statusDisplayLabel(opt)}</span>
                            </button>
                          );
                        })}
                      </div>
                    ) : (
                      <span className="inline-flex items-center gap-1.5 text-[12px] text-ink">
                        <span
                          className={`h-1.5 w-1.5 rounded-full ${statusDotClass(fields.status)}`}
                        />
                        <span>{statusDisplayLabel(fields.status)}</span>
                      </span>
                    )}
                  </PropertyRow>
                )}

                {povDisplay && (
                  <PropertyRow label={tp.labels.pov}>
                    <span
                      title={povDisplay.target}
                      className="inline-flex items-center gap-1 rounded-full border border-accent/20 bg-accent-soft px-2.5 py-[2px] text-[12px] font-medium text-accent"
                    >
                      <User size={11} strokeWidth={1.6} />
                      <span>{povDisplay.label}</span>
                      {povDisplay.category && (
                        <span className="text-[10.5px] font-normal text-accent/70">
                          · {povDisplay.category}
                        </span>
                      )}
                    </span>
                  </PropertyRow>
                )}

                {fields.characters && fields.characters.length > 0 && (
                  <PropertyRow label={tp.labels.characters}>
                    <div className="flex flex-wrap gap-1.5">
                      {fields.characters.map((raw, idx) => {
                        const info = parseWikilinkDisplay(raw);
                        return (
                          <span
                            key={`char-${idx}-${raw}`}
                            title={info.target}
                            className="inline-flex items-center gap-1 rounded-full border border-line bg-bg px-2.5 py-[2px] text-[12px] text-ink"
                          >
                            <User size={11} strokeWidth={1.5} className="text-ink-faint" />
                            <span>{info.label}</span>
                            {info.category && (
                              <span className="text-[10.5px] text-ink-faint">
                                · {info.category}
                              </span>
                            )}
                          </span>
                        );
                      })}
                    </div>
                  </PropertyRow>
                )}

                {fields.places && fields.places.length > 0 && (
                  <PropertyRow label={tp.labels.places}>
                    <div className="flex flex-wrap gap-1.5">
                      {fields.places.map((raw, idx) => {
                        const info = parseWikilinkDisplay(raw);
                        return (
                          <span
                            key={`place-${idx}-${raw}`}
                            title={info.target}
                            className="inline-flex items-center gap-1 rounded-full border border-line bg-bg px-2.5 py-[2px] text-[12px] text-ink"
                          >
                            <MapPin size={11} strokeWidth={1.5} className="text-ink-faint" />
                            <span>{info.label}</span>
                            {info.category && (
                              <span className="text-[10.5px] text-ink-faint">
                                · {info.category}
                              </span>
                            )}
                          </span>
                        );
                      })}
                    </div>
                  </PropertyRow>
                )}

                {fields.aliases && fields.aliases.length > 0 && (
                  <PropertyRow label={tp.labels.aliases}>
                    <div className="flex flex-wrap gap-1.5">
                      {fields.aliases.map((alias, idx) => (
                        <span
                          key={`alias-${idx}-${alias}`}
                          className="rounded-[5px] border border-line/80 bg-bg px-2 py-[1px] text-[12px] text-ink-soft"
                        >
                          {alias}
                        </span>
                      ))}
                    </div>
                  </PropertyRow>
                )}

                {fields.tags && fields.tags.length > 0 && (
                  <PropertyRow label={tp.labels.tags}>
                    <div className="flex flex-wrap gap-1.5">
                      {fields.tags.map((tag, idx) => (
                        <span
                          key={`tag-${idx}-${tag}`}
                          className="inline-flex items-center gap-1 rounded-[5px] bg-bg-muted/80 px-2 py-[1px] text-[11.5px] text-ink-soft"
                        >
                          <Tag size={10} strokeWidth={1.5} className="text-ink-faint" />
                          <span>{tag}</span>
                        </span>
                      ))}
                    </div>
                  </PropertyRow>
                )}

                {fields.relations && fields.relations.length > 0 && (
                  <PropertyRow label={tp.labels.relations}>
                    <ul className="m-0 list-none space-y-1 p-0">
                      {fields.relations.map((rel, idx) => {
                        const target = parseWikilinkDisplay(rel.to);
                        return (
                          <li
                            key={`rel-${idx}-${rel.to}`}
                            className="flex flex-wrap items-baseline gap-1.5 text-[12px]"
                          >
                            <span
                              title={target.target}
                              className="rounded-full border border-line bg-bg px-2 py-[1px] font-medium text-ink"
                            >
                              {target.label}
                            </span>
                            <span className="rounded-[4px] bg-accent-soft/75 px-1.5 py-[1px] text-[11px] text-accent">
                              {rel.type}
                            </span>
                            {rel.note && (
                              <span className="text-[11.5px] text-ink-soft">{rel.note}</span>
                            )}
                          </li>
                        );
                      })}
                    </ul>
                  </PropertyRow>
                )}

                {fields.archived_to && fields.archived_to.length > 0 && (
                  <PropertyRow label={tp.labels.archived_to}>
                    <div className="flex flex-wrap gap-1.5">
                      {fields.archived_to.map((raw, idx) => {
                        const info = parseWikilinkDisplay(raw);
                        return (
                          <span
                            key={`arch-${idx}-${raw}`}
                            title={info.target}
                            className="rounded-full border border-line bg-bg px-2.5 py-[2px] text-[12px] text-ink"
                          >
                            {info.label}
                          </span>
                        );
                      })}
                    </div>
                  </PropertyRow>
                )}

                {fields.created && (
                  <PropertyRow label={tp.labels.created}>
                    <span className="text-[12px] text-ink-soft tabular-nums">
                      {formatIsoTime(fields.created)}
                    </span>
                  </PropertyRow>
                )}

                {fields.url && (
                  <PropertyRow label={tp.labels.url}>
                    <span className="selectable truncate text-[12px] text-accent">{fields.url}</span>
                  </PropertyRow>
                )}

                {fields.fetched && (
                  <PropertyRow label={tp.labels.fetched}>
                    <span className="text-[12px] text-ink-soft tabular-nums">
                      {formatIsoTime(fields.fetched)}
                    </span>
                  </PropertyRow>
                )}

                {fields.conversation && (
                  <PropertyRow label={tp.labels.conversation}>
                    <span className="font-[family-name:var(--font-mono)] text-[11.5px] text-ink-soft">
                      {fields.conversation}
                    </span>
                  </PropertyRow>
                )}

                {fields.extras.map((extra) => (
                  <PropertyRow key={extra.key} label={extra.key}>
                    <span className="selectable text-[12px] text-ink-soft">{extra.value}</span>
                  </PropertyRow>
                ))}
              </dl>

              <div className="mt-3 flex items-center justify-between gap-2 border-t border-line/70 pt-2.5">
                <span className="text-[11px] text-ink-faint">{tp.footerHint}</span>
                <button
                  type="button"
                  onClick={() => setShowRawYaml((prev) => !prev)}
                  className="inline-flex items-center gap-1 rounded-sm px-1.5 py-0.5 text-[11px] text-ink-soft hover:bg-bg-muted/70 hover:text-ink"
                >
                  <Code2 size={12} strokeWidth={1.5} />
                  <span>{showRawYaml ? tp.hideRawYaml : tp.showRawYaml}</span>
                </button>
              </div>

              {showRawYaml && (
                <pre className="selectable mt-2 overflow-x-auto rounded-[6px] border border-line/70 bg-bg px-3 py-2 font-[family-name:var(--font-mono)] text-[11.5px] leading-relaxed text-ink-soft">
                  {`---\n${frontmatter.rawYaml}${frontmatter.closingFence}`}
                </pre>
              )}
            </div>
          )}
        </div>
      </div>
    </section>
  );
}

function PropertyRow({
  label,
  children,
}: {
  label: string;
  children: ReactNode;
}) {
  return (
    <div className="flex items-start gap-3">
      <dt className="w-[62px] shrink-0 pt-[2px] text-[11.5px] text-ink-faint">{label}</dt>
      <dd className="m-0 min-w-0 flex-1 wrap-anywhere">{children}</dd>
    </div>
  );
}
