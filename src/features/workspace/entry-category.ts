const tones = [
  { tint: "bg-violet-500/12", mark: "bg-violet-500", edge: "border-violet-500/35" },
  { tint: "bg-emerald-500/12", mark: "bg-emerald-500", edge: "border-emerald-500/35" },
  { tint: "bg-amber-500/12", mark: "bg-amber-500", edge: "border-amber-500/35" },
  { tint: "bg-sky-500/12", mark: "bg-sky-500", edge: "border-sky-500/35" },
  { tint: "bg-rose-500/12", mark: "bg-rose-500", edge: "border-rose-500/35" },
  { tint: "bg-indigo-500/12", mark: "bg-indigo-500", edge: "border-indigo-500/35" },
] as const;

export function categoryForEntry(path: string) {
  return path.split("/").at(-2) ?? "";
}

export function categoryTone(category: string) {
  const key = category.normalize("NFC");
  if (!key) return { tint: "bg-bg-muted", mark: "bg-ink-faint", edge: "border-line" };
  if (key === "人物") return tones[0];
  if (key === "地点") return tones[1];
  const hash = Array.from(key).reduce((value, char) => (value * 31 + char.charCodeAt(0)) >>> 0, 0);
  return tones[2 + hash % (tones.length - 2)] ?? tones[2];
}
