import { I18nManager, Platform, DevSettings } from "react-native";
import i18n from "i18next";
import { initReactI18next } from "react-i18next";
import en from "./locales/en.json";
import ar from "./locales/ar.json";
import fr from "./locales/fr.json";
import es from "./locales/es.json";
import { moduleStrings } from "./modules";
import { splitHeld } from "./critical";
import { LANGS, isRtlLang, restoreLang, toLang, type Lang } from "./languages";
import { LANG_KEY, createSwitcher, type IO, type SwitchResult } from "./switch";
import { reloadForDirection } from "./restart";
import { loadStoredLanguageFlags } from "./flags";
import { prefs } from "@/lib/storage";

export { LANGS, isRtlLang, type Lang } from "./languages";
export type { SwitchResult } from "./switch";

/** Bundled with the app (offline first): all four catalogues ship in the binary. French and Spanish keys held for native review are NOT registered, so they fall back to en then ar (contract chain). */
const served = (t: object) => splitHeld(t as never).served;
void i18n.use(initReactI18next).init({
  resources: { en: { translation: en }, ar: { translation: ar }, fr: { translation: served(fr) }, es: { translation: served(es) } },
  lng: "ar", // Arabic-first (KX-03 section 03)
  supportedLngs: [...LANGS],
  fallbackLng: { fr: ["en", "ar"], es: ["en", "ar"], ar: ["en"], en: ["ar"], default: ["en"] },
  interpolation: { escapeValue: false },
  initAsync: false,
});
for (const m of moduleStrings) for (const l of LANGS) { const part = m[l]; if (part) i18n.addResourceBundle(l, "translation", l === "fr" || l === "es" ? served(part) : part, true, true); }

/** Applies layout direction. Returns true when a native restart is required for the direction to flip (only ever for Arabic <-> a left-to-right language). */
export function applyDirection(lang: string): boolean {
  const rtl = isRtlLang(lang);
  if (Platform.OS === "web") {
    if (typeof document !== "undefined") {
      document.documentElement.dir = rtl ? "rtl" : "ltr";
      document.documentElement.lang = lang;
    }
    return false;
  }
  I18nManager.allowRTL(true);
  if (I18nManager.isRTL !== rtl) {
    I18nManager.forceRTL(rtl);
    if (__DEV__ && DevSettings?.reload) DevSettings.reload();
    return true;
  }
  return false;
}

/** The OS language list, best first. Never throws (a missing native module returns []). */
export function systemLocaleTags(): string[] {
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports -- lazy: expo-localization must never break start-up
    const loc = require("expo-localization") as { getLocales?: () => { languageTag?: string; languageCode?: string | null }[] };
    return (loc.getLocales?.() ?? []).map((l) => l.languageTag ?? l.languageCode ?? "").filter(Boolean);
  } catch { return []; }
}

const realIO: IO = {
  native: Platform.OS !== "web",
  get: (k) => prefs.get(k),
  set: (k, v) => prefs.set(k, v),
  remove: (k) => prefs.remove(k),
  nativeIsRtl: () => I18nManager.isRTL,
  forceRtl: (rtl) => { I18nManager.allowRTL(true); I18nManager.forceRTL(rtl); },
  changeLanguage: (l) => i18n.changeLanguage(l),
  current: () => toLang(i18n.language),
  reload: () => reloadForDirection(),
  now: () => Date.now(),
  newId: () => `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`,
};
export const switcher = createSwitcher(realIO);
export const blockLanguageSwitch = switcher.blockSwitch;
export const registerTransientState = switcher.registerTransient;
export const setLanguageRouteProvider = switcher.setRouteProvider;
export const reconcileLanguageSwitch = switcher.reconcile;

let restoredRoute: string | null = null;
let restoredTransient: Record<string, string> = {};
/** The route a restarted language switch came from; handed out once. */
export const takeRestoredRoute = (): string | null => { const r = restoredRoute; restoredRoute = null; return r; };
/** Transient state a screen registered before the restart (registerTransientState); handed out once per id. */
export const takeRestoredTransient = (id: string): string | null => { const v = restoredTransient[id] ?? null; delete restoredTransient[id]; return v; };

/** Restores the saved language and applies the direction. Call once before first render. A corrupted, missing, unsupported or not-yet-enabled saved value never throws:
 *  it falls to the OS language (fr, es only when enabled) and then Arabic. `restore` carries the route and transient state of a language switch that restarted the app (once, only when safe). */
export async function bootstrapI18n(): Promise<{ lang: Lang; needsRestart: boolean; restore?: { route?: string; transient: Record<string, string> } }> {
  await loadStoredLanguageFlags(); // last known rollout flags first, so the saved language is judged against them
  const saved = await prefs.get(LANG_KEY);
  const { lang } = restoreLang(saved, systemLocaleTags());
  await i18n.changeLanguage(lang);
  const pending = await switcher.reconcile();
  if (pending.state === "resume") return { lang, needsRestart: !pending.reloading };
  const needsRestart = applyDirection(lang);
  restoredRoute = pending.route ?? null;
  restoredTransient = { ...pending.transient };
  const restore = pending.route || Object.keys(pending.transient).length ? { ...(pending.route ? { route: pending.route } : {}), transient: pending.transient } : undefined;
  return { lang, needsRestart, ...(restore ? { restore } : {}) };
}

/** The person picked a language. `restarting` / `needsManualRestart` say what happens to the layout direction; en, fr and es switch in place. */
export const setLanguage = (lang: unknown): Promise<SwitchResult> => switcher.setLanguage(lang);

export default i18n;
