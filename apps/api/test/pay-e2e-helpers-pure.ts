/** Pure parts of the Pay E2E helpers (no Nest, no database): shared with the unit guard src/pay-e2e-manifest.unit.spec.ts. */
/** A behaviour the system does not have yet, stated as a failed condition (counts as "red as expected" only for a PAY_E2E_PENDING case). */
export class GapError extends Error { constructor(m: string) { super(`PAY_E2E_GAP: ${m}`); this.name = 'GapError'; } }
export const gap = (cond: unknown, message: string): void => { if (!cond) throw new GapError(message); };

/** A failure that says "the behaviour is wrong" (assertion, HTTP status mismatch, GapError), as opposed to a broken test or environment. */
export function isBehaviourFailure(e: unknown): boolean {
  if (e instanceof GapError) return true;
  const x = e as { matcherResult?: unknown; message?: string; name?: string };
  if (x?.matcherResult) return true;
  return /^expected \d{3} "/.test(String(x?.message ?? '')); // supertest: expected 200 "OK", got 500 ...
}

