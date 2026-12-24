/** The single-use ticket of a provider-site handoff is held in this tab only while the patient signs in; it never goes into the sign-in address. */
const KEY = "kx.site-request-ticket";
export const TICKET_RE = /^ho_[A-Za-z0-9_-]{22}$/;
export const keepTicket = (ticket: string): void => { try { if (TICKET_RE.test(ticket)) sessionStorage.setItem(KEY, ticket); } catch { /* no storage: the patient asks the site for a new link */ } };
export function takeTicket(): string | null {
  try { const t = sessionStorage.getItem(KEY); sessionStorage.removeItem(KEY); return t && TICKET_RE.test(t) ? t : null; } catch { return null; }
}
