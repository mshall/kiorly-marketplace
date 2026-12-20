/**
 * Control Center country header (R-18).
 * Ops prefers `X-Kiorly-Market`; the API still accepts legacy `X-Kiorly-Market`.
 * Default EG matches the shell country indicator until a market picker is wired.
 */
export const OPS_MARKET_HEADER = "X-Kiorly-Market";
/** Legacy alias — still accepted by the API; do not send from new ops code. */
export const OPS_MARKET_HEADER_LEGACY = "X-Kiorly-Market";

const STORAGE_KEYS = ["kx-ops-market", "kx-market"] as const;

export function getOpsMarket(): string {
  if (typeof window === "undefined") return "EG";
  try {
    for (const key of STORAGE_KEYS) {
      const v = window.localStorage.getItem(key);
      if (v && /^[A-Za-z]{2}$/.test(v.trim())) return v.trim().toUpperCase();
    }
  } catch {
    /* storage may be blocked */
  }
  return "EG";
}

/** Attach the preferred market header unless a caller already set either alias. */
export function withOpsMarketHeaders(headers: Record<string, string> = {}): Record<string, string> {
  const hasPreferred = Object.keys(headers).some((k) => k.toLowerCase() === OPS_MARKET_HEADER.toLowerCase());
  const hasLegacy = Object.keys(headers).some((k) => k.toLowerCase() === OPS_MARKET_HEADER_LEGACY.toLowerCase());
  if (hasPreferred || hasLegacy) return headers;
  return { ...headers, [OPS_MARKET_HEADER]: getOpsMarket() };
}
