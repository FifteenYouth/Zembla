import { useEffect, useMemo, useRef, useState } from "react";
import { Search, FileText } from "lucide-react";
import { zhCN } from "../../i18n/zh-CN";
import { entryName } from "./file-tree-paths";

const t = zhCN.studio;
export function QuickOpen({
  files,
  open,
  close,
}: {
  files: string[];
  open: (path: string) => void;
  close: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [query, setQuery] = useState("");
  const [index, setIndex] = useState(0);
  const results = useMemo(() => {
    const parts = query.toLowerCase().trim().split(/\s+/);
    return files.filter((p) => parts.every((word) => p.toLowerCase().includes(word))).slice(0, 100);
  }, [files, query]);
  useEffect(() => {
    dialog.current?.showModal();
  }, []);
  useEffect(() => {
    dialog.current?.querySelector('[aria-selected="true"]')?.scrollIntoView?.({ block: "nearest" });
  }, [index, query]);
  function choose(path: string) {
    close();
    open(path);
  }
  return (
    <dialog
      className="quick-open studio-popover"
      ref={dialog}
      aria-label={t.search}
      onCancel={close}
      onClick={(e) => {
        if (e.target === e.currentTarget) close();
      }}
    >
      <label>
        <Search size={16} />
        <input
          autoFocus
          placeholder={t.quickOpen}
          aria-label={t.search}
          value={query}
          onChange={(e) => {
            setQuery(e.target.value);
            setIndex(0);
          }}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing || e.keyCode === 229 || !results.length) return;
            if (e.key === "Enter" && results[index]) choose(results[index]);
            else if (e.key === "ArrowDown" || e.key === "ArrowUp") {
              e.preventDefault();
              setIndex(
                (index + (e.key === "ArrowDown" ? 1 : -1) + results.length) % results.length,
              );
            }
          }}
        />
      </label>
      <div role="listbox" aria-label={t.documents}>
        {results.map((file, i) => (
          <button
            key={file}
            role="option"
            aria-selected={i === index}
            onClick={() => choose(file)}
            title={file}
          >
            <FileText size={14} />
            <span>{entryName(file)}</span>
            <small>{file}</small>
          </button>
        ))}
        {!results.length && <p>{t.agentRight.noMatch}</p>}
      </div>
    </dialog>
  );
}
