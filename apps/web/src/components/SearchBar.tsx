import { useState, useSyncExternalStore, type FormEvent } from "react";
import { useNavigate } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { Search } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { isEmergencyQuery } from "@/lib/emergency";
import { mapKeywordToSpecialty, track } from "@/lib/analytics";
import { searchUrlFor } from "@/lib/searchIntent";
import { clearRecent, getRecentEnabledSnapshot, getRecentListSnapshot, rememberSearch, setRecentEnabled, subscribeRecent } from "@/lib/recentSearches";
import { AREAS, areaLabel } from "@/lib/areas";
import { useSpecialties } from "@/api/hooks";
import { pick } from "@/lib/format";
import { EmergencyBanner } from "./EmergencyBanner";
import { SpecialtyIcon } from "./SpecialtyIcon";

export function SearchBar({ initialQ = "", autoFocus }: { initialQ?: string; autoFocus?: boolean }) {
  const { t, i18n } = useTranslation();
  const nav = useNavigate();
  const [q, setQ] = useState(initialQ);
  const [emergency, setEmergency] = useState(false);

  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (isEmergencyQuery(q)) { setEmergency(true); nav(searchUrlFor(q)); return; } // KXMDS06: guidance only, no booking; no analytics event
    setEmergency(false);
    track("search_started", { specialtyCode: mapKeywordToSpecialty(q) });
    // Egyptian-Arabic / English request -> visible, editable chips + structured filters. The sentence itself is not kept: only filters and any unmatched words reach the URL.
    rememberSearch(q);
    nav(searchUrlFor(q));
  };
  const specialties = useSpecialties();
  const lang = i18n.language;
  const remember = useSyncExternalStore(subscribeRecent, getRecentEnabledSnapshot, () => false);
  // getServerSnapshot must return a stable reference (React 19); getRecentListSnapshot already caches client-side.
  const recent = useSyncExternalStore(subscribeRecent, getRecentListSnapshot, getRecentListSnapshot);
  // suggestions come from the closed catalogue (specialty and area names), never from other people's searches
  const suggestions = [...(specialties.data ?? []).map((s) => pick(s, "name", lang)), ...AREAS.map((a) => areaLabel(a, lang))];
  return (
    <div className="space-y-4">
      <form onSubmit={submit} role="search" aria-label={t("search.label")} className="flex gap-2 rounded-2xl border bg-card p-1.5 shadow-card focus-within:border-primary/60 focus-within:ring-[3px] focus-within:ring-ring/40">
        <div className="relative flex-1">
          <Search className="pointer-events-none absolute inset-s-4 top-1/2 h-5 w-5 -translate-y-1/2 text-muted-foreground" aria-hidden="true" />
          <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder={t("search.placeholder")} aria-label={t("search.label")} className="h-12 border-0 bg-transparent ps-12 text-base shadow-none focus-visible:ring-0 focus-visible:ring-offset-0" autoFocus={autoFocus} data-testid="search-input" list="kx-search-suggestions" autoComplete="off" />
          <datalist id="kx-search-suggestions">{suggestions.map((s) => <option key={s} value={s} />)}</datalist>
        </div>
        <Button type="submit" size="lg" className="rounded-xl max-sm:px-3.5" data-testid="search-submit"><Search className="h-5 w-5 sm:hidden" aria-hidden="true" /><span className="max-sm:sr-only">{t("search.submit")}</span></Button>{/* icon only on a phone so the field keeps its width; the label stays the accessible name */}
      </form>
      {emergency && <EmergencyBanner />}
      <div className="flex flex-wrap items-center gap-2 text-sm" data-testid="recent-searches">
        {remember && recent.length > 0 && <>
          <span className="text-muted-foreground">{t("sr.recentTitle")}</span>
          {recent.map((r) => <button key={r} type="button" className="kx-chip min-h-10" onClick={() => nav(searchUrlFor(r))}>{r}</button>)}
          <button type="button" className="text-xs underline" data-testid="recent-clear" onClick={() => clearRecent()}>{t("sr.recentClear")}</button>
        </>}
        <label className="ms-auto inline-flex min-h-10 items-center gap-2 text-xs text-muted-foreground"><input type="checkbox" checked={remember} data-testid="recent-optin" onChange={(e) => setRecentEnabled(e.target.checked)} />{t("sr.recentOptIn")}</label>
      </div>
    </div>
  );
}

const CHIP_PREVIEW = 8; // design system: a short chip row, not the full catalogue dump

export function SpecialtyChips({ active, onPick }: { active?: string; onPick: (code: string | undefined) => void }) {
  const { t, i18n } = useTranslation();
  const { data, isLoading } = useSpecialties();
  const [expanded, setExpanded] = useState(false);
  if (isLoading) return <div className="h-11" aria-hidden="true" />;
  const all = [...(data ?? [])].sort((a, b) => pick(a, "name", i18n.language).localeCompare(pick(b, "name", i18n.language), i18n.language));
  // keep the active specialty visible even when the row is collapsed
  const visible = expanded || all.length <= CHIP_PREVIEW
    ? all
    : (() => {
        const head = all.slice(0, CHIP_PREVIEW);
        if (!active || head.some((s) => s.code === active)) return head;
        const hit = all.find((s) => s.code === active);
        return hit ? [...head.slice(0, CHIP_PREVIEW - 1), hit] : head;
      })();
  const hidden = Math.max(0, all.length - visible.length);
  return (
    // scrolls sideways: snap to chips and fade the edges so a cut chip reads as "more this way" (both directions, so RTL needs nothing else)
    <div className="-mx-4 snap-x snap-proximity scroll-px-4 overflow-x-auto px-4 pb-1 [mask-image:linear-gradient(to_right,transparent,#000_16px,#000_calc(100%-32px),transparent)]" role="group" aria-label={t("search.specialties")}>
      <div className="flex flex-nowrap gap-2 rounded-2xl border bg-card p-1.5 shadow-card focus-within:border-primary/60 focus-within:ring-[3px] focus-within:ring-ring/40">
        {visible.map((s) => (
          <button key={s.code} type="button" className="kx-chip shrink-0 snap-start" aria-pressed={active === s.code} onClick={() => onPick(active === s.code ? undefined : s.code)} data-testid={`chip-${s.code}`}>
            <SpecialtyIcon code={s.code} className="h-[18px] w-[18px] text-primary" />{pick(s, "name", i18n.language)}
          </button>
        ))}
        {!expanded && hidden > 0 && (
          <button type="button" className="kx-chip shrink-0 snap-start" onClick={() => setExpanded(true)} data-testid="chip-more-specialties">
            {t("search.moreSpecialties", { count: hidden })}
          </button>
        )}
        {expanded && all.length > CHIP_PREVIEW && (
          <button type="button" className="kx-chip shrink-0 snap-start" onClick={() => setExpanded(false)} data-testid="chip-less-specialties">
            {t("search.lessSpecialties")}
          </button>
        )}
      </div>
    </div>
  );
}
