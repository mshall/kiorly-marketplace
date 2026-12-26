import i18n from "i18next";
import { initReactI18next } from "react-i18next";
import "./rtl.css";
import ar from "./locales/ar.json";
import en from "./locales/en.json";
import growthStubs from "./growth.stubs.json";
import growthCampaigns from "./growth.campaigns.json";
import growthIntegrations from "./growth.integrations.json";
import growthReferrals from "./growth.referrals.json";
import growthLifecycle from "./growth.lifecycle.json";
import growthWhatsapp from "./growth.whatsapp.json";
import growthAttributionModels from "./growth.attributionModels.json";
import growthSponsored from "./growth.sponsoredPromotions.json";
import growthExperiments from "./growth.experiments.json";
import growthFraudV2 from "./growth.fraudV2.json";
import growthSeoAutomation from "./growth.seoAutomation.json";
import growthAutomation from "./growth.automation.json";
import growthRecommendations from "./growth.recommendations.json";
import growthCohorts from "./growth.cohorts.json";
import growthMarketWizard from "./growth.marketWizard.json";
import growthCrossProduct from "./growth.crossProduct.json";
import growthCorporate from "./growth.corporate.json";
import growthLoyalty from "./growth.loyalty.json";
import growthPatientApp from "./growth.patientApp.json";
import integrationsCenter from "./integrationsCenter.json";
import automation from "./automation.json";
import payReady from "./pay.ready.json";
import commissions from "./commissions.json";
import payUnified from "./pay.unified.json";
import messagingChannels from "./messaging.channels.json";
import channelConfig from "./channelConfig.json";
import siteLeads from "./siteLeads.json";
import kiorlyMarkets from "./kiorlyMarkets.json";
import kiorlyPlans from "./kiorlyPlans.json";
import roleDashboards from "./roleDashboards.json";
import internalRoles from "./internalRoles.json";
import payControl from "./pay.control.json";
import providerOps from "./providerOps.json";
import kiorlyPrices from "./kiorlyPrices.json";
import referenceCatalogues from "./referenceCatalogues.json";
import labFacilities from "./labFacilities.json";
import imagingLinks from "./imagingLinks.json";
import seoSettings from "./seoSettings.json";
import availability from "./availability.json";
import labHolds from "./labHolds.json";
import onboardingKpis from "./onboardingKpis.json";
import identity from "./identity.json";
import identityGovernance from "./identityGovernance.json";
import qualification from "./qualification.json";
import reviews from "./reviews.json";
import reliability from "./reliability.json";
import revenueAssurance from "./revenueAssurance.json";
import rxRelay from "./rxRelay.json";
import comms from "./comms.json";
import resolution from "./resolution.json";
import opsCenter from "./opsCenter.json";
import controlCenterIntel from "./controlCenterIntel.json";
import help from "./help.json";
import passportShadow from "./passportShadow.json";
import payRecovery from "./payRecovery.json";

import { FALLBACK_CHAIN, LOCALE_DIR, isLocaleId, resolveLocale, toLocaleId, type LocaleId } from "./contract";
import { stripCritical, criticalPaths } from "./critical";

/** Deep merge: the namespaced per-package files (GRW-P2-X1: `growth.<pkg>.json`, shape {en,ar}) add keys and never reorder or overwrite the main catalogue. */
type Tree = { [key: string]: unknown };
const isTree = (v: unknown): v is Tree => !!v && typeof v === "object" && !Array.isArray(v);
export const merge = (base: Tree, ...extra: Tree[]): Tree => {
  const out: Tree = { ...base };
  for (const e of extra) for (const [k, v] of Object.entries(e)) {
    const cur = out[k];
    out[k] = isTree(v) && isTree(cur) ? merge(cur, v) : cur === undefined ? v : cur;
  }
  return out;
};

/** KIORLY_I18N_FR_ES: four languages. French and Spanish are MACHINE_DRAFT and sit behind OFF flags (LocaleSupport.selectable). */
export const SUPPORTED = ["ar", "en", "fr", "es"] as const;
export type Lang = LocaleId;
export const STORAGE_KEY = "kx-lang";

export const isRTL = (language: string) => language.startsWith("ar");

export const setDocumentDirection = (language: string) => {
  if (typeof document === "undefined") return;
  const id = toLocaleId(language) ?? "en";
  document.documentElement.dir = LOCALE_DIR[id];
  document.documentElement.lang = id;
};

// ---- rollout switches: fr and es are OFF by default. Build-time env or a runtime override (tests, staged rollout). ----
const env = (import.meta as unknown as { env?: Record<string, string | undefined> }).env ?? {};
const flags: Record<LocaleId, boolean> = { ar: true, en: true, fr: env.VITE_I18N_FR_ENABLED === "true", es: env.VITE_I18N_ES_ENABLED === "true" };
export const isSelectable = (id: LocaleId): boolean => flags[id];
export const selectableLocales = (): LocaleId[] => SUPPORTED.filter(isSelectable);
/** Turn a rollout switch on or off at runtime. Changing a switch never changes access rights, market, workplace or scope. */
export function setLocaleSupport(id: LocaleId, on: boolean): void { if (id !== "ar" && id !== "en") flags[id] = on; }

// ---- lazy bundles for fr and es, with Tier T3 strings held back ----
const loaders: Record<"fr" | "es", Record<string, () => Promise<unknown>>> = {
  fr: import.meta.glob("./fr/*.json", { import: "default" }) as Record<string, () => Promise<unknown>>,
  es: import.meta.glob("./es/*.json", { import: "default" }) as Record<string, () => Promise<unknown>>,
};
/** Number of T3 strings held per language after the last load (they keep showing the approved English source). */
export const heldCount: Record<LocaleId, number> = { ar: 0, en: 0, fr: 0, es: 0 };
const loaded = new Set<string>();

