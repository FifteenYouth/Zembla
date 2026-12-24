import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AppUpdateInfo } from "../../ipc/client";

const ipc = vi.hoisted(() => ({
  appGetVersion: vi.fn(),
  appCheckUpdate: vi.fn(),
  appDownloadUpdate: vi.fn(),
  appApplyUpdateNow: vi.fn(),
}));
vi.mock("../../ipc/client", () => ipc);

import { resetAppUpdater, useAppUpdater } from "./updater";

const verifiedUpdate: AppUpdateInfo = {
  current_version: "1.0.0",
  latest_version: "1.1.0",
  has_update: true,
  release_url: "https://github.com/FifteenYouth/Zembla/releases/tag/v1.1.0",
  notes: "功能更新",
  asset_name: "Zembla_1.1.0_x64-setup.exe",
  download_url: "https://objects.githubusercontent.com/setup.exe",
  blake3: "a".repeat(64),
  size: 1024,
  verified_manifest: true,
  staged: false,
};

beforeEach(() => {
  vi.resetAllMocks();
  resetAppUpdater();
});

describe("useAppUpdater", () => {
  it("silently checks and downloads verified update into ready state", async () => {
    ipc.appCheckUpdate.mockResolvedValue(verifiedUpdate);
    ipc.appDownloadUpdate.mockResolvedValue(true);

    await useAppUpdater.getState().checkAndStageUpdate(true);

    expect(ipc.appDownloadUpdate).toHaveBeenCalledWith(
      "1.1.0",
      "Zembla_1.1.0_x64-setup.exe",
      verifiedUpdate.download_url,
      verifiedUpdate.blake3,
      1024,
    );
    expect(useAppUpdater.getState().status).toBe("ready");
    expect(useAppUpdater.getState().latestVersion).toBe("1.1.0");
  });

  it("suppresses network errors during silent check but reports them on manual check", async () => {
    ipc.appCheckUpdate.mockRejectedValue(new Error("网络断开"));

    await useAppUpdater.getState().checkAndStageUpdate(true);
    expect(useAppUpdater.getState().status).toBe("idle");
    expect(useAppUpdater.getState().error).toBe("");

    await useAppUpdater.getState().checkAndStageUpdate(false);
    expect(useAppUpdater.getState().status).toBe("error");
    expect(useAppUpdater.getState().error).toContain("网络断开");
  });

  it("falls back to manual state when manifest is missing or unverified", async () => {
    ipc.appCheckUpdate.mockResolvedValue({ ...verifiedUpdate, verified_manifest: false });

    await useAppUpdater.getState().checkAndStageUpdate(true);
    expect(ipc.appDownloadUpdate).not.toHaveBeenCalled();
    expect(useAppUpdater.getState().status).toBe("manual");
  });

  it("blocks applyUpdateNow if saving dirty work fails", async () => {
    useAppUpdater.setState({ status: "ready", latestVersion: "1.1.0" });
    const ok = await useAppUpdater.getState().applyUpdateNow(() => Promise.resolve(false));
    expect(ok).toBe(false);
    expect(ipc.appApplyUpdateNow).not.toHaveBeenCalled();
    expect(useAppUpdater.getState().error).toContain("请先保存");

    ipc.appApplyUpdateNow.mockResolvedValue(undefined);
    expect(await useAppUpdater.getState().applyUpdateNow(() => Promise.resolve(true))).toBe(true);
    expect(ipc.appApplyUpdateNow).toHaveBeenCalledOnce();
  });
});
