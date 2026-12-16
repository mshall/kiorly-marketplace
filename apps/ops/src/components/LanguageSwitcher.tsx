import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Languages } from "lucide-react";
import { Button } from "@/components/ui/button";
import { heldCount, selectableLocales, setLanguage } from "@/i18n";
import { LOCALE_AUTONYMS, LOCALE_DIR, toLocaleId, type LocaleId } from "@/i18n/contract";

/** Localised "<Autonym> selected" announcement, spoken in the new language. */
const SELECTED: Record<LocaleId, (name: string) => string> = {
  ar: (n) => `تم اختيار ${n}`,
  en: (n) => `${n} selected`,
  fr: (n) => `${n} sélectionné`,
  es: (n) => `${n} seleccionado`,
};
const LABEL: Record<LocaleId, string> = { ar: "اللغة", en: "Language", fr: "Langue", es: "Idioma" };

/**
 * Language switcher (KIORLY_I18N_FR_ES, DESIGN_RULES): four autonyms in fixed order, never a flag, for every signed-in role and the sign-in surfaces.
 * It changes the language only. It does not read or write roles, permissions, market, workplace, approvals, filters, routes or scope (L09).
 * While only Arabic and English are selectable it renders the original one-button toggle, so existing flows are unchanged.
 */
export function LanguageSwitcher({ className }: { className?: string }) {
  const { i18n } = useTranslation();
  const current: LocaleId = toLocaleId(i18n.language) ?? "en";
  const options = selectableLocales();
  const [open, setOpen] = useState(false);
  const [live, setLive] = useState("");
  const trigger = useRef<HTMLButtonElement>(null);
  const items = useRef<Array<HTMLButtonElement | null>>([]);

  useEffect(() => { if (open) items.current[Math.max(0, options.indexOf(current))]?.focus(); }, [open]); // eslint-disable-line react-hooks/exhaustive-deps

  const choose = async (id: LocaleId) => {
    setOpen(false);
    await setLanguage(id);
    setLive(SELECTED[id](LOCALE_AUTONYMS[id]));
    trigger.current?.focus();
  };

  const liveRegion = <span role="status" aria-live="polite" className="sr-only" data-testid="lang-live">{live}</span>;

  if (options.length <= 2) {
    const next: LocaleId = current === "ar" ? "en" : "ar";
    return (
      <>
        <Button ref={trigger} variant="ghost" size="sm" className={className} onClick={() => void choose(next)} data-testid="lang-toggle"><Languages aria-hidden="true" /><span lang={next} dir={LOCALE_DIR[next]}>{LOCALE_AUTONYMS[next]}</span></Button>
        {liveRegion}
      </>
    );
  }

  const onKey = (e: React.KeyboardEvent, i: number) => {
    const move = (n: number) => { e.preventDefault(); items.current[(n + options.length) % options.length]?.focus(); };
    if (e.key === "ArrowDown" || e.key === "ArrowRight") move(i + 1);
    else if (e.key === "ArrowUp" || e.key === "ArrowLeft") move(i - 1);
    else if (e.key === "Home") move(0);
    else if (e.key === "End") move(options.length - 1);
    else if (e.key === "Escape") { e.preventDefault(); setOpen(false); trigger.current?.focus(); }
    else if (e.key === "Tab") setOpen(false);
  };

  return (
    <div className={`relative ${className ?? ""}`}>
      <Button ref={trigger} variant="ghost" size="sm" className="min-h-11 min-w-11" aria-haspopup="true" aria-expanded={open} aria-label={`${LABEL[current]}: ${LOCALE_AUTONYMS[current]}`} onClick={() => setOpen((o) => !o)} data-testid="lang-toggle">
        <Languages aria-hidden="true" /><span lang={current} dir={LOCALE_DIR[current]}>{LOCALE_AUTONYMS[current]}</span>
      </Button>
      {open ? (
        <div role="radiogroup" aria-label={LABEL[current]} className="absolute end-0 z-50 mt-1 min-w-40 rounded-md border bg-popover p-1 shadow-md" data-testid="lang-menu">
          {options.map((id, i) => (
            <button key={id} ref={(el) => { items.current[i] = el; }} type="button" role="radio" aria-checked={id === current} lang={id} dir={LOCALE_DIR[id]} data-testid={`lang-option-${id}`}
              className="flex min-h-11 w-full items-center rounded px-3 text-start text-sm hover:bg-accent focus-visible:outline focus-visible:outline-2 focus-visible:outline-ring aria-checked:font-semibold"
              onClick={() => void choose(id)} onKeyDown={(e) => onKey(e, i)}>
              {LOCALE_AUTONYMS[id]}
            </button>
          ))}
        </div>
      ) : null}
      {liveRegion}
    </div>
  );
}

const HELD: Partial<Record<LocaleId, string>> = {
  fr: "Les textes financiers, de consentement et juridiques restent en anglais, la source approuvée, jusqu’à leur validation par un relecteur natif.",
  es: "Los textos financieros, de consentimiento y legales se muestran en inglés, la fuente aprobada, hasta que los valide un revisor nativo.",
};

/** Localised notice shown in French or Spanish: Tier T3 copy (financial approval, consent, legal) is held in the approved English source. */
export function HeldCopyNotice() {
  const { i18n } = useTranslation();
  const id = toLocaleId(i18n.language);
  const text = id ? HELD[id] : undefined;
  if (!text || heldCount[id!] < 1) return null;
  return <p role="note" lang={id!} className="border-b bg-muted px-4 py-1 text-xs text-muted-foreground" data-testid="held-copy-notice">{text}</p>;
}
