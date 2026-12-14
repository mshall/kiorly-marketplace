/**
 * Recent searches are OFF unless the person turns them on (Depth Master 05). They live on this device only (localStorage), are never sent anywhere, hold typed words,
 * and turning the switch off deletes them. Health-looking and emergency phrases are never stored.
 */
import { isEmergencyQuery } from "./emergency";
const ON = "kx.recent.on", LIST = "kx.recent";
const listeners = new Set<() => void>();
/** Stable empty snapshot for useSyncExternalStore (React 19 requires Object.is-stable getSnapshot). */
const EMPTY_LIST: readonly string[] = Object.freeze([]);
let cachedRaw: string | null | undefined = undefined;
let cachedList: readonly string[] = EMPTY_LIST;
const bump = () => {
  cachedRaw = undefined; // force re-read after any write
  listeners.forEach((l) => l());
};
const get = (k: string) => { try { return window.localStorage.getItem(k); } catch { return null; } };
const put = (k: string, v: string | null) => { try { if (v === null) window.localStorage.removeItem(k); else window.localStorage.setItem(k, v); } catch { /* storage unavailable: nothing is remembered */ } };

export const recentEnabled = () => get(ON) === "1";
/** React subscribe for device-only recent-search preference (Depth Master 05). */
export function subscribeRecent(onStoreChange: () => void) {
  listeners.add(onStoreChange);
  return () => { listeners.delete(onStoreChange); };
}
export const getRecentEnabledSnapshot = () => recentEnabled();
export function setRecentEnabled(on: boolean) { put(ON, on ? "1" : null); if (!on) put(LIST, null); bump(); }
export const recentList = (): string[] => [...getRecentListSnapshot()];
/** Cached list snapshot — same reference until the store bumps (required by useSyncExternalStore). */
export function getRecentListSnapshot(): readonly string[] {
  if (!recentEnabled()) {
    cachedRaw = null;
    cachedList = EMPTY_LIST;
    return EMPTY_LIST;
  }
  const raw = get(LIST) ?? "[]";
  if (raw === cachedRaw) return cachedList;
  try {
    const next = (JSON.parse(raw) as string[]).filter((s) => typeof s === "string").slice(0, 5);
    cachedRaw = raw;
    cachedList = next.length === 0 ? EMPTY_LIST : Object.freeze(next);
    return cachedList;
  } catch {
    cachedRaw = raw;
    cachedList = EMPTY_LIST;
    return EMPTY_LIST;
  }
}
export function rememberSearch(text: string) {
  const t = text.trim();
  if (!recentEnabled() || t.length < 2 || t.length > 80 || isEmergencyQuery(t)) return;
  put(LIST, JSON.stringify([t, ...recentList().filter((x) => x !== t)].slice(0, 5)));
  bump();
}
export const clearRecent = () => { put(LIST, null); bump(); };
