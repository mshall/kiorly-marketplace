# Provider acquisition CRM + activity policies + follow-ups (R10-17 / R10-19 / R10-20)

Evidence: **BUILT / FIXTURE_TESTED** (pure unit specs). Flags default **OFF**. Hosted PASS **not** claimed. Cognito default; Keycloak cutover OFF.

## R10-17 — CRM write lifecycle (Growth SoR)

Persisted provider-prospect stages in Growth (no competing CRM):

`PROSPECT` → import / source / duplicate investigation → qualification → ownership → contact prefs/outcomes → demo → proposal → offer → migration assessment → converting → converted → registration (`REGISTERING`/`REGISTERED`) → onboarding (`ONBOARDING_HANDOFF`/`ONBOARDING`) → activation (`ACTIVATED`); plus `LOST` / `RE_ENGAGING`. History rows are append-only after conversion.

## R11-11 — CRM ↔ Provider 360

Evidence: **BUILT / FIXTURE_TESTED**. Flag remains **OFF** by default.

| Guard | Behaviour |
|---|---|
| Existing org identity | Conversion `linkedOrgRef` must resolve to a PartnerConnection, ProviderApplication, or CS account (canonical IdentityMapping accepted when it uniquely maps). Conversion never creates an organisation |
| No silent merge | Duplicate investigation returns candidates + reason codes (`NAME_NORMALIZED_MATCH`, `LINKED_ORG_MATCH`, `CANONICAL_ORG_IDENTITY`). Name/phone/email never auto-merge |
| 360 acquisition tab | Reads `ProviderAcquisitionService.readForProvider360` via `provider-acquisition-public`. Linked + CRM on → timeline/actions. Unlinked / CRM off / unavailable stay explicit |
| Navigation | Contextual ids/paths for commercial-management and partner-onboarding when those surfaces exist |
| ABAC | R11-02 assignment-preserving checks remain; CRM module role gates go through `assertPacResourceAccess` |

| Guard | Behaviour |
|---|---|
| Unregistered ≠ verified | `registrationState` starts `UNREGISTERED`; conversion sets `PENDING_VERIFICATION` only with `linkedOrgRef` — never invents verified provider |
| No PHI | Org trade name + opaque contact channel refs; phones/emails/clinical text refused |
| Duplicate investigation | Name-normalized candidates; no auto-merge |
| Flag | `GROWTH_PROVIDER_ACQUISITION_CRM_ENABLED` (default OFF) |

Routes: `admin/internal/control-center/provider-acquisition/*`  
Models: `GrowthProviderProspect`, `GrowthProviderProspectHistory`  
Module: `apps/api/src/growth/provider-acquisition/` (façade `provider-acquisition-public.ts`)

## R10-19 — Configurable activity policies

Versioned policies via authorized CC workflows. Threshold buckets: `RECENTLY_ACTIVE` / `ACTIVE` / `AT_RISK` / `INACTIVE` / `DORMANT` (+ **`ACTIVITY_UNKNOWN`**).

- Defaults are **`PROPOSED_DEFAULT`** (not immutable); activate → `AUTHORIZED`
- Vertical-specific meaningful activity kinds + product milestones
- Coordinates with **R10-02 ActivitySignalPort (#281)**: classification accepts port-shaped availability; UNAVAILABLE → `ACTIVITY_UNKNOWN` (never invent timestamps)

Flag: `CONTROL_CENTER_ACTIVITY_POLICY_ENABLED` (default OFF)  
Routes: `admin/internal/control-center/activity-policies/*`  
Model: `GrowthActivityPolicyVersion`

## R10-20 — Automated provider follow-ups

Deterministic triggers: registration incomplete, trial nearing/expired, no first usage, paying inactive, renewal upcoming, failed payment, demo no-show, prospect stale.

| Control | Behaviour |
|---|---|
| Enable / pause | Per-rule; seeds created **disabled** |
| Approval | Default `requiresApproval=true` |
| Cooldown / dedupe / idempotency | `cooldownHours` + `idempotencyKey` |
| Actions | `INTERNAL_TASK` (CS task) or `APPROVED_NOTIFICATION` (**draft id only**) |
| Hard blocks | No live external messaging; no auto discount / suspend / financial mutation |

Flag: `CONTROL_CENTER_PROVIDER_FOLLOWUP_AUTOMATION_ENABLED` (default OFF)  
Routes: `admin/internal/control-center/provider-followups/*`  
Models: `GrowthProviderFollowUpRule`, `GrowthProviderFollowUpRun`

## R11-05 — Authoritative automation facts

Evidence: **BUILT / FIXTURE_TESTED**. Client `body.facts` are **not** operational truth for execution.

| Mode | Behaviour |
|---|---|
| `POST …/simulate` or `evaluate` with `mode=simulation` | May accept synthetic `facts`; response `mode: 'simulation'`; **never** creates runs / CS tasks / durable side effects |
| `POST …/evaluate` (default `mode=execution`) | Resolves target server-side; loads facts from CS / Billing subscription projection / ActivitySignalPort / Growth prospect / adoption + support counters; **ignores** client `facts` |
| Approve / execute | Re-checks policy revision, target authz, and revalidates authoritative facts before task creation |

Provenance on responses + run metadata + audit: `mode`, `basis` (`CLIENT_SYNTHETIC` \| `AUTHORITATIVE_SOR`), `sources[]`, `clientFactsIgnored`.  
Resource authz: ORG via CS `packageScopedFacts` (assignment-preserving); PROSPECT via CRM row + market allow-list (omitted market never broadens).

## Residuals

| Residual | Evidence |
|---|---|
| Ops SPA dedicated CRM timeline chrome | Acquisition tab currently JSON-renders the API payload (timeline included) |
| Hosted signed-in qualification | **UNVERIFIED** |
| Live ActivitySignalPort from Passport | **BLOCKED_FOUNDER (FA-18)** — coordinate with #281 |
| Live external messaging / financial mutations | Explicitly out of scope without founder authorization |
| Ops SPA pages for CRM / policy / follow-up | API-first this slice |
| OpenAPI `schema.d.ts` regen | Follow-up if export not run in CI for this PR |
| Hosted signed-in qualification | **UNVERIFIED** |
| R11-09 durable delayed scheduler | **BUILT / FIXTURE_TESTED.** Periodic tick (`ControlCenterProviderFollowupJob`) gated by `JOBS_ENABLED` and `CONTROL_CENTER_PROVIDER_FOLLOWUP_AUTOMATION_ENABLED` (both must be on; flag default OFF). DB lease + unique `idempotencyKey`; bounded batches; cooldown/dedupe; retry + `lastError` / GrowthJobRun / audit. Fire-time revalidation via `loadAuthoritativeFollowupFacts`. Internal CS tasks + notification drafts only. |

## Tests

- `provider-acquisition.unit.spec.ts`
- `control-center-r11-11-crm-360.int.spec.ts` (R11-11)
- `activity-policy.unit.spec.ts`
- `provider-followup.unit.spec.ts`
- `provider-followup-facts.unit.spec.ts` (R11-05)
- `control-center-r11-05-followup-facts.int.spec.ts` (R11-05 negative HTTP)
- `provider-followup-scheduler.unit.spec.ts` (R11-09)
- `control-center-r11-09-followup-scheduler.int.spec.ts` (R11-09)
