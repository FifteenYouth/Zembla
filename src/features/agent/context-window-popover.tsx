import { sessionRate, usageText } from "./usage-display";
import { FileText, LoaderCircle, Settings, Shrink } from "lucide-react";
import { useId, useRef, useState } from "react";
import { zhCN } from "../../i18n/zh-CN";
import { openSettingsDialogEvent } from "../settings/settings-controls";
import { formatCompactTokens, type ContextBreakdown, type SessionTelemetry } from "./context";

const tc = zhCN.agent.contextWindow;
const tr = zhCN.harness.contextRing;

export function ContextWindowPopover({
  activePath,
  reservedOutput,
  sources,
  draftSources,
  onRemoveSource,
  model,
  breakdown,
  telemetry,
  compactionCount,
  compacting,
  canCompact,
  disabled,
  onCompact,
}: {
  activePath: string | null;
  reservedOutput?: number;
  sources?: string[];
  draftSources?: string[];
  onRemoveSource?: (i: number) => void;
  model: string;
  breakdown: ContextBreakdown;
  telemetry: SessionTelemetry;
  compactionCount: number;
  compacting: boolean;
  canCompact: boolean;
  disabled: boolean;
  onCompact: () => void;
}) {
  const [open, setOpen] = useState(false);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const panelId = useId();

  const radius = 5.5;
  const circumference = 2 * Math.PI * radius;
  const clampedPct = Math.min(100, Math.max(0, breakdown.percentage));
  const dashOffset = circumference * (1 - clampedPct / 100);
  const nearLimit = clampedPct >= breakdown.thresholdPercent;

  const limit = Math.max(1, breakdown.limitTokens);
  const systemWidthPct = Math.min(100, (breakdown.systemTokens / limit) * 100);
  const messageWidthPct = Math.min(
    Math.max(0, 100 - systemWidthPct),
    (breakdown.messageTokens / limit) * 100,
  );
  const toolWidthPct = Math.min(
    Math.max(0, 100 - systemWidthPct - messageWidthPct),
    (breakdown.toolTokens / limit) * 100,
  );

  function close() {
    setOpen(false);
    triggerRef.current?.focus();
  }

  const { rate, estimated, hint: rateHint } = sessionRate(telemetry);
  const ttft = !telemetry.inferenceActive ? telemetry.lastTtftSec : null;
  const cacheRound = !telemetry.inferenceActive ? telemetry.lastCacheRatio : null;

  return (
    <div
      className="context-meter"
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) {
          setOpen(false);
        }
      }}
      onKeyDown={(event) => {
        if (open && event.key === "Escape") {
          event.preventDefault();
          close();
        }
      }}
    >
      <button
        ref={triggerRef}
        type="button"
        aria-label={tc.triggerLabel(clampedPct)}
        aria-haspopup="dialog"
        title={`${tc.title} · ${tc.usedRemaining(clampedPct, breakdown.remainingPercentage)}`}
        aria-expanded={open}
        aria-controls={open ? panelId : undefined}
        onClick={() => setOpen((current) => !current)}
        data-limit={nearLimit}
      >
        <svg
          width="15"
          height="15"
          viewBox="0 0 16 16"
          aria-hidden="true"
          className="-rotate-90 shrink-0"
        >
          <circle
            cx="8"
            cy="8"
            r={radius}
            fill="none"
            stroke="currentColor"
            strokeOpacity="0.22"
            strokeWidth="2.4"
          />
          <circle
            cx="8"
            cy="8"
            r={radius}
            fill="none"
            stroke="currentColor"
            strokeWidth="2.4"
            strokeLinecap="round"
            strokeDasharray={circumference}
            strokeDashoffset={dashOffset}
          />
        </svg>
        <span>{clampedPct}%</span>
      </button>

      {open && (
        <div
          id={panelId}
          role="dialog"
          aria-label={tc.title}
          className="context-sheet"
          tabIndex={-1}
        >
          <header>
            <strong>{tc.title}</strong>
            <button
              type="button"
              title={tc.settingsTitle}
              aria-label={tc.settingsTitle}
              onClick={() => {
                close();
                window.dispatchEvent(
                  new CustomEvent(openSettingsDialogEvent, { detail: { section: "model" } }),
                );
              }}
            >
              <Settings size={15} />
            </button>
          </header>
          {activePath && (
            <div className="context-path" title={activePath}>
              <FileText size={14} />
              <span className="truncate">{activePath}</span>
            </div>
          )}
          {sources && (
            <small>
              {telemetry.reported ? zhCN.desk.realUsage : zhCN.desk.estimatedUsage} ·{" "}
              {breakdown.thresholdPercent}%
            </small>
          )}
          {(!!sources?.length || !!draftSources?.length) && (
            <details>
              <summary>{zhCN.desk.material}</summary>
              {sources?.map((s, i) => (
                <div key={i}>{s}</div>
              ))}
              {draftSources?.map((s, i) => (
                <div key={i}>
                  {s}
                  <button type="button" onClick={() => onRemoveSource?.(i)}>
                    {zhCN.desk.remove}
                  </button>
                </div>
              ))}
            </details>
          )}
          <div className="context-balance">
            <strong data-limit={nearLimit}>{clampedPct}%</strong>
            <span className="truncate" title={model}>
              {model}
            </span>
            <span>
              {tc.tokensRatio(
                formatCompactTokens(breakdown.usedTokens),
                formatCompactTokens(breakdown.limitTokens),
              )}
            </span>
          </div>
          <div className="context-track" aria-hidden="true">
            <span style={{ width: `${systemWidthPct}%` }} />
            <span style={{ width: `${messageWidthPct}%` }} />
            <span style={{ width: `${toolWidthPct}%` }} />
            <i style={{ left: `${breakdown.thresholdPercent}%` }} />
          </div>
          <div className="context-key">
            <span>
              {tr.systemTools} {formatCompactTokens(breakdown.systemTokens)}
            </span>
            <span>
              {tr.verifiedEvidence} {formatCompactTokens(breakdown.toolTokens)}
            </span>
            <span>
              {tr.history} {formatCompactTokens(breakdown.messageTokens)}
            </span>
          </div>
          <div className="mt-1 flex items-center justify-between text-[11px] text-ink-soft">
            <span>{tr.reservedOutput}</span>
            <span>
              {formatCompactTokens(
                reservedOutput ?? Math.max(0, breakdown.limitTokens - breakdown.usedTokens),
              )}
            </span>
          </div>
          <dl aria-label={tc.barTitle}>
            <dt title={rateHint}>{tc.rateLabel}</dt>
            <dd title={rateHint}>
              {rate === null ? tc.dash : (estimated ? "≈ " : "") + rate.toFixed(1) + " tok/s"}
            </dd>
            <dt>{tc.ttft}</dt>
            <dd>{ttft === null ? tc.dash : ttft.toFixed(2) + " s"}</dd>
            <dt title={tc.cacheFormula}>{tc.cacheRound}</dt>
            <dd>{cacheRound === null ? tc.dash : cacheRound + "%"}</dd>
            <dt title={tc.cacheFormula}>{tc.cacheLabel}</dt>
            <dd
              title={
                telemetry.avgCacheRatio === null
                  ? tc.cacheFormula
                  : tc.cacheSessionHint(
                      String(telemetry.avgCacheRatio),
                      telemetry.cacheSampleCount,
                    ) +
                    " · " +
                    tc.cacheHitDetail(
                      telemetry.cacheHitTokens.toLocaleString(),
                      telemetry.cachePromptTokens.toLocaleString(),
                    )
              }
            >
              {telemetry.avgCacheRatio === null
                ? telemetry.requests
                  ? zhCN.agent.usageUnreported
                  : tc.dash
                : telemetry.avgCacheRatio + "%"}
            </dd>
            <dt title={tc.sessionUsageTitle}>{tc.totalLabel}</dt>
            <dd>
              {usageText({
                tokens: telemetry.totalTokens,
                reported: telemetry.reported,
                requests: telemetry.requests,
              })}
            </dd>
          </dl>
          <footer>
            <span>{tc.thresholdHint(breakdown.thresholdPercent, compactionCount)}</span>
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={() => {
                  close();
                  window.dispatchEvent(
                    new CustomEvent(openSettingsDialogEvent, { detail: { section: "memory" } }),
                  );
                }}
              >
                {tr.manageMaterials}
              </button>
              <button
                type="button"
                disabled={disabled || compacting || !canCompact}
                onClick={() => {
                  close();
                  onCompact();
                }}
              >
                {compacting ? (
                  <LoaderCircle size={13} className="motion-safe:animate-spin" />
                ) : (
                  <Shrink size={13} />
                )}
                {compacting ? tc.compacting : tc.compactNow}
              </button>
            </div>
          </footer>
        </div>
      )}
    </div>
  );
}
