# Workstream F progress: permission-aware Help Center and role-aware User Guide

Branch `recovery/ws-f-help`. Evidence date 17 Dec 2026. Labels: BUILT, FIXTURE_TESTED (synthetic data), UNVERIFIED, UNAVAILABLE. Not deployed.

| Requirement | State | Evidence |
|---|---|---|
| Persistent sidebar entry "Help & User Guide" (ar, en, fr, es), icon, keyboard, RTL, collapsed rail, mobile | BUILT, FIXTURE_TESTED | `OpsLayout.tsx`, screenshot with the collapsed rail, `help-center.test.tsx` |
| Articles keyed to stable feature ids with manifest metadata | BUILT | `Docs/help/articles/*/meta.json`, validator `tools/help/lib.mjs` |
| Visibility from effective authorization (seat tuples, custom roles narrow, several seats, revoked/expired), not role names | FIXTURE_TESTED | `help.unit.spec.ts` (16), `help-center.int.spec.ts` (7) |
| Enforced on listing, search and snippets, deep links and direct URLs, media, export, feedback | FIXTURE_TESTED | `help-center.int.spec.ts` |
| Documentation never grants authority | FIXTURE_TESTED | integration test: help read, payment route still 403 |
| Getting Started for 9 role families + generated index for custom roles | BUILT | 10 guides |
| Search over ar, en, fr, es (authorized only) | FIXTURE_TESTED | folding of Arabic and Latin text; unit and integration tests |
| Contextual help links preserving language | BUILT, FIXTURE_TESTED | generic `HelpLink` in the layout header; workspace is in the address |
| Release notes, troubleshooting, FAQ, glossary | BUILT | 4 reference articles |
| Feedback to existing support tickets with feature id, article and app version, language; no sensitive text | FIXTURE_TESTED | ticket row asserted; e-mail, phone, token, card refused |
| Walkthroughs: skip, resume, restart; never acts; only for available features | FIXTURE_TESTED | `help-center.test.tsx` |
| Language architecture extensible, RTL and LTR | BUILT | `LANGUAGES` in `tools/help/lib.mjs`; the server returns the language list |
| Content: real en articles from the implementation, then ar, fr, es as MACHINE_DRAFT | BUILT | 25 articles x 4 languages |
| Real screenshots with numbered callouts via Playwright on the local stack | FIXTURE_TESTED (3 shots) | `Docs/help/media`, `capture-screenshots.mjs`; hosted hook documented, UNAVAILABLE here |
| CI coverage check, obsolete mapping flagged | BUILT | `check-coverage.mjs`, 12 of 78 features (15.4%), ratchet 12 |
| Documentation-driven acceptance | FIXTURE_TESTED (5 run), skeleton (6) | `help-acceptance.int.spec.ts` |
| Governance: draft, review, approve, publish, archive, rollback, audit by reusing existing workflow; never in the public CMS | BUILT, FIXTURE_TESTED | `Docs/help/AUTHORING.md`, `HELP_ARTICLE` translation entity, archive/restore int test |
| Additive migration with down.sql | BUILT, FIXTURE_TESTED | `20271217090000_help_article_control` applied by migrate deploy in the integration runs |

Checks run: API unit `src/help` 16 pass; module-boundaries, admin-route-classification, internal-roles, admin-operation-inventory unit specs pass; integration `help-center` 7, `help-acceptance` 7, `internal-roles`, `control-center-inventory-enforcement`, `ops-role-matrix`, `openapi-contract` pass; ops vitest full suite 79 files pass after the i18n updates; `tsc` clean for `apps/ops` and for the files of this workstream in `apps/api`. Known environment gap F-11 in `Docs/recovery/defects/F.md`.

Open: see `defects/F.md` and `requests/F.md`.
