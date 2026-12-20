# Provider rename plan (legacy brand word in provider-moving paths)

Scope: the files that move to the provider repo (provider modules, `apps/widget`, provider tests and docs). Rule: rename everything, additive cutover (dual-read / dual-write), no naming-gate exceptions, no migration edits. Evidence labels: IMPLEMENTED (in this branch, unit tested), UNVERIFIED (needs CI / owner), OWNER_ACTION (not changed here).

## Batch (a): renamed directly (IMPLEMENTED)
Comments, prose, private identifiers and test-only strings: `assertKiorexOwned` -> `assertKiorlyOwned`; provider module comments (booking, lab, pharmacy, telemedicine, waitlist, homecare, widget registration, KYC/KYB, rejection, site plans); consultant AI tenant id and its unit test; intake dummy key label; widget SDK manifest label, IIFE global label (`KiorlyWidgetSdk`), CSS comment, e2e database name; widget and snippet test hosts; internal callers of the patient pseudonym function now call `kiorlyPatientRef` (the legacy export alias stays in `passport-public.ts`, TODO-REMOVE 2027-03-31); docs prose.

## Batch (b): dual-read / dual-write, all consumers inside this repo (IMPLEMENTED)
| Contract | New name | Legacy name | Behaviour | Test | Remove after |
|---|---|---|---|---|---|
| Applicant assist header | `X-Kiorly-Assist` | `X-Kiorex-Assist` | web app sends the new name; API reads new first, then legacy; OpenAPI documents the new name | `applicant-portal/assist-header.unit.spec.ts`, `applicant-portal.int.spec.ts` (legacy header case kept) | 2027-03-31 |
| Partner intake enrolment header | `X-Kiorly-Enrolment` | `X-Kiorex-Enrolment` | read new first, then legacy (partners already enrolled) | `partner-onboarding/enrolment-header.unit.spec.ts` | 2027-03-31 |
| Deployment environment variable | `KIORLY_ENV` | `KIOREX_ENV` | either naming prod or pilot means production-like (fail-safe: no fixture consultant, PRODUCTION verification) | `provider-applications/deployment-env.unit.spec.ts` | 2027-03-31 |
| Onboarding metrics (Prometheus text) | `kiorly_onboarding_*` | `kiorex_onboarding_*` | scrape exposes both families with identical values; the legacy family is marked "Deprecated alias". `cloudwatch-alarms.json` lists the Kiorly names only | `onboarding-kpis-core.unit.spec.ts`, `onboarding-kpis.int.spec.ts` | 2027-03-31 |
| Widget global | `KiorlyWidget` | `KiorexWidget` | already dual-exported; comment now marks the legacy one TODO-REMOVE | `apps/widget/test/sdk.test.ts` | after 90 days without legacy embeds |

## Needs a decision or owner action (not changed here)
### (b) wire or persisted names with consumers OUTSIDE this repo (needs the consumer to move first)
- `kiorexPatientRef` request field to the radiology service (`imaging-http.adapter.ts`, test fake) and `kiorexUserRef` to the dental service (`dental-care-http.adapter.ts`): send-both would be rejected by strict receivers; the receiving repos (kiorly-radiology, kiorly-dental) must accept `kiorlyPatientRef` / `kiorlyUserRef` first, then this side switches. Also `kiorexRef` in the verification-update callback.
- Enum values exchanged with other products or persisted: `KIOREX_MARKETPLACE` (operating mode, defined in `@kiorly/contracts` / `@kiorly/engines`; type `providerOnboarding.KiorexVerification`), `KIORLY_VAULT` (lab and pharmacy consent/source channel), `KIORLY_APP` (verticals channel), `KIORLY_TELEMEDICINE` and `KIORLY_BOOKING` / `KIORLY_ORDER` (issuer and review sources), `KIORLY_WHATSAPP`, `KIORLY_OPS`, `KIORLY_PROVIDER` and `KIOREX` (professional link `product` and inbox/calendar `source`, stored in rows), waitlist `source` `KIOREX`, `source: 'KIOREX'` in onboarding RISK/FACT commands. Needs a contracts re-release with Kiorly values plus a read-both mapper per enum; stored rows keep the old value (no migration), readers must treat both as equal. Proposed owner: contracts owner.
- Attribution `source: 'kiorex'` / `'kiorly_whatsapp'` sent to the Clinic marketplace API (booking), ICS `UID:<id>@kiorex.com` (changing it would break updates to invites already sent; decision needed), calendar actor `kiorex-booking` (stored audit value).
- Env var names read from Clinic or other products: `KIOREX_WIDGET_BASE_URL` (Clinic), `KIOREX_RECORD_SHARE_HMAC_SECRET` (docs), `KX_SECRET_PASSPORT_KIOREX_PLATFORM_SERVICE` (passport service-token secret name, shared passport code).
- Comms: product key `kiorex` and template ids `kiorex.provider_success_*` (comms registry in shared code, template rows in applied migration `20270517090000_provider_success`): needs the comms owner to register Kiorly-prefixed templates additively, then provider-success switches with fallback.
- Flag keys `clinic.kiorex_listing`, `lab.kiorex_bookings`, `pharmacy.kiorex_orders`, `nurse.individual_kiorex_listing` (control-plane catalogue, shared; flags are out of scope). Needs additive Kiorly aliases in the flag catalogue (existing mechanism: `flag-alias`, `20271216090000_flag_keys_kiorly_additive`), then the provider code reads the Kiorly key.
- `X-Kiorex-Signature` on the WhatsApp inbound route lives in `channels` (shared, not moved).
- Test-only fixtures that mirror the above wire names (kept so the tests keep proving the current contract).

