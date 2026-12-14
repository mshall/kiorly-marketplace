import { X } from "lucide-react";
import { useTranslation } from "react-i18next";
import { areaLabel } from "@/lib/areas";
import { specialtyLabel } from "@/lib/specialties";
import type { IntentChip } from "@/lib/searchIntent";
import { useSpecialties } from "@/api/hooks";

/** The request as the search understood it, as visible, removable chips. Unverified chips (insurance, opening hours) are shown for information and are never applied as a filter. */
export function IntentChips({ chips, onRemove }: { chips: IntentChip[]; onRemove: (c: IntentChip) => void }) {
  const { t, i18n } = useTranslation();
  const specialties = useSpecialties();
  if (!chips.length) return null;
  const label = (c: IntentChip): string => {
    switch (c.kind) {
      case "specialty": return specialtyLabel(String(c.value), i18n.language, specialties.data); // never the raw code
      case "gender": return t("sr.intent.gender_F");
      case "area": return areaLabel(String(c.value), i18n.language);
      case "maxFee": return t("sr.intent.maxFee", { amount: c.value });
      case "when": return t(`sr.intent.when_${c.value}`);
      case "home": return t("sr.intent.home");
      case "insurance": return t("sr.intent.insurance");
      case "openNow": return t("sr.intent.openNow");
      case "vertical": return t(`sr.intent.vertical_${c.value}`);
    }
  };
  const unverified = chips.some((c) => !c.applied && (c.kind === "insurance" || c.kind === "openNow"));
  return (
    <section aria-label={t("sr.intent.label")} className="space-y-1.5" data-testid="intent-chips">
      <ul className="flex flex-wrap items-center gap-2">
        {chips.map((c) => (
          <li key={c.id}>
            <button type="button" className="kx-chip min-h-11" data-applied={c.applied} data-testid={`intent-chip-${c.kind}`} onClick={() => onRemove(c)} aria-label={t("sr.intent.remove", { label: label(c) })} title={t("sr.intent.hint")}>
              <span>{label(c)}</span><X className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
          </li>
        ))}
      </ul>
      {unverified && <p className="text-xs text-muted-foreground">{t("sr.intent.unverifiedNote")}</p>}
    </section>
  );
}

/** "Which specialty do you mean?": the search asks instead of guessing. */
export function SpecialtyClarify({ options, onPick }: { options: string[]; onPick: (code: string) => void }) {
  const { t, i18n } = useTranslation();
  const specialties = useSpecialties();
  return (
    <section role="group" aria-label={t("sr.intent.askSpecialty")} className="space-y-2" data-testid="specialty-clarify">
      <p className="text-sm font-medium">{t("sr.intent.askSpecialty")}</p>
      <div className="flex flex-wrap gap-2">
        {options.map((code) => <button key={code} type="button" className="kx-chip min-h-11" onClick={() => onPick(code)} data-testid={`clarify-${code}`}>{specialtyLabel(code, i18n.language, specialties.data)}</button>)}
      </div>
    </section>
  );
}
