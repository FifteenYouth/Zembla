import { useEffect, useState } from "react";
import { zhCN } from "../../i18n/zh-CN";
import { ping } from "../../ipc/client";

const t = zhCN.welcome;

/**
 * 欢迎页：没有打开作品时的落地页。
 *
 * 底部那行 IPC 自检是 T0.2 的验收展示：确认 tauri-specta 生成的绑定
 * 能真正调通后端。阶段 1 起换成最近作品列表。
 */
export function Welcome() {
  const [ipc, setIpc] = useState<string>("检查中…");

  useEffect(() => {
    let alive = true;
    ping("微火")
      .then((res) => {
        if (alive) setIpc(res);
      })
      .catch((err: unknown) => {
        if (alive) setIpc(err instanceof Error ? err.message : "IPC 调用失败");
      });
    return () => {
      alive = false;
    };
  }, []);

  return (
    <div className="flex h-full flex-col items-center justify-center gap-4 px-8 text-center">
      <h1 className="text-[15px] font-medium text-ink">{t.heading}</h1>
      <p className="max-w-[42ch] text-[13px] leading-relaxed text-ink-soft">{t.body}</p>
      <div className="flex gap-2">
        <button
          type="button"
          className="h-7 rounded-sm border border-line bg-bg px-3 text-[13px] text-ink hover:bg-bg-muted"
        >
          {t.openFolder}
        </button>
        <button
          type="button"
          className="h-7 rounded-sm bg-accent px-3 text-[13px] text-white hover:opacity-90"
        >
          {t.createWork}
        </button>
      </div>
      <p className="selectable mt-2 font-mono text-[11px] text-ink-faint">IPC: {ipc}</p>
    </div>
  );
}
