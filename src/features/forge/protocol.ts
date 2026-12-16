import { z } from "zod";

export const FORGE_SCHEMA_V1 = "zembla.forge/v1";

export type ForgePrimitiveKind = "graph" | "timeline" | "matrix";

export type ParsedForgeRenderer =
  | { tier: "builtin"; primitive: ForgePrimitiveKind; renderer: string }
  | { tier: "sandbox"; renderer: "sandbox:html" }
  | { tier: "plugin"; pluginId: string; viewId: string; renderer: string }
  | { tier: "unknown"; renderer: string };

const PLUGIN_SEGMENT_RE = /^[a-zA-Z0-9_-]+$/;

export function parseForgeRenderer(renderer: string): ParsedForgeRenderer {
  const trimmed = renderer.trim();
  if (trimmed === "builtin:graph") {
    return { tier: "builtin", primitive: "graph", renderer: trimmed };
  }
  if (trimmed === "builtin:timeline") {
    return { tier: "builtin", primitive: "timeline", renderer: trimmed };
  }
  if (trimmed === "builtin:matrix") {
    return { tier: "builtin", primitive: "matrix", renderer: trimmed };
  }
  if (trimmed === "sandbox:html") {
    return { tier: "sandbox", renderer: "sandbox:html" };
  }
  if (trimmed.startsWith("plugin:")) {
    const rest = trimmed.slice("plugin:".length);
    const slash = rest.indexOf("/");
    if (slash > 0 && slash < rest.length - 1) {
      const pluginId = rest.slice(0, slash);
      const viewId = rest.slice(slash + 1);
      if (
        !viewId.includes("/") &&
        PLUGIN_SEGMENT_RE.test(pluginId) &&
        PLUGIN_SEGMENT_RE.test(viewId)
      ) {
        return { tier: "plugin", pluginId, viewId, renderer: trimmed };
      }
    }
  }
  return { tier: "unknown", renderer: trimmed };
}

export const forgeGraphNodeSchema = z.object({
  id: z.string().min(1),
  label: z.string().min(1),
  group: z.string().optional().default(""),
  note: z.string().optional().default(""),
  ref: z.string().optional(),
});

export const forgeGraphEdgeSchema = z.object({
  from: z.string().min(1),
  to: z.string().min(1),
  label: z.string().optional().default(""),
});

export const forgeGraphDataSchema = z.object({
  nodes: z.array(forgeGraphNodeSchema).default([]),
  edges: z.array(forgeGraphEdgeSchema).default([]),
});

export type ForgeGraphNode = z.infer<typeof forgeGraphNodeSchema>;
export type ForgeGraphEdge = z.infer<typeof forgeGraphEdgeSchema>;
export type ForgeGraphData = z.infer<typeof forgeGraphDataSchema>;

const timelineLaneObjectSchema = z.object({
  id: z.string().min(1),
  label: z.string().min(1),
});

export const forgeTimelineEventSchema = z.object({
  id: z.string().min(1),
  time: z.string().optional().default(""),
  lane: z.string().optional().default(""),
  title: z.string().min(1),
  detail: z.string().optional().default(""),
  tags: z.array(z.string()).optional().default([]),
  status: z.string().optional().default(""),
  ref: z.string().optional(),
});

export const forgeTimelineDataSchema = z
  .object({
    lanes: z.array(z.union([z.string().min(1), timelineLaneObjectSchema])).default([]),
    events: z.array(forgeTimelineEventSchema).default([]),
  })
  .transform((value) => {
    const normalizedLanes = value.lanes.map((lane) =>
      typeof lane === "string" ? { id: lane, label: lane } : lane,
    );
    return {
      lanes: normalizedLanes,
      events: value.events,
    };
  });

export type ForgeTimelineEvent = z.infer<typeof forgeTimelineEventSchema>;
export type ForgeTimelineData = z.output<typeof forgeTimelineDataSchema>;

const matrixColumnObjectSchema = z.object({
  key: z.string().min(1),
  label: z.string().min(1),
});

const matrixCellValueSchema = z.union([z.string(), z.number(), z.boolean(), z.null()]);

