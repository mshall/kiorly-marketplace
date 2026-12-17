# Workstream B defect register (discovery only; fixes belong to the owners named per entry)

Method and evidence labels
- Local crawl (FIXTURE_TESTED harness, real code): 24 console roles x every route the role model authorises (+ up to 8 denied-route probes, deep-link reload, back/forward, tab clicks, sidebar clicks per workspace) against a local stack: postgres 16 (private container), marketplace API built from `origin/main` 60bce35c, ops SPA via vite, trimmed deployed demo seed (`db:seed:demo:deployed`), kx-test CONTROL_CENTER_* switches, providers MOCK. Tokens come from a synthetic loopback issuer (no real account, no founder credential). 991 route visits, 371 sidebar clicks, 437 tab clicks, 109 back/forward pairs. Raw evidence: `Docs/recovery/evidence/B/<role>.json`, aggregate `crawl-summary.json`.
- Hosted: unauthenticated probe only (`evidence/B/hosted-unauth-probe.json`). Hosted build `148a63fb` (#311), one commit behind main.
- Each entry below was reproduced from the evidence JSON and, where marked, by a direct API call or source read. UNVERIFIED-HOSTED means not yet seen on admin.test.kiorly.com.
- Severity: P0 data loss/security/money wrong; P1 a shipped feature unusable or navigation broken for a role that should have it; P2 degraded/partly broken feature, role-table drift, visible defects; P3 polish, naming, low-impact.
- Functional breakage is classed functional, not cosmetic.

## Functional / navigation

### D-B-001 (P1) Automation Center unreachable for every role
Feature CC.global.automation, workspace global, route `/automation`, role: all 24. Repro: sign in as `platform_owner`, open `/automation`. Expected: Automation Center page (nav item `nav.automation`, route, workspace map and page exist). Actual: no-access panel; the sidebar item is hidden for everyone. Root cause: `apps/ops/src/lib/roleAccess.ts` RULES has no `/automation` entry (deny by default); `lib/workspaces.ts` and the API mapping list it. Evidence: crawl platform_owner deny probe `/automation` = no-access; static INV (nav_item_no_role_can_open). Owner: ops UI role table (C/D). Check API role set for `admin/automation` before choosing roles.

### D-B-002 (P2) `/seo` and SEO tabs fail for `platform_owner` (UI offers it, API refuses)
Roles: platform_owner. Repro: open `/seo`. Expected: settings. Actual: error state "Something went wrong"; API `GET /admin/seo-settings/kiorex-marketplace` and `/kiorly-site` answer 403 `SEO_FORBIDDEN`. Same call with legacy `super_admin` answers 200 (curl on the local API). Root cause: SEO read allow-list in the API does not include `platform_owner`, while `roleAccess.ts` lists SUPERS. If the founder signs in as platform_owner this is what they see. Owner: D (roles) / API seo-settings. Evidence: platform_owner.json, direct curl.

### D-B-003 (P2) `/commissions` error state for `ops_admin` and `growth_admin`
Repro: open `/commissions`. Actual: error state; `GET /admin/commissions/summary` 403 `FORBIDDEN_ROLE`. `roleAccess.ts` allows `ops_admin`, `marketing`, `growth_admin`; API refuses the summary. Sidebar opens the broken page. Owner: C/D. Evidence: ops_admin.json, growth_admin.json.

### D-B-004 (P2) `/kiorly-plans` broken for `pricing_publisher`: endless skeleton, error tabs
Repro: sign in `pricing_publisher`, open Plans. Actual: 4 skeletons never resolve; every filter tab (All, Waiting, Approved, Rejected, Withdrawn) errors; reload stays loading. API `GET /admin/kiorly-plans` 403 `FORBIDDEN` while UI role table lists `pricing_publisher`. Owner: C/D. Evidence: pricing_publisher.json (infinite_loading, tab_infinite_loading).

### D-B-005 (P2) Pages call APIs the signed-in role may not read (403 noise, broken panels)
107 distinct (route, endpoint) pairs. Examples: `/business` and `/marketplace` dashboards for `kiorly_hr`, `kiorly_support`, `support` call leads, onboarding, plans, markets, commission policy, partner-leads (403 `FORBIDDEN_ROLE`); `/growth/assistant` and `/growth/whatsapp` for `growth_admin` (every tab 403: Assistant, Conversations, Escalations, Budgets); `/pay-control/operations` tabs for `finance` (Disputes, Settlements, Reconciliation, Failed provider events, Statements) and `ops_admin` (Refunds, Payouts, Reconciliation); `/lab-facilities` `kiorly_admin` (403 `/admin/lab/facility-review`); `/identity-governance` Duplicates tab for provider/workforce stewards (403 `IDENTITY_DOMAIN_DENIED`) incl. on `/home`. Expected: the UI hides panels the role cannot read, or the role table matches the API. Full list: `crawl-summary.json` types `api_forbidden_for_authorized_role`, `tab_api_error`. Owner: C (functional) with D.

### D-B-006 (P1 on hosted if flags match, else P2) Nav items open "temporarily unavailable" or tell the operator to set environment variables
With kx-test CONTROL_CENTER_* values: Reporting, Commercial management, Customer-success adoption, Renewals, Identity providers (4 routes), Resolution, Revenue assurance render the unavailable state for the roles that can see them (10 routes, 3-11 roles each). `/control-center/unit-economics` shows "Unit economics is off. Set CONTROL_CENTER_UNIT_ECONOMICS_ENABLED=true to enable" and also fires two 404s (`/unit-economics/contribution`, `/cost-lines`) and has no page heading. `/executive` copy names `CONTROL_CENTER_EXEC_BILLING_PROJECTION_ENABLED` and `..._EXEC_INTELLIGENCE_ENABLED`. Expected: items for OFF features are hidden or show a product-grade state with no config variable names. Owner: E (UX) + C. UNVERIFIED-HOSTED for the exact set (needs kx-test flag/env values, request B-R2/B-R3). Related: Docs request B-R3.

### D-B-007 (P1) Executive overview Business panel: raw metric keys as labels, overlapping text, wall of "unavailable"
Route `/executive`, role platform_owner/super_admin and all roles with access. Actual: tiles labelled `subscription.mrrContracted...`, `Vertical...` overlap each other; most Business tiles read "unavailable". Screenshot: `executive.png` (local shots dir, not committed). Expected: human labels, no overlap. Root cause (probable): metric keys used as fallback label; unavailable values rendered at display size. Owner: C/E. Evidence: crawl screenshot, `raw_metric_or_i18n_key_like_text` candidates not re-run for supers (suspectKeys added after the first pass).

### D-B-008 (P2) `/kiorly-markets`, `/messaging`, `/partner-leads`, `/leads/*` show error states (Business roles)
`kiorly_admin`, `kiorly_ops`, `business_super_admin`, `kiorly_sales`: `/kiorly-markets` error (403 `MARKET_ADMIN_SCOPE_REQUIRED` in the crawl; 503 `CLINIC_UNAVAILABLE` when the Clinic upstream is not running, which is the case locally), `/messaging` (business_super_admin), `/partner-leads`, `/leads/routing`, `/leads/settings`, `/leads/onboarding` (kiorly_sales). Mixed cause: scope headers vs upstream availability. Local 503 is environmental and UNVERIFIED-HOSTED; the 403s are not. Owner: C. Evidence: kiorly_admin.json, kiorly_sales.json.

### D-B-009 (P2) Unknown-id detail pages show a generic error, some without a heading
Parameterised routes probed with a non-existent id (leads, onboarding imports, partner onboarding, growth campaigns, referrals, reward lots, corporate accounts, sponsored promotions, provider ops cases, enterprise onboarding, identity org overview, provider 360): the API correctly returns 404 `*_NOT_FOUND`, the UI shows the generic "Something went wrong / request failed" and, for leads, onboarding, partner onboarding and provider 360, has no h1 at all. Expected: a "not found" state with a way back. Owner: E. Evidence: `api_404_on_load`, `missing_page_heading`.

### D-B-010 (P3) Identity stewards: `/home` redirects to `/identity-governance`, back/forward lands on the redirect target
Roles identity_*_steward. By design per role table comment, but back from `/executive` lands on governance and breaks history expectations. Owner: E. Low.

## Branding / naming (owner A)

### D-B-011 (P2) Staff directory / Access review brand switch shows two identical "Kiorly" buttons
Routes `/staff`, `/access-review`. `apps/ops/src/pages/internal/InternalPages.tsx:27` renders `b === "kiorex" ? "Kiorly" : "Kiorly"`: bulk-rename artefact; the two options (wire brands kiorex/kiorly = Marketplace/Business) cannot be told apart. Deployed bundle has the same (InternalPages chunk). Evidence: source + hosted bundle grep. Generator rule `identical_ternary_branches` finds it.

### D-B-012 (P2) Visible "Kiorex" strings in the console
- `/reference-catalogues`: "Dental procedures (Kiorex curated list)" (6 roles).
- `/flags`: flag keys `clinic.kiorex_listing`, `lab.kiorex_bookings`, `pharmacy.kiorex_orders`, `nurse.individual_kiorex_listing` and product chip `kiorex`, `kiorex-account` (see docs/FLAG_KEY_RENAME.md; key rename is a contract change).
- `/control-center/permissions`: each role row prints brand `kiorex`.
- `/control-center/audit`: actor `kiorex:support`.
- `/comms`: product `kiorex`. `/growth/widgets`: embed host `https://book.kiorex.com`. `/integrations`, `/payments-connection`: `kiorex_pay`, `KIOREXPAY_*` secret names, runbook anchor `#kiorex-pay`.
- `/home` dashboard tab links carry `&brand=kiorex`.
Deployed i18n copy itself is clean (no user-visible "Kiorex" in the 3 locale catalogues; 30 bundle strings are identifiers). API defaults: `common/hosts.ts` widget host `book.kiorex.com`, CDN `cdn.kiorex.com`, ICS PRODID/UID `Kiorex`/`@kiorex.com` in `booking.service.ts:536`, `noreply@kiorex.com` fixed provider text. Several are deliberate dual-read aliases; owner A to decide per item. Evidence: crawl `legacy_kiorex_visible`, source grep.

### D-B-013 (P2) `/payments-connection` renders raw translation keys
`payconn.names.bank_ipn`, `payconn.names.stripe`, `payconn.names.kiorex_pay` appear as PSP names (3 roles). `i18n/pay.ready.json` only defines paymob, fawry, instapay, card. Owner: A/E. Evidence: ops_admin.json, platform_owner.json.

## UI quality

### D-B-014 (P2) Audit Center and dashboards show raw action codes
`internal.dashboard_viewed`, `internal.approvals_inbox_viewed`, `auth.denied.FORBIDDEN_ROLE`, `auth.denied.FORBIDDEN_WORKSPACE` appear verbatim in `/control-center/audit`, `/home`, `/global` (Audit highlights) for 6+ roles. Expected: readable labels. Owner: E/F.

### D-B-015 (P2) Sidebar is collapsed to an icon rail by default; many icons are identical
`useRail(key, collapsedByDefault = true)` in `brand/cards/ShellKit.tsx`; NAV reuses Inbox, SearchCheck, ShieldCheck, LayoutDashboard, Banknote icons for 20+ items. A first-time user sees 35 unlabeled, near-identical icons (screenshots home.png, executive.png). Owner: E.

### D-B-016 (P3) React DOM-nesting error on Commission policy
`/commission-policy` and the rates page: `<Badge>` (renders a `div`) inside `<p>` at `CommissionPolicyPage.tsx:147,159` and `commission-rates.tsx:144,172`; console "cannot be a descendant of <p>" / hydration error for finance, platform_owner, super_admin. Owner: E.

### D-B-017 (P3) React key warnings
`/growth/channels` (`ChannelPerformancePanel`: missing unique key) and `/growth/config` (two children with the same key), 6 roles. Owner: E.

### D-B-018 (P3) "null" rendered as text
`/executive` and `/control-center/permissions` render the token `null` for 8-11 roles (e.g. finance, hr, growth_admin). Owner: C/E.

## Static inventory findings (candidates, see feature-inventory.json `findings`)
- INV: 25 routes with no sidebar entry (growth sub-pages, pay-control tabs, identity-provider sub-pages, `/channels-config`, `/insurance-control`): deep-link/tab only. `/channels-config` and `/insurance-control` have no in-app link at all (P3, dead-ish).
- INV: Growth sections `review-queue` and `onboarding` are marked "planned" but are routed and listed in nav (P3).
- INV: 546 of 932 admin API operations are not called by the ops UI (static; some are machine/webhook endpoints). Needs per-domain triage (P3, owner C).
- INV: 26 catalogue flags (marketplace scope) are never referenced in `apps/api/src` outside the catalogue, so they gate nothing here (P3, owner D).
- INV: 13 `rawApi` call sites use a computed path the extractor could not resolve (UNVERIFIED coverage).
- No button without handler, no frontend call without a backend route, and no missing English i18n key were found statically (9,179 `t()` literal calls checked).

## Hosted (unauthenticated) findings, admin.test.kiorly.com
### D-B-019 (P2) CSP is Report-Only and lists legacy kiorex hosts
`content-security-policy-report-only` (not enforced) allows connect/form-action to `admin.test.kiorex.com`, `api.test.kiorex.com`, `test.kiorex.com`, `webhooks.test.kiorex.com`. Owner D (policy) / A (hosts).

### D-B-020 (P3) Bundle bakes stray build env values and a legacy OIDC client id
`VITE_CARD=Referral card (in app)` (and fr/es variants) is compiled into the admin bundle (a card-design variable leaking into the build env); OIDC `client_id` is `kiorex-ops`. Authority `https://passport.test.kiorly.com`, `VITE_ADMIN_SINGLE_ORIGIN=1`. Owner A/D.

### D-B-021 (INFO) Unknown routes answer HTTP 200 (SPA fallback)
`/definitely-not-a-route` returns the app shell with 200; the app then redirects to `/home`. Missing static assets return 403 XML (S3). No kiorex user copy in the 329 bundle chunks; all 30 matches are identifiers (i18n key names, wire enums, filenames). Unauthenticated `/api/v1/admin/*` returns 401, `/health/live` 200.

## Crawl-harness notes (not product defects)
- Two crawl-model artefacts were discarded: `/growth-analytics` "missing" from the sidebar (harness filtered it as a growth link) and the two `/control-center/content/*` "unexpected" items (the inventory models only the `:surface` route).
- Clinic/Pharmacy/Lab upstreams are not running locally, so upstream-dependent panels show 503 locally; they are not counted as defects except where noted.
- The local flag table is the catalogue seed, not the hosted values.
