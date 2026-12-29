import { open } from "@tauri-apps/plugin-dialog";
import { openUrl } from "@tauri-apps/plugin-opener";
import { useState, type ReactNode } from "react";
import { ExternalLink, FolderOpen, RefreshCw, RotateCcw } from "lucide-react";
import { zhCN } from "../../i18n/zh-CN";
import { defaults, fonts, usePreferences } from "./store";
import { useAppUpdater } from "./updater";
import { useEditorStore } from "../editor/store";
import { openAgentRequestLogs, type DesktopPreferences } from "../../ipc/client";
import { actionClass } from "./settings-controls";
import { BackupActions } from "./backup-actions";

const t = zhCN.settings;

const control = "rounded-md border border-line bg-bg px-2 py-1.5 text-[13px] text-ink";
export function Row({
  title,
  hint,
  children,
}: {
  title: string;
  hint?: string;
  children: ReactNode;
}) {
  return (
    <div className="preference-row">
      <div className="min-w-36 flex-1">
        <p className="text-[13px] font-medium">{title}</p>
        {hint && <p className="mt-1 text-xs leading-5 break-all text-ink-soft">{hint}</p>}
      </div>
      {children}
    </div>
  );
}
function Toggle({
  field,
  title,
  hint,
}: {
  field:
    | "reopen"
    | "remember"
    | "source"
    | "indent"
    | "focus"
    | "typewriter"
    | "shell"
    | "agent_request_logs"
    | "auto_update";
  title: string;
  hint?: string;
}) {
  const { prefs, update } = usePreferences();
  return (
    <Row title={title} {...(hint ? { hint } : {})}>
      <button
        type="button"
        role="switch"
        aria-label={title}
        aria-checked={prefs[field]}
        onClick={() => void update({ [field]: !prefs[field] })}
        className="h-5 w-9 rounded-full bg-ink-faint/50 p-0.5 aria-checked:bg-accent"
      >
        <span
          className={
            "block size-4 rounded-full bg-white shadow-sm transition-transform " +
            (prefs[field] ? "translate-x-4" : "")
          }
        />
      </button>
    </Row>
  );
}
function Range({
  field,
  title,
  min,
  max,
  step = 1,
  unit,
  scale = 1,
}: {
  field:
    "font_size" | "line_height" | "paragraph_gap" | "width" | "snapshot_minutes" | "save_delay";
  title: string;
  min: number;
  max: number;
  step?: number;
  unit: string;
  scale?: number;
}) {
  const { prefs, update } = usePreferences();
  return (
    <Row title={title}>
      <div className="flex items-center gap-2">
        <input
          type="range"
          aria-label={title}
          className="w-40 accent-accent"
          min={min}
          max={max}
          step={step}
          value={prefs[field]}
          onChange={(e) => void update({ [field]: e.currentTarget.valueAsNumber })}
        />
        <output className="w-16 text-right text-xs text-ink-soft tabular-nums">
          {prefs[field] / scale} {unit}
        </output>
      </div>
    </Row>
  );
}
function Directory({ backup = false }: { backup?: boolean }) {
  const { prefs, update } = usePreferences();
  const [error, setError] = useState("");
  const key = backup ? "backup_dir" : "parent_dir";
  const title = backup ? t.destination : t.parentDir;
  async function choose() {
    try {
      setError("");
      const path = await open({
        directory: true,
        multiple: false,
        title,
        ...(prefs[key] ? { defaultPath: prefs[key] } : {}),
      });
      if (typeof path === "string") await update({ [key]: path });
    } catch {
      setError(t.failed);
    }
  }
  return (
    <Row title={title} hint={error || prefs[key] || (backup ? t.noBackupDir : t.noDir)}>
      <div className="flex gap-2">
        {prefs[key] && (
          <button
            className={actionClass}
            onClick={() =>
              void update(backup ? { backup_dir: "", backup_minutes: 0 } : { parent_dir: "" })
            }
          >
            {t.clearDir}
          </button>
        )}
        <button className={actionClass} onClick={() => void choose()}>
          <FolderOpen size={14} />
          {t.chooseDir}
        </button>
      </div>
    </Row>
  );
}
const keys = {
  general: ["reopen", "remember", "parent_dir"],
  updates: ["auto_update"],
  editor: [
    "font",
    "font_size",
    "line_height",
    "paragraph_gap",
    "width",
    "indent",
    "source",
    "focus",
    "typewriter",
  ],
  protection: ["save_delay", "snapshot_minutes", "backup_dir", "backup_minutes"],
  privacy: ["shell", "agent_request_logs"],
} as const satisfies Record<string, readonly (keyof DesktopPreferences)[]>;
type Page = keyof typeof keys;
function PreferencePage({ page, children }: { page: Page; children: ReactNode }) {
  const { prefs, update, error, saving, loadFailed, initialize } = usePreferences();
  const reset = () => update(Object.fromEntries(keys[page].map((key) => [key, defaults[key]])));
  return (
    <>
      <fieldset disabled={loadFailed} className="preference-groups">
        {children}
      </fieldset>
      <div className="preference-foot">
        <span role="status" className={"text-xs " + (error ? "text-danger" : "text-ink-soft")}>
          {error || (saving ? t.saving : t.instant)}
        </span>
        {loadFailed ? (
          <button className={actionClass} onClick={() => void initialize()}>
            {zhCN.workFolders.retry}
          </button>
        ) : (
          <button
            className={actionClass}
            title={t.resetHint}
            disabled={saving || keys[page].every((key) => prefs[key] === defaults[key])}
            onClick={() => void reset()}
          >
            <RotateCcw size={13} />
            {t.reset}
          </button>
        )}
      </div>
    </>
  );
}
function UpdateRow() {
  const {
    currentVersion,
    status,
    latestVersion,
    releaseUrl,
    error,
    applying,
    checkAndStageUpdate,
    applyUpdateNow,
  } = useAppUpdater();
  const busy = status === "checking" || status === "downloading" || applying;
  const hint =
    error ||
    (status === "checking"
      ? t.updateChecking
      : status === "up_to_date"
        ? t.updateUpToDate
        : status === "downloading"
          ? t.updateDownloading(latestVersion)
          : status === "ready"
            ? t.updateReady(latestVersion)
            : status === "manual"
              ? t.updateManual(latestVersion)
              : currentVersion
                ? t.appVersion(currentVersion)
                : t.appVersionPending);
  return (
    <Row title={t.updateTitle} hint={hint}>
      <div className="flex flex-wrap items-center gap-2">
        {status === "ready" && (
          <button
            type="button"
            disabled={applying}
            className={actionClass}
            onClick={() => {
              void applyUpdateNow(async () => {
                const editor = useEditorStore.getState();
                return editor.dirty ? editor.saveCurrent("manual") : true;
              });
            }}
          >
            {applying ? t.updateApplying : t.updateApplyNow}
          </button>
        )}
        {status === "manual" && releaseUrl && (
          <button
            type="button"
            className={actionClass}
            onClick={() => void openUrl(releaseUrl).catch(() => undefined)}
          >
            <ExternalLink size={14} />
            {t.updateOpenRelease}
          </button>
        )}
        <button
          type="button"
          disabled={busy}
          className={actionClass}
          onClick={() => void checkAndStageUpdate(false)}
        >
          <RefreshCw size={14} className={busy ? "motion-safe:animate-spin" : undefined} />
          {t.updateCheck}
        </button>
      </div>
    </Row>
  );
}

