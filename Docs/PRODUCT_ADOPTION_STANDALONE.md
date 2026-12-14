# FINAL-020 — Standalone Business adoption signals

**Status:** BUILT / FIXTURE_TESTED (follow-up on OPS-02 / #223)  
**Flag:** `CONTROL_CENTER_PRODUCT_ADOPTION_ENABLED` remains **OFF** by default  
**Rule:** Activation must **not** require marketplace bookings alone.

## What changed vs #223 tip

| Vertical | First successful workflow | Notes |
|---|---|---|
| Clinic | `FIRST_STANDALONE_CLINIC_WORKFLOW` | Product SoR completed visit/day via partner facts |
| Clinic (optional) | `FIRST_MARKETPLACE_BOOKING` | Connected channel only — not applicable until marketplace activity exists |
| Pharmacy / Lab / Nurse / Dental / Radiology | unchanged vertical-specific keys | Still not marketplace-booking-only |

Facts added on `ProductAdoptionFacts`:

- `firstStandaloneWorkflowAt`
- `standaloneWorkflowsInWindow`
- `standaloneWorkflowKind`

CS mapping (`productAdoptionFactsFromCs`) leaves standalone fields null until a signed product adoption partner read exists (FINAL-017 billing door is a related ingress pattern).

## Evidence

- Pure unit: `control-center-product-adoption.unit.spec.ts` (FINAL-020 case)
- No `CONTROL_CENTER_LEGACY_BROAD_WORKSPACE`, Gate D, or live PSP flips
