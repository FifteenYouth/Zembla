import { averageSpeed } from "./context";
import { LoaderCircle, Settings, Shrink } from "lucide-react";
import { useId, useRef, useState } from "react";
import { zhCN } from "../../i18n/zh-CN";
import { openSettingsDialogEvent } from "../settings/settings-controls";
import {
  formatCompactTokens,
  type ContextBreakdown,
  type SessionTelemetry,
} from "./context";

const tc = zhCN.agent.contextWindow;

export function ContextWindowPopover({
  model,
  breakdown,
  telemetry,
  compactionCount,
  compacting,
  canCompact,
  disabled,
  onCompact,
}: {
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

  const rate = averageSpeed(telemetry);
  const rateHint = telemetry.inferenceActive
    ? rate === null ? tc.speedWait : tc.speedLive
    : telemetry.speedMs > 0
      ? tc.speedSessionAvg(telemetry.hasSpeedEstimates)
      : telemetry.speedSource !== null
        ? `${telemetry.speedSource === "reported" ? tc.speedReported : tc.speedEstimated} · ${telemetry.speedWindow === "generation" ? tc.speedGeneration : tc.speedRequest}`
        : null;
  const ttft = !telemetry.inferenceActive ? telemetry.lastTtftSec : null;
  const cacheRound = !telemetry.inferenceActive ? telemetry.lastCacheRatio : null;

  return (
    <div
      className="flex shrink-0 items-center"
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
        title={`${tc.title} · ${tc.usedRemaining(clampedPct, breakdown.remainingPercentage)}`}
        aria-expanded={open}
        aria-controls={open ? panelId : undefined}
        onClick={() => setOpen((current) => !current)}
        className={`inline-flex h-8 shrink-0 items-center gap-1.5 rounded-md px-1.5 text-[12px] font-medium tabular-nums transition-colors hover:bg-bg-muted ${
          open
            ? "bg-accent-soft text-accent"
            : nearLimit
              ? "text-danger"
              : "text-ink-soft hover:text-ink"
        }`}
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
        {rate !== null && (
          <span
            data-testid="live-tok-per-sec"
            className="text-[11px] font-normal text-accent"
          >
            {`${rate.toFixed(1)} tok/s`}
          </span>
        )}
      </button>

      {open && (
        <div
          id={panelId}
          role="dialog"
          aria-label={tc.title}
          className="absolute right-0 bottom-full z-20 mb-1.5 w-[312px] max-w-full rounded-xl border border-line bg-bg p-3.5 text-ink shadow-pop"
        >
          <div className="flex items-center justify-between gap-2">
            <span className="text-[12px] font-semibold text-ink-soft">{tc.title}</span>
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                aria-label={tc.settingsTitle}
                title={tc.settingsTitle}
                onClick={() => {
                  window.dispatchEvent(
                    new CustomEvent(openSettingsDialogEvent, { detail: { section: "model" } }),
                  );
                  setOpen(false);
                }}
                className="inline-flex size-7 items-center justify-center rounded-md border border-line text-ink-soft transition-colors hover:bg-bg-muted hover:text-ink"
              >
                <Settings size={13} aria-hidden="true" />
              </button>
              <button
                type="button"
                disabled={disabled || compacting || !canCompact}
                onClick={() => {
                  onCompact();
                  setOpen(false);
                }}
                className="inline-flex h-7 items-center gap-1 rounded-full border border-line bg-bg-subtle px-2.5 text-[11px] font-medium text-ink transition-colors hover:border-accent/50 hover:bg-accent-soft hover:text-accent disabled:opacity-45"
              >
                {compacting ? (
                  <LoaderCircle
                    size={12}
                    className="motion-safe:animate-spin text-accent"
                    aria-hidden="true"
                  />
                ) : (
                  <Shrink size={12} className="text-accent" aria-hidden="true" />
                )}
                <span>{compacting ? tc.compacting : tc.compactNow}</span>
              </button>
            </div>
          </div>

          <div className="mt-2.5 flex items-baseline justify-between gap-2">
            <div className="flex items-baseline gap-1.5">
              <span
                className={`text-[22px] leading-none font-semibold tracking-tight tabular-nums ${
                  nearLimit ? "text-danger" : "text-ink"
                }`}
              >
                {clampedPct}%
              </span>
              <span className="text-[12px] text-ink-soft tabular-nums">
                {tc.usedRemaining(clampedPct, breakdown.remainingPercentage)}
              </span>
            </div>
            <span className="font-mono text-[11.5px] text-ink-soft tabular-nums">
              {tc.tokensRatio(
                formatCompactTokens(breakdown.usedTokens),
                formatCompactTokens(breakdown.limitTokens),
              )}
            </span>
          </div>

          {model && (
            <div className="mt-2.5 flex items-center gap-1.5 text-[12px] text-ink">
              <span className="size-1.5 shrink-0 rounded-full bg-accent" aria-hidden="true" />
              <span className="truncate font-mono text-[11.5px]" title={model}>
                {model}
              </span>
            </div>
          )}

          <div
            aria-hidden="true"
            className="relative mt-2 flex h-2 w-full overflow-hidden rounded-full border border-line/70 bg-bg-muted"
          >
            {systemWidthPct > 0 && (
              <span className="h-full bg-accent" style={{ width: `${systemWidthPct}%` }} />
            )}
            {messageWidthPct > 0 && (
              <span className="h-full bg-accent/55" style={{ width: `${messageWidthPct}%` }} />
            )}
            {toolWidthPct > 0 && (
              <span className="h-full bg-ok" style={{ width: `${toolWidthPct}%` }} />
            )}
            <span
              className="absolute inset-y-0 w-0.5 bg-danger/80"
              style={{ left: `${breakdown.thresholdPercent}%` }}
            />
          </div>

          <div className="mt-2 flex flex-wrap items-center gap-x-3.5 gap-y-1 text-[11.5px] text-ink-soft tabular-nums">
            <span
              className="inline-flex items-center gap-1.5"
              title={`${tc.system} · ${formatCompactTokens(breakdown.systemTokens)}`}
            >
              <span className="size-1.5 rounded-full bg-accent" aria-hidden="true" />
              {tc.system}
            </span>
            <span
              className="inline-flex items-center gap-1.5"
              title={`${tc.messages} · ${formatCompactTokens(breakdown.messageTokens)}`}
            >
              <span className="size-1.5 rounded-full bg-accent/55" aria-hidden="true" />
              {tc.messages}
            </span>
            <span
              className="inline-flex items-center gap-1.5"
              title={`${tc.tools} · ${formatCompactTokens(breakdown.toolTokens)}`}
            >
              <span className="size-1.5 rounded-full bg-ok" aria-hidden="true" />
              {tc.tools}
            </span>
          </div>

          <div className="mt-3 grid grid-cols-3 divide-x divide-line rounded-lg border border-line bg-bg-subtle/45">
            <div className="px-2.5 py-2" title={rateHint ?? undefined}>
              <div className="text-[11px] text-ink-soft">{tc.speed}</div>
              <div className="mt-0.5 flex items-baseline gap-1 font-semibold tabular-nums">
                <span className="text-[14px]" data-testid="context-speed-value">
                  {rate !== null ? rate.toFixed(1) : tc.dash}
                </span>
                {rate !== null && (
                  <span className="text-[10.5px] font-normal text-ink-soft">tok/s</span>
                )}
              </div>
              {rateHint && (
                <div className="mt-0.5 text-[10px] leading-3.5 text-ink-soft">{rateHint}</div>
              )}
            </div>
            <div className="px-2.5 py-2">
              <div className="text-[11px] text-ink-soft">{tc.ttft}</div>
              <div className="mt-0.5 flex items-baseline gap-1 font-semibold tabular-nums">
                <span className="text-[14px]">
                  {ttft !== null ? ttft.toFixed(2) : tc.dash}
                </span>
                {ttft !== null && (
                  <span className="text-[10.5px] font-normal text-ink-soft">s</span>
                )}
              </div>
            </div>
            <div className="px-2.5 py-2" title={tc.cacheFormula}>
              <div className="text-[11px] text-ink-soft">{tc.cacheRound}</div>
              <div className="mt-0.5 flex flex-wrap items-baseline gap-x-1 font-semibold tabular-nums">
                <span className="text-[14px]" data-testid="context-cache-value">
                  {cacheRound !== null ? `${cacheRound}%` : tc.dash}
                </span>
                <span
                  className="text-[10px] font-normal text-ink-soft"
                  title={
                    telemetry.avgCacheRatio !== null
                      ? tc.cacheSessionHint(String(telemetry.avgCacheRatio), telemetry.cacheSampleCount)
                      : undefined
                  }
                >
                  {telemetry.avgCacheRatio !== null
                    ? tc.cacheMean(String(telemetry.avgCacheRatio))
                    : telemetry.inferenceActive
                      ? tc.cachePending
                      : tc.noReport}
                </span>
              </div>
            </div>
          </div>

          {telemetry.requests > 0 && (
            <div
              className="mt-2 flex items-center justify-between gap-2 text-[11px] text-ink-soft tabular-nums"
              title={tc.sessionUsageTitle}
            >
              <span data-testid="session-usage-summary">
                {tc.sessionUsageLabel}{" "}
                {telemetry.reported === 0
                  ? zhCN.agent.usageUnreported
                  : telemetry.reported < telemetry.requests
                    ? zhCN.agent.usageAtLeast(
                        telemetry.totalTokens.toLocaleString(),
                        telemetry.requests - telemetry.reported,
                      )
                    : zhCN.agent.usageExact(telemetry.totalTokens.toLocaleString())}
              </span>
              {telemetry.cachePromptTokens > 0 && (
                <span className="shrink-0 text-ink-faint">
                  {tc.cacheHitDetail(
                    telemetry.cacheHitTokens.toLocaleString(),
                    telemetry.cachePromptTokens.toLocaleString(),
                  )}
                </span>
              )}
            </div>
          )}

          <p className="mt-2 text-right text-[11px] text-ink-faint tabular-nums">
            {tc.thresholdHint(breakdown.thresholdPercent, compactionCount)}
          </p>
        </div>
      )}
    </div>
  );
}
