import {
  SlidersHorizontal,
  BookOpen,
  Bot,
  ShieldCheck,
  HardDrive,
  Settings2,
  Check,
  Feather,
  Globe,
  Moon,
  Palette,
  Sun,
  X,
} from "lucide-react";
import { useRef, useEffect, useState, type RefObject } from "react";
import { zhCN } from "../../i18n/zh-CN";
import { usePreferences, useThemeStore } from "./store";
import { AgentSettings } from "./agent-settings";
import { ModelSettings } from "./model-settings";
import { WebSearchSettings } from "./web-search-settings";

import { GeneralPage, EditorPage, ProtectionPage, PrivacyPage } from "./preference-pages";
import {
  actionClass,
  openSettingsDialogEvent,
  type AgentSettingsSubtab,
  type OpenSettingsDialogDetail,
} from "./settings-controls";

const t = zhCN.settings;
export function WelcomeSettings() {
  const ref = useRef<HTMLDialogElement>(null);
  const [mounted, mount] = useState(false);
  useEffect(() => {
    if (mounted) ref.current?.showModal();
  }, [mounted]);
  return (
    <>
      <button
        type="button"
        className="absolute right-5 top-4 z-10 inline-flex items-center gap-2 rounded-md px-3 py-2 text-[13px] text-ink-soft hover:bg-bg-muted"
        onClick={() => {
          mount(true);
          ref.current?.showModal();
        }}
      >
        <Settings2 size={16} />
        {t.title}
      </button>
      {mounted && <SettingsDialog id="welcome-settings" dialogRef={ref} />}
    </>
  );
}

const sections = [
  {
    id: "general",
    label: t.general,
    Icon: SlidersHorizontal,
    subtitle: t.startup,
    Content: GeneralPage,
  },
  { id: "editor", label: t.writing, Icon: BookOpen, subtitle: t.editorHint, Content: EditorPage },
  {
    id: "protection",
    label: t.protection,
    Icon: HardDrive,
    subtitle: t.backupHint,
    Content: ProtectionPage,
  },
  {
    id: "model",
    label: t.modelHeading,
    Icon: Feather,
    subtitle: t.modelSubtitle,
    Content: ModelSettings,
  },
  {
    id: "agents",
    label: t.agentSectionHeading,
    Icon: Bot,
    subtitle: t.agentSectionSubtitle,
    Content: AgentSettings,
  },
  {
    id: "web_search",
    label: t.webSearchHeading,
    Icon: Globe,
    subtitle: t.webSearchSubtitle,
    Content: WebSearchSettings,
  },
  {
    id: "privacy",
    label: t.privacy,
    Icon: ShieldCheck,
    subtitle: t.privacyHint,
    Content: PrivacyPage,
  },
  {
    id: "palette",
    label: t.paletteHeading,
    Icon: Palette,
    subtitle: t.paletteNotice,
    Content: PaletteSettings,
  },
] as const;

const palettes = [
  { label: t.light, Icon: Sun, ids: ["apricot", "bamboo", "glacier"] },
  { label: t.dark, Icon: Moon, ids: ["ember", "lagoon", "iris"] },
] as const;

