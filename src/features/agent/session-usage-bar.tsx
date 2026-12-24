import { zhCN } from "../../i18n/zh-CN";
import type { SessionTelemetry } from "./context";
import { sessionRate, tokenMillions, usageText } from "./usage-display";

const t = zhCN.agent;
const tc = t.contextWindow;

/** A fixed-width grid in the sidebar, outside the input and its action row.
 * No live region: text remains accessible without speaking every sample. */
export function SessionUsageBar({ telemetry: tel }: { telemetry: SessionTelemetry }) {
  const { rate, estimated, hint } = sessionRate(tel);
  const partial = tel.reported < tel.requests;
  const total = !tel.requests ? tc.dash : !tel.reported ? t.usageUnreported
    : (partial ? "≥ " : "") + tokenMillions(tel.totalTokens);
  const cache = tel.avgCacheRatio === null
    ? tel.requests > 0 ? t.usageUnreported : tc.dash
    : `${tel.avgCacheRatio}%`;
  const exactUsage = usageText({ tokens: tel.totalTokens, requests: tel.requests, reported: tel.reported });
  return (
    <dl aria-label={tc.barTitle}
      className="grid shrink-0 grid-cols-3 divide-x divide-line border-t border-line bg-panel/60 py-1.5 text-ink">
      <div className="min-w-0 px-2.5" title={hint}>
        <dt className="text-[11px] text-ink-soft">{tc.rateLabel}</dt>
        <dd data-testid="session-rate" className="text-[12px] font-medium tabular-nums wrap-anywhere">
          {rate === null ? tc.dash : (estimated ? "≈ " : "") + rate.toFixed(1) + " tok/s"}
        </dd>
      </div>
      <div className="min-w-0 px-2.5" title={tel.avgCacheRatio === null ? tc.cacheFormula :
        tc.cacheSessionHint(String(tel.avgCacheRatio), tel.cacheSampleCount) + " · " +
        tc.cacheHitDetail(tel.cacheHitTokens.toLocaleString(), tel.cachePromptTokens.toLocaleString()) + " token"}>
        <dt className="text-[11px] text-ink-soft">{tc.cacheLabel}</dt>
        <dd data-testid="session-cache" className="text-[12px] font-medium tabular-nums">{cache}</dd>
      </div>
      <div className="min-w-0 px-2.5" title={exactUsage + " · " + tc.millionHint + " · " + tc.sessionUsageTitle}>
        <dt className="text-[11px] text-ink-soft">{tc.totalLabel}</dt>
        <dd data-testid="session-total" className="text-[12px] font-medium tabular-nums wrap-anywhere">{total}</dd>
      </div>
    </dl>
  );
}
