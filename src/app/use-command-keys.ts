import { useEffect, useRef } from "react";
import type { Menu } from "./studio-menu";
export function useCommandKeys(menus: Menu[], disabled: boolean) {
  const chord = useRef(0);
  useEffect(() => {
    function handle(e: KeyboardEvent) {
      if (
        disabled ||
        e.defaultPrevented ||
        e.isComposing ||
        e.keyCode === 229 ||
        e.altKey ||
        document.querySelector("dialog[open],[aria-modal=true],[role=menu]")
      ) {
        chord.current = 0;
        return;
      }
      const mod = e.ctrlKey || e.metaKey;
      const stroke =
        (mod ? "Ctrl+" : "") +
        (e.shiftKey ? "Shift+" : "") +
        (e.key.length === 1 ? e.key.toUpperCase() : e.key);
      if (stroke === "Ctrl+K") {
        e.preventDefault();
        chord.current = Date.now() + 1800;
        return;
      }
      if (["Control", "Shift", "Meta"].includes(e.key)) return;
      const key = (chord.current > Date.now() ? "Ctrl+K " : "") + stroke;
      chord.current = 0;
      const command = menus.flatMap((m) => m.items).find((c) => c?.key === key);
      if (!command) return;
      if (
        ["Ctrl+F", "Ctrl+H", "Ctrl+/"].includes(key) &&
        e.target instanceof Element &&
        e.target.closest("textarea,input,#writing-assistant")
      )
        return;
      e.preventDefault();
      if (!command.disabled && !e.repeat) command.run();
    }
    window.addEventListener("keydown", handle, true);
    return () => window.removeEventListener("keydown", handle, true);
  }, [menus, disabled]);
}