### (c) deployed infrastructure names (OWNER_ACTION)
| Name | Where | Owner action |
|---|---|---|
| Widget host `book.kiorex.com` (and `cdn.` alias) | `widget.config.ts` default, `widget-snippets.ts` consumers, docs, allowlist entry | DNS + certificate + CloudFront alias for `book.kiorly.com`, set `WIDGET_HOST`, keep legacy alias for 90 days (embedded snippets) |
| Passport OIDC client id `kiorex-widget` and audience `kiorex-api` | `widget.config.ts` default (`WIDGET_OIDC_CLIENT_ID`), widget e2e, real-passport spec | register `kiorly-widget` in the account service IdP config, set the env var, then flip the default |
| Task definitions setting `KIOREX_ENV` | deployed ECS services | set `KIORLY_ENV` (dual-read is in place), then remove the old variable |
| CloudWatch alarms and dashboards reading `kiorex_onboarding_*` | workspace tofu module reading `cloudwatch-alarms.json`, host metrics publisher | re-point to `kiorly_onboarding_*` (alias series still exposed) |
| Account-service config references (`kiorex-account` repo and `config/domains.json`) | comments and docs only | rename follows the repo rename |
| Radiology/Passport service-identity client `kiorex-platform-service` | test fixture and passport service token | owner of the passport service client registry |
| Lab dev key id `kl_dev_kiorex` | `Docs/VERTICALS.md` (lab sandbox registry) | lab repo owner |
| OpenAPI contract file names `openapi/kiorex-provider-onboarding.v1`, `kiorex-api.v1.openapi.json` | comments, `@kiorly/contracts` file names, generated clients | contracts re-release with renamed spec files |

### Immutable applied migrations (founder decision, untouched)
`20261123170000_telehealth_clinic_p2p`, `20270420090000_dental_link`, `20270502090000_waitlist_clinic_offers`, `20270503091000_imaging_licence_evidence`, `20270509090000_survey_response`, `20270513090000_partner_verification_record`, `20270515091000_provider_applicant_portal`, `20270517090000_provider_success`: 9 hits. Table and column names such as `kiorex_bookings`, `kiorex_orders` live here; no column or table was renamed.

## Batch 2 and 3 status (20 Dec 2026)

### Flag keys (rename only, never flipped; old key resolves as alias until the data cutover below)
The four keys that did not carry the old prefix were renamed in `flag-catalogue.ts` (`RENAMED_FLAG_KEYS`), with identical default, state, owner and gate markings; additive copy migration `20271231100000_flag_keys_kiorly_additive_2` copies definitions, values, gate evidence, change requests and audit. A unit test proves old and new keys evaluate to the same state. No flag was added, flipped, or touched in the MFA-gated, LAUNCH_LOCKED or readiness classes. The mapping and each key's gate status are in `Docs/FLAG_KEY_RENAME.md` and the catalogue.

