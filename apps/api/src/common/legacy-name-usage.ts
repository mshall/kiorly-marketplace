import { Logger } from '@nestjs/common';

/**
 * Legacy-name use meter (Kiorly naming migration, name map N11 and N12). Measures, per process, which retired request-header names callers still
 * send, so the dated retirement of a legacy reader rests on observed use. Additive and OFF by default (`KIORLY_LEGACY_USE_LOG=1` turns it on):
 * when off the middleware is a no-op. It records the header NAME and a counter only: never a value, an IP, a user or any personal data.
 * It never changes a request or a response.
 */
const LEGACY_HEADER_PREFIX = 'x-kiorex-';
const counts = new Map<string, number>();
const log = new Logger('LegacyNameUse');

export const legacyUseEnabled = (env: NodeJS.ProcessEnv = process.env) => env.KIORLY_LEGACY_USE_LOG === '1';

/** Counts the legacy header names present on one request; logs one structured line the first time a name is seen in this process. */
export function noteLegacyHeaders(headers: Record<string, unknown> | undefined): string[] {
  const seen: string[] = [];
  for (const name of Object.keys(headers ?? {})) {
    if (!name.toLowerCase().startsWith(LEGACY_HEADER_PREFIX)) continue;
    const key = name.toLowerCase();
    seen.push(key);
    const n = (counts.get(key) ?? 0) + 1;
    counts.set(key, n);
    if (n === 1) log.log(JSON.stringify({ event: 'legacy_header_used', kind: 'header', key }));
  }
  return seen;
}

export const legacyUseSnapshot = (): Record<string, number> => Object.fromEntries(counts);
export const legacyUseReset = () => counts.clear();

export function legacyNameUsageMiddleware(req: { headers?: Record<string, unknown> }, _res: unknown, next: () => void): void {
  if (legacyUseEnabled()) noteLegacyHeaders(req.headers);
  next();
}
