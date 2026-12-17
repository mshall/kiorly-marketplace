# Workstream E progress: UX quality, accessibility, localization qualification

Branch `recovery/ws-e-ux`. Evidence labels: FIXTURE_TESTED (vitest, Node tests, Playwright with `page.route` fixtures), UNVERIFIED (anything needing the live API, a screen reader, or a native speaker). Nothing here is DEPLOYED.

## How to run

| What | Command |
|---|---|
| Unit and component tests (incl. the WS-E ones) | `npm run test -w apps/ops` |
| Translation gates + their tests | `npm run i18n:gates` (`tools/i18n-gates/`; `--update-baseline` only ever shrinks debt; `--strict` fails on warnings too) |
| Responsive, a11y (axe WCAG 2.2 AA), keyboard, language layout gates | `cd apps/ops && npx playwright test -c playwright.ux.config.ts responsive-a11y i18n-layout` (starts Vite on :5191 with the fr and es rollout flags on; no API, Passport or database needed) |
| Audit crawl of every static route (writes `apps/ops/ux-results/*.json`, not a gate) | `UX_MODE=empty UX_WIDTH=1440 UX_AXE=1 npx playwright test -c playwright.ux.config.ts crawl` (`UX_MODE` = empty, emptyarr, error, hang; `UX_LANG`, `UX_THEME=dark`, `UX_ROUTES=/a,/b`) |

## What changed

* Shared components: `DataTable` rows that open something are now keyboard operable; empty tables say so; `ErrorState` says what happened (403, 404, 429, 5xx, offline) and drops the retry button when retrying cannot help; the loader label and dialog/sheet close labels are translated; select, dropdown, alert and table padding follows the writing direction (the check mark overlapped the text in Arabic).
* 27 action buttons (decisions, rollbacks, seals, moves, revokes) are disabled while their request is in flight.
* Control Center filter and form controls that relied on a placeholder now have accessible names.
* `useUnsavedGuard` warns before leaving a dirty form (Kiorly plans content, review settings).
* The staff brand switch showed "Kiorly" on both buttons after the naming sweep; it now reads Marketplace / Business.
* Translation gates (`tools/i18n-gates`): structure, untranslated English, placeholders, plurals, markup, legacy branding, navigation terms, glossary (copy of the public workspace glossary), expansion risk, RTL (bidi controls), links, and used-key coverage, plus a source scan for physical left/right utilities.

## Held, by design

French and Spanish remain MACHINE_DRAFT and OFF by default. Tier T3 keys (`critical.ts`) are still stripped from the fr and es bundles at load and fall back to the approved English source; the gates skip those keys and the `i18n-layout` spec asserts the fallback. No review gate was removed or loosened. No claim of native quality is made.

See `Docs/recovery/defects/E.md` (register) and `Docs/recovery/requests/E.md` (sidebar and layout items for Workstream F).