export const forgeMatrixRowSchema = z.object({
  id: z.string().min(1),
  label: z.string().min(1),
  group: z.string().optional().default(""),
  ref: z.string().optional(),
  cells: z.record(z.string(), matrixCellValueSchema).default({}),
});

export const forgeMatrixDataSchema = z
  .object({
    columns: z.array(z.union([z.string().min(1), matrixColumnObjectSchema])).default([]),
    rows: z.array(forgeMatrixRowSchema).default([]),
  })
  .transform((value) => ({
    columns: value.columns.map((col) =>
      typeof col === "string" ? { key: col, label: col } : col,
    ),
    rows: value.rows,
  }));

export type ForgeMatrixRow = z.infer<typeof forgeMatrixRowSchema>;
export type ForgeMatrixData = z.output<typeof forgeMatrixDataSchema>;

export const forgeManifestSchema = z
  .object({
    schema: z.string(),
    title: z.string().min(1),
    renderer: z.string().min(1),
    description: z.string().optional().default(""),
    data_file: z.string().optional(),
    html_file: z.string().optional(),
    data: z.unknown().optional(),
  })
  .refine((val) => val.schema === FORGE_SCHEMA_V1, {
    message: `schema 须为 ${FORGE_SCHEMA_V1}`,
  });

export interface ForgeThemeVars {
  "--zembla-bg": string;
  "--zembla-bg-subtle": string;
  "--zembla-bg-muted": string;
  "--zembla-panel": string;
  "--zembla-line": string;
  "--zembla-ink": string;
  "--zembla-ink-soft": string;
  "--zembla-ink-faint": string;
  "--zembla-accent": string;
  "--zembla-accent-soft": string;
}

export const DEFAULT_FORGE_THEME_VARS: ForgeThemeVars = {
  "--zembla-bg": "#fcf9f3",
  "--zembla-bg-subtle": "#f6f0e6",
  "--zembla-bg-muted": "#ede4d7",
  "--zembla-panel": "#f7f1e8",
  "--zembla-line": "#e4d9ca",
  "--zembla-ink": "#33291f",
  "--zembla-ink-soft": "#756150",
  "--zembla-ink-faint": "#937d68",
  "--zembla-accent": "#994423",
  "--zembla-accent-soft": "#f5e6d7",
};

export function readDocumentForgeThemeVars(): ForgeThemeVars {
  if (typeof window === "undefined" || typeof document === "undefined") {
    return DEFAULT_FORGE_THEME_VARS;
  }
  const style = window.getComputedStyle(document.documentElement);
  const pick = (cssVar: string, fallback: string) =>
    style.getPropertyValue(cssVar).trim() || fallback;
  return {
    "--zembla-bg": pick("--color-bg", DEFAULT_FORGE_THEME_VARS["--zembla-bg"]),
    "--zembla-bg-subtle": pick("--color-bg-subtle", DEFAULT_FORGE_THEME_VARS["--zembla-bg-subtle"]),
    "--zembla-bg-muted": pick("--color-bg-muted", DEFAULT_FORGE_THEME_VARS["--zembla-bg-muted"]),
    "--zembla-panel": pick("--color-panel", DEFAULT_FORGE_THEME_VARS["--zembla-panel"]),
    "--zembla-line": pick("--color-line", DEFAULT_FORGE_THEME_VARS["--zembla-line"]),
    "--zembla-ink": pick("--color-ink", DEFAULT_FORGE_THEME_VARS["--zembla-ink"]),
    "--zembla-ink-soft": pick("--color-ink-soft", DEFAULT_FORGE_THEME_VARS["--zembla-ink-soft"]),
    "--zembla-ink-faint": pick("--color-ink-faint", DEFAULT_FORGE_THEME_VARS["--zembla-ink-faint"]),
    "--zembla-accent": pick("--color-accent", DEFAULT_FORGE_THEME_VARS["--zembla-accent"]),
    "--zembla-accent-soft": pick(
      "--color-accent-soft",
      DEFAULT_FORGE_THEME_VARS["--zembla-accent-soft"],
    ),
  };
}

export const SANDBOX_CSP_CONTENT =
  "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; connect-src 'none'; form-action 'none'; base-uri 'none';";

