// Kill switch `kuxf.deep_links` of the shared KUXF deep-link resolver (contracts 2.15.0 flag catalogue, W391). The patient app adopted only `@kiorly/deep-links`
// (no scanner, no offline queue), so `kuxf.barcode` and `kuxf.offline` have nothing to switch here.
// Source: the app's own `GET /api/v1/flags/effective` result (`useFlags`). Rule (founder order, flags default ON): an absent key, a missing answer or `enabled: true`
// keeps the capability ON; only an explicit `enabled: false` switches it off. The last answer is kept on the device (a key list, no data) so a link that opens the
// app cold is judged by the last known state. Never used for sign-in; the link table has no revocation or withdrawal route.
import { prefs } from "@/lib/storage";

export const KUXF_DEEP_LINKS = "kuxf.deep_links" as const;
const KEY = "kw-kuxf-off";
let off: ReadonlySet<string> = new Set();

type EffectiveFlags = { flags?: Record<string, { enabled?: boolean } | undefined> } | null | undefined;

/** Called with each fresh flags answer; persists the off list. */
export function rememberKuxfFlags(data: EffectiveFlags): void {
  const next = new Set<string>();
  const f = data?.flags;
  if (f && f[KUXF_DEEP_LINKS]?.enabled === false) next.add(KUXF_DEEP_LINKS);
  off = next;
  void prefs.set(KEY, JSON.stringify([...next]));
}

/** Restores the last known state (call before resolving a link that cold-starts the app). */
export async function loadKuxfFlags(): Promise<void> {
  try { const raw = await prefs.get(KEY); const l = raw ? (JSON.parse(raw) as unknown) : []; off = new Set(Array.isArray(l) ? l.filter((x): x is string => x === KUXF_DEEP_LINKS) : []); } catch { off = new Set(); }
}

/** Default ON: only an explicit `false` turns it off. */
export const isDeepLinksOn = (): boolean => !off.has(KUXF_DEEP_LINKS);
export const resetKuxfFlagsForTests = (): void => { off = new Set(); };
