import { createElement, type ComponentType } from "react";
import type { ForgeViewDetail } from "../../../ipc/client";
import { parseForgeRenderer } from "../protocol";
import { GraphRenderer } from "./GraphRenderer";
import { MatrixRenderer } from "./MatrixRenderer";
import { PluginFallbackRenderer } from "./PluginFallbackRenderer";
import { SandboxHtmlRenderer } from "./SandboxHtmlRenderer";
import { TimelineRenderer } from "./TimelineRenderer";

export interface ForgeRendererProps {
  detail: ForgeViewDetail;
  parsedData: unknown;
  readOnly: boolean;
  onNavigate: (path: string, line?: number) => void;
  onProposeDataUpdate: (nextDataJson: string) => void;
  onAskAtlas: (prompt: string) => void;
  onInspectSource: () => void;
}

export type ForgeRendererComponent = ComponentType<ForgeRendererProps>;

const customRegistry = new Map<string, ForgeRendererComponent>();

export function registerForgeRenderer(
  rendererId: string,
  component: ForgeRendererComponent,
): () => void {
  const key = rendererId.trim();
  customRegistry.set(key, component);
  return () => {
    if (customRegistry.get(key) === component) {
      customRegistry.delete(key);
    }
  };
}

export function resolveForgeRenderer(renderer: string): ForgeRendererComponent {
  const trimmed = renderer.trim();
  const registered = customRegistry.get(trimmed);
  if (registered) return registered;

  const parsed = parseForgeRenderer(trimmed);
  switch (parsed.tier) {
    case "builtin":
      switch (parsed.primitive) {
        case "graph":
          return GraphRenderer;
        case "timeline":
          return TimelineRenderer;
        case "matrix":
          return MatrixRenderer;
      }
      break;
    case "sandbox":
      return SandboxHtmlRenderer;
    case "plugin":
    case "unknown":
      return PluginFallbackRenderer;
  }
}

export function ForgeRendererSlot(props: ForgeRendererProps) {
  const trimmed = props.detail.summary.renderer.trim();
  const custom = customRegistry.get(trimmed);
  if (custom) {
    return createElement(custom, props);
  }

  const parsed = parseForgeRenderer(trimmed);
  switch (parsed.tier) {
    case "builtin":
      switch (parsed.primitive) {
        case "graph":
          return createElement(GraphRenderer, props);
        case "timeline":
          return createElement(TimelineRenderer, props);
        case "matrix":
          return createElement(MatrixRenderer, props);
      }
      break;
    case "sandbox":
      return createElement(SandboxHtmlRenderer, props);
    case "plugin":
    case "unknown":
      return createElement(PluginFallbackRenderer, props);
  }
}
