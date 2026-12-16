/**
 * KIORLY_I18N_FR_ES (W2-MP-OPS). Local mirror of the parts of `@kiorly/contracts/i18n` (1.91.0) the Control Center needs.
 * @kiorly/contracts 1.91.0 is not vendored in this repository yet (vendor/ holds 1.88.0), so the registry, the preference
 * resolver, plural selection and the pseudo-expansion tool are mirrored here with identical names and behaviour. When the
 * tarball is vendored, replace the body of this file with a re-export and delete nothing else.
 * Evidence: BUILT, FIXTURE_TESTED (apps/ops/src/__tests__/i18n-fr-es.test.ts). Review status of every fr and es string: MACHINE_DRAFT.
 */

export const LOCALE_IDS = ["ar", "en", "fr", "es"] as const;
export type LocaleId = (typeof LOCALE_IDS)[number];

/** Autonyms: each language names itself in its own script, in this fixed order, never a flag. */
export const LOCALE_AUTONYMS: Readonly<Record<LocaleId, string>> = { ar: "العربية", en: "English", fr: "Français", es: "Español" };
export const LOCALE_DIR: Readonly<Record<LocaleId, "rtl" | "ltr">> = { ar: "rtl", en: "ltr", fr: "ltr", es: "ltr" };
/** Intl locale per language (Latin numerals by default, the founder's Western-digit default of 28 Nov 2026). */
export const LOCALE_INTL: Readonly<Record<LocaleId, string>> = { ar: "ar-EG", en: "en-GB", fr: "fr-FR", es: "es-ES" };
/** Fallback chain per language (contract fallback policy): fr and es fall back to the approved English source, then Arabic. */
export const FALLBACK_CHAIN: Readonly<Record<LocaleId, readonly LocaleId[]>> = { ar: ["ar", "en"], en: ["en", "ar"], fr: ["fr", "en", "ar"], es: ["es", "en", "ar"] };
export const REVIEW_STATUSES = ["MACHINE_DRAFT", "HUMAN_REVIEWED", "NATIVE_CRITICAL_APPROVED", "SOURCE_APPROVED"] as const;
export type ReviewStatus = (typeof REVIEW_STATUSES)[number];
/** Review status of every string shipped by this package for fr and es. */
export const BUNDLE_REVIEW_STATUS: Readonly<Record<LocaleId, ReviewStatus>> = { ar: "SOURCE_APPROVED", en: "SOURCE_APPROVED", fr: "MACHINE_DRAFT", es: "MACHINE_DRAFT" };

export const isLocaleId = (v: unknown): v is LocaleId => typeof v === "string" && (LOCALE_IDS as readonly string[]).includes(v);

/** `fr-CA`, `es-MX`, `ar_EG` resolve to the base language; the region never selects another language; hostile input returns null. */
export function toLocaleId(raw: unknown): LocaleId | null {
  if (typeof raw !== "string" || raw.length === 0 || raw.length > 35) return null;
  const m = /^([a-zA-Z]{2,3})(?:[-_][a-zA-Z0-9]{2,8}){0,3}$/.exec(raw.trim());
  if (!m) return null;
  const base = m[1]!.toLowerCase();
  return isLocaleId(base) ? base : null;
}

/** CLDR plural categories the language needs. Arabic has six, English two, French and Spanish three (one, many for millions, other). */
export const PLURAL_CATEGORIES: Readonly<Record<LocaleId, readonly string[]>> = {
  ar: ["zero", "one", "two", "few", "many", "other"],
  en: ["one", "other"],
  fr: ["one", "many", "other"],
  es: ["one", "many", "other"],
};

export const selectPlural = (locale: LocaleId, n: number): string => new Intl.PluralRules(LOCALE_INTL[locale]).select(n);

/** Money travels as integer minor units; the amount never changes with the language, only the grouping and symbols do. */
export const formatMinorUnits = (minor: number, locale: LocaleId, currency = "EGP", decimals = 2): string =>
  new Intl.NumberFormat(LOCALE_INTL[locale], { style: "currency", currency, minimumFractionDigits: decimals, maximumFractionDigits: decimals }).format(minor / 10 ** decimals);

