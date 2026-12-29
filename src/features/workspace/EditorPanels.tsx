import { useEffect, useRef, useState } from "react";
import { Search, X } from "lucide-react";
import { zhCN } from "../../i18n/zh-CN";
import {
  agentCancelCommand,
  agentRunCommand,
  agentSearchText,
  type AgentSearchResult,
} from "../../ipc/client";
import { usePreferences } from "../settings/store";
import { useEditorStore } from "../editor/store";
import { useDesk } from "../harness/desk-run";
const t = zhCN.desk;

export function SearchPane({
  workId,
  open,
}: {
  workId: string;
  open: (path: string, line: number) => void;
}) {
  const [query, set] = useState("");
  const [result, show] = useState<AgentSearchResult>();
  const [error, fail] = useState("");
  useEffect(() => {
    let live = true;
    const timer = setTimeout(() => {
      if (query.trim())
        void agentSearchText(workId, "manuscript", query.trim(), false, false, null, 100)
          .then((v) => {
            if (live) show(v);
          })
          .catch((e) => {
            if (live) fail(String(e));
          });
    }, 250);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [query, workId]);
  return (
    <aside className="wb-nav wb-search">
      <h4>{t.searchAll}</h4>
      <label>
        <Search size={14} />
        <input
          autoFocus
          value={query}
          placeholder={t.searchText}
          onChange={(e) => {
            set(e.target.value);
            show(undefined);
            fail("");
          }}
        />
      </label>
      {error && <p role="alert">{error}</p>}
      {result && (
        <>
          <small>
            {result.total_matches} {t.results} {result.truncated && t.limit}
          </small>
          {result.matches.map((m, i) => (
            <button key={i} onClick={() => open(m.path, m.line)}>
              <b>
                {m.path.split("/").at(-1)} · {m.line}
              </b>
              <span>{m.snippet}</span>
            </button>
          ))}
        </>
      )}
    </aside>
  );
}

export function BottomPanel({
  workId,
  close,
  settings,
  hidden,
  readOnly,
}: {
  workId: string;
  close: () => void;
  settings: () => void;
  hidden: boolean;
  readOnly: boolean;
}) {
  const [tab, select] = useState<"terminal" | "problems" | "outputPanel" | "logs">("terminal");
  const [command, type] = useState("");
  const [lines, log] = useState<string[]>([]);
  const [run, setRun] = useState("");
  const ref = useRef("");
  const allowed = usePreferences((s) => s.prefs.shell);
  const error = useEditorStore((s) => s.error || s.conflictMessage);
  const jobs = useDesk((s) => s.tickets);
  useEffect(
    () => () => {
      if (ref.current) void agentCancelCommand(ref.current).catch(() => {});
    },
    [],
  );
  async function submit() {
    if (!command.trim() || ref.current || !allowed || readOnly) return;
    const id = crypto.randomUUID();
    ref.current = id;
    setRun(id);
    type("");
    log((l) => [...l, "› " + command]);
    try {
      const result = await agentRunCommand(workId, "manuscript", command, null, 60, id);
      log((l) =>
        [
          ...l,
          result.stdout,
          result.stderr,
          result.cancelled
            ? t.cancelled
            : result.timed_out
              ? zhCN.desk.failed
              : "↳ " + (result.exit_code ?? "—"),
          result.truncated ? "…" : "",
        ]
          .filter(Boolean)
          .slice(-150),
      );
    } catch (e) {
      log((l) => [...l, String(e)]);
    } finally {
      ref.current = "";
      setRun("");
    }
  }
  return (
    <section className="wb-terminal" hidden={hidden}>
      <header>
        {(["terminal", "problems", "outputPanel", "logs"] as const).map((k) => (
          <button key={k} aria-pressed={k === tab} onClick={() => select(k)}>
            {t[k]}
          </button>
        ))}
        <button title={t.closePanel} onClick={close}>
          <X size={14} />
        </button>
      </header>
      <pre className="selectable">
        {tab === "problems"
          ? error || t.noIssues
          : tab === "logs"
            ? Object.values(jobs)
                .filter((j) => j.req.workId === workId)
                .map((j) => [j.goal, t[j.state], j.error].join(" "))
                .join("\n") || t.noHistory
            : lines.join("\n") || t.noOutput}
      </pre>
      {tab === "terminal" &&
        (readOnly ? (
          <p>{t.blocked}</p>
        ) : !allowed ? (
          <button onClick={settings}>{t.shellOff}</button>
        ) : (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void submit();
            }}
          >
            <span>›</span>
            <input value={command} onChange={(e) => type(e.target.value)} placeholder={t.command} />
            {run ? (
              <button key="stop" type="button" onClick={() => void agentCancelCommand(run)}>
                {t.stop}
              </button>
            ) : (
              <button key="go" disabled={!command.trim()}>
                {t.run}
              </button>
            )}
          </form>
        ))}
    </section>
  );
}