### Removed in batch 3 (no alias left)
`X-Kiorex-Assist`, `X-Kiorex-Enrolment`, `X-Kiorex-Signature` (WhatsApp intake), the `kiorex_onboarding_*` alias metric series, `KIOREX_ENV` reading in `isProductionLikeEnv`, the `KiorexWidget` global, the `kiorexPatientRef` function alias, the psp path alias, `psp = 'kiorex_pay'`, `KIOREXPAY_*`/`KIOREX_PAY_*` env names, the GUC `kiorex.ledger_demo_purge`, and the database names `kiorex_platform` / `kiorex_platform_test` in local, CI, seed and docs defaults.

### Migrations added (all additive, idempotent, never edit applied ones)
- `20271231100000_flag_keys_kiorly_additive_2`: flag key copy for the four renamed keys.
- `20271231110000_psp_kiorly_pay_backfill`: batched `psp` backfill `kiorex_pay` -> `kiorly_pay` in PaymentIntent, PspSettlementLine, PspSettlementFile, PaymentDispute, PspSetting, PayMatchSignal, PayWebhookInbox (and the psp inside `PayMatchSignal.dedupeKey`). It changes no amount, ledger row or reference, stops with a clear message on a unique-key clash, and a second run changes nothing. Verified on a scratch Postgres 16 (rows converted, other psp values untouched).
- `20271231120000_pay_ledger_demo_purge_guc`: `CREATE OR REPLACE FUNCTION pay_ledger_append_only()` now reads `kiorly.ledger_demo_purge` (same rules, same triggers).

### Audit hash chain: RE-CHAIN (founder decision)
`apps/api/src/ops/audit-rechain.ts` (engine, pure), `audit-rechain.store.ts` (Postgres store), `audit-rechain.cli.ts` (one-shot), `AUDIT_ORG` is now `kiorly`. Verifies the old chain first and refuses to re-chain a broken one, backs up changed rows and all checkpoints before the first write (tables `AuditRechainBackupRow`, `AuditRechainBackupCheckpoint`, progress in `AuditRechainState`), rewrites each sealed segment plus its checkpoint in ONE transaction (so a crash resumes at the next segment), keeps ids, order, timestamps and actors, stores the pre-rewrite anchor (old tip hash, sealed row count), and `--restore` puts the old chain back. Unit tests (8, synthetic 15-row chain with 3 sealed segments): valid before, valid after with no legacy token, resume after a partial run equals a full run, second run is a no-op, tampering (edit, delete, back-dated insert) is still detected, rollback verifies again.

### Cutover order on TEST (one workflow run, nothing run from here)
1. Maintenance window; `SET lock_timeout='5s'` is already in the psp migration, retry on lock failure.
2. Scale the API to zero (old code cannot read `kiorly_pay` or the new GUC, new code cannot read the old ones).
3. `prisma migrate deploy` (flag copy, psp backfill, GUC function).
4. `node dist/ops/audit-rechain.cli.js` (exit 0 required; `--restore` is the rollback).
5. Roll the new image with the new environment names (below) in the same task definition revision.
6. Smoke: `/admin/audit-integrity/verify` ok, a test payment intent round trip on the simulated PSP, flag read for the four renamed keys.
Rollback: `audit-rechain.cli.js --restore`, redeploy the previous image and task definition; the psp and GUC migrations are reversible by the inverse UPDATE and the old function text (kept in the applied migration).
Database rename (`kiorex_platform` -> `kiorly_platform`, role `kiorexapp`): `ALTER DATABASE ... RENAME` needs no connections; do it in step 2 with the new `DATABASE_URL` set in step 5. Staging tofu variables and outputs name the database and role: change them in the same reviewed apply (not edited here: a tofu rename of a live database resource recreates it). Production and Huawei are out of scope.

