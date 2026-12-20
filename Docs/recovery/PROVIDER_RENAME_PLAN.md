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
- Enum values exchanged with other products or persisted: `KIOREX_MARKETPLACE` (operating mode, defined in `@kiorly/contracts` / `@kiorly/engines`; type `providerOnboarding.KiorexVerification`), `KIOREX_VAULT` (lab and pharmacy consent/source channel), `KIOREX_APP` (verticals channel), `KIOREX_TELEMEDICINE` and `KIOREX_BOOKING` / `KIOREX_ORDER` (issuer and review sources), `KIOREX_WHATSAPP`, `KIOREX_OPS`, `KIOREX_PROVIDER` and `KIOREX` (professional link `product` and inbox/calendar `source`, stored in rows), waitlist `source` `KIOREX`, `source: 'KIOREX'` in onboarding RISK/FACT commands. Needs a contracts re-release with Kiorly values plus a read-both mapper per enum; stored rows keep the old value (no migration), readers must treat both as equal. Proposed owner: contracts owner.
- Attribution `source: 'kiorex'` / `'kiorex_whatsapp'` sent to the Clinic marketplace API (booking), ICS `UID:<id>@kiorex.com` (changing it would break updates to invites already sent; decision needed), calendar actor `kiorex-booking` (stored audit value).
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
