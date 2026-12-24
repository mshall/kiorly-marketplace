# Agents

<!-- kiorex-handoff:begin -->
## Kiorly and Kiorly: read the workspace handoff first
- Start with `_docs/LLM_HANDOFF.md` in the workspace repo `mshall/kiorly-workspace` (canonical handoff), then its `AGENT_ONBOARDING_PROMPT.md`, and the engine, event and flow registries in `platform/traceability/`.
- This repo: Kiorly marketplace, Pay, growth, ops. Push to `main` (omit `[skip ci]`) → product `ci` → **Deploy to kx-test** (ECR + CDN + host release). Do not run full local suites/`deploy.sh` as a push tax. Map: workspace `_docs/environments/GITHUB_ACTIONS_KX_TEST_DEPLOY.md`. On-demand: `npm run typecheck`, `npm test` (private DB, API port 4000, web 5180).
- Rules: no laptop AWS deploy polls, no real credentials or PHI, providers stay mock, never touch Dr Ahmed's live data, additive migrations, evidence labels only (BUILT, FIXTURE_TESTED, DEPLOYED, UNVERIFIED...), fetch and rebase before pushing, never force-push. Acquisition flags stay OFF until counsel/pilot.
<!-- kiorex-handoff:end -->

## Founder decision governance (permanent, founder policy 23 Dec 2026; binding for every agent)
- Canonical text: [`_docs/governance/FOUNDER_DECISION_GOVERNANCE.md`](https://github.com/mshall/kiorly-clinic/blob/main/_docs/governance/FOUNDER_DECISION_GOVERNANCE.md) in `mshall/kiorly-clinic`; register: `_docs/architecture-hardening/FOUNDER_PENDING_DECISIONS.md` there.
- Decide routine reversible engineering choices yourself inside approved architecture, quality, security and financial policy; do not escalate them.
- Founder approval is mandatory for: material security policy changes, privileged infrastructure access changes, new financial commitments, production launch authorization, material commercial strategy changes, regulatory or clinical risk acceptance, irreversible infrastructure or data deletion, material weakening of quality or security controls.
- A pending decision blocks only its dependent workstream; independent work continues.
- Register statuses: Approved, Pending Approval, In Progress, Implemented, Verified, Closed, Blocked. Founder approval alone never means implemented; closing needs measurable evidence and independent verification.
- Never expose root credentials, MFA codes or unrestricted admin sessions to agents.
- **Global Agent Operating Policy v1.0 (GAOP, founder P0 policy, 24 Dec 2026):** follow `_docs/governance/GLOBAL_AGENT_OPERATING_POLICY.md` in `mshall/kiorly-clinic` (https://github.com/mshall/kiorly-clinic/blob/main/_docs/governance/GLOBAL_AGENT_OPERATING_POLICY.md). Linked by version, never copied; if unreachable, use its 12 rules in section 2.