### Still needs an external owner or is NOT done in this branch (honest list)
- Request/response fields `kiorexPatientRef`, `kiorexUserRef`, `kiorexRef` (Pay product API, Passport redeem, EMPI link): contract with sibling products; needs a coordinated release and OpenAPI/contracts regeneration. Dual-read bridge (`common/legacy-wire-names.ts`) is still present for these.
- Persisted enum and token values (sources `KIOREX`, `KIOREX_*` operating modes, flag-value rows, `FlagDefinition.product`, TravelAgency `agreementRef`, `PatientCareLoop.owner = 'KIORLY_OPS'`, the 13 stored-value groups V1-V13): backfill migrations not written yet; the bridge stays until they land. `@kiorly/engines` / `@kiorly/contracts` vendored tarballs emit some values (for example the Stripe metadata key `kiorex_payment_id`): their owner must release renamed versions.
- Headers still read in the control plane and docs (`X-Kiorex-Market`, `X-Kiorex-Product-Key`), the comms product `kiorex` and `kiorex.provider_success_*` templates, `KX_SECRET_PASSPORT_KIOREX_PLATFORM_SERVICE`, `KIOREX_WIDGET_BASE_URL`, `KIOREX_ENV` in the seed guards and CI seed step, OpenAPI file names: not yet removed.
- Cloud names (TEST account): task definition env names (`KIORLY_ENV`, `KIORLYPAY_*`, passport service secret ref), PSP webhook URL registration `/api/v1/pay/webhooks/kiorly_pay`, existing Stripe objects carrying the old metadata key, Secrets Manager paths `/kiorex-platform/<env>/...`, tofu paths `infra/tofu/live/*/frankfurt/kiorex-platform`, module name in `deploy.yml`/`release.yml`, alarms and `*.test.kiorex.com` aliases.

## Batch 4 status (20 Dec 2026)
Implemented on `agent/provider-rename` (nothing deployed, no migration run against real data; verified on a scratch Postgres 16 only).

Migrations (all additive or guarded, batched, idempotent, one transaction each, `lock_timeout` 5 s):
- `20271231100000_flag_keys_kiorly_additive_2`, `20271231110000_psp_kiorly_pay_backfill`, `20271231120000_pay_ledger_demo_purge_guc` (earlier batches).
- `20271231130000_brand_values_kiorly`: stored-value groups V1, V2, V4-V8, V11, flag-value product rows (`kiorex`, `kiorex-account`), comms product and template keys, Review.source default, PatientCareLoop owner CHECK (`KIOREX_OPS` -> `KIORLY_OPS`), agreement reference expand, flag key cutover.
- `20271231140000_travel_agency_agreement_ref_contract`: drops `kiorexAgreementRef` once `agreementRef` is filled (guarded).
- Split schemas: `prisma/split/{marketplace,provider}/migrations/20261220121635_brand_values_kiorly`.
Code switched in the same release: `common/legacy-wire-names.ts`, `legacy-name-usage`, flag-key aliases and the alias reads/writes are deleted; headers `X-Kiorly-Market`, comms/product templates `kiorly.provider_success_*`, env names, OpenAPI file names, flag products `kiorly`/`kiorly-account`.

Boundary files (the only places the old spelling lives, because the vendored `@kiorly/contracts` / `@kiorly/engines` tarballs still validate with it): `src/common/engine-contract.ts` (operating mode, issuer kind, comms product, wire enums `toWire`/`fromWire`, product-key header read from the contract constant) and `canonicalFlagKey` in `control-plane/flag-catalogue.ts`.

Deliberately NOT migrated (finance or sibling gate): V3 (KIOREX_MARKETPLACE operating-mode values and RA party refs behind immutability triggers) and V9 (commission/pay merchant product `KIOREX`), because the sibling contracts and the ledger immutability need a finance-approved window. Code keeps reading and writing those values unchanged.

Left for external owners:
1. `@kiorly/contracts` / `@kiorly/engines` release with the new spellings (enums `KIOREX_*`, flag keys and `FLAGS.KIOREX_*`, products, product-key header, Stripe metadata key `kiorex_payment_id`, comms OpenAPI file); then delete `engine-contract.ts` and `CONTRACT_FLAG_KEYS`. Existing Stripe objects keep the old metadata key; only an old-key read is needed if live objects must be matched (none in TEST).
2. Siblings (Clinic, Pharmacy, Lab, Radiology, Dental): accept and send `KIORLY_*` wire enums, `kiorlyPatientRef`/`kiorlyUserRef`, `X-Kiorly-Market`, webhook path `kiorly_pay`.
3. Infra owner: task definitions with the new env names, secrets rename, database and role rename in place (SQL in `Docs/recovery/CUTOVER_RUNBOOK_TEST.md`), state bucket/KMS alias/ECR/secret path renames (not safe as code only), production and Huawei.
4. Run of `.github/workflows/cutover-brand-test.yml` (manual) and PSP webhook re-registration.

Infra code: `infra/tofu/live/staging/frankfurt/kiorly-platform` with a `moved` block (no resource replaced); `modules/aws/database` ignores `db_name`/`username` changes (renamed in place by SQL). Not applied. Production stack directory unchanged.
