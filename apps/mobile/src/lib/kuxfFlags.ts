// Kill switches of shared KUXF capabilities in the patient app: kuxf.deep_links (W391) and, added in WN-10, kuxf.wallet and kuxf.nfc.
// Source: the app's own `GET /api/v1/flags/effective` result (`useFlags`, which already calls rememberKuxfFlags). Rule (founder order, flags default ON):
// an absent key, a missing answer or `enabled: true` keeps the capability ON; only an explicit `enabled: false` switches it off. The last answer is kept
// on the device (a key list, no data) so a link or cold start is judged by the last known state. Never used for sign-in, revocation or withdrawal.
import { prefs } from "@/lib/storage";

export const KUXF_DEEP_LINKS = "kuxf.deep_links" as const;
export const KUXF_WALLET = "kuxf.wallet" as const;
export const KUXF_NFC = "kuxf.nfc" as const;
export const KUXF_TRACKED_KEYS = [KUXF_DEEP_LINKS, KUXF_WALLET, KUXF_NFC] as const;
export type KuxfPatientKey = (typeof KUXF_TRACKED_KEYS)[number];
const KEY = "kw-kuxf-off";
let off: ReadonlySet<string> = new Set();

type EffectiveFlags = { flags?: Record<string, { enabled?: boolean } | undefined> } | null | undefined;

/** Called with each fresh flags answer; persists the off list. */
export function rememberKuxfFlags(data: EffectiveFlags): void {
  const next = new Set<string>();
  const f = data?.flags;
  if (f) for (const k of KUXF_TRACKED_KEYS) if (f[k]?.enabled === false) next.add(k);
  off = next;
  void prefs.set(KEY, JSON.stringify([...next]));
}

/** Restores the last known state (call before resolving a link that cold-starts the app). */
export async function loadKuxfFlags(): Promise<void> {
  try { const raw = await prefs.get(KEY); const l = raw ? (JSON.parse(raw) as unknown) : []; off = new Set(Array.isArray(l) ? l.filter((x): x is string => typeof x === "string" && (KUXF_TRACKED_KEYS as readonly string[]).includes(x)) : []); } catch { off = new Set(); }
}

/** Default ON: only an explicit `false` turns it off. */
export const isDeepLinksOn = (): boolean => !off.has(KUXF_DEEP_LINKS);
export const isKuxfPatientFlagOn = (key: KuxfPatientKey): boolean => !off.has(key);
export const resetKuxfFlagsForTests = (): void => { off = new Set(); };
