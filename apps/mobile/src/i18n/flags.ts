import { prefs } from "@/lib/storage";
import { setLanguageFlags } from "./languages";

/** platform.i18n_fr / platform.i18n_es reach the app through GET /api/v1/bootstrap `features.i18nFr` / `features.i18nEs` (additive; the API does not send them yet, so both stay OFF).
 *  The last known value is persisted so an offline cold start with an expired bootstrap cache keeps the same languages; an unknown, malformed or missing value fails closed (OFF). */
export const FLAGS_KEY = "kx-lang-flags";

const bool = (v: unknown): boolean => v === true;

export async function loadStoredLanguageFlags(): Promise<void> {
  try {
    const o = JSON.parse((await prefs.get(FLAGS_KEY)) ?? "null") as { fr?: unknown; es?: unknown } | null;
    setLanguageFlags({ fr: bool(o?.fr), es: bool(o?.es) });
  } catch { setLanguageFlags({}); }
}

export async function applyBootstrapLanguageFlags(features: { i18nFr?: unknown; i18nEs?: unknown } | null | undefined): Promise<void> {
  const next = { fr: bool(features?.i18nFr), es: bool(features?.i18nEs) };
  setLanguageFlags(next);
  await prefs.set(FLAGS_KEY, JSON.stringify(next));
}
