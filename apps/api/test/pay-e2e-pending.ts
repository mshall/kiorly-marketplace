/**
 * PAY_E2E_PENDING (W108, 24 Dec 2026): the Pay end-to-end cases whose behaviour is NOT implemented yet. This file is the single manifest.
 *
 * How a pending case runs (test/pay-e2e-helpers.ts `payCase`): its body runs in full, with its real assertions. It is accepted as "red as expected" ONLY when the body fails
 * with a behaviour failure (a failed `expect`, a supertest status mismatch or a GapError). An infrastructure error (connection refused, TypeError, unknown column) fails the suite,
 * and a pending case that PASSES fails the suite too ("remove it from PAY_E2E_PENDING"): the list can only shrink, never hide a failure. No assertion is weakened to make a case pass.
 *
 * CI prints this list (src/pay-e2e-manifest.unit.spec.ts, unit job) and fails when it grows past PAY_E2E_PENDING_CEILING or when it disagrees with Docs/PAY_E2E_MATRIX.md.
 * Lowering the ceiling is part of the PR that implements the behaviour; raising it needs the coordinator.
 */
export interface PendingCase { reason: string; unblockedBy: string; owner: string }

export const PAY_E2E_PENDING: Record<string, PendingCase> = {
  'E02': { reason: 'The marketplace creates the link and binds the payer by writing its own PaymentIntent table; with Pay provider-owned the payer association must go through the Pay owner (claimSub).', unblockedBy: 'marketplace PR #501 (passport-finance reads and writes through SVC.payReads) + AH-C1 payment authority design (W107)', owner: 'W26' },
  'E03b': { reason: 'Repeating the Passport instalment link request must return the same Pay-owned link; today the reuse check reads the marketplace PaymentIntent table, which holds no Pay rows.', unblockedBy: 'marketplace PR #501', owner: 'W26' },
  'E04b': { reason: 'Concurrent Passport link requests must create exactly one Pay-owned intent; the marketplace-side bind is not atomic against the Pay owner yet.', unblockedBy: 'marketplace PR #501 + W107 payer-association contract', owner: 'W26' },
  'E06': { reason: 'The Passport financial centre reads payments from the marketplace database; payments written by the Pay owner (provider database) are invisible to it.', unblockedBy: 'marketplace PR #501', owner: 'W26' },
  'E07': { reason: 'The instalment balance is derived from the same marketplace-side read, so a capture in Pay does not move it.', unblockedBy: 'marketplace PR #501', owner: 'W26' },
  'E08b': { reason: 'The Passport invoice and receipt list are built from the same marketplace-side read.', unblockedBy: 'marketplace PR #501', owner: 'W26' },
  'E12': { reason: 'Payer and patient isolation is defined over payments the marketplace cannot see today; the isolation proof needs the Pay-owned rows.', unblockedBy: 'marketplace PR #501', owner: 'W26' },
  'E13': { reason: 'Retry after a partial persistence (link created in Pay, instalment bind failed) cannot converge while the bind and the link live in different databases without the owner contract.', unblockedBy: 'marketplace PR #501 + W107 payment authority design', owner: 'W26' },
  'E15': { reason: 'While Pay is unreachable the Passport finance view must answer 503 or flag itself degraded; today it answers 200 with zero payments from its own empty table, and recovery is not defined.', unblockedBy: 'marketplace PR #501 + W107 degraded-read contract', owner: 'W26' },
};

/** The count may only go down. Lowering it is part of the PR that implements a behaviour; the unit guard fails when the manifest is larger than this. */
export const PAY_E2E_PENDING_CEILING = 9;
