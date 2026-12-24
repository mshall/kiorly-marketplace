import type { Locale, PublicPageType } from "./types";

/**
 * The single public route table (GRW-P1-E). It lists ONLY public, crawlable page types; every other SPA route is private or transactional and is
 * either `noindex` or disallowed (see PRIVATE_SPA_ROUTES and the route snapshot test). The API url-policy (apps/api/src/public-site/url-policy.ts)
 * owns canonical URLs, hreflang, sitemaps and redirects; a parity test keeps both tables identical.
 */
export interface PublicRoute { type: Exclude<PublicPageType, "not-found">; pattern: string; enabled: boolean }

export const PUBLIC_ROUTES: readonly PublicRoute[] = [
  { type: "home", pattern: "", enabled: true },
  { type: "hub", pattern: "doctors/:specialty", enabled: true },
  { type: "city", pattern: "doctors/:specialty/:city", enabled: true },
  { type: "district", pattern: "doctors/:specialty/:city/:district", enabled: true },
  { type: "care-district", pattern: ":care/:city/:district", enabled: true },
  { type: "city-hub", pattern: "locations/:city", enabled: true },
  { type: "district-hub", pattern: "locations/:city/:district", enabled: true },
  { type: "same-day", pattern: "same-day/:specialty", enabled: true },
  { type: "telemedicine", pattern: "telemedicine/:specialty", enabled: true },
  { type: "doctor", pattern: "doctor/:slug", enabled: true },
  { type: "clinic", pattern: "clinic/:slug", enabled: true },
  { type: "nurse", pattern: "nurse/:slug", enabled: true },
  { type: "pharmacy", pattern: "pharmacy/:slug", enabled: true },
  { type: "lab", pattern: "lab/:slug", enabled: true },
];

const SLUG = "[a-z0-9-]{2,60}";
const compiled = PUBLIC_ROUTES.map((def) => {
  const names: string[] = [];
  const src = def.pattern.split("/").map((seg) => {
    if (!seg.startsWith(":")) return seg;
    const n = seg.slice(1);
    names.push(n);
    return n === "care" ? "(home-nursing|physiotherapy)" : `(${SLUG})`;
  }).join("\\/");
  return { def, names, re: new RegExp(`^${src}$`) };
});

export interface PublicMatch { locale: Locale; cc: string; type: PublicRoute["type"]; params: Record<string, string>; rest: string; enabled: boolean }

export function matchPublicPath(pathname: string): PublicMatch | null {
  const m = /^\/(ar|en)\/([a-z]{2})(\/.*)?$/.exec(pathname);
  if (!m) return null;
  const rest = (m[3] ?? "").replace(/^\//, "");
  for (const { def, names, re } of compiled) {
    const r = re.exec(rest);
    if (!r) continue;
    const params: Record<string, string> = {};
    names.forEach((n, i) => { params[n] = r[i + 1]!; });
    return { locale: m[1] as Locale, cc: m[2]!, type: def.type, params, rest, enabled: def.enabled };
  }
  return null;
}

/** Build the same path the API canonical builder produces. */
export function publicPath(locale: Locale, cc: string, type: PublicRoute["type"], params: Record<string, string> = {}): string {
  const def = PUBLIC_ROUTES.find((r) => r.type === type)!;
  const rest = def.pattern.split("/").filter(Boolean).map((seg) => (seg.startsWith(":") ? params[seg.slice(1)] ?? "" : seg)).join("/");
  return `/${locale}/${cc.toLowerCase()}${rest ? `/${rest}` : ""}`;
}

/**
 * Every route of the authenticated/transactional SPA (apps/web/src/App.tsx). None of them is rendered by the public site; the SPA shell carries
 * `noindex` and robots.txt disallows them. The snapshot test fails when App.tsx gains a route that is in neither table.
 */
export const PRIVATE_SPA_ROUTES = [
  // inside the public namespace but client-rendered: the API answers the SPA shell (noindex), see SPA_PASSTHROUGH_PAGES in the API url-policy
  "/preferences", "/:cc/preferences", "/invite/:code", "/:cc/invite/:code", "/activate/:token", "/:cc/activate/:token",
  "/auth/callback", "/signin", "/join", "/welcome", "/visit-status/:token", "/search", "/doctors/:id", "/checkout/:bookingId", "/appointments", "/appointments/:id", "/appointments/:id/review", "/services",
  "/waitlist", "/organizer", "/records", "/records/health-twin", "/records/:id", "/pharmacy", "/pharmacy/orders", "/pharmacy/orders/:id", "/lab", "/lab/bookings", "/lab/bookings/:id", "/imaging", "/imaging/book/:referralId", "/dental", "/care", "/care/book/:product", "/care/forms/:providerId/:templateRef", "/care/family", "/care/family-hub", "/survey/:token", "/review/:token", "/rate/:kind/:id", "/providers/:type/:ref", "/apply", "/apply/assist", "/payments/:id", "/account/payments", "/lab/compare", "/lab/orders", "/wallet", "/wallet/:id", "/wallet/shared/:token", "/telemedicine",
  "/telemedicine/:id", "/telemedicine/:id/room", "/account", "/notifications", "/passport", "/account/addresses", "/account/reliability", "/my-care", "/help/cases", "/help/cases/:id", "/account/insurance", "/care-plans", "/referral", "/referral/rewards", "/corporate", "/loyalty",
  "/surgical-care", "/surgical-care/cases/:id", "/surgical-care/ops",
  "/surgical-care/partners/hospital", "/surgical-care/partners/revenue", "/surgical-care/partners/travel",
  "/surgical-care/discover", "/medical-travel", "/medical-travel/agency", "/medical-travel/review", "/medical-travel/p/:slug",
  // Professional OS: signed-in pages, plus a public directory that stays unindexed while kiorly.professional_profiles is launch-locked
  "/pro", "/pro/calendar", "/pro/surgeon", "/pro/finance", "/pro/profile", "/pro/website", "/pro/my-website", "/pro/site-requests", "/h/:ref", "/my-site-requests", "/pro/organizations/:ref", "/pro/legal/:id", "/pro/agencies/:id", "/professionals", "/professionals/:id",
  "/identity", "/identity/ops",
] as const;

/** Public patient information pages of the SPA (apps/web/src/info). Signed-out readable; no two-letter name, which would read as a country code. */
export const INFO_SPA_ROUTES = [
  "/discover", "/doctors", "/specialties", "/clinics", "/anatomy", "/laboratory", "/radiology", "/nursing", "/physiotherapy", "/surgery", "/medical-tourism", "/health-passport", "/family", "/insurance", "/payments", "/assistant", "/download", "/help", "/about", "/contact", "/privacy", "/terms", "/support", "/complaints", "/refunds", "/data-access", "/status", "/trust", "/health-vault", "/how-it-works", "/early-access", "/for-business",
] as const;

/** Pages under /{locale}/{cc}/ that the SPA renders itself (mirrors SPA_PASSTHROUGH_PAGES in the API). */
export const SPA_PASSTHROUGH_PAGES = ["preferences", "invite/:code", "activate/:token"] as const;
