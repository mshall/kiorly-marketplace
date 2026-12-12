/**
 * Private search terms (Depth Master 05): what a patient typed is not put in the page URL (history, referrers, shared links, screenshots).
 * The URL carries an opaque token; the text lives in this tab's sessionStorage only, so a refresh in the same tab still works and a copied link carries no words.
 * An old link with ?q= still opens (read, never written).
 */
const KEY = "kx.sq";
type Held = Record<string, string>;
const read = (): Held => { try { return JSON.parse(window.sessionStorage.getItem(KEY) ?? "{}") as Held; } catch { return {}; } };
const write = (h: Held) => { try { window.sessionStorage.setItem(KEY, JSON.stringify(h)); } catch { /* private mode: the term simply is not remembered */ } };
const token = (s: string) => { let h = 5381; for (const c of s) h = ((h * 33) ^ c.codePointAt(0)!) >>> 0; return h.toString(36); }; // stable per text: same words, same URL

export function holdQuery(text: string): string {
  const t = token(text);
  const h = read(); delete h[t]; h[t] = text; // most recent last
  const keys = Object.keys(h); for (const k of keys.slice(0, Math.max(0, keys.length - 20))) delete h[k];
  write(h); return t;
}
export const heldQuery = (t: string | null): string | undefined => (t ? read()[t] : undefined);
