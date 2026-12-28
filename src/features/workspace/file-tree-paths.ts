import type { WorkFileEntry, WorkFolder } from "../../ipc/client";

export function directoryKey(path: string) {
  return path.normalize("NFC").toLowerCase();
}

export function entryName(path: string) {
  return path.slice(path.lastIndexOf("/") + 1);
}

function parentPath(path: string) {
  return path.slice(0, Math.max(0, path.lastIndexOf("/")));
}

export function groupFileTreeEntries(
  folder: Pick<WorkFolder, "directory" | "files" | "directories">,
) {
  const children = new Map<string, WorkFileEntry[]>();
  const directories = new Set<string>();
  const rootPrefix = folder.directory ? `${directoryKey(folder.directory)}/` : "";

  function addEntry(path: string, isDir: boolean) {
    const key = directoryKey(parentPath(path));
    const siblings = children.get(key) ?? [];
    siblings.push({ path, is_dir: isDir });
    children.set(key, siblings);
  }

  function addDirectories(path: string) {
    let key = directoryKey(path);
    while (key && key.startsWith(rootPrefix) && !directories.has(key)) {
      directories.add(key);
      addEntry(path, true);
      path = parentPath(path);
      key = directoryKey(path);
    }
  }

  for (const path of folder.directories) addDirectories(path);
  for (const path of folder.files) {
    if (directoryKey(path).startsWith(rootPrefix)) addDirectories(parentPath(path));
  }
  for (const path of folder.files) {
    if (directoryKey(path).startsWith(rootPrefix)) addEntry(path, false);
  }
  return children;
}

export function childFolders(folder: WorkFolder | undefined, parent: string | null) {
  if (!folder) return [];
  return (
    groupFileTreeEntries(folder)
      .get(directoryKey(parent ?? folder.directory))
      ?.filter((item) => item.is_dir)
      .map((item) => item.path) ?? []
  );
}
