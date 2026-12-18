import { useState } from "react";
import type { OrganizeMove, WorkFolder } from "../../ipc/client";
import { zhCN } from "../../i18n/zh-CN";
import { organizerTargets, type Organization, type OrganizeGroup } from "./organize";

const t = zhCN.agent.organize;
const button = "rounded-md border border-line px-2.5 py-1.5 hover:bg-bg-muted disabled:opacity-50";
const primary = "rounded-md bg-accent px-3 py-1.5 text-white hover:opacity-90 disabled:opacity-50";

export function OrganizePanel({
  plan,
  folders,
  busy,
  onChange,
  onRevise,
  onConfirm,
}: {
  plan: Organization;
  folders: WorkFolder[];
  busy: boolean;
  onChange: (next: Organization | null) => void;
  onRevise: () => void;
  onConfirm: (moves: OrganizeMove[]) => void;
}) {
  const [preview, setPreview] = useState<OrganizeMove[] | null>(null);
  function update(index: number, change: Partial<OrganizeGroup>) {
    onChange({
      ...plan,
      groups: plan.groups.map((g, i) => (i === index ? { ...g, ...change } : g)),
    });
  }
  function split(index: number) {
    onChange({
      ...plan,
      groups: plan.groups.flatMap((group, i) =>
        i !== index
          ? [group]
          : group.files.map((file) => ({
              ...group,
              files: [{ ...file, excluded: false }],
              reason: file.reason,
              target: file.excluded ? ("skip" as const) : group.target,
            })),
      ),
    });
  }
  const targets = new Set<string>();
  const moves: OrganizeMove[] = [];
  let invalid = false;
  for (const group of plan.groups) {
    if (group.target === "skip") continue;
    const directory = folders.find((item) => item.id === group.target)?.directory;
    const sub = group.subfolder ?? group.directory;
    if (
      !directory ||
      (sub &&
        sub
          .split("/")
          .some((part) => !part.trim() || part.startsWith(".") || /[\\:*?"<>|]|[. ]$/.test(part)))
    ) {
      invalid = true;
      continue;
    }
    for (const file of group.files) {
      if (file.excluded) continue;
      const destination = [directory, sub, file.path.split("/").at(-1)].filter(Boolean).join("/");
      const key = destination.normalize().toLowerCase();
      if (targets.has(key)) invalid = true;
      targets.add(key);
      moves.push({ source: file.path, base_hash: file.base_hash, destination });
    }
  }

  return (
    <section
      aria-label={t.title}
      className="my-2 rounded-lg border border-line bg-bg-subtle p-3 text-[12.5px]"
    >
      <h3 className="font-semibold">{preview ? t.preview : t.title}</h3>
      <p className="mt-1 text-ink-soft">{preview ? t.warning : t.rules}</p>
      {!preview && plan.omitted > 0 && (
        <p className="mt-1 text-ink-soft">{t.omitted(plan.omitted)}</p>
      )}
      <div className="my-2 max-h-[36vh] divide-y divide-line overflow-y-auto">
        {preview
          ? preview.map((move) => (
              <div key={move.source} className="py-2 wrap-anywhere">
                <div className="text-ink-soft">{move.source}</div>
                <div className="text-accent">→ {move.destination}</div>
              </div>
            ))
          : plan.groups.map((group, i) => {
              const name = group.files.length === 1 ? group.files[0]?.path : group.directory;
              const markdown = group.files.every((f) => /\.md$/i.test(f.path));
              return (
                <fieldset key={group.files[0]?.path} disabled={busy} className="space-y-1.5 py-2">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-medium wrap-anywhere">{name}</span>
                    <select
                      aria-label={t.target + " · " + name}
                      value={group.target}
                      className="rounded border border-line bg-bg px-2 py-1"
                      onChange={(e) =>
                        update(i, {
                          target: organizerTargets.find((id) => id === e.target.value) ?? "skip",
                        })
                      }
                    >
                      <option value="skip">{t.skip}</option>
                      {organizerTargets
                        .filter((id) => markdown || id === "material")
                        .map((id) => (
                          <option key={id} value={id}>
                            {zhCN.workFolders.folders[id]}
                          </option>
                        ))}
                    </select>
                  </div>
                  {group.reason && <p className="text-ink-soft">{group.reason}</p>}
                  {group.target !== "skip" && (
                    <label className="flex items-center gap-2">
                      <span className="shrink-0 text-ink-soft">{t.subfolder}</span>
                      <input
                        className="min-w-0 flex-1 rounded border border-line bg-bg px-2 py-1"
                        placeholder={t.direct}
                        value={group.subfolder ?? group.directory}
                        onChange={(e) => update(i, { subfolder: e.target.value })}
                      />
                    </label>
                  )}
                  {group.files.length > 1 && (
                    <details open={group.files.length <= 4}>
                      <summary className="cursor-pointer text-ink-soft">
                        {t.count(group.files.length)}
                      </summary>
                      <button
                        type="button"
                        className="my-1 text-accent hover:underline"
                        onClick={() => split(i)}
                      >
                        {t.split}
                      </button>
                      {group.files.map((file) => (
                        <label
                          key={file.path}
                          className="flex items-center gap-2 py-1 wrap-anywhere"
                        >
                          <input
                            type="checkbox"
                            checked={!file.excluded}
                            onChange={() =>
                              update(i, {
                                files: group.files.map((f) =>
                                  f === file ? { ...f, excluded: !f.excluded } : f,
                                ),
                              })
                            }
                          />
                          <span>
                            {file.path}
                            <span className="block text-ink-soft">{file.reason}</span>
                          </span>
                        </label>
                      ))}
                    </details>
                  )}
                </fieldset>
              );
            })}
      </div>
      {invalid && (
        <p role="alert" className="text-danger">
          {t.invalid}
        </p>
      )}
      <div className="flex flex-wrap justify-end gap-2">
        <button type="button" className={button} disabled={busy} onClick={() => onChange(null)}>
          {t.cancel}
        </button>
        {preview ? (
          <>
            <button
              type="button"
              className={button}
              disabled={busy}
              onClick={() => setPreview(null)}
            >
              {t.edit}
            </button>
            <button
              type="button"
              className={primary}
              disabled={busy || invalid}
              onClick={() => onConfirm(preview)}
            >
              {t.confirm(preview.length)}
            </button>
          </>
        ) : (
          <>
            <button type="button" className={button} disabled={busy} onClick={onRevise}>
              {t.revise}
            </button>
            <button
              type="button"
              className={primary}
              disabled={busy || invalid || !moves.length}
              onClick={() => setPreview(moves)}
            >
              {t.preview}
            </button>
          </>
        )}
      </div>
    </section>
  );
}
