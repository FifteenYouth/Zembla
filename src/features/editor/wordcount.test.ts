import { describe, expect, it } from "vitest";
import sharedCases from "../../../fixtures/wordcount/cases.json";
import { count, formatCountNumber } from "./wordcount";

describe("wordcount (T3.4, parity with Rust core::wordcount)", () => {
  for (const item of sharedCases) {
    it(`shared fixture '${item.name}' matches Rust expectations`, () => {
      const actual = count(item.input);
      expect(actual).toEqual({
        chars: item.chars,
        charsWithPunct: item.chars_with_punct,
      });
    });
  }

  it("formats thousands separator cleanly", () => {
    expect(formatCountNumber(0)).toBe("0");
    expect(formatCountNumber(4286)).toBe("4,286");
    expect(formatCountNumber(1234567)).toBe("1,234,567");
  });

  it("counts 30,000 Chinese characters in under 10ms", () => {
    const paragraph =
      "雨是从星期二开始下的，到现在没有停过。屋檐上的铁皮槽接不住这么急的水，顺着墙根溅起一层细密的水雾。[[林晚]]推开旧书店的木门，铜铃发出一声闷响。\n\n";
    const repeat = Math.ceil(30_000 / 62);
    const bigDoc = "---\nstatus: revising\n---\n\n# 长章\n\n" + paragraph.repeat(repeat);

    // 预热 JIT 一次后再计时，与 Rust 基准测试一致
    const warm = count(bigDoc);
    expect(warm.chars).toBeGreaterThanOrEqual(30_000);

    const t0 = performance.now();
    const res = count(bigDoc);
    const elapsedMs = performance.now() - t0;

    expect(res).toEqual(warm);
    expect(elapsedMs).toBeLessThan(10);
  });
});
