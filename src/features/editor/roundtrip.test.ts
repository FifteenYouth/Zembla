import { describe, expect, it } from "vitest";
import {
  defaultValueCtx,
  Editor,
  remarkStringifyOptionsCtx,
  rootCtx,
} from "@milkdown/kit/core";
import { commonmark } from "@milkdown/kit/preset/commonmark";
import { gfm } from "@milkdown/kit/preset/gfm";
import { getMarkdown } from "@milkdown/kit/utils";
import manifest from "../../../fixtures/roundtrip/manifest.json";
import {
  finalizeSerializedMarkdown,
  reassembleTocBody,
  REMARK_STRINGIFY_OPTIONS,
  splitTocForEditMode,
} from "./markdown";

const rawFixtureFiles = import.meta.glob<string>("../../../fixtures/roundtrip/*.md", {
  query: "?raw",
  import: "default",
  eager: true,
});

function readFixture(fileName: string): string {
  const key = `../../../fixtures/roundtrip/${fileName}`;
  const content = rawFixtureFiles[key];
  if (content === undefined) {
    throw new Error(`Missing roundtrip fixture: ${fileName}`);
  }
  return content.replace(/\r\n/g, "\n");
}

async function roundtripOnce(markdown: string): Promise<string> {
  const split = splitTocForEditMode(markdown);
  const host = document.createElement("div");
  document.body.appendChild(host);
  try {
    const editor = await Editor.make()
      .config((ctx) => {
        ctx.set(rootCtx, host);
        ctx.set(defaultValueCtx, split.beforeToc);
        ctx.set(remarkStringifyOptionsCtx, REMARK_STRINGIFY_OPTIONS);
      })
      .use(commonmark)
      .use(gfm)
      .create();
    try {
      const raw = editor.action(getMarkdown());
      const normalizedBefore = finalizeSerializedMarkdown(raw, split.beforeToc);
      return reassembleTocBody(split, normalizedBefore, split.entries, false);
    } finally {
      await editor.destroy();
    }
  } finally {
    host.remove();
  }
}

describe("Markdown roundtrip fixtures (T3.3)", () => {
  for (const item of manifest) {
    it(`fixture ${item.name} matches expected output and stays stable across 5 roundtrips`, async () => {
      const input = readFixture(item.input);
      const expected = readFixture(item.expected);

      const firstPass = await roundtripOnce(input);
      expect(firstPass).toBe(expected);
      if (!item.allowChange) {
        expect(firstPass).toBe(input);
      }

      // 连续 5 次往返必须完全幂等（无任何额外漂移）。
      let current = firstPass;
      for (let i = 0; i < 5; i++) {
        current = await roundtripOnce(current);
        expect(current).toBe(firstPass);
      }
    });
  }
});
