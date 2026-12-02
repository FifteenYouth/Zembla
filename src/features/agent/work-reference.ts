import type { WorkFolder } from "../../ipc/client";
import { isWritingFolder, type WorkspaceArea } from "../workspace/useWorkspaceFolder";

export interface Reference {
  path: string;
  directory: boolean;
  openable: boolean;
}

type Lookup = (value: string, infer?: boolean) => Reference | null;
const key = (value: string) => value.normalize("NFC").toLowerCase();
const leaf = (path: string) => path.split("/").at(-1) ?? path;
const fileEnding = /\.(?:md|markdown|json|txt|pdf|docx|csv|png|jpe?g|webp|svg)$/iu;

export function indexWorkReferences(folders: WorkFolder[] | null, area: WorkspaceArea): Lookup {
  const paths = new Map<string, Reference>();
  const names = new Map<string, Reference | null>();

  function add(path: string, directory: boolean, openable: boolean) {
    const entry = { path, directory, openable };
    paths.set(key(path), entry);
    const name = key(leaf(path));
    if (!names.has(name)) names.set(name, entry);
    else if (names.get(name)?.path !== path) names.set(name, null);
  }

  for (const folder of folders ?? []) {
    add(folder.directory, true, false);
    for (const path of folder.directories) add(path, true, false);
    for (const path of folder.files) {
      add(path, false, isWritingFolder(area) && folder.id === area && /\.md$/iu.test(path));
    }
  }

  return (value, infer = false) => {
    const candidate = value.trim().replaceAll("\\", "/");
    const directory = candidate.endsWith("/");
    const path = directory ? candidate.slice(0, -1) : candidate;
    if (
      path.includes(":") ||
      path.split("/").some((part) => !part || part === "." || part === "..")
    ) {
      return null;
    }
    const exact = paths.get(key(path));
    const known = exact ?? (!path.includes("/") ? names.get(key(path)) : null);
    if (known && (!directory || known.directory)) return known;
    if (infer && (directory || fileEnding.test(path))) return { path, directory, openable: false };
    return null;
  };
}

export interface ReferenceView {
  lookup: Lookup;
  onOpen: (path: string) => Promise<void>;
}
