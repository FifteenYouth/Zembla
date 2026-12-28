import {
  SlidersHorizontal,
  Search,
  BookOpen,
  Bot,
  ShieldCheck,
  HardDrive,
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
  initialPage = "general",
}: {
  initialPage?: "general" | "model" | "palette";
  id: string;
  dialogRef: RefObject<HTMLDialogElement | null>;
}) {
  const [section, setSection] = useState<(typeof sections)[number]["id"]>(initialPage);
  const [query, setQuery] = useState("");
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
        setQuery("");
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
        className="preferences-window"
      >
        <nav aria-label={t.categories} className="preferences-nav">
          <div className="preferences-title">
            <button
              type="button"
              aria-label={t.close}
              title={t.close}
              disabled={saving}
              onClick={() => dialogRef.current?.close()}
            >
              <X size={9} />
            </button>
            <h2 id={titleId}>{t.title}</h2>
          </div>
          <label className="preferences-search">
            <Search size={14} />
            <input
              type="search"
              aria-label={t.settingsSearch}
              placeholder={t.settingsSearch}
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
          </label>
          <div className="preferences-links">
            {[
              [t.basicGroup, "general", "palette", "editor", "protection"],
              [t.assistantGroup, "model", "agents", "web_search"],
              [t.systemGroup, "privacy"],
            ].map(([group, ...ids]) => {
              const matches = ids.flatMap((key) =>
                sections.filter(
                  (item) => item.id === key && (item.label + item.subtitle).includes(query.trim()),
                ),
              );
              if (!matches.length) return null;
              return (
                <div key={group}>
                  <h4>{group}</h4>
                  {matches.map(({ id: sectionId, label, Icon }) => (
                    <button
                      type="button"
                      key={sectionId}
                      aria-current={sectionId === section ? "page" : undefined}
                      aria-controls={id + "-" + sectionId}
                      data-section={sectionId}
                      onClick={() => {
                        setSection(sectionId);
                        if (sectionId === "agents") setAgentsMounted(true);
                      }}
                    >
                      <span>
                        <Icon size={14} strokeWidth={1.85} />
                      </span>
                      {label}
                    </button>
                  ))}
                </div>
              );
            })}
            {!sections.some((item) => (item.label + item.subtitle).includes(query.trim())) && (
              <p>{t.noSetting}</p>
            )}
          </div>
        </nav>
        <div key={generation} className="preferences-content">
          {sections.map(({ id: sectionId, label, subtitle, Content }) => {
            const panelId = `${id}-${sectionId}`;
            return (
              <section
                key={sectionId}
                id={panelId}
                aria-labelledby={`${panelId}-heading`}
                hidden={sectionId !== section}
                className="preferences-page"
              >
                <div className="preferences-heading">
                  <h3 id={`${panelId}-heading`} className="preferences-label">
                    {label}
                  </h3>
                  <p className="mt-1 text-[12px] text-ink-soft">{subtitle}</p>
                </div>
                {sectionId === "agents"
                  ? agentsMounted && (
                      <AgentSettings subtab={agentSubtab} onSubtabChange={setAgentSubtab} />
                    )
                  : (sectionId === section ||
                      sectionId === "model" ||
                      sectionId === "web_search") && <Content groupId={panelId} />}
              </section>
            );
          })}
        </div>
      </dialog>
      <dialog
        data-pending-settings=""
        onKeyDown={(event) => event.stopPropagation()}
        ref={pending}
        aria-label={t.pendingTitle}
        className="studio-dialog max-w-sm"
        onCancel={(e) => {
          e.preventDefault();
          pending.current?.close();
          dialogRef.current?.showModal();
        }}
      >
        <h3>{t.pendingTitle}</h3>
        <p className="studio-dialog-desc">{t.pendingBody}</p>
        <div className="studio-dialog-actions">
          <button
            className="agent-btn"
            onClick={() => {
              pending.current?.close();
              setAgentsMounted(false);
              reset((v) => v + 1);
            }}
          >
            {t.discard}
          </button>
          <button
            className="agent-btn-primary"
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
    <div className="appearance-pane">
      <div role="radiogroup" aria-busy={saving} aria-labelledby={groupId + "-heading"}>
        {palettes.map(({ label, Icon, ids }) => (
          <div key={label}>
            <h4>
              <Icon size={14} />
              {label}
            </h4>
            <div className="appearance-choices">
              {ids.map((id) => (
                <label key={id}>
                  <input
                    className="sr-only"
                    type="radio"
                    name={groupId}
                    value={id}
                    checked={theme === id}
                    onChange={() => void choose(id)}
                  />
                  <span className="appearance-display" data-theme={id} aria-hidden="true">
                    <span>
                      <i />
                      <i />
                      <i />
                    </span>
                    <span />
                    <span>
                      <strong>Aa</strong>
                      <i />
                      <i />
                    </span>
                    <span />
                  </span>
                  <span className="appearance-name">
                    {t.palettes[id]}
                    {theme === id && <Check size={14} />}
                  </span>
                </label>
              ))}
            </div>
          </div>
        ))}
      </div>
      <div className="appearance-reset">
        <span role="status">{error}</span>
        <button
          type="button"
          className={actionClass}
          disabled={saving || theme === "apricot"}
          onClick={() => void choose("apricot")}
        >
          {t.resetTheme}
        </button>
      </div>
    </div>
  );
}
