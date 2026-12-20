/**
 * Control Center country header (R-18).
 * Ops sends `X-Kiorly-Market`.
 * Default EG matches the shell country indicator until a market picker is wired.
 */
export const OPS_MARKET_HEADER = "X-Kiorly-Market";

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

/** Attach the market header unless a caller already set it. */
export function withOpsMarketHeaders(headers: Record<string, string> = {}): Record<string, string> {
  const has = Object.keys(headers).some((k) => k.toLowerCase() === OPS_MARKET_HEADER.toLowerCase());
  if (has) return headers;
  return { ...headers, [OPS_MARKET_HEADER]: getOpsMarket() };
}
