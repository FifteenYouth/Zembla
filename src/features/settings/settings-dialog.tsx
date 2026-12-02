import { Cpu, Palette, X } from "lucide-react";
import { useState, type RefObject } from "react";
import { zhCN } from "../../i18n/zh-CN";

const t = zhCN.settings;

const sections = [
  { id: "model", label: t.modelHeading, Icon: Cpu, Content: ModelSettings },
  { id: "palette", label: t.paletteHeading, Icon: Palette, Content: PaletteSettings },
] as const;

const palettes = [
  { id: "warm", swatch: "bg-accent", preview: "border-line bg-bg-subtle text-ink" },
  { id: "cool", swatch: "bg-slate-600", preview: "border-slate-300 bg-slate-100 text-slate-900" },
  { id: "dark", swatch: "bg-amber-400", preview: "border-stone-700 bg-stone-900 text-stone-100" },
] as const;

const controlClass = "h-9 w-full rounded-sm border border-line bg-bg px-2.5 text-[13px] text-ink";

export function SettingsDialog({
  id,
  dialogRef,
}: {
  id: string;
  dialogRef: RefObject<HTMLDialogElement | null>;
}) {
  const [section, setSection] = useState<(typeof sections)[number]["id"]>("model");
  const titleId = `${id}-title`;
  const descriptionId = `${id}-description`;

  return (
    <dialog
      ref={dialogRef}
      id={id}
      aria-labelledby={titleId}
      aria-describedby={descriptionId}
      onKeyDown={(event) => event.stopPropagation()}
      className="m-auto h-[720px] max-h-[calc(100dvh_-_3rem)] w-[calc(100%_-_3rem)] max-w-[1080px] flex-col overflow-hidden rounded-[10px] border border-line bg-bg text-ink shadow-pop backdrop:bg-ink/35 open:flex"
    >
      <header className="flex shrink-0 items-start justify-between gap-4 border-b border-line bg-bg px-6 py-4">
        <div>
          <h2 id={titleId} className="text-[18px] font-semibold">
            {t.title}
          </h2>
          <p id={descriptionId} className="mt-1 text-[12px] text-ink-soft">
            {t.sampleNotice}
          </p>
        </div>
        <button
          type="button"
          aria-label={t.close}
          title={t.close}
          onClick={() => dialogRef.current?.close()}
          className="flex h-7 w-7 shrink-0 items-center justify-center rounded-sm text-ink-soft hover:bg-bg-muted hover:text-ink"
        >
          <X size={16} strokeWidth={1.5} aria-hidden="true" />
        </button>
      </header>

      <div className="grid min-h-0 flex-1 grid-cols-[clamp(9rem,21vw,13rem)_minmax(0,1fr)]">
        <nav
          aria-label={t.categories}
          className="space-y-1 overflow-y-auto border-r border-line bg-panel px-3 py-5"
        >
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
        </nav>

        <div className="min-w-0 overflow-y-auto">
          {sections.map(({ id: sectionId, label, Content }) => {
            const panelId = `${id}-${sectionId}`;
            return (
              <section
                key={sectionId}
                id={panelId}
                aria-labelledby={`${panelId}-heading`}
                hidden={sectionId !== section}
                className="max-w-[780px] px-8 py-7"
              >
                <h3 id={`${panelId}-heading`} className="mb-5 text-[16px] font-semibold">
                  {label}
                </h3>
                <Content groupId={panelId} />
              </section>
            );
          })}
        </div>
      </div>
    </dialog>
  );
}

function ModelSettings() {
  return (
    <div className="grid gap-4 md:grid-cols-2">
      <label className="grid min-w-0 gap-1.5 text-[12px] text-ink-soft">
        {t.provider}
        <select name="provider" className={controlClass} defaultValue="compatible">
          <option value="compatible">{t.compatibleProvider}</option>
          <option value="local">{t.localProvider}</option>
        </select>
      </label>
      <label className="grid min-w-0 gap-1.5 text-[12px] text-ink-soft">
        {t.modelName}
        <input name="model" className={controlClass} placeholder="demo-model" />
      </label>
      <label className="grid min-w-0 gap-1.5 text-[12px] text-ink-soft md:col-span-2">
        {t.endpoint}
        <input
          name="endpoint"
          type="url"
          className={controlClass}
          placeholder="https://example.com/v1"
        />
      </label>
    </div>
  );
}

function PaletteSettings({ groupId }: { groupId: string }) {
  const [palette, setPalette] = useState<(typeof palettes)[number]>(palettes[0]);

  return (
    <>
      <div
        role="radiogroup"
        aria-labelledby={`${groupId}-heading`}
        className="grid grid-cols-3 gap-2.5"
      >
        {palettes.map((option) => (
          <label key={option.id} className="min-w-0 cursor-pointer">
            <input
              type="radio"
              name={groupId}
              value={option.id}
              checked={palette.id === option.id}
              onChange={() => setPalette(option)}
              className="peer sr-only"
            />
            <span className="flex items-center gap-2 rounded-sm border border-line px-2.5 py-2 text-[12px] text-ink-soft hover:bg-bg-subtle peer-checked:border-accent peer-checked:bg-accent-soft peer-checked:text-ink peer-focus-visible:outline-2 peer-focus-visible:outline-offset-2 peer-focus-visible:outline-accent">
              <span aria-hidden="true" className={`size-3 shrink-0 rounded-full ${option.swatch}`} />
              {t.palettes[option.id]}
            </span>
          </label>
        ))}
      </div>
      <div className={`mt-3 rounded-[8px] border px-4 py-3 ${palette.preview}`}>
        <p className="font-serif text-[14px] font-medium">{t.palettePreview}</p>
        <div aria-hidden="true" className="mt-2 flex gap-1.5">
          <span className={`h-1 w-7 rounded-full ${palette.swatch}`} />
          <span className="h-1 w-20 rounded-full bg-current opacity-20" />
        </div>
      </div>
    </>
  );
}