/** Dates are shown in Egypt time whatever the language. */
export const formatDate = (iso: string | number | Date, locale: LocaleId, opts: Intl.DateTimeFormatOptions = { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" }): string =>
  new Intl.DateTimeFormat(LOCALE_INTL[locale], { timeZone: "Africa/Cairo", ...opts }).format(new Date(iso));

// ---------------------------------------------------------------------------------------------------------------------
// Preference resolution (CONTRACT section 3). Pure: callers pass what they read.

export interface ResolveInput {
  /** `?lang=fr` or a `/fr/` prefix. Applies to this view only: persist is always false. */
  url?: string | null;
  /** Saved authenticated account preference (the Control Center has no account-level language API yet: always absent). */
  account?: string | null;
  /** Device preference (localStorage). */
  device?: string | null;
  /** `navigator.languages`. */
  browser?: readonly string[];
  market?: string | null;
  platform?: string | null;
  /** Rollout switches (`LocaleSupport.selectable`): a language that is off is skipped and reported, never fatal. */
  selectable: (id: LocaleId) => boolean;
}
export interface Resolved { locale: LocaleId; source: "url" | "account" | "device" | "browser" | "market" | "platform"; persist: false; rejected: string[] }

export function resolveLocale(input: ResolveInput): Resolved {
  const rejected: string[] = [];
  const pick = (raw: string | null | undefined): LocaleId | null => {
    if (raw == null || raw === "") return null;
    const id = toLocaleId(raw);
    if (!id || !input.selectable(id)) { rejected.push(String(raw).slice(0, 40)); return null; }
    return id;
  };
  const steps: Array<[Resolved["source"], () => LocaleId | null]> = [
    ["url", () => pick(input.url)],
    ["account", () => pick(input.account)],
    ["device", () => pick(input.device)],
    ["browser", () => { for (const b of input.browser ?? []) { const id = pick(b); if (id) return id; } return null; }],
    ["market", () => pick(input.market)],
    ["platform", () => pick(input.platform)],
  ];
  for (const [source, fn] of steps) { const locale = fn(); if (locale) return { locale, source, persist: false, rejected }; }
  return { locale: "en", source: "platform", persist: false, rejected };
}

// ---------------------------------------------------------------------------------------------------------------------
// Pseudo-expansion (CONTRACT section 7): accented look-alikes, about 40% longer, bracketed; placeholders unchanged.

const LOOK_ALIKE: Record<string, string> = { a: "á", e: "é", i: "í", o: "ó", u: "ú", c: "ç", n: "ñ", y: "ý", A: "Á", E: "É", I: "Í", O: "Ó", U: "Ú", C: "Ç", N: "Ñ", Y: "Ý" };
const PLACEHOLDER = /(\{\{[^}]*\}\}|\{[a-zA-Z_]+(?::[^}]*)?\}|<[^>]+>|&[a-z]+;)/;

export function pseudoLocalize(text: string, expansion = 0.4): string {
  const parts = text.split(PLACEHOLDER);
  const letters = parts.reduce((n, p, i) => n + (i % 2 === 0 ? p.length : 0), 0);
  const pad = "·".repeat(Math.ceil(letters * expansion));
  return `[${parts.map((p, i) => (i % 2 === 1 ? p : [...p].map((c) => LOOK_ALIKE[c] ?? c).join(""))).join("")}${pad}]`;
}

type Tree = { [k: string]: unknown };
export function pseudoLocalizeTree<T>(tree: T, expansion = 0.4): T {
  if (typeof tree === "string") return pseudoLocalize(tree, expansion) as unknown as T;
  if (Array.isArray(tree)) return tree.map((x) => pseudoLocalizeTree(x, expansion)) as unknown as T;
  if (tree && typeof tree === "object") return Object.fromEntries(Object.entries(tree as Tree).map(([k, v]) => [k, pseudoLocalizeTree(v, expansion)])) as T;
  return tree;
}

export const placeholdersOf = (s: string): string[] => (s.match(/\{\{[^}]*\}\}|\{[a-zA-Z_]+(?::[^}]*)?\}/g) ?? []).sort();