/** Load a language's catalogue. Idempotent. fr and es never carry critical (T3) copy: it falls back to English. */
export async function ensureLocale(id: LocaleId): Promise<void> {
  if (id === "ar" || id === "en" || loaded.has(id)) return;
  const files = loaders[id];
  const parts = await Promise.all(Object.keys(files).sort().map(async (f) => ({ f, tree: (await files[f]!()) as Tree })));
  const core = parts.find((p) => p.f.endsWith("/core.json"))?.tree ?? {};
  const full = merge(core, ...parts.filter((p) => !p.f.endsWith("/core.json")).map((p) => p.tree));
  heldCount[id] = criticalPaths(full).length;
  i18n.addResourceBundle(id, "translation", stripCritical(full), true, true);
  loaded.add(id);
}

/** The one place a language is switched. Language only: it never touches roles, permissions, market, workplace, approvals, filters or scope. */
export async function setLanguage(id: LocaleId): Promise<void> {
  if (!isLocaleId(id) || !isSelectable(id)) return;
  await ensureLocale(id);
  await i18n.changeLanguage(id);
  try { window.localStorage.setItem(STORAGE_KEY, id); } catch { /* storage unavailable: the choice still applies to this session */ }
}

function readDevice(): string | null { try { return typeof window === "undefined" ? null : window.localStorage.getItem(STORAGE_KEY); } catch { return null; } }
function readUrl(): string | null { try { return typeof window === "undefined" ? null : new URLSearchParams(window.location.search).get("lang"); } catch { return null; } }

/** Contract order: explicit URL (view only, not saved), account (none in the Control Center yet), device, browser, market default, platform default. */
export const initialLocale = (): LocaleId => resolveLocale({
  url: readUrl(), account: null, device: readDevice(),
  browser: typeof navigator !== "undefined" ? navigator.languages : [],
  // The ops console keeps English as its market and platform default (no change to existing behaviour).
  market: "en", platform: "en", selectable: isSelectable,
}).locale;

// Fallback chain: fr and es fall back to the approved English source, then Arabic.
void i18n
  .use(initReactI18next)
  .init({
    resources: { ar: { translation: merge(ar, growthStubs.ar, growthCampaigns.ar, growthIntegrations.ar, growthReferrals.ar, growthLifecycle.ar, growthWhatsapp.ar, growthAttributionModels.ar, growthSponsored.ar, growthExperiments.ar, growthFraudV2.ar, growthSeoAutomation.ar, growthAutomation.ar, growthRecommendations.ar, growthCohorts.ar, growthMarketWizard.ar, growthCrossProduct.ar, growthCorporate.ar, growthLoyalty.ar, growthPatientApp.ar, integrationsCenter.ar, automation.ar, payReady.ar, payUnified.ar, commissions.ar, messagingChannels.ar, channelConfig.ar, kiorlyMarkets.ar, kiorlyPlans.ar, kiorlyPrices.ar, referenceCatalogues.ar, labFacilities.ar, imagingLinks.ar, labHolds.ar, onboardingKpis.ar, reliability.ar, revenueAssurance.ar, rxRelay.ar, comms.ar, roleDashboards.ar, siteLeads.ar, internalRoles.ar, seoSettings.ar, availability.ar, payControl.ar, providerOps.ar, reviews.ar, resolution.ar, identity.ar, identityGovernance.ar, qualification.ar, opsCenter.ar, controlCenterIntel.ar, help.ar, passportShadow.ar, payRecovery.ar) }, en: { translation: merge(en, growthStubs.en, growthCampaigns.en, growthIntegrations.en, growthReferrals.en, growthLifecycle.en, growthWhatsapp.en, growthAttributionModels.en, growthSponsored.en, growthExperiments.en, growthFraudV2.en, growthSeoAutomation.en, growthAutomation.en, growthRecommendations.en, growthCohorts.en, growthMarketWizard.en, growthCrossProduct.en, growthCorporate.en, growthLoyalty.en, growthPatientApp.en, integrationsCenter.en, automation.en, payReady.en, payUnified.en, commissions.en, messagingChannels.en, channelConfig.en, kiorlyMarkets.en, kiorlyPlans.en, kiorlyPrices.en, referenceCatalogues.en, labFacilities.en, imagingLinks.en, labHolds.en, onboardingKpis.en, reliability.en, revenueAssurance.en, rxRelay.en, comms.en, roleDashboards.en, siteLeads.en, internalRoles.en, seoSettings.en, availability.en, payControl.en, providerOps.en, reviews.en, resolution.en, identity.en, identityGovernance.en, qualification.en, opsCenter.en, controlCenterIntel.en, help.en, passportShadow.en, payRecovery.en) } },
    lng: initialLocale(),
    fallbackLng: { fr: [...FALLBACK_CHAIN.fr.slice(1)], es: [...FALLBACK_CHAIN.es.slice(1)], default: ["en"] },
    supportedLngs: SUPPORTED as unknown as string[],
    interpolation: { escapeValue: false },
    returnNull: false,
  });

i18n.on("languageChanged", setDocumentDirection);
setDocumentDirection(i18n.language ?? "en");
// An explicit URL or device choice of fr or es: load its bundle, then re-apply.
{ const l = i18n.language as LocaleId; if (l === "fr" || l === "es") void ensureLocale(l).then(() => i18n.changeLanguage(l)); }

export default i18n;
