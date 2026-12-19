# Acquisition fee, tax and activation configuration (D-62)

**Status:** BUILT / FIXTURE_TESTED — pure configuration kernel + unit tests. No migration, no HTTP route, no UI, no wiring into a live money path.
**Directive (founder, 19 Dec 2026, APPROVED_IMPLEMENTATION):** "Implement configurable payment-processing fees, commission rules and tax configuration. Direct provider-generated bookings should default to zero marketplace acquisition commission. Do not activate real commission collection, tax rates, funds custody or settlement without applicable commercial and professional approvals."

## What existed before this slice

| Area | Existing mechanism | What it does / does not do |
|---|---|---|
| Marketplace acquisition commission | `apps/api/src/commissions/marketplace-commission.ts`, rules seeded **DRAFT** only | `calculateMarketplaceCommission` short-circuits `KIORLY_DIRECT` to **0**. No single rule validator rejected a nonzero `KIORLY_DIRECT` rule; it was only ignored at calculation time. |
| Direct provider-generated bookings | `apps/api/src/provider-site-booking/attribution-core.ts`, `provider-site-booking.service.ts` | Direct entries default to `directCommissionBps: 0`; a separately contracted direct rate (explicit `contracted: true`) is priced as `DIRECT_CONTRACTED`. Outside marketplace acquisition commission. |
| Organisation commission (COM-1/2/3/4) | `commission-rate.ts`, `commission-collect.ts`, `commission-policy.ts`, `commission-defaults.ts` | Configurable org-type rates, collection settings, counsel gates on real-mode collection/payout. Independent of the marketplace rule set. |
| Payment-processing fee | `apps/api/src/pay/psp-config.ts` (`PspSettings.fee`) | per-PSP `percentBps`, `fixedMinor`, `vatBps`; all `null` by default; `feeFor` books the PSP-reported fee or the configured rate, 0 + `needsHuman` while unset. Used by the Pay capture path. |
| Tax | `LegalEntity.commissionInvoiceTax` (control-plane doc), `FEE_STATEMENT_VAT_BPS` env config | VAT lines on Kiorly's **own** fee documents; default unset/0; no tax-authority reporting (ADR-011 / `no-tax-authority.unit.spec.ts`). |

There was no single **configuration-only** resolver that, for one completed paid booking, produced the processing-fee line, the marketplace acquisition-commission line (with the direct zero default) and the tax lines together, with a default-unconfigured posture and an explicit approval gate for real-money activation.

## What this slice adds

| Artefact | Path |
|---|---|
| Pure D-62 kernel | `apps/api/src/commissions/acquisition-fee-config.ts` |
| Unit tests | `apps/api/src/commissions/acquisition-fee-config.unit.spec.ts` |
| Facade export (additive) | `apps/api/src/commissions/commissions-public.ts` (`export * from './acquisition-fee-config'`) |
| Direct-rule validation (additive) | `apps/api/src/commissions/marketplace-commission.ts` — `mxRuleProblems` now refuses `bookingSource: 'KIORLY_DIRECT'` with `percentBps > 0` |

No schema, migration, controller, flag, gate or existing calculation result changes.

### Kernel API (`acquisition-fee-config-v1`)

- `emptyAcquisitionFeeConfig(market, currency)` — explicit empty config: every fee value `null`, no tax line.
- `acquisitionFeeConfigProblems(raw)` / `parseAcquisitionFeeConfig(raw)` — strict validation/parse; unknown fields, out-of-range basis points, non-integer or missing values are refused with `AcquisitionFeeError('INVALID_CONFIG', …, problems)`. Missing never becomes a default.
- `processingFeeQuote(config, amountMinor)` — payment-processing fee from config only (CONFIG_ONLY).
- `feeTaxQuote(tax, commissionMinor)` — VAT line on Kiorly's own acquisition-fee document, from config only.
- `resolveAcquisitionFeeQuote({ config, rules, calc })` — one fee breakdown for a `COMPLETED_PAID` booking. Delegates the commission to the existing `calculateMarketplaceCommission` (no second calculation engine).
- `REAL_MONEY_ACTIVATIONS`, `assessRealMoneyActivation(activation, evidence)` — evidence assessment for the four real-money activations; never enables anything.

### Payment-processing fee

- `processingFee: { percentBps, fixedMinor, vatBps }` — all nullable config; nothing shipped.
- `percentBps: null` **and** `fixedMinor: null` → `status: 'NOT_CONFIGURED'`, `feeMinor: 0` (no price invented; the Pay path still books the PSP-reported fee, otherwise 0).
- Configured: half-up integer percentage of the collected amount + fixed minor, capped at the collected amount (same shape as the Pay `feeFor` booking).
- VAT on the fee: `vatMinor` is a **statement line only**, `null` when `vatBps` is unset, never added to `feeMinor`.
- Example (synthetic EGP 600): 250 bps + 300 minor → **EGP 18**; 1400 bps VAT → **EGP 2.52** (separate line).

### Marketplace acquisition commission

- Direct provider-generated booking (`bookingSource: 'KIORLY_DIRECT'`) → **0**, `reason: 'KIORLY_DIRECT'`, `ruleId: null`, regardless of any ACTIVE rule (including a misconfigured `ANY` rule or a nonzero `KIORLY_DIRECT` rule). Existing engine behaviour, re-asserted through the new resolver.
- Marketplace booking (the marketplace booking source) → only an ACTIVE, in-window rule applies; DRAFT/PENDING/SUPERSEDED/absent → 0 (`NO_ACTIVE_RULE`).
- Example (synthetic EGP 600 first clinic visit, 1500 bps, cap EGP 150): commission **EGP 90**; EGP 1,500 caps at **EGP 150**.
- Configuration layer: `mxRuleProblems` now rejects a `KIORLY_DIRECT` rule with `percentBps > 0`, so `MarketplaceCommissionService.upsertDraft` cannot store one. `ANY` and the marketplace booking source rules are unaffected.
- Only `COMPLETED_PAID` is priced by `resolveAcquisitionFeeQuote`; cancellations, no-shows and refunds stay with the existing commission engine (refusals: `INVALID_INPUT`).
- A separately contracted direct rate (`provider-site-booking` `DIRECT_CONTRACTED`) is **not** part of this kernel and is unchanged.