export function GeneralPage() {
  return (
    <PreferencePage page="general">
      <div className="preference-group">
        <div data-pref-row="reopen">
          <Toggle field="reopen" title={t.reopen} hint={t.reopenHint} />
        </div>
        <div data-pref-row="remember">
          <Toggle field="remember" title={t.remember} hint={t.rememberHint} />
        </div>
        <div data-pref-row="parent_dir">
          <Directory />
        </div>
      </div>
    </PreferencePage>
  );
}

export function UpdatesPage() {
  return (
    <PreferencePage page="updates">
      <div className="preference-group">
        <div data-pref-row="auto_update">
          <Toggle field="auto_update" title={t.autoUpdate} hint={t.autoUpdateHint} />
        </div>
        <div data-pref-row="update_check">
          <UpdateRow />
        </div>
      </div>
    </PreferencePage>
  );
}
export function EditorPage() {
  const { prefs: p, update } = usePreferences();
  return (
    <PreferencePage page="editor">
      <div className="sticky top-0 z-10 rounded-lg border border-line bg-panel px-5 py-3 shadow-sm">
        <p className="mb-1 text-xs text-accent">{t.preview}</p>
        <div
          className="mx-auto max-h-32 overflow-auto"
          style={{
            fontFamily: fonts[p.font],
            fontSize: p.font_size,
            lineHeight: p.line_height / 100,
            textIndent: p.indent ? "2em" : 0,
            maxWidth: p.width + "ch",
          }}
        >
          <p style={{ marginBottom: p.paragraph_gap / 10 + "em" }}>{t.paletteSample}</p>
          <p>{t.previewText}</p>
        </div>
      </div>
      <div className="preference-group">
        <Row title={t.font} hint={t.fontHint}>
          <select
            aria-label={t.font}
            className={control}
            value={p.font}
            onChange={(e) =>
              void update({ font: e.currentTarget.value as DesktopPreferences["font"] })
            }
          >
            {Object.entries(t.fonts).map(([key, label]) => (
              <option key={key} value={key}>
                {label}
              </option>
            ))}
          </select>
        </Row>
        <Range field="font_size" title={t.size} min={14} max={22} unit="px" />
        <Range
          field="line_height"
          title={t.lineHeight}
          min={130}
          max={260}
          step={5}
          scale={100}
          unit=""
        />
        <Range field="paragraph_gap" title={t.gap} min={0} max={30} scale={10} unit="em" />
        <Range field="width" title={t.width} min={40} max={100} step={2} unit="ch" />
      </div>
      <div className="preference-group">
        <Toggle field="indent" title={t.indent} />
        <Toggle field="source" title={t.source} hint={t.sourceHint} />
        <Toggle field="focus" title={t.focus} />
        <Toggle field="typewriter" title={t.typewriter} hint={t.typeHint} />
      </div>
    </PreferencePage>
  );
}
export function ProtectionPage() {
  const { prefs, update, work } = usePreferences();
  return (
    <PreferencePage page="protection">
      <Range
        field="save_delay"
        title={t.autosave}
        min={500}
        max={10000}
        step={500}
        scale={1000}
        unit={t.seconds}
      />
      <Range
        field="snapshot_minutes"
        title={t.snapshotInterval}
        min={1}
        max={60}
        unit={t.minutes}
      />
      <h4 className="mt-5 text-[14px] font-semibold text-ink">{t.local}</h4>
      {work ? (
        <BackupActions key={work.path} work={work} />
      ) : (
        <p className="my-3 text-xs text-ink-soft">{t.openFirst}</p>
      )}
      <h4 className="mt-5 text-[14px] font-semibold text-ink">{t.external}</h4>
      <p className="mt-1 text-xs leading-5 text-ink-soft">{t.backupDetails}</p>
      <Directory backup />
      <Row title={t.backupInterval}>
        <select
          aria-label={t.backupInterval}
          className={control}
          disabled={!prefs.backup_dir}
          value={prefs.backup_minutes}
          onChange={(e) => void update({ backup_minutes: Number(e.currentTarget.value) })}
        >
          {[0, 15, 30, 60, 180, 360].map((n) => (
            <option key={n} value={n}>
              {n ? n + " " + t.minutes : t.off}
            </option>
          ))}
        </select>
      </Row>
    </PreferencePage>
  );
}
export function PrivacyPage({
  extraRows,
}: {
  extraRows?: ReactNode;
}) {
  const [logError, setLogError] = useState("");
  async function openLogs() {
    setLogError("");
    try {
      await openAgentRequestLogs();
    } catch {
      setLogError(t.requestLogsOpenFailed);
    }
  }
  return (
    <PreferencePage page="privacy">
      <div className="preference-group">
        <div data-pref-row="shell">
          <Toggle field="shell" title={t.shell} hint={t.shellHint} />
        </div>
        <div data-pref-row="agent_request_logs">
          <Toggle field="agent_request_logs" title={t.requestLogs} hint={t.requestLogsHint} />
        </div>
        <div data-pref-row="request_logs_folder">
          <Row title={t.requestLogsFolder} hint={logError || t.requestLogsRetention}>
            <button type="button" className={actionClass} onClick={() => void openLogs()}>
              <FolderOpen size={14} aria-hidden="true" />
              {t.requestLogsOpen}
            </button>
          </Row>
        </div>
        {extraRows}
      </div>
    </PreferencePage>
  );
}
