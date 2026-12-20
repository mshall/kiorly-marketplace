/**
 * Kiorly Control Center — host edition hint (ADR-059).
 * One SPA (`apps/ops`) on two host families: marketplace admin (`admin.<env>.…` / `kiorex.admin`) and Kiorly for Business admin (`admin.<env>.kiorly.com` / `kiorly.admin`).
 * Host edition sets the *default* Control Center workspace only. Authorization is productScope + API workspace tags; the workspace switcher can move between Global / Marketplace / Business when the token allows.
 *
 *   VITE_OPS_EDITION          "kiorly" | "marketplace": force the edition of a dedicated build (optional)
 *   VITE_KIORLY_ADMIN_HOSTS   comma-separated hosts of the Business admin, generated from the registry (`scripts/emit-env-from-registry.mjs`)
 */
export type OpsEdition = "marketplace" | "kiorly";

export const parseHosts = (v: string | undefined): string[] => (v ?? "").split(",").map((h) => h.trim().toLowerCase()).filter(Boolean);

export function resolveEdition(env: { VITE_OPS_EDITION?: string; VITE_KIORLY_ADMIN_HOSTS?: string }, hostname: string): OpsEdition {
  if (env.VITE_OPS_EDITION === "kiorly" || env.VITE_OPS_EDITION === "marketplace") return env.VITE_OPS_EDITION;
  return parseHosts(env.VITE_KIORLY_ADMIN_HOSTS).includes(hostname.toLowerCase()) ? "kiorly" : "marketplace";
}

/**
 * Single admin origin (D-admin-single-origin): one canonical host serves all three workspaces and every console role, so the host family no longer decides
 * who may sign in. Build flag VITE_ADMIN_SINGLE_ORIGIN=1 (default OFF, so a build without it behaves as before). Read at call time.
 * It lifts only the host-edition refusal of Business roles; the mixed-account refusal and every API authorization stay as they are.
 */
export const isSingleOrigin = (env: { VITE_ADMIN_SINGLE_ORIGIN?: string } = import.meta.env): boolean => env.VITE_ADMIN_SINGLE_ORIGIN === "1" || env.VITE_ADMIN_SINGLE_ORIGIN === "true";

export const OPS_EDITION: OpsEdition = resolveEdition(import.meta.env, typeof window === "undefined" ? "" : window.location.hostname);
export const isKiorly = OPS_EDITION === "kiorly";
/** Brand accent of the shell: Business host = business, Marketplace host = core. Presentation only, never authorisation. */
export const OPS_PRODUCT = isKiorly ? "business" : "core";
if (typeof document !== "undefined") { document.documentElement.dataset.edition = OPS_EDITION; document.documentElement.dataset.kiorlyProduct = OPS_PRODUCT; document.documentElement.dataset.controlCenter = "kiorly"; }

/**
 * Legacy Business-host route allow-list (still used as a soft filter when no workspace is selected).
 * Control Center workspace filtering is authoritative for nav; see lib/workspaces.ts.
 */
export const KIORLY_ROUTES = [
  "/seo",
  "/home", "/providers", "/orders", "/fees", "/commissions", "/commission-policy", "/finance", "/reconciliation", "/pay-ops", "/payments-connection", "/channels-config",
  "/messaging", "/integrations", "/onboarding", "/partner-onboarding", "/partner-leads", "/leads", "/kiorly-markets", "/kiorly-plans", "/reference-catalogues", "/lab-facilities", "/flags", "/operations", "/outbox",
  "/staff", "/access-review", "/support-lookup", // internal back office of the Kiorly brand (HR, access review, support lookup)
  "/control-center/customer-success", // OPS-01 Customer Success Center (Business workspace)
  "/control-center/providers", // PROV Provider 360 Registry (Business workspace)
  "/control-center/calendar", // R11-21 Unified Business Calendar (SHARED; assignment ABAC)
] as const;
export const KIORLY_HOME_ROUTE = "/home";

export const pathInEdition = (edition: OpsEdition, pathname: string): boolean =>
  edition === "marketplace" || KIORLY_ROUTES.some((r) => pathname === r || pathname.startsWith(`${r}/`));
