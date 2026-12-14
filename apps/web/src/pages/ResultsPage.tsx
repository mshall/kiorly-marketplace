import { bucket, pushMarketingEvent } from "@/lib/marketing-events";
import { districtLabel } from "@/lib/districts";
import { useEffect, useState } from "react";
import { MapPin, List, Map as MapIcon } from "lucide-react";
import { useSearchParams } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { mapSearchItem } from "@/api/adapters";
import { useSponsored } from "@/api/services";
import { useSearchDoctors, useSpecialties } from "@/api/hooks";
import { CardSkeleton, EmptyState, ErrorState } from "@/components/states";
import { DoctorCard } from "@/components/DoctorCard";
import { FiltersSheet } from "@/components/FiltersSheet";
import { SearchBar, SpecialtyChips } from "@/components/SearchBar";
import { CareTypeTabs } from "@/components/CareTypeTabs";
import { useHomeDistricts } from "@/api/home";
import { EmergencyBanner } from "@/components/EmergencyBanner";
import { SlotTakenDialog } from "@/components/SlotTakenDialog";
import { IntentChips, SpecialtyClarify } from "@/components/search/IntentChips";
import { PrelaunchPanel } from "@/components/search/PrelaunchPanel";
import { SearchEmpty, ServiceRedirect } from "@/components/search/SearchStateViews";
import { useMarketLive } from "@/hooks/useMarketAvailability";
import { useOnline } from "@/hooks/useOnline";
import { resolveSearchView } from "@/lib/availability";
import { ASK_OPTIONS, chipsFromParams, removeChip } from "@/lib/searchIntent";
import { useStartBooking } from "@/hooks/useStartBooking";
import { isEmergencyQuery } from "@/lib/emergency";
import { activeFilterCount, parseSearch, toQuery } from "@/lib/searchParams";
import { mapKeywordToSpecialty, track } from "@/lib/analytics";
import type { SearchParams } from "@/api/types";
import { PageHeader } from "@/components/kit";
import { ResultsMap } from "@/components/map/ResultsMap";
import { cn } from "@/lib/utils";

type View = "list" | "map";
const SORTS: SearchParams["sort"][] = ["earliest", "distance", "rating", "fee"];