export function SettingsDialog({
  id,
  dialogRef,
}: {
  id: string;
  dialogRef: RefObject<HTMLDialogElement | null>;
}) {
  const [section, setSection] = useState<(typeof sections)[number]["id"]>(
    id === "welcome-settings" ? "general" : "model",
  );
  const [agentsMounted, setAgentsMounted] = useState(false);
  const [agentSubtab, setAgentSubtab] = useState<AgentSettingsSubtab>("persona");
  const [generation, reset] = useState(0);
  const pending = useRef<HTMLDialogElement>(null);
  const saving = usePreferences((s) => s.saving);
  function close() {
    const dialog = dialogRef.current;
    if (!dialog) return;
    dialog.querySelectorAll<HTMLInputElement>('input[type="password"]').forEach((field) => {
      field.value = "";
    });
    if (dialog.querySelector('[data-settings-busy="true"]') || saving) {
      dialog.showModal();
      return;
    }
    const unsaved = dialog.querySelector('[data-unsaved="true"]');
    if (unsaved) pending.current?.showModal();
  }
  const titleId = `${id}-title`;

  useEffect(() => {
    function handleOpen(event: Event) {
      const detail = (event as CustomEvent<OpenSettingsDialogDetail>).detail;
      if (detail?.section) {
        setSection(detail.section);
        if (detail.section === "agents") {
          setAgentsMounted(true);
          if (detail.subtab) setAgentSubtab(detail.subtab);
        }
      }
      if (dialogRef.current && !dialogRef.current.open) {
        dialogRef.current.showModal();
      }
    }
    window.addEventListener(openSettingsDialogEvent, handleOpen);
    return () => window.removeEventListener(openSettingsDialogEvent, handleOpen);
  }, [dialogRef]);

  return (
    <>
      <dialog
        data-settings=""
        onClose={(event) => {
          if (event.target === event.currentTarget) close();
        }}
        ref={dialogRef}
        id={id}
        aria-labelledby={titleId}
        onKeyDown={(event) => event.stopPropagation()}
        className="m-auto h-[644px] max-h-[calc(100dvh_-_3rem)] w-[calc(100%_-_3rem)] max-w-[948px] overflow-hidden rounded-xl border border-line bg-bg text-ink shadow-pop backdrop:bg-ink/35"
      >
        <button
          type="button"
          aria-label={t.close}
          title={t.close}
          disabled={saving}
          onClick={() => dialogRef.current?.close()}
          className="absolute top-5 right-5 grid size-8 place-items-center rounded-md text-ink-soft hover:bg-bg-muted hover:text-ink"
        >
          <X size={17} strokeWidth={1.5} aria-hidden="true" />
        </button>
        <div className="grid h-full min-h-0 grid-cols-[158px_minmax(0,1fr)]">
          <nav
            aria-label={t.categories}
            className="flex flex-col gap-1.5 overflow-y-auto border-r border-line bg-panel px-3 pt-6 pb-5"
          >
            <h2
              id={titleId}
              className="mb-5 px-3 font-serif text-[22px] font-semibold tracking-wider"
            >
              {t.title}
            </h2>
            {sections.map(({ id: sectionId, label, Icon }) => (
              <button
                key={sectionId}
                type="button"
                aria-current={sectionId === section ? "page" : undefined}
                aria-controls={`${id}-${sectionId}`}
                onClick={() => {
                  setSection(sectionId);
                  if (sectionId === "agents") setAgentsMounted(true);
                }}
                className="flex min-h-9 w-full items-center gap-2.5 rounded-sm px-3 py-1.5 text-left text-[13px] text-ink-soft hover:bg-row-hover hover:text-ink aria-[current=page]:bg-accent-soft aria-[current=page]:font-semibold aria-[current=page]:text-accent"
              >
                <Icon size={16} strokeWidth={1.5} aria-hidden="true" className="shrink-0" />
                {label}
              </button>
            ))}
            <div
              aria-hidden="true"
              className="mt-auto flex items-center gap-2 px-3 pt-4 text-ink-soft"
            >
              <span className="font-mark text-[15px] italic tracking-wider">{t.settingsMark}</span>
              <span className="h-px flex-1 bg-line" />
            </div>
          </nav>

          <div key={generation} className="min-h-0 min-w-0">
            {sections.map(({ id: sectionId, label, subtitle, Content }) => {
              const panelId = `${id}-${sectionId}`;
              return (
                <section
                  key={sectionId}
                  id={panelId}
                  aria-labelledby={`${panelId}-heading`}
                  hidden={sectionId !== section}
                  className="h-full min-h-0 flex-col px-7 pt-6 pb-6 not-[hidden]:flex"
                >
                  <div className="mb-5 shrink-0 pr-9">
                    <h3
                      id={`${panelId}-heading`}
                      className="font-serif text-[21px] leading-7 font-semibold tracking-wide"
                    >
                      {label}
                    </h3>
                    <p className="mt-1 text-[12px] text-ink-soft">{subtitle}</p>
                  </div>
                  {sectionId === "agents" ? (
                    agentsMounted && (
                      <AgentSettings
                        subtab={agentSubtab}
                        onSubtabChange={setAgentSubtab}
                      />
                    )
                  ) : (
                    (sectionId === section ||
                      sectionId === "model" ||
                      sectionId === "web_search") && <Content groupId={panelId} />
                  )}
                </section>
              );
            })}
          </div>
        </div>
      </dialog>
      <dialog
        data-pending-settings=""
        onKeyDown={(event) => event.stopPropagation()}
        ref={pending}
        aria-label={t.pendingTitle}
        className="m-auto max-w-sm rounded-xl border border-line bg-bg p-6 text-ink shadow-pop backdrop:bg-ink/35"
        onCancel={(e) => {
          e.preventDefault();
          pending.current?.close();
          dialogRef.current?.showModal();
        }}
      >
        <h3 className="font-serif text-lg font-semibold">{t.pendingTitle}</h3>
        <p className="my-4 text-[13px] leading-6 text-ink-soft">{t.pendingBody}</p>
        <div className="flex justify-end gap-2">
          <button
            className={actionClass}
            onClick={() => {
              pending.current?.close();
              setAgentsMounted(false);
              reset((v) => v + 1);
            }}
          >
            {t.discard}
          </button>
          <button
            className={actionClass + " text-accent"}
            onClick={() => {
              pending.current?.close();
              const target = dialogRef.current?.querySelector('[data-unsaved="true"]');
              const ownerId = target?.closest("section")?.id;
              setSection(
                ownerId === id + "-web_search"
                  ? "web_search"
                  : ownerId === id + "-agents"
                    ? "agents"
                    : "model",
              );
              dialogRef.current?.showModal();
            }}
          >
            {t.back}
          </button>
        </div>
      </dialog>
    </>
  );
}

