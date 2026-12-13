export function categoryForEntry(path: string) {
  return path.split("/").at(-2) ?? "";
}
