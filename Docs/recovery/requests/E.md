# Requests from Workstream E (UX / accessibility / localization) to Workstream F

F is the sole owner of `OpsLayout`, the sidebar, navigation and route registration. E did not touch them. Evidence label: FIXTURE_TESTED
(Playwright against the Vite dev server, API answered by `page.route` fixtures, signed in as a fixture `super_admin`; see `apps/ops/e2e/ux/harness.ts`).
Reproduce: `cd apps/ops && UX_ROUTES=/home UX_MODE=empty UX_WIDTH=390 UX_AXE=1 npx playwright test -c playwright.ux.config.ts crawl` (writes `apps/ops/ux-results/`), or open `/home` at 390, 768 and 1440 px with a fixture sign-in (`e2e/ux/harness.ts`).

| ID | Sev | Where | Problem | Evidence | Suggested fix |
|---|---|---|---|---|---|
| E-REQ-01 | P1 | OpsLayout header, 768 px and below | Header items collide: the TEST environment chip overlaps the language switcher at 768 px; at 390 px the workspace pills, the language switcher and Sign out overlap each other ("Marketplace" is printed over the language label). | Screenshots at 768 and 390 px of `/home`; header children do not wrap or shrink. | Let the header wrap onto a second row below `md`, hide the env chip below `lg` (it already has `hidden sm:inline`, so move the breakpoint to `lg`), and give the workspace switcher `min-w-0` with horizontal scroll. |
| E-REQ-02 | P2 | OpsLayout collapsed sidebar (icon rail), 1440 px | Several different destinations share the same icon (`LayoutDashboard` for Home, Executive, Reporting; `Inbox` for Work queues and Approvals; `SearchCheck` for Admin search, Support tickets, Safe lookup). In the rail the destination is only identifiable by tooltip. | Screenshot of `/home` at 1440 px. | Give each destination its own icon, and make sure each rail link has `aria-label` = its translated label and a tooltip on focus as well as hover. |
| E-REQ-03 | P2 | OpsLayout env chip | `text-amber-700` on `bg-amber-500/15` fails WCAG 1.4.3 (axe `color-contrast`, serious) on `/home`. | axe on `/home` at 1440 px: `.rounded-md` `data-testid="env-chip"`. | Use `text-amber-800` (light) and keep `dark:text-amber-300`. |
| E-REQ-04 | P3 | Sidebar group order / labels | Two different nav labels in French map to related words ("Prestataires" for providers in the sidebar, "Fournisseurs" for integration providers). This is correct (healthcare provider vs supplier) but undocumented; keep the distinction when F renames labels. | `tools/i18n-gates` nav-term gate output. | No change; keep the glossary rule. |

E.md is updated as new items are found; see `Docs/recovery/defects/E.md` for the full register.