function PaletteSettings({ groupId }: { groupId: string }) {
  const { theme, choose, saving, error } = useThemeStore();
  return (
    <div className="min-h-0 space-y-5 overflow-auto px-1 pb-1">
      <div
        role="radiogroup"
        aria-busy={saving}
        aria-labelledby={`${groupId}-heading`}
        className="space-y-4"
      >
        {palettes.map(({ label, Icon, ids }) => (
          <div key={label}>
            <h4 className="mb-2 flex items-center gap-2 text-[12px] font-medium text-ink-soft">
              <Icon size={14} strokeWidth={1.5} />
              {label}
              <span className="h-px flex-1 bg-line" />
            </h4>
            <div className="grid grid-cols-3 gap-3">
              {ids.map((id) => (
                <label className="min-w-0 cursor-pointer" key={id}>
                  <input
                    className="peer sr-only"
                    type="radio"
                    name={groupId}
                    value={id}
                    checked={theme === id}
                    onChange={() => void choose(id)}
                  />
                  <span className="block overflow-hidden rounded-lg border border-line hover:border-accent/60 peer-checked:border-accent peer-checked:ring-1 peer-checked:ring-accent peer-focus-visible:outline-2 peer-focus-visible:outline-offset-2 peer-focus-visible:outline-accent">
                    <span
                      aria-hidden="true"
                      data-theme={id}
                      className="flex h-[clamp(54px,10vh,82px)] bg-bg text-ink"
                    >
                      <span className="flex w-1/4 flex-col gap-1.5 border-r border-line bg-rail px-2 pt-3">
                        <span className="h-1 w-1/2 rounded-full bg-accent" />
                        <span className="h-1 w-full rounded-full bg-ink-faint/45" />
                        <span className="h-1 w-3/4 rounded-full bg-ink-faint/45" />
                      </span>
                      <span className="flex flex-1 flex-col justify-center gap-1.5 px-4">
                        <span className="font-serif text-[15px] leading-none">
                          {t.palettePreview}
                        </span>
                        <span className="h-[3px] w-full bg-ink/25" />
                        <span className="h-[3px] w-2/3 bg-ink/25" />
                      </span>
                    </span>
                    <span className="flex items-center justify-between border-t border-line px-3 py-1.5 text-[13px]">
                      {t.palettes[id]}
                      {theme === id && (
                        <Check size={15} className="text-accent" aria-hidden="true" />
                      )}
                    </span>
                  </span>
                </label>
              ))}
            </div>
          </div>
        ))}
      </div>
      <button
        type="button"
        className={actionClass}
        disabled={saving || theme === "apricot"}
        onClick={() => void choose("apricot")}
      >
        {t.resetTheme}
      </button>
      {error && (
        <p role="alert" className="text-danger">
          {error}
        </p>
      )}
      <div className="rounded-lg border border-line bg-panel px-6 py-4">
        <p className="mb-2 flex items-center gap-2 font-serif text-[17px] text-accent">
          <Feather size={15} />
          {t.palettePreview}
        </p>
        <p className="selectable font-[family-name:var(--font-body-serif)] text-[16px] leading-[1.9]">
          {t.paletteSample}
        </p>
      </div>
    </div>
  );
}
