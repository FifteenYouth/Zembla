import { Check, Feather, Globe, Moon, Palette, Sun, X } from "lucide-react";
import { useEffect, useState, type RefObject } from "react";
import { zhCN } from "../../i18n/zh-CN";
import { useThemeStore } from "./store";
import { ModelSettings } from "./model-settings";
import { WebSearchSettings } from "./web-search-settings";

const t = zhCN.settings;
export const openSettingsDialogEvent = "zembla-open-settings";

const sections = [
  { id: "model", label: t.modelHeading, Icon: Feather, Content: ModelSettings },
  { id: "web_search", label: t.webSearchHeading, Icon: Globe, Content: WebSearchSettings },
  { id: "palette", label: t.paletteHeading, Icon: Palette, Content: PaletteSettings },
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
  const [section, setSection] = useState<(typeof sections)[number]["id"]>("model");
  const titleId = `${id}-title`;

  useEffect(() => {
    function handleOpen(event: Event) {
      const detail = (event as CustomEvent<{ section?: (typeof sections)[number]["id"] }>).detail;
      if (detail?.section) {
        setSection(detail.section);
      }
      if (dialogRef.current && !dialogRef.current.open) {
        dialogRef.current.showModal();
      }
    }
    window.addEventListener(openSettingsDialogEvent, handleOpen);
    return () => window.removeEventListener(openSettingsDialogEvent, handleOpen);
  }, [dialogRef]);

  return (
    <dialog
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
              onClick={() => setSection(sectionId)}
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

        <div className="min-h-0 min-w-0">
          {sections.map(({ id: sectionId, label, Content }) => {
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
                  <p className="mt-1 text-[12px] text-ink-soft">
                    {sectionId === "palette"
                      ? t.paletteNotice
                      : sectionId === "web_search"
                        ? t.webSearchSubtitle
                        : t.modelSubtitle}
                  </p>
                </div>
                <Content groupId={panelId} />
              </section>
            );
          })}
        </div>
      </div>
    </dialog>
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
