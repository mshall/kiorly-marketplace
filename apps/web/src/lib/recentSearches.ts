/**
 * Recent searches are OFF unless the person turns them on (Depth Master 05). They live on this device only (localStorage), are never sent anywhere, hold typed words,
 * and turning the switch off deletes them. Health-looking and emergency phrases are never stored.
 */
import { isEmergencyQuery } from "./emergency";
const ON = "kx.recent.on", LIST = "kx.recent";
const listeners = new Set<() => void>();
const bump = () => listeners.forEach((l) => l());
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
export const recentList = (): string[] => { if (!recentEnabled()) return []; try { return (JSON.parse(get(LIST) ?? "[]") as string[]).filter((s) => typeof s === "string").slice(0, 5); } catch { return []; } };
export const getRecentListSnapshot = () => recentList();
export function rememberSearch(text: string) {
  const t = text.trim();
  if (!recentEnabled() || t.length < 2 || t.length > 80 || isEmergencyQuery(t)) return;
  put(LIST, JSON.stringify([t, ...recentList().filter((x) => x !== t)].slice(0, 5)));
  bump();
}
export const clearRecent = () => { put(LIST, null); bump(); };
