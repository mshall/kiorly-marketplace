# External partner developer portal: specification (not built, P2, decision owner: founder)

Status: DEFERRED by scope (PASSPORT_NETWORK_02 s26/s28: external partner certification and developer portal are P2). Demand trigger: at least two external partners with signed agreements ask for integration in one quarter. Cost/benefit: build only after the internal SDK has run in two products in TEST for one release train.

## Boundaries
- Public surface only: the `kiorly.passport-sdk/1` contract, the sandbox, the certification runner and this guide. No private Control Center, consent-engine or identity-matching interfaces, no production keys, no real or realistic patient data.
- Sandbox fixtures are synthetic and labelled; sandbox webhook secrets are fixed documented values that cannot sign anything outside the sandbox.

## Portal capabilities (to be built later)
1. Registration of a partner organisation (human review, legal agreement, no self-serve production access).
2. Sandbox credentials with per-partner rate limits and spend caps; automatic expiry.
3. Interactive API reference generated from `openapi.passport-sdk.json`.
4. Certification submission: the partner uploads an adapter descriptor; the runner executes against the partner's sandbox endpoint (outbound calls only to an allow-listed URL, no redirects, 5 s timeout) and returns the compatibility report.
5. Review queue: a Kiorly reviewer signs each exclusion; certification validity is dated and expires with the contract generation.
6. Changelog and deprecation notices; webhook secret rotation guide.

## Security requirements
SSRF-safe certification calls, tenant-isolated sandboxes, no secrets in reports, audit of every credential issue, DPA before any pilot data, no cross-border transfer of patient data.

## Decision owner and next step
Founder. Next command when triggered: open a design review using this file and the generated `SDK_REFERENCE.md`.
