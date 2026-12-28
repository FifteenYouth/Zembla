import { useCallback, useState } from "react";
type Navigation = { tabs: string[]; trail: string[]; index: number };
const empty: Navigation = { tabs: [], trail: [], index: -1 };

export function useEditorTabs() {
  const [nav, setNav] = useState(empty);
  const visit = useCallback((path: string, index?: number) => {
    setNav((prev) => {
      const tabs = prev.tabs.includes(path) ? prev.tabs : [...prev.tabs, path];
      if (index !== undefined && prev.trail[index] === path) return { ...prev, tabs, index };
      if (prev.trail[prev.index] === path) return { ...prev, tabs };
      const trail = [...prev.trail.slice(0, prev.index + 1), path].slice(-100);
      return { tabs, trail, index: trail.length - 1 };
    });
  }, []);
  const update = useCallback((path: string, next?: string) => {
    setNav((prev) => {
      function remap(list: string[]) {
        return list.flatMap((p) => (p !== path ? [p] : next ? [next] : []));
      }
      const trail = remap(prev.trail);
      return {
        tabs: [...new Set(remap(prev.tabs))],
        trail,
        index: remap(prev.trail.slice(0, prev.index + 1)).length - 1,
      };
    });
  }, []);
  return { ...nav, visit, update, reset: () => setNav(empty) };
}
