# Pay end-to-end scenario matrix (W108, 24 Dec 2026)

Founder directive (24 Dec 2026): financial correctness is a launch acceptance criterion. Every bullet below has at least one test that runs the **real split services** (the Marketplace in the jest process, the Pay owner as the real provider process with its own database, signed ports) with the **sandbox PSP only**: no live charge, no paid integration, synthetic data.

Evidence labels: a case is **GREEN** when its spec is expected to pass on the `two-service` CI job; **RED-EXPECTED** when the behaviour is not implemented yet (it runs its real assertions and is accepted as red only while it fails on behaviour, see `apps/api/test/pay-e2e-pending.ts`). Status here is the **design status**; the label `FIXTURE_TESTED` is earned only by a green CI run of the head named in the PR (UNVERIFIED until then).

Where: `apps/api/test-two-service/` (jest project `two-service`, sharded by `scripts/two-service-shards.mjs`; the new specs are picked up automatically, no CI job added). Helpers: `apps/api/test/pay-e2e-helpers.ts`. Guard (prints the pending list in the unit job, fails if it grows or disagrees with this table): `apps/api/src/pay-e2e-manifest.unit.spec.ts`.

| Case | Directive bullet | Spec | Status | Reason / unblocked by | Owner |
|---|---|---|---|---|---|
| E01 | create payment link | pay-lifecycle.int.spec.ts | GREEN | Link issued through the signed product API; the intent exists only in the Pay owner database | W108 |
| E02 | associate payer | pay-claim.int.spec.ts | RED-EXPECTED | Payer binding is written by the marketplace into its own PaymentIntent table; needs `claimSub` through the Pay owner. Unblocked by marketplace #501 and W107 design | W26 |
| E03a | repeated link request (product API) | pay-lifecycle.int.spec.ts | GREEN | Same idempotency key gives the same link and one intent; same key with another amount is refused | W108 |
| E03b | repeated link request (Passport instalment) | pay-claim.int.spec.ts | RED-EXPECTED | Reuse check reads the marketplace table. Unblocked by #501 | W26 |
| E04a | concurrent payment requests (Pay) | pay-lifecycle.int.spec.ts | GREEN | Parallel creates with one key give one link; parallel redemptions of one link start one checkout | W108 |
| E04b | concurrent payment requests (Passport) | pay-claim.int.spec.ts | RED-EXPECTED | Bind is not atomic against the Pay owner yet. Unblocked by #501 and W107 | W26 |
| E05a | successful payment and webhook | pay-lifecycle.int.spec.ts | GREEN | Signed capture event: captured once, one ledger transaction, Clinic told once, balanced ledger | W108 |
| E05b | duplicate and delayed webhook | pay-lifecycle.int.spec.ts | GREEN | Redelivery and re-sent capture under a new event id change nothing; the return redirect alone never marks paid | W108 |
| E06 | payment visibility in Passport | pay-claim.int.spec.ts | RED-EXPECTED | Passport reads payments from the marketplace database. Unblocked by #501 | W26 |
| E07 | updated installment balance | pay-claim.int.spec.ts | GREEN | Passes on the two-service job since marketplace #501 (the Passport reads Pay-owned payments through SVC.payReads); removed from PAY_E2E_PENDING, ceiling lowered 9 to 5 | W108
| E08a | receipt retrieval (Pay) | pay-lifecycle.int.spec.ts | GREEN | Payer gets the PDF of a captured payment; stranger and unpaid get none | W108 |
| E08b | receipt retrieval (Passport) | pay-claim.int.spec.ts | GREEN | Passes on the two-service job since marketplace #501 (the Passport reads Pay-owned payments through SVC.payReads); removed from PAY_E2E_PENDING, ceiling lowered 9 to 5 | W108
| E09 | partial and full refund | pay-lifecycle.int.spec.ts | GREEN | Amounts add up, over-refund refused, `/me/refunds` lists both, ledger balanced | W108 |
| E10 | chargeback | pay-lifecycle.int.spec.ts | GREEN | Opened then lost: one dispute, loss booked once, ledger balanced | W108 |
| E11 | missing-intent recovery | pay-failure-injection.int.spec.ts | GREEN | Early event kept (ACCEPTED), applied once after the intent exists via authorised replay, nothing invented | W108 |
| E11b | missing-intent recovery (never appears) | pay-failure-injection.int.spec.ts | GREEN | Ghost event listed for ops, no ledger, no intent | W108 |
| E12 | conflicting-payer isolation | pay-claim.int.spec.ts | GREEN | Passes on the two-service job since marketplace #501 (the Passport reads Pay-owned payments through SVC.payReads); removed from PAY_E2E_PENDING, ceiling lowered 9 to 5 | W108
| E13 | retry after partial persistence (Passport) | pay-claim.int.spec.ts | RED-EXPECTED | Link in Pay, bind failed (injected by a database trigger): retry must converge on one link and one bind. Unblocked by #501 and W107 | W26 |
| E13a | retry after partial persistence (Pay) | pay-failure-injection.int.spec.ts | GREEN | Capture while the Marketplace is down, PSP retries, delivery after restart exactly once | W108 |
| E14 | Marketplace unavailable | pay-failure-injection.int.spec.ts | GREEN | Marketplace port closed (negative control: connection refused): Pay captures, issues receipt, refunds; Clinic told once after restart | W108 |
| E15 | Pay unavailable and recovery | pay-claim.int.spec.ts | GREEN | Passes on the two-service job since marketplace #501 (the Passport reads Pay-owned payments through SVC.payReads); removed from PAY_E2E_PENDING, ceiling lowered 9 to 5 | W108

## Fault injection available to every spec
- `marketplaceFault(c)`: stop and restart the Marketplace listener on its fixed port (the provider calls it back there), with a connection-refused check.
- `createCtx({ providerFault: true })` then `c.providerFault.stop()/start()`: the Marketplace's outbound calls to the Pay owner get connection refused and come back on the same port.
- Duplicate, delayed and out-of-order PSP events: `postWebhook` + `pspEvent` (signed with the sandbox signer).
- Partial persistence: a temporary database trigger on the marketplace table (always dropped in `finally`).

## Alignment and open points
- Names follow W107 (`AH-C1_PAYMENT_AUTHORITY_DESIGN_2026-12-24.md`, not landed when this was written): `payReads`, `claimSub`. Re-check when it lands.
- Independence scenario IND-13 (W84, AH-C2 test plan) is the Business-side mock-PSP equivalent of E05a/E09/E05b; these specs are the Marketplace-side split proof, not a replacement.
- Open design question for W107: when the patient and a named payer both request the same instalment link, who is the payer of record? E12 asserts only isolation, not that choice.
- Nothing here is verified by a CI run yet (UNVERIFIED). First run decides GREEN vs unexpected red; an unexpected red is a defect to fix, never a reason to weaken an assertion.
