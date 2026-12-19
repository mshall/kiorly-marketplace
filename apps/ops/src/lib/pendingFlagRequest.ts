// A flag, gate or approval change that the API refused with 401 STEP_UP_REQUIRED. The MFA check is a full-page round trip to Passport, which would drop the
// dialog and the typed choices; the exact request is kept here (sessionStorage: this tab only, no token, no secret) so it can be replayed after the check.
export interface PendingFlagRequest { method: "PUT" | "POST"; path: string; body?: unknown; summary: string; at: number }
const KEY = "kx-pending-flag-request";
export const PENDING_MAX_AGE_MS = 5 * 60_000 // short: the redirect fallback only has to survive one MFA sign-in;

export const savePending = (r: Omit<PendingFlagRequest, "at">, now = Date.now()): void => { try { sessionStorage.setItem(KEY, JSON.stringify({ ...r, at: now })); } catch { /* storage unavailable: the user repeats the change */ } };
export function loadPending(now = Date.now()): PendingFlagRequest | null {
  try {
    const raw = sessionStorage.getItem(KEY); if (!raw) return null;
    const r = JSON.parse(raw) as PendingFlagRequest;
    if (!r || typeof r.path !== "string" || !r.path.startsWith("/admin/") || (r.method !== "PUT" && r.method !== "POST") || now - r.at > PENDING_MAX_AGE_MS) { clearPending(); return null; }
    return r;
  } catch { clearPending(); return null; }
}
export const clearPending = (): void => { try { sessionStorage.removeItem(KEY); } catch { /* nothing to clear */ } };
