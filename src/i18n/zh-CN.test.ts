import { describe, expect, it } from "vitest";
import { zhCN } from "../i18n/zh-CN";

describe("文案表", () => {
  it("包含应用名与中文名", () => {
    expect(zhCN.app.name).toBe("Zembla");
    expect(zhCN.app.tagline).toBe("微火");
  });

  it("标题栏按钮都有可读标签", () => {
    for (const label of Object.values(zhCN.titlebar)) {
      expect(label.length).toBeGreaterThan(0);
    }
  });

  it("不使用「您」和感叹号", () => {
    const all = JSON.stringify(zhCN);
    expect(all).not.toContain("您");
    expect(all).not.toContain("！");
  });
});
