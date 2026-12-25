# Docs index (kiorex-platform)

Start with the [README](../README.md), then pick a document.

| Document | What it covers |
|---|---|
| [LAB_MANUALS.md](LAB_MANUALS.md) | Original docs hub (kept) |
| [ALTERNATIVE_FACTORS_DESIGN.md](ALTERNATIVE_FACTORS_DESIGN.md) | Passkey and authenticator-app alternatives to SMS, e-mail and WhatsApp codes: rules, surfaces, first slice, flags |
| [FLAG_REGISTRY.md](FLAG_REGISTRY.md) | How a flag reaches the Control Center: catalogue-to-database definition sync, drift guard, contributor checklist |
| [ARCHITECTURE.md](ARCHITECTURE.md) | Bounded contexts, money ledger, booking consistency, flags |
| [DOCKER_AND_FRONTEND_BUILDS.md](DOCKER_AND_FRONTEND_BUILDS.md) | API image build and boot, front-end build recipe (OIDC authority), in-process scheduler |
| [OPERATIONS.md](OPERATIONS.md) | ADR-059: host config files, registry-generated CORS/OIDC/env, kx-test env template, demo data marker and removal |
| [PRODUCT_AREAS.md](PRODUCT_AREAS.md) | Kiorly Digital Health Passport: `kxhp1` QR token, patient approval, per-provider grants, signed redeem route, env vars, limits, what each Kiorly product must call |
| [PRODUCT_AREAS.md](PRODUCT_AREAS.md) | G-HOST decision: signed partner requests do not bind the Host header, why, and the safe alternative (environment audience in a v2 canonical string) |
| [RUNBOOK.md](RUNBOOK.md) | Local run, env, seeds, mock providers, home-visit operations |
| [API.md](API.md) | Generated route reference |
| [COMMISSION_DEFAULTS.md](COMMISSION_DEFAULTS.md) | Recommended commission defaults (COM-4): values, rationale, how to change them in Ops, seed, env keys, LG-COM-20 recommendation |
| [GROWTH.md](GROWTH.md) | Growth and acquisition engine data model, SQL functions, flags, default config (Wave 1) |
| [SEO.md](SEO.md) | Public site: hybrid SSR role, canonical/hreflang, robots, sitemaps, caching, fallbacks, CWV, build and tests (GRW-P1-E) |
| [PRODUCT_AREAS.md](PRODUCT_AREAS.md) | Growth attribution core: pure decision function, decisions, versioned config, touch and events, evidence (GRW-P1-B) |
| [WIDGET.md](https://github.com/mshall/kiorly-provider-services/blob/main/docs/WIDGET.md) (provider repo) | Embeddable booking widget and JS SDK: embed host, per-organisation frame-ancestors, session token, postMessage protocol, SRI, limits, tests (GRW-P1-G) |
| [CONSENT.md](CONSENT.md) | Consent records, preference centre, suppression, marketing gate and caps, banner (GRW-P1-I) |
| [IDENTITY_REGISTRY.md](IDENTITY_REGISTRY.md) | Canonical provider, organization, facility, branch and workforce indexes; duplicates, merge/unmerge, migration dry run, launch locks |
| [PROVIDERS.md](https://github.com/mshall/kiorly-provider-services/blob/main/docs/PROVIDERS.md) (provider repo) | SMS / Email / WhatsApp / Payment provider contract: env, neutral payloads, webhooks, mock simulators, go-live |
| [PRODUCT_AREAS.md](PRODUCT_AREAS.md) | Imaging marketplace (R-P0-10): centre verification, switch-gated listing, referral-only booking, contracts 1.19.0 events, mocked radiology adapter |
| [PATIENT_RELIABILITY.md](PATIENT_RELIABILITY.md) | Private patient reliability record (no public patient rating): facts, window, who sees what, disputes, deposit rule, conduct reports, valued-patient badge, data-protection note for counsel |
| [ONBOARDING_KPIS_AND_PROVIDER_SUCCESS.md](https://github.com/mshall/kiorly-provider-services/blob/main/docs/ONBOARDING_KPIS_AND_PROVIDER_SUCCESS.md) (provider repo) | OB-19 onboarding funnel KPIs (definitions, segments, small-cell suppression, metrics scrape and alarms) and OB-36 provider success (signals, health score, reminders with consent, caps, opt-out and holdout) |
| [BILLING_READ_CONTRACTS.md](BILLING_READ_CONTRACTS.md) | FIN-01 cross-vertical Business SaaS billing read contracts: SoT registry, KPI definitions, estimated vs authoritative vs unavailable vs cash |
| [SUBSCRIPTION_CREDITS.md](SUBSCRIPTION_CREDITS.md) | D-61 fair unused-value credit on eligible subscription downgrades: proration policy, append-only credit ledger, double-credit and cash-withdrawal guards |
| [ACQUISITION_FEE_CONFIGURATION.md](ACQUISITION_FEE_CONFIGURATION.md) | D-62 configurable payment-processing fee, marketplace acquisition commission (direct default zero) and tax lines; CONFIG_ONLY resolver and approval-evidence gate for real-money activation |
| [RENEWAL_RETENTION.md](RENEWAL_RETENTION.md) | OPS-03 Renewal & Retention: CS_RECORDED vs billing UNAVAILABLE lifecycle fields, calendar, notes, follow-ups, reports |
| [PROVIDER_ACQUISITION_CRM.md](PROVIDER_ACQUISITION_CRM.md) | R10-17/19/20 provider acquisition CRM write lifecycle, activity policies, automated follow-ups (flags OFF) |
| [NEEDS_HUMAN.md](NEEDS_HUMAN.md) | Open decisions and STOP flags |
| [VERTICALS.md](https://github.com/mshall/kiorly-provider-services/blob/main/docs/VERTICALS.md) (provider repo) | Pharmacy, Lab, telemedicine and records design notes |
| [ARCHITECTURE.md](ARCHITECTURE.md) | Brand tokens and UI rules |
| [ARCHITECTURE.md](ARCHITECTURE.md) | Vendored `@kiorly/contracts` tarball |
| [ARCHITECTURE.md](ARCHITECTURE.md) | Nov 2026 dependency and toolchain upgrade: versions, migration changes, pins and why |
| [TEST_DATA.md](TEST_DATA.md) | Synthetic QA data (DEV ONLY) |
| [kiorly-cursor-build-sequence.md](kiorly-cursor-build-sequence.md) | Build sequence and progress tracker |

Per-folder READMEs: [apps/api](../apps/api/README.md) · [apps/web](../apps/web/README.md) · [apps/ops](../apps/ops/README.md) · [apps/mobile](../apps/mobile/MOBILE_STATUS_AND_TESTING.md) · [infra](../infra/README.md) · [infra/tofu](../infra/tofu/README.md).

Images used by the README live in [assets/](assets/).
- `PRODUCT_AREAS.md`: national medicine list and lab tests (LOINC): master tables, import and maker-checker, signed feed (ADR-063, 28 Nov 2026).
- `CHANNEL_CONFIGURATION.md`: per-environment configuration of payments, WhatsApp messages and assistant, e-mail and SMS: secret references (AWS / Huawei), provider matrix, test mode, dead letters, ops screen, contract tests, founder values per provider (CHANNEL-CFG, 30 Nov 2026).
- `SERVICE_SEPARATION_DESIGN.md`: marketplace vs provider-services separation: module and table classification, ports and events, failure matrix, staged plan to full separation, boundary lint rules (R1-R6), zone-aware CI (19 Dec 2026).
- `SERVICE_SEPARATION_RUNTIME.md`: stage 4 runtime: marketplace and provider entry points, signed service ports, per-service kx-test deployment, gateway routing, failure drill (19 Dec 2026).
- `ANALYTICS_EVENT_DELIVERY.md`: provider to marketplace delivery of `analytics.event.recorded.v1` over the signed port: idempotent recorder, closed classified set, retry and dead letter, tenant scoping, kill switch (W418, 25 Dec 2026).
