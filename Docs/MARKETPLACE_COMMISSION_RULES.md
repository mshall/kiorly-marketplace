# Marketplace commission rules (Egypt launch drafts, 8 Dec 2026)

Independent of **COM-2** organisation-type rates (`CommissionRatePolicy`) and of **Kiorly subscription prices** (`/kiorly-plans`). Seeded as **DRAFT** only — nothing accrues until a second super admin publishes.

## Where to edit each rule

| Surface | Path |
|---|---|
| Ops console | **Commissions → Marketplace** (`/commissions` tab `marketplace`) |
| API list | `GET /api/v1/admin/commissions/marketplace?market=EG` |
| Save draft | `POST /api/v1/admin/commissions/marketplace/drafts` |
| Submit for publish | `POST /api/v1/admin/commissions/marketplace/:id/submit` |
| Publish / reject | `POST /api/v1/admin/commissions/marketplace/:id/decide` (different `super_admin`) |
| Preview calc | `POST /api/v1/admin/commissions/marketplace/preview` |

Each listed rule includes `editHint` like `Ops → Commissions → Marketplace → EG:CLINIC_IN_PERSON:…`.

### Who may do what

| Action | Roles |
|---|---|
| Read drafts / ACTIVE | `super_admin`, `finance`, `ops_admin`, `marketing`, `growth_admin` |
| Edit / submit drafts | `super_admin`, `ops_admin`, `marketing`, `growth_admin` |
| Publish (PENDING → ACTIVE) | `super_admin` only, **different person** from proposer (same maker-checker as subscription pricing) |

## Egypt proposed rules (seeded DRAFT)

| Service | Rate | Trigger / scope |
|---|---:|---|
| Clinic in-person (first at facility) | 15%, cap EGP 150 | First completed, paid Kiorly booking; patient **new to the facility** (server attribution). Consultation fee only. |
| Clinic in-person (repeat) | 0% | Repeat visits to that facility |
| Dental in-person (first / repeat) | 15% cap 150 / 0% | Same as clinic |
| Online consultation | 15% | Each completed paid consult when Kiorly operates booking, payment, and session |
| Lab and radiology | 8% | Eligible packages; **requires agreed EGP cap per package** before accrual (`requiresPackageCap`) |
| Home nursing | 12% | Completed paid visit coordinated through Kiorly |
| Pharmacy medication | 0% | Delivery fees separate |
| Direct Kiorly bookings | 0% | Even when the facility also uses Kiorly |

## Calculation rules

- Basis = eligible **service amount actually collected after discounts** (PSP fees and delivery fees excluded).
- Cancel / no-show → **0**. Refunds reverse proportionally; full refund clears prior accrual.
- Idempotent ledger: `MarketplaceCommissionAccrual` unique on `(eventKey, eventType)`.
- Applied `ruleId` + `ruleVersion` stored on every accrual; completed settlement history is not rewritten when rates change.
- **Publishing a rule does not enable online patient collection** and does not change who collects money (Gate D / Egypt imaging sandbox unchanged).

## Verification (pure unit tests)

`apps/api/src/commissions/marketplace-commission.unit.spec.ts`:

| Case | Result |
|---|---|
| EGP 600 first clinic Kiorly visit | **EGP 90** |
| EGP 1,500 first clinic visit | **EGP 150** (cap) |
| Repeat / direct Kiorly / no-show | **EGP 0** |

## Seed

- `installMarketplaceCommissionDrafts` from `prisma/seed.ts` (and re-runnable).
- Skip: `MARKETPLACE_COMMISSION_SEED=false`.
- Provenance `SEEDED_DRAFT`; never activates; never overwrites an operator row for the same `ruleKey`.
