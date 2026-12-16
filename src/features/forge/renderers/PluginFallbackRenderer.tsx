import { Puzzle, Sparkles } from "lucide-react";
import { zhCN } from "../../../i18n/zh-CN";
import type { ForgeRendererProps } from "./registry";

const tr = zhCN.forge.renderers;
const tw = zhCN.forge.workspace;

export function PluginFallbackRenderer({
  detail,
  onInspectSource,
  onAskAtlas,
}: ForgeRendererProps) {
  return (
    <div className="rounded-md border border-line bg-bg-subtle/60 p-5 text-[13px]">
      <div className="flex items-start gap-3">
        <div className="mt-0.5 flex size-8 shrink-0 items-center justify-center rounded-md bg-accent-soft text-accent">
          <Puzzle size={16} />
        </div>
        <div className="min-w-0 flex-1">
          <h3 className="text-[14px] font-semibold text-ink">{tr.pluginFallbackTitle}</h3>
          <p className="mt-1 leading-relaxed text-ink-soft">
            {tr.pluginFallbackDesc(detail.summary.renderer)}
          </p>
          <div className="mt-3 flex flex-wrap gap-2">
            <button
              type="button"
              onClick={onInspectSource}
              className="rounded border border-line bg-bg px-3 py-1.5 text-[12px] font-medium text-ink hover:bg-bg-subtle"
            >
              {tw.modes.data}
            </button>
            <button
              type="button"
              onClick={() =>
                onAskAtlas(
                  tr.pluginConvertPrompt(detail.summary.title, detail.summary.renderer),
                )
              }
              className="inline-flex items-center gap-1.5 rounded bg-accent px-3 py-1.5 text-[12px] font-medium text-bg hover:opacity-90"
            >
              <Sparkles size={13} />
              <span>{tr.pluginAskConvert}</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
