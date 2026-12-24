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

export const PAY_E2E_PENDING: Record<string, PendingCase> = {};

/** Empty since W265 (24 Dec 2026): E02 and E06 failed on test-fixture defects (E02 asked for a link on an already covered instalment, answered 409 INSTALLMENT_PAID by design; E06's seed booked 10000 refunded without the settled Refund row, so reconciled was correctly false), not on missing behaviour. The count may only go down. Lowering it is part of the PR that implements a behaviour; the unit guard fails when the manifest is larger than this. */
export const PAY_E2E_PENDING_CEILING = 0;
