import i18n, { type BackendModule } from "i18next";
import { initReactI18next } from "react-i18next";
import "./rtl.css";
import ar from "./locales/ar.json";
import en from "./locales/en.json";
import referralAr from "./referral.ar.json";
import corporateAr from "./corporate.ar.json";
import corporateEn from "./corporate.en.json";
import loyaltyAr from "./loyalty.ar.json";
import dxAr from "./diagnostics.ar.json";
import dxEn from "./diagnostics.en.json";
import rxcAr from "./rxChoice.ar.json";
import rxcEn from "./rxChoice.en.json";
import rxwAr from "./rxWallet.ar.json";
import rxwEn from "./rxWallet.en.json";
import passportAr from "./passport.ar.json";
import passportEn from "./passport.en.json";
import loyaltyEn from "./loyalty.en.json";
import referralEn from "./referral.en.json";
import continuityAr from "./continuity.ar.json";
import continuityEn from "./continuity.en.json";
import careAr from "./care.ar.json";
import careEn from "./care.en.json";
import sponsoredAr from "./sponsored.ar.json";
import sponsoredEn from "./sponsored.en.json";
import lpAr from "./lp.ar.json";
import lpEn from "./lp.en.json";
import obAr from "./ob.ar.json";
import obEn from "./ob.en.json";
import fbAr from "./feedback.ar.json";
import fbEn from "./feedback.en.json";
import applyAr from "./apply.ar.json";
import applyEn from "./apply.en.json";
import relAr from "./reliability.ar.json";
import relEn from "./reliability.en.json";
import careHubAr from "./careHub.ar.json";
import careHubEn from "./careHub.en.json";
import raAr from "./revenueAssurance.ar.json";
import raEn from "./revenueAssurance.en.json";
import mtAr from "./medicalTravel.ar.json";
import mtEn from "./medicalTravel.en.json";
import proAr from "./pro.ar.json";
import proEn from "./pro.en.json";
import idnAr from "./identity.ar.json";
import idnEn from "./identity.en.json";
import srAr from "./searchDepth.ar.json";
import srEn from "./searchDepth.en.json";
import langAr from "./lang.ar.json";
import langEn from "./lang.en.json";
import sdAr from "./siteDomains.ar.json";
import sdEn from "./siteDomains.en.json";
import mwAr from "./myWebsite.ar.json";
import mwEn from "./myWebsite.en.json";
import swlAr from "./siteRequests.ar.json";
import swlEn from "./siteRequests.en.json";
import psrAr from "./patientSiteRequests.ar.json";
import psrEn from "./patientSiteRequests.en.json";
import { assemble } from "./catalog";
import { isCriticalKey } from "./critical";
import { initialLang, LANGS, toRouteLang, type RouteLang } from "./langRoute";
import { markHeldUsed } from "./held";

/** The four contract languages (`@kiorly/contracts/i18n`). Whether fr and es are SELECTABLE is the flags' decision (support.ts), not this list's. */
export const SUPPORTED = LANGS;
export type Lang = RouteLang;

export const isRTL = (language: string) => toRouteLang(language) === "ar";

/** html lang + dir for a language. Runs before the first render (module bottom) and on every change, so there is no direction flip after paint. */
export const setDocumentDirection = (language: string) => {
  if (typeof document === "undefined") return;
  const l = toRouteLang(language);
  document.documentElement.dir = l === "ar" ? "rtl" : "ltr";
  document.documentElement.lang = l;
};

const AR = { main: ar, sr: srAr, referral: referralAr, sponsored: sponsoredAr, continuity: continuityAr, care: careAr, corporate: corporateAr, loyalty: loyaltyAr, dx: dxAr, rxc: rxcAr, rxw: rxwAr, passport: passportAr, lp: lpAr, fb: fbAr, apply: applyAr, rel: relAr, careHub: careHubAr, pro: proAr, idn: idnAr, mt: mtAr, ra: raAr, ob: obAr, lang: langAr, sd: sdAr, mw: mwAr, swl: swlAr, psr: psrAr };
const EN = { main: en, sr: srEn, referral: referralEn, sponsored: sponsoredEn, continuity: continuityEn, care: careEn, corporate: corporateEn, loyalty: loyaltyEn, dx: dxEn, rxc: rxcEn, rxw: rxwEn, passport: passportEn, lp: lpEn, fb: fbEn, apply: applyEn, rel: relEn, careHub: careHubEn, pro: proEn, idn: idnEn, mt: mtEn, ra: raEn, ob: obEn, lang: langEn, sd: sdEn, mw: mwEn, swl: swlEn, psr: psrEn };

type LazyModule = { served: Record<string, unknown>; held: string[] };
/** French and Spanish are NOT in the main bundle: each is one lazy chunk, fetched by this backend when the language is first used (ar and en are bundled, so their path is unchanged). */
export const LAZY_CATALOGS: Readonly<Record<"fr" | "es", () => Promise<LazyModule>>> = {
  fr: () => import("./catalog.fr"),
  es: () => import("./catalog.es"),
};
const lazyBackend: BackendModule = {
  type: "backend",
  init() { /* nothing to configure */ },
  read(language, _namespace, callback) {
    const load = (LAZY_CATALOGS as Record<string, (() => Promise<LazyModule>) | undefined>)[language];
    if (!load) { callback(null, {}); return; }
    load().then((m) => callback(null, m.served), (e: unknown) => callback(e instanceof Error ? e : new Error(String(e)), null));
  },
};

/**
 * A held (T3) key in fr or es is not in the served tree, so i18next walks the fallback chain (fr, es -> en -> ar) and the person reads the approved
 * source. This post-processor notes that it happened, per page, so the layout can show the localized "some content is shown in English" notice
 * and the actions that need comprehension can be held (held.ts).
 */
const heldPostProcessor = {
  type: "postProcessor" as const,
  name: "kxHeld",
  process(value: string, key: string | string[], options: { lng?: string } | undefined, translator: { language?: string }) {
    const lang = options?.lng ?? translator.language ?? i18n.language ?? "";
    const k = (Array.isArray(key) ? key[0] : key) ?? "";
    if ((lang === "fr" || lang === "es") && isCriticalKey(k.replace(/^translation:/, ""))) markHeldUsed();
    return value;
  },
};

// The language comes from the URL prefix (/ar, /en, /fr, /es), else the saved account choice, else the device choice, else the browser, else Arabic (langRoute.ts). Nothing here writes a preference.
void i18n
  .use(lazyBackend)
  .use(heldPostProcessor)
  .use(initReactI18next)
  .init({
    resources: { ar: { translation: assemble(AR as never) }, en: { translation: assemble(EN as never) } },
    partialBundledLanguages: true,
    ns: ["translation"],
    defaultNS: "translation",
    lng: initialLang(),
    // fr and es fall back to the approved source languages first (contract fallbackChain: fr -> en -> ar), never to a machine draft of another language.
    fallbackLng: { fr: ["en", "ar"], es: ["en", "ar"], en: ["ar"], default: ["ar"] },
    supportedLngs: [...LANGS],
    load: "languageOnly",
    postProcess: ["kxHeld"],
    interpolation: { escapeValue: false },
    returnNull: false,
  });

i18n.on("languageChanged", (l) => setDocumentDirection(l));
setDocumentDirection(i18n.language ?? "ar");

export default i18n;
