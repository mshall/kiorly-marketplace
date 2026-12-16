import { intlTag } from "@/i18n/languages";
/** Intl tag from the contract registry: ar-EG, en, fr, es, all with Western digits. English keeps its en-GB date order. */
const loc = (lang: string) => (lang.startsWith("en") ? "en-GB" : intlTag(lang));
const TZ = "Africa/Cairo";
/** Western digits 0-9 in every language (founder decision 28 Nov 2026). Some Hermes/iOS builds ignore `-u-nu-latn` for dates, so the result is normalised here too. */
export const westernDigits = (s: string) => s.replace(/[\u0660-\u0669]/g, (d) => String(d.charCodeAt(0) - 0x660)).replace(/[\u06F0-\u06F9]/g, (d) => String(d.charCodeAt(0) - 0x6f0));

export const formatMoney = (egp: number, lang: string) =>
  westernDigits(new Intl.NumberFormat(loc(lang), { style: "currency", currency: "EGP", maximumFractionDigits: 0 }).format(egp));
export const formatTime = (iso: string, lang: string) =>
  westernDigits(new Intl.DateTimeFormat(loc(lang), { hour: "numeric", minute: "2-digit", timeZone: TZ }).format(new Date(iso)));
export const formatDay = (iso: string, lang: string) =>
  Number.isNaN(Date.parse(iso)) ? "" : westernDigits(new Intl.DateTimeFormat(loc(lang), { weekday: "short", day: "numeric", month: "short", timeZone: TZ }).format(new Date(iso)));
export const formatDayLong = (iso: string, lang: string) =>
  Number.isNaN(Date.parse(iso)) ? "" : westernDigits(new Intl.DateTimeFormat(loc(lang), { weekday: "long", day: "numeric", month: "long", year: "numeric", timeZone: TZ }).format(new Date(iso)));
export const formatNumber = (n: number, lang: string, digits = 1) =>
  westernDigits(new Intl.NumberFormat(loc(lang), { maximumFractionDigits: digits }).format(n));

/** Calendar-day key in Africa/Cairo, used to group slots. */
export const dayKey = (iso: string) => new Intl.DateTimeFormat("en-CA", { timeZone: TZ }).format(new Date(iso));

export const pick = (o: object, base: string, lang: string): string => {
  const rec = o as Record<string, unknown>;
  const ar = rec[`${base}Ar`] as string | null | undefined;
  const en = rec[`${base}En`] as string | null | undefined;
  return (lang.startsWith("ar") ? ar ?? en : en ?? ar) ?? "";
};

export const formatCountdown = (ms: number) => {
  const s = Math.max(0, Math.floor(ms / 1000));
  return `${String(Math.floor(s / 60)).padStart(2, "0")}:${String(s % 60).padStart(2, "0")}`;
};
