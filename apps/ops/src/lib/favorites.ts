/** Session-scoped Control Center favorites (no server store; clears when the tab session ends). */
const KEY = "kiorly.controlCenter.favorites";

export type Favorite = { to: string; label: string };

export function readFavorites(): Favorite[] {
  try {
    const raw = sessionStorage.getItem(KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as Favorite[];
    return Array.isArray(parsed) ? parsed.filter((f) => typeof f?.to === "string" && typeof f?.label === "string").slice(0, 20) : [];
  } catch {
    return [];
  }
}

export function writeFavorites(items: Favorite[]): void {
  try {
    sessionStorage.setItem(KEY, JSON.stringify(items.slice(0, 20)));
  } catch {
    /* ignore quota */
  }
}

export function toggleFavorite(to: string, label: string): Favorite[] {
  const cur = readFavorites();
  const next = cur.some((f) => f.to === to) ? cur.filter((f) => f.to !== to) : [...cur, { to, label }];
  writeFavorites(next);
  return next;
}

export function isFavorite(to: string): boolean {
  return readFavorites().some((f) => f.to === to);
}
