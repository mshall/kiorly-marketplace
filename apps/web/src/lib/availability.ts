/**
 * One decision for the patient search page (Depth Master 03/04/05). The headline, the count, the filters, the cards and the action are all derived from the SAME kind,
 * so the page can never promise bookable doctors while saying the market is closed, nor print a zero-provider count for a market that is simply not open yet.
 * The server stays authoritative for transactions (booking intent and confirm re-check the market and marketplace flags); this only decides what the page shows.
 */
export type SearchViewKind =
  | "resolving" // the market list (or, if it failed, the first search answer) has not told us yet whether the market is open: a neutral skeleton only, no filters, no chips, no promise
  | "closed_market" // the market is not live: one prelaunch panel, no count, no cards, one local action (launch notification)
  | "service_redirect" // the request is about a lab, imaging centre or pharmacy: those have their own pages
  | "pick_district" // an at-home search without a district
  | "loading" | "offline" | "error"
  | "unsupported_area" // at-home search where no provider covers the district
  | "unavailable_specialty" // the chosen specialty is not offered in this market
  | "no_match" // genuine no match for the filters
  | "full_schedule" // providers match but none has a bookable slot
  | "results";

export interface SearchViewInput {
  /** From GET /markets for the chosen market; undefined while unknown. */
  marketLive?: boolean;
  /** GET /markets is still loading. Nothing market-dependent (filters, specialty chips, booking promise) may paint until it resolves. */
  marketPending?: boolean;
  /** The search response said no market is live. */
  noMarketLive?: boolean;
  service?: "lab" | "imaging" | "pharmacy";
  needsDistrict: boolean;
  loading: boolean;
  online: boolean;
  failed: boolean;
  hasData: boolean;
  total: number;
  /** One flag per returned item: does it carry at least one real next slot? */
  itemHasSlot: boolean[];
  homeSearchWithDistrict: boolean;
  /** The specialty filter is set and is not in the market's specialty list. */
  specialtyUnavailable: boolean;
}

export interface SearchView { kind: SearchViewKind; showCount: boolean; showFilters: boolean; showCards: boolean; /** May the page speak of booking a doctor? */ bookingPromise: boolean }

const view = (kind: SearchViewKind, o: Partial<Omit<SearchView, "kind">> = {}): SearchView => ({ kind, showCount: false, showFilters: false, showCards: false, bookingPromise: false, ...o });

export function resolveSearchView(i: SearchViewInput): SearchView {
  if (i.marketLive === false || i.noMarketLive) return view("closed_market");
  // R11: never paint the full search filters (or an untranslated specialty) before availability is known.
  if (i.marketPending) return view("resolving");
  if (i.service) return view("service_redirect");
  if (i.needsDistrict) return view("pick_district", { showFilters: true, bookingPromise: true });
  if (!i.online && !i.hasData) return view("offline", { showFilters: true, bookingPromise: true });
  if (i.failed && !i.hasData) return view("error", { showFilters: true, bookingPromise: true });
  if (i.loading || !i.hasData) return i.marketLive === true ? view("loading", { showFilters: true, bookingPromise: true }) : view("resolving");
  if (i.total === 0) {
    if (i.homeSearchWithDistrict) return view("unsupported_area", { showFilters: true, showCount: true, bookingPromise: true });
    if (i.specialtyUnavailable) return view("unavailable_specialty", { showFilters: true, showCount: true, bookingPromise: true });
    return view("no_match", { showFilters: true, showCount: true, bookingPromise: true });
  }
  if (i.itemHasSlot.length > 0 && i.itemHasSlot.every((x) => !x)) return view("full_schedule", { showFilters: true, showCount: true, showCards: true, bookingPromise: false });
  return view("results", { showFilters: true, showCount: true, showCards: true, bookingPromise: true });
}

/** The same availability decision the search page and GET /markets carry, narrowed to what the guest home may show. */
export type MarketAvailabilitySlice = {
  state?: string;
  bookingOpen?: boolean;
  cta?: string;
  publicNotice?: string | null;
};

export type LandingNoticeKind = "pending" | "closed" | "limited_pilot" | "live";
/** Primary home CTA: closed → launch notification; limited pilot → coverage discovery; live → booking. */
export type LandingPrimaryCta = "notify" | "coverage" | "booking" | "none";

export interface LandingNotice {
  kind: LandingNoticeKind;
  cta: LandingPrimaryCta;
  /** Guest home owns its notice: the global market strip must not also paint. */
  ownsNotice: boolean;
}

/**
 * ONE home notice from the same availability decision as search. Never returns a pilot chip and a pause strip together:
 * closed → notify; limited pilot (coverage CTA / unsupported area) → coverage; live booking → booking badge only.
 */
export function resolveLandingNotice(i: {
  known: boolean;
  marketLive?: boolean;
  availability?: MarketAvailabilitySlice | null;
}): LandingNotice {
  if (!i.known) return { kind: "pending", cta: "none", ownsNotice: true };
  const a = i.availability;
  if (a?.cta === "COVERAGE_REQUEST" || a?.state === "UNSUPPORTED_AREA") {
    return { kind: "limited_pilot", cta: "coverage", ownsNotice: true };
  }
  const bookingOpen = a?.bookingOpen ?? i.marketLive === true;
  const closed =
    i.marketLive === false ||
    a?.state === "PRELAUNCH" ||
    a?.cta === "NOTIFY" ||
    bookingOpen === false;
  if (closed) return { kind: "closed", cta: "notify", ownsNotice: true };
  return { kind: "live", cta: "booking", ownsNotice: true };
}
