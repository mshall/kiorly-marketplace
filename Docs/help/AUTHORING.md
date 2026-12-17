# Help Center authoring and governance

The Help Center and the role-aware User Guide live inside the existing admin app (`apps/ops`, sidebar entry "Help & User Guide" at `/help`). There is no second docs login, no CMS of its own and no chatbot.

## Where things are

| What | Where |
|---|---|
| Articles (source of truth) | `Docs/help/articles/<articleId>/{meta.json,en.md,ar.md,fr.md,es.md}` |
| Feature to route map and coverage ratchet | `Docs/help/feature-map.json`, `coverage-baseline.json`, generated `COVERAGE.md` |
| Real screenshots | `Docs/help/media/<articleId>/*.png`, plan in `Docs/help/capture-plan.json` |
| Documentation-driven scenarios | `Docs/help/scenarios/HELP-*.json` |
| Build, checks, capture | `tools/help/{build-help,check-coverage,capture-screenshots}.mjs` |
| API (authorization, search, feedback, governance) | `apps/api/src/help/**`, routes under `admin/internal/help` |
| Console UI | `apps/ops/src/help/**`, i18n `apps/ops/src/i18n/help.json` (+ `fr/`, `es/`) |

## Commands

```
node tools/help/build-help.mjs            # validate articles, regenerate apps/api/src/help/content/*.generated.ts
node tools/help/build-help.mjs --check    # CI: fail if the generated files are stale
node tools/help/check-coverage.mjs        # CI: every console route maps to a feature; every non-planned feature has an article; ratchet
node tools/help/check-coverage.mjs --write  # refresh Docs/help/COVERAGE.md
npm run test:unit -w apps/api -- --testPathPatterns src/help
npm run test:integration -w apps/api -- --testPathPatterns 'help-center|help-acceptance'   # private database
node tools/help/capture-screenshots.mjs   # needs TEST_DATABASE_URL (private database); see the header of the script
```

CI wiring (the `.github` folder is outside this workstream): add `build-help.mjs --check` and `check-coverage.mjs` to the lint job, and the two integration specs above to the API integration job.

## An article

`meta.json` carries: `articleId` (= folder name), `featureId` (and `alsoFeatureIds`), `kind` (feature, guide, faq, glossary, troubleshooting, release-notes), `workspace`, `requires` (capability keys, optionally products, verticals, markets), `supportedRoles` (information only, never used for access), `availability` (available, flagged with `envFlag`, partial, planned), `languages`, `version`, `lastVerified`, `lastVerifiedAppVersion`, `route`, `testScenarioId`, `domain` (ui, financial, legal, clinical, security: anything not ui needs `humanReviewRequired`), `status`, `reviewStatus` per language, `related`, `media`.

Feature articles use the 20 sections: purpose, who, permissions, prerequisites, where, navigation, screen, fields, steps, result, example (synthetic only), states, approvals, errors, troubleshooting, undo, security, related, glossary, verified. Each language file has the same section ids (`## Heading {#id}`). No `<`, `>` or curly braces in body text. No real names, e-mail addresses, numbers or secrets.

Write only what works. A workflow that is not built is named as such in the article (see the Discounts note in the commercial article) and the article's `availability` is `partial` or `planned`.

## Who may read what

Visibility is computed per request from the caller's effective seats: structured assignment tuples (product, country, vertical) that are active and inside their window, or the seats synthesised from legacy roles. A custom role resolves to its active base role and can only narrow it. An article lists capability keys (`apps/api/src/help/help-capabilities.ts`); one seat must hold a capability and satisfy the article's workspace, product, vertical and market. The same rule guards listing, search results and snippets, direct URLs, media, export and feedback. An unauthorised article answers 404 exactly like an unknown one. Removing or narrowing a seat removes the articles on the next request. Reading help never calls or unlocks any other endpoint.

A unit test (`help.unit.spec.ts`) compares every capability that names a console route with the console page gate (`apps/ops/src/lib/roleAccess.ts`) so the two cannot drift silently.

## Lifecycle (reusing what exists)

| Step | en and ar | fr and es |
|---|---|---|
| Draft, review, approve | pull request on `Docs/help` (code owners review) | existing translation workflow, entity `HELP_ARTICLE` (`admin/content-translations`): DRAFT, IN_REVIEW, APPROVED (a different person), PUBLISHED |
| Publish | release of the app that contains the regenerated bundle | publish in the translation workflow (overlay is served only when fresh against the source) |
| Rollback | revert the pull request | rollback or withdraw in the translation workflow |
| Archive, restore (runtime kill switch) | `help.govern` capability: `POST admin/internal/help/governance/articles/:id/archive` and `/restore`, reason required, audited, append-only | same |

Machine translations (ar, fr, es) are labelled MACHINE_DRAFT everywhere they are shown; topics with `humanReviewRequired` say that a person must review them and point to the English article. Administrative help is never read by the public CMS: `HELP_ARTICLE` is a translation entity only and appears in no CMS content type or surface (tested).

## Screenshots

`tools/help/capture-screenshots.mjs` drives the real console with Playwright against a private local stack (API host spec `apps/api/test/help-capture-host.int.spec.ts`, synthetic users, mock providers), places numbered callouts on live elements by selector and writes PNGs. Nothing is drawn by hand. Hosted capture is a later-wave hook: set `HELP_CAPTURE_BASE_URL`, `HELP_CAPTURE_AUTHORITY`, `HELP_CAPTURE_CLIENT_ID` and `HELP_CAPTURE_TOKEN_FILE` (synthetic users only). If `node_modules` is older than `vendor/`, run `npm ci` or pass `HELP_JEST_MAPPER` (a jest `moduleNameMapper` JSON pointing at the extracted vendored contracts).

## Documentation-driven acceptance

`Docs/help/scenarios/HELP-*.json` list the documented steps of an article, the synthetic user, the request each step performs and the expected outcome. `apps/api/test/help-acceptance.int.spec.ts` runs the `executable` ones against the real API and database and reports the `skeleton` ones with what blocks them. Every article `testScenarioId` must have a scenario file (checked by the spec and by `check-coverage.mjs`).
