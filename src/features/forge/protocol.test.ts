import { describe, expect, it } from "vitest";
import {
  buildSandboxHtmlDocument,
  forgeBridgeMessageSchema,
  forgeGraphDataSchema,
  forgeMatrixDataSchema,
  forgeTimelineDataSchema,
  parseForgeRenderer,
  SANDBOX_CSP_CONTENT,
} from "./protocol";

describe("forge protocol", () => {
  it("parses builtin, sandbox, plugin, and unknown renderers", () => {
    expect(parseForgeRenderer("builtin:graph")).toEqual({
      tier: "builtin",
      primitive: "graph",
      renderer: "builtin:graph",
    });
    expect(parseForgeRenderer("builtin:timeline")).toEqual({
      tier: "builtin",
      primitive: "timeline",
      renderer: "builtin:timeline",
    });
    expect(parseForgeRenderer("builtin:matrix")).toEqual({
      tier: "builtin",
      primitive: "matrix",
      renderer: "builtin:matrix",
    });
    expect(parseForgeRenderer("sandbox:html")).toEqual({
      tier: "sandbox",
      renderer: "sandbox:html",
    });
    expect(parseForgeRenderer("plugin:worldmap/atlas_2d")).toEqual({
      tier: "plugin",
      pluginId: "worldmap",
      viewId: "atlas_2d",
      renderer: "plugin:worldmap/atlas_2d",
    });
    expect(parseForgeRenderer("plugin:../escape")).toMatchObject({ tier: "unknown" });
  });

  it("validates builtin graph, timeline, and matrix schemas including ref links", () => {
    const graph = forgeGraphDataSchema.parse({
      nodes: [{ id: "a", label: "青云宗", group: "正道", ref: "设定/青云宗.md" }],
      edges: [{ from: "a", to: "b", label: "盟友" }],
    });
    expect(graph.nodes[0]?.ref).toBe("设定/青云宗.md");

    const timeline = forgeTimelineDataSchema.parse({
      lanes: ["主线", { id: "clue", label: "伏笔线" }],
      events: [{ id: "e1", time: "第1章", lane: "clue", title: "钟声", tags: ["悬念"] }],
    });
    expect(timeline.lanes).toEqual([
      { id: "主线", label: "主线" },
      { id: "clue", label: "伏笔线" },
    ]);

    const matrix = forgeMatrixDataSchema.parse({
      columns: ["第一章", { key: "c2", label: "第二章" }],
      rows: [{ id: "r1", label: "钥匙", cells: { 第一章: "出现", c2: "丢失" } }],
    });
    expect(matrix.columns[1]).toEqual({ key: "c2", label: "第二章" });
    expect(matrix.rows[0]?.cells.c2).toBe("丢失");
  });

  it("injects strict CSP, theme variables, and ZemblaForge bridge into sandbox html", () => {
    const html = buildSandboxHtmlDocument(
      "<!doctype html><html><head><title>x</title></head><body><div id='app'></div></body></html>",
      "tok-123",
    );
    expect(html).toContain(SANDBOX_CSP_CONTENT);
    expect(html).toContain("--zembla-bg:");
    expect(html).toContain("window.ZemblaForge");
    expect(html).toContain('"tok-123"');
  });

  it("validates bridge postMessage payloads strictly", () => {
    expect(
      forgeBridgeMessageSchema.safeParse({
        source: "zembla-forge",
        token: "tok-123",
        type: "navigate",
        path: "设定/林晚.md",
        line: 12,
      }).success,
    ).toBe(true);

    expect(
      forgeBridgeMessageSchema.safeParse({
        source: "other",
        token: "tok-123",
        type: "ready",
      }).success,
    ).toBe(false);
  });
});