export function buildSandboxHtmlDocument(
  rawHtml: string,
  bridgeToken: string,
  themeVars: ForgeThemeVars = DEFAULT_FORGE_THEME_VARS,
): string {
  const safeToken = JSON.stringify(bridgeToken);
  const safeTheme = JSON.stringify(themeVars);
  const cssVars = Object.entries(themeVars)
    .map(([k, v]) => `${k}: ${v};`)
    .join(" ");

  const injectedHead = `<meta charset="UTF-8" />
<meta http-equiv="Content-Security-Policy" content="${SANDBOX_CSP_CONTENT}" />
<style>:root { ${cssVars} } body { color: var(--zembla-ink); background: var(--zembla-bg); }</style>
<script>
(function () {
  var TOKEN = ${safeToken};
  var THEME = ${safeTheme};
  var initHandlers = [];
  var dataHandlers = [];
  var lastPayload = null;
  function post(type, extra) {
    if (!window.parent || window.parent === window) return;
    window.parent.postMessage(Object.assign({ source: "zembla-forge", token: TOKEN, type: type }, extra || {}), "*");
  }
  window.ZemblaForge = {
    onInit: function (cb) {
      if (typeof cb !== "function") return;
      initHandlers.push(cb);
      if (lastPayload !== null) cb(lastPayload);
    },
    onData: function (cb) {
      if (typeof cb !== "function") return;
      dataHandlers.push(cb);
      if (lastPayload !== null) cb(lastPayload);
    },
    navigate: function (path, line) {
      if (typeof path === "string" && path.trim()) {
        post("navigate", { path: path.trim(), line: typeof line === "number" ? line : null });
      }
    },
    proposeDataUpdate: function (nextData) {
      post("propose_data_update", { data: nextData });
    },
    askAtlas: function (prompt) {
      if (typeof prompt === "string" && prompt.trim()) {
        post("ask_atlas", { prompt: prompt.trim() });
      }
    },
    getTheme: function () {
      return Object.assign({}, THEME);
    }
  };
  window.addEventListener("message", function (event) {
    var msg = event.data;
    if (!msg || typeof msg !== "object" || msg.token !== TOKEN || msg.source !== "zembla-host") return;
    if (msg.type === "init" || msg.type === "data") {
      lastPayload = msg.payload;
      var targets = msg.type === "init" ? initHandlers.concat(dataHandlers) : dataHandlers;
      for (var i = 0; i < targets.length; i++) {
        try { targets[i](msg.payload); } catch (e) { console.error(e); }
      }
    }
  });
  window.addEventListener("DOMContentLoaded", function () {
    post("ready");
  });
})();
</script>`;

  const cleaned = rawHtml.trim().length > 0 ? rawHtml : "<!doctype html><html><head></head><body></body></html>";
  if (/<head[^>]*>/i.test(cleaned)) {
    return cleaned.replace(/<head[^>]*>/i, (match) => `${match}\n${injectedHead}`);
  }
  if (/<html[^>]*>/i.test(cleaned)) {
    return cleaned.replace(/<html[^>]*>/i, (match) => `${match}\n<head>\n${injectedHead}\n</head>`);
  }
  return `<!doctype html><html><head>${injectedHead}</head><body>${cleaned}</body></html>`;
}

export const forgeBridgeMessageSchema = z.discriminatedUnion("type", [
  z.object({
    source: z.literal("zembla-forge"),
    token: z.string().min(1),
    type: z.literal("ready"),
  }),
  z.object({
    source: z.literal("zembla-forge"),
    token: z.string().min(1),
    type: z.literal("navigate"),
    path: z.string().min(1),
    line: z.number().int().positive().nullable().optional(),
  }),
  z.object({
    source: z.literal("zembla-forge"),
    token: z.string().min(1),
    type: z.literal("propose_data_update"),
    data: z.unknown(),
  }),
  z.object({
    source: z.literal("zembla-forge"),
    token: z.string().min(1),
    type: z.literal("ask_atlas"),
    prompt: z.string().min(1),
  }),
]);

export type ForgeBridgeMessage = z.infer<typeof forgeBridgeMessageSchema>;
