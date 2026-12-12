export function materialShelfName(path: string, directory: string): string | null {
  const relative = path.slice(directory.length + 1);
  const separator = relative.indexOf("/");
  return separator >= 0 ? relative.slice(0, separator) : null;
}