export default function ResultsPage() {
  const { t } = useTranslation();
  const [sp, setSp] = useSearchParams();
  const params = parseSearch(sp);
  const localEmergency = !!params.q && isEmergencyQuery(params.q);
  const needsDistrict = params.serviceLocation === "HOME" && !params.district; // the API answers 400 DISTRICT_REQUIRED for a home search without a district
  const { live: marketLive, pending: marketPending } = useMarketLive();
  const online = useOnline();
  const closedKnown = marketLive === false; // the market list already says the market is not open: no search is run
  const { data, isLoading, isFetching, error, refetch } = useSearchDoctors(params, !localEmergency && !needsDistrict && !closedKnown && !marketPending && !params.svc);
  const emergency = localEmergency || !!data?.emergency;
  const specialties = useSpecialties();
  const sponsored = useSponsored(!localEmergency && !closedKnown && !params.svc);
  // ONE decision drives the headline, the count, the filters, the cards and the action (Depth Master 03/04/05).
  const view = resolveSearchView({
    marketLive: marketPending ? undefined : marketLive, marketPending, noMarketLive: !!data?.noMarketLive || data?.availability?.state === "PRELAUNCH", service: params.svc, needsDistrict, loading: isLoading || marketPending, online, failed: !!error, hasData: !!data,
    total: data?.total ?? 0, itemHasSlot: (data?.items ?? []).map((i) => (i.nextSlots?.length ?? 0) > 0 || i.bookable === false), homeSearchWithDistrict: params.serviceLocation === "HOME" && !!params.district,
    specialtyUnavailable: !!params.specialty && !!specialties.data && !specialties.data.some((s) => s.code === params.specialty),
  });
  const paused = data?.availability?.state === "PAUSED";
  const booking = useStartBooking();
  const apply = (p: SearchParams) => setSp(toQuery(p), { replace: false });

  useEffect(() => {
    if (data) {
      track("results_viewed", { specialtyCode: params.specialty ?? mapKeywordToSpecialty(params.q ?? "") });
      // marketing aggregate: the size class of the list only, never the query, filters or any provider
      pushMarketingEvent("results_viewed", { surface: "search", result_bucket: bucket(data.total ?? 0), locale: document.documentElement.lang.startsWith("ar") ? "ar" : "en" });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [data]);

  const [view_, setView] = useState<View>("list");
  const pageSize = data?.pageSize ?? 20;
  const pages = data ? Math.max(1, Math.ceil(data.total / pageSize)) : 1;

  const chips = chipsFromParams(params);
  const interestDistrict = params.district ?? params.area;
  const prelaunchService = params.svc === "imaging" ? "imaging" : params.svc ?? (params.careType === "PHYSIOTHERAPY" ? "physiotherapy" : params.careType === "HOME_NURSING" ? "home_nursing" : "any");

  // R11: availability not known yet. A neutral header + skeleton only: no search box, filters, specialty chips or booking promise until the market resolves.
  if (view.kind === "resolving" && !localEmergency) { // an emergency phrase never waits for the market: the guidance renders at once
    return (
      <div className="space-y-5" data-testid="search-resolving" aria-busy="true">
        <meta name="referrer" content="same-origin" />
        <PageHeader title={t("results.title")} />
        <CardSkeleton />
      </div>
    );
  }

  // A closed market: ONE prelaunch panel and nothing else (no search box, filters, count, cards or booking promise). The global strip above is the only market-availability message.
  if (view.kind === "closed_market") {
    return (
      <div className="space-y-5">
        <meta name="referrer" content="same-origin" />
        <PageHeader title={t("results.title")} />
        {chips.length > 0 && <IntentChips chips={chips} onRemove={(c) => apply(removeChip(params, c))} />}
        <PrelaunchPanel companionStrip service={prelaunchService} specialty={params.specialty} area={params.area} district={interestDistrict} />
      </div>
    );
  }

  return (
    <div className="space-y-5">
      <meta name="referrer" content="same-origin" /> {/* the typed request never leaves the site in a Referer header */}
      {(data?.availability as { indexable?: boolean } | undefined)?.indexable === false && <meta name="robots" content="noindex" />} {/* demo and internal-test modes are never indexed */}
      <PageHeader title={t("results.title")} hint={marketLive === undefined && !data ? undefined : view.bookingPromise ? t("sr.subtitleOpen") : undefined} />
      <SearchBar initialQ={params.q ?? ""} key={params.q ?? ""} />
      <IntentChips chips={chips} onRemove={(c) => apply(removeChip(params, c))} />
      {params.ask && <SpecialtyClarify options={ASK_OPTIONS[params.ask]} onPick={(code) => apply({ ...params, ask: undefined, specialty: code, page: 1 })} />}
      {/* one filter row: what kind of care, then where (the "at home" switch is a different kind of filter, so it sits after a divider) */}
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2 max-sm:-mx-4 max-sm:flex-nowrap max-sm:overflow-x-auto max-sm:px-4 max-sm:pb-1 max-sm:[mask-image:linear-gradient(to_right,transparent,#000_16px,#000_calc(100%-32px),transparent)]" data-testid="search-filters">
        <CareTypeTabs className="max-sm:flex-nowrap" active={params.careType} onPick={(c) => apply({ ...params, careType: c, serviceLocation: c === "HOME_NURSING" ? "HOME" : undefined, page: 1 })} />
        <span className="hidden h-7 w-px bg-border sm:block" aria-hidden="true" />
        <HomeFilter params={params} apply={apply} />
      </div>
      <SpecialtyChips active={params.specialty} onPick={(code) => apply({ ...params, specialty: code, page: 1 })} />

      {paused && <div role="status" className="rounded-xl border border-warning/50 bg-warning-soft p-4 text-sm text-warning" data-testid="booking-paused">{t("sr.paused")}</div>}
      {view.kind === "service_redirect" && params.svc ? <ServiceRedirect service={params.svc} /> : emergency ? <EmergencyBanner /> : (
        <>
          <div className="sticky top-16 z-30 -mx-4 border-b bg-background/85 px-4 py-2.5 backdrop-blur-md md:mx-0 md:rounded-xl md:border md:bg-card/85 md:px-3" data-testid="results-toolbar">
            <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2">
              <p className="text-sm font-medium" aria-live="polite" data-testid="result-count">{view.showCount && data ? t("results.count", { count: data.total }) : " "}{isFetching && !isLoading && <span className="ms-2 inline-block h-2 w-2 animate-pulse rounded-full bg-pulse align-middle" aria-hidden="true" />}</p>
              <div className="flex flex-wrap items-center gap-2">
                <div role="radiogroup" aria-label={t("results.view")} className="inline-flex rounded-xl border bg-card p-0.5" data-testid="view-toggle">
                  {([["list", List, "results.viewList"], ["map", MapIcon, "results.viewMap"]] as const).map(([v, Icon, k]) => (
                    <button key={v} type="button" role="radio" aria-checked={view_ === v} onClick={() => setView(v)} className={cn("inline-flex min-h-10 items-center gap-1.5 rounded-[10px] px-3 text-sm font-medium transition-colors", view_ === v ? "bg-primary text-primary-foreground shadow-xs" : "text-muted-foreground hover:text-foreground")}>
                      <Icon className="h-4 w-4" aria-hidden="true" />{t(k)}
                    </button>
                  ))}
                </div>
                <Label htmlFor="sort" className="sr-only">{t("results.sort")}</Label>
                <select id="sort" value={params.sort} onChange={(e) => apply({ ...params, sort: e.target.value as SearchParams["sort"], page: 1 })} className="h-11 rounded-xl border border-input bg-card px-3 text-sm font-medium">
                  {SORTS.map((s) => <option key={s} value={s}>{t(`sort.${s}`)}</option>)}
                </select>
                <FiltersSheet value={params} onApply={apply} activeCount={activeFilterCount(params)} />
              </div>
            </div>
            <p className="mt-1.5 text-xs text-muted-foreground" data-testid="ranking-note">{t("sr.ranking.organic")}</p>
          </div>

          {view_ === "map" && data && <ResultsMap items={data.items} params={params} apply={apply} />}

          {sponsored.data && sponsored.data.items.length > 0 && (
            <section aria-label={t("sr.ranking.sponsoredSection")} className="space-y-3" data-testid="sponsored-section">
              {sponsored.data.items.map((i) => <DoctorCard key={`s-${i.id}`} doctor={{ ...mapSearchItem(i), sponsored: true }} specialties={specialties.data} onPickSlot={(doc, slot) => booking.start(doc.id, slot)} />)}
            </section>
          )}
          {view.kind === "pick_district" ? <EmptyState title={t("hv.pickDistrictTitle")} hint={t("hv.pickDistrictHint")} /> : view.kind === "loading" ? <CardSkeleton /> : view.kind === "error" || view.kind === "offline" ? <ErrorState error={error} onRetry={() => void refetch()} /> : view.kind === "unsupported_area" || view.kind === "unavailable_specialty" || view.kind === "no_match" ? (
            <SearchEmpty kind={view.kind} params={params} apply={apply} />
          ) : (
            <>
              {view.kind === "full_schedule" && <SearchEmpty kind="full_schedule" params={params} apply={apply} />}
              <div className={isFetching ? "space-y-4 opacity-70 transition-opacity" : "space-y-4"} data-testid="results-list" aria-busy={isFetching}>
                {data?.items.map((d) => <DoctorCard key={d.id} doctor={d} specialties={specialties.data} onPickSlot={(doc, slot) => booking.start(doc.id, slot)} />)}
              </div>
            </>
          )}

          {data && pages > 1 && (
            <nav className="flex items-center justify-center gap-3" aria-label={t("results.pagination")}>
              <Button variant="outline" disabled={(params.page ?? 1) <= 1} onClick={() => apply({ ...params, page: (params.page ?? 1) - 1 })}>{t("results.prev")}</Button>
              <span className="text-sm">{t("results.pageOf", { page: params.page ?? 1, pages })}</span>
              <Button variant="outline" disabled={(params.page ?? 1) >= pages} onClick={() => apply({ ...params, page: (params.page ?? 1) + 1 })}>{t("results.next")}</Button>
            </nav>
          )}
        </>
      )}
      <SlotTakenDialog alternatives={booking.alternatives} onClose={booking.clearAlternatives} onPick={(s) => { booking.clearAlternatives(); if (booking.takenDoctorId) booking.start(booking.takenDoctorId, s); }} />
    </div>
  );
}

/** KXMHV02: "At home" search by district (+ OUT_OF_COVERAGE hint when no provider covers it). */
function HomeFilter({ params, apply }: { params: SearchParams; apply: (p: SearchParams) => void }) {
  const { t, i18n } = useTranslation();
  const districts = useHomeDistricts(params.serviceLocation === "HOME" || params.careType === "HOME_NURSING");
  const home = params.serviceLocation === "HOME";
  return (
    <div className="flex flex-wrap items-center gap-3 max-sm:flex-nowrap max-sm:shrink-0" data-testid="home-filter">
      <button type="button" className="kx-chip shrink-0" aria-pressed={home} data-testid="filter-home" onClick={() => apply({ ...params, serviceLocation: home ? undefined : "HOME", district: home ? undefined : params.district, page: 1 })}><MapPin className="h-4 w-4" aria-hidden="true" />{t("hv.atHome")}</button>
      {home && (
        <>
          <Label htmlFor="district" className="sr-only">{t("hv.district")}</Label>
          <select id="district" value={params.district ?? ""} onChange={(e) => apply({ ...params, district: e.target.value || undefined, page: 1 })} className="h-11 rounded-xl border border-input bg-card px-3 text-sm" data-testid="district-select">
            <option value="">{t("hv.anyDistrict")}</option>
            {(districts.data ?? []).map((d) => <option key={d.district} value={d.district}>{districtLabel(d.district, i18n.language)} ({d.homeEnabledProviders})</option>)}
          </select>
          {districts.data && districts.data.length === 0 && <p className="text-sm text-muted-foreground" data-testid="no-districts">{t("hv.noDistricts")}</p>}
        </>
      )}
    </div>
  );
}