### Tax configuration

- `feeTax: { rateBps, labelEn, labelAr } | null` — VAT on Kiorly's own commission line. `null` → `status: 'NOT_CONFIGURED'`, `rateBps/labelEn/labelAr: null`, `taxMinor: 0`; no rate assumed.
- Configured → half-up percentage of `commissionMinor`, sign-symmetric (a reversal reverses the tax line). EGP 90 commission × 1400 bps → **EGP 12.60**.
- Only a label/rate pair passes validation (plain text labels, basis points 0..10000); `feeTax` must be present (`null` to opt out).
- ADR-011 stands: this is a line on Kiorly's own fee documents only. Nothing is reported or submitted to any tax authority; no tax-authority terms or integrations are introduced.

### Activation gate (evidence only)

`REAL_MONEY_ACTIVATIONS = ['COMMISSION_COLLECTION', 'TAX_RATE_APPLICATION', 'FUNDS_CUSTODY', 'SETTLEMENT']`.

`assessRealMoneyActivation(activation, evidence)` returns `{ activation, mode: 'CONFIG_ONLY', realMoneyEnabled: false, approvalsComplete, missing }`:

- `missing` may contain `COMMERCIAL_APPROVAL` and `PROFESSIONAL_APPROVAL`.
- Commercial approval counts only when `status: 'APPROVED'`, non-empty identifier `reference` (≤200 chars), ISO `approvedOn` date. Default `COMMERCIAL_NOT_APPROVED` never counts.
- Professional approval reuses the COM-3 `CounselSignoff` record: `APPROVED` or `APPROVED_WITH_CONDITIONS`, structurally valid (`counselProblems` empty) **and** at least one approved collection mode or payout route listed. `NOT_REVIEWED` / `REJECTED` never count.
- Both missing by default → `approvalsComplete: false`.
- Even with complete evidence, `realMoneyEnabled` is **always `false`** and `mode` is always `CONFIG_ONLY`: this kernel has no collection, custody, settlement or activation function. Real activation remains behind its own gated switch, audit and the existing COM-3 counsel gates; this assessment only tells a future wiring layer what evidence is still missing.

## No real collection path (how it is enforced and tested)

- The kernel imports only `./marketplace-commission` and `./commission-policy`; no Nest, Prisma, ledger, HTTP, filesystem, child process or `process.env`. A unit test reads the source and asserts this, plus the literal `mode: 'CONFIG_ONLY'`, `movesFunds: false` and `realMoneyEnabled: false`.
- `resolveAcquisitionFeeQuote` writes nothing and returns `movesFunds: false`; it accepts deeply frozen inputs and mutates nothing.
- No schema change or migration is needed or added.

## Verification

```
cd apps/api
NODE_OPTIONS='--experimental-vm-modules --max-old-space-size=8192' npx jest --selectProjects unit --runTestsByPath \
  src/commissions/acquisition-fee-config.unit.spec.ts \
  src/commissions/marketplace-commission.unit.spec.ts \
  src/commissions/passport-source-fee.truth-table.unit.spec.ts \
  src/provider-site-booking/provider-site-booking.unit.spec.ts \
  src/no-tax-authority.unit.spec.ts \
  src/module-boundaries.unit.spec.ts
```

Covered cases: empty config stays null; full config round-trips; invalid configs refused; unconfigured fee → 0/NOT_CONFIGURED; configured fee and VAT arithmetic incl. half-up and cap; unconfigured tax → 0/null; configured tax and reversal; direct booking → 0 with active marketplace + hostile `ANY` rule; explicit nonzero `KIORLY_DIRECT` rule cannot charge and is rejected by `mxRuleProblems`; configured marketplace rule applies with cap; draft/pending/superseded/no rule → 0; non-`COMPLETED_PAID`/bad inputs refused; frozen inputs unchanged; activation blocked by default for all four activations, either approval missing, both present still `realMoneyEnabled: false`; structural purity.

**Result (19 Dec 2026):** new suite **44/44**; focused commission/booking/tax/boundary run **11 suites, 235/235 tests** passed; API `tsc --noEmit` exit 0; `node scripts/naming-gate.mjs` OK; `node scripts/lint-boundaries.mjs` OK.

## Residuals (not in this slice)

- The kernel is a reference resolver, exported from the commissions facade, and is **not yet called by any live Pay, booking or invoice path**; existing flows keep their current calculations. Wiring is a follow-up that needs the gated switch, persistence of an audited configuration version and approval evidence.
- No persistence, audit row, admin UI, HTTP route or flags are added. `assessRealMoneyActivation` is pure evidence assessment; recording/approving commercial and counsel decisions stays with the existing control-plane/COM-3 processes.
- The separately contracted direct rate (`provider-site-booking` `DIRECT_CONTRACTED`) is unchanged and outside the marketplace acquisition-commission kernel.
- Existing scattered config sources (`PspSetting.fee`, `FEE_STATEMENT_VAT_BPS`, `LegalEntity.commissionInvoiceTax`) are not migrated or unified here.
