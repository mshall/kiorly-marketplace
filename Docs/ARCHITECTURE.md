# Architecture, contracts distribution, design system and upgrades

Platform architecture and conventions.

> Consolidated 1 Dec 2026 from 4 documents; the earlier files stay in git history. Status labels are unchanged.

## Contents

1. Kiorly API architecture
2. @kiorly/contracts distribution (20 Nov 2026)
3. Kiorly design system (patient web + ops console)
4. Dependency and toolchain upgrade (20 Nov 2026)

---

## Kiorly API architecture

_Former file: `Docs/ARCHITECTURE.md`_

NestJS 12 + Prisma 7 modular monolith (`apps/api`), PostgreSQL 16+, port 4000, prefix `/api/v1`. Same discipline as Kiorly Clinic.

### Bounded contexts (src/<module>/, façade `<module>-public.ts`)

| Module | Owns | Requirements |
|---|---|---|
| auth | Passport JWT (JWKS via jose), roles from `kx_roles`, sessions, back-channel logout | KXM-AC-01/05, KA05/07 |
| patient | profile (national ID AES-256-GCM + blind index), dependants, consent centre, export/deletion, Kiorly link rule | KXM-AC-02..07 |
| catalog | provider projection from Kiorly sync (5 min + events), trigram/FTS search, slots cache (60 s), the `earliest` index (`Provider.nextSlotAt` + `slotIndexedAt`: whole-catalogue SQL ordering by next in-clinic slot, 5-minute TTL, lazy refresh of stale rows within a 6 s deadline plus a 60 s warmer, org listing gate resolved in SQL so pagination and `total` stay exact, deterministic `id` tie-break), analytics, profile-view push | KXM-DS-01..08, PR-01..05 |
| booking | intent/hold/confirm state machine (KX-03 §05), cancel/reschedule, nightly reconciliation, circuit breaker via kiorly client | KXM-BK-01..10 |
| kiorly | HMAC client (@kiorly/contracts), typed commands, per-clinic circuit breaker | KX-09 §02–03 |
| webhooks | `POST /webhooks/kiorly` HMAC verify, eventId dedupe, routing | KX-09 §04 |
| pay | PSP adapters (paymob/fawry/instapay; `sandbox-fake`), deposits, refunds, pay links, payouts, double-entry ledger, reconciliation | KXM-PAY-01..05 |
| engagement | notifications through the messaging hub (`MESSAGING_MODE=mock`), reminders T-24h/T-2h, consent, quiet hours | KXM-NT-01..03 |
| trust | verified reviews, moderation (PHI/abuse), aggregate sync, complaints | KXM-RV-01..03 |
| control-plane | flag registry (KX-08 §09), evaluation, gates, two-person rule, audit, signed snapshots, push, propagation | KXM-OP-07..11 |
| ops | admin API (directory, timeline, outbox, payments, moderation, liquidity) | KXM-OP-01..06 |
| ai-gateway | provider abstraction (fake / openai-eu), redaction, labels, quota | KX-11 |
| safety | emergency routing (123), symptom→specialty map, PHI redaction — **safety controls, never flags** | KXM-DS-06, KX-16 |
| messaging | unified EMAIL/WHATSAPP/SMS/PUSH hub: `MessagingAdapter` (mock/real), `MessageLog` (dev inbox + ops view), delivery-state simulation, `/dev/messaging/*` (non-prod, mock only) | KXM-NT, KX-00 provider rules |
| market | `market.<cc>.live` gate: sign-up/search visibility, 403 on profile/slots/booking | KXM-OP-09 |
| analytics | PHI-free client event ingestion (closed whitelist, anonymous) | KX-03 §07 |
| records | patient vault, Kiorly record shares (KX-11), Rx verification QR, follow-ups, storage adapter | KXM-RC-01..03 |
| waitlist | patient waitlist + SLOTS_CHANGED autofill offers | KXM-BK-12 |
| channels | WhatsApp booking state machine over the messaging hub | KXM-BK-11 |
| pharmacy / lab | launch-locked verticals: cart/order intent/payment, draft partner HMAC clients, partner events, take-rate ledger | KX-03 §08 |
| telemedicine | launch-locked; Clinic-owned P2P video visits (`booking.telehealth`, join link, state events); `VideoAdapter` mock for dev only, no video vendor | KX-03 §08 |
| outbox | transactional outbox + 5 s dispatcher, backoff, DEAD after 8, replay | KX-09 §01 |

Rule (tested in `module-boundaries.unit.spec.ts`): modules import each other only via `*-public.ts`; shared kernel = `common/`, `prisma/`.
Modules never share DBs with other products; Kiorly is the only system of record for appointments (ADR-005).

### Notifications (shared layer)

Outbound messages go through `NotificationService` from `@kiorly/contracts/notify` (contracts 1.7.0), never straight to the messaging hub. `engagement` owns the templates and the preference store; `messaging` owns the channel adapters (`HubChannelAdapter`, `InboxChannelAdapter`) over `MessagingHub` (MessageLog, mock/real, vendor mapping). The layer applies consent, opt-out, quiet hours, the PHI-free guard and per-channel rendering (ar/en); status webhooks use the shared normalized status. The in-app inbox is the `Message` table (channel `INAPP`). See [PROVIDERS.md section 7](PROVIDERS.md) and `kiorly-contracts/docs/NOTIFICATION_LAYER.md`.

### Money (Kiorly Pay ledger only; three ledgers never commingled)

Integer minor units. Every money path = idempotency key + outbox event + ledger entry + reconciliation + property tests.
Accounts: `PSP_CLEARING`, `HELD:<clinic>`, `PAYABLE:<clinic>`, `REFUND_PAYABLE`, `PSP_FEES`, `MARKETPLACE_FEES` (vertical take; partner sub-accounts `ph:<id>` / `lab:<id>` reuse HELD/PAYABLE). DB enforces single-sided entries and a deferred
balanced-transaction trigger. Capture → HELD; COMPLETED/NO_SHOW → PAYABLE (release/forfeit); weekly payout drains PAYABLE and calls Kiorly
`POST /payouts` (payoutRef); refunds go HELD → REFUND_PAYABLE → settled. Captured-but-booking-dead ⇒ automatic refund.

### Booking consistency

Hold → confirm with `Idempotency-Key = Kiorly booking id`. Timeout/5xx ⇒ intent stays `HELD` with `callState=UNCERTAIN`; the next step is
`GET /bookings/:ref` (never a new key); nightly job re-reads non-terminal intents idle > 24 h. Circuit open ⇒ new holds for that clinic return 503.

### Feature flags

Registry in this API; Kiorly modules evaluate locally (`FlagsService`, cache ≤ 1 s) via `@RequiresFlag` → `403 FEATURE_DISABLED {key, scope}`.
Evaluation = `@kiorly/contracts` `evaluateFlag` (any-OFF-wins, gate evidence, dependencies). Snapshot: `GET /control/v1/flags/snapshot?product=`
(HMAC product key, ETag, signed with `signSnapshot`); `flag.changed` push via outbox, Kiorly webhook signature scheme.

---

## @kiorly/contracts distribution (20 Nov 2026)

_Former file: `Docs/ARCHITECTURE.md`_

**GitHub Packages publish is not possible with the current auth:** the `gh` token for account `mshall` has scopes `gist, read:org, repo` only, no `write:packages`
(and scopes were deliberately not changed interactively). `kiorly-contracts/.github/workflows/publish.yml` stays manual (`workflow_dispatch`, uses the
workflow `GITHUB_TOKEN` with `packages: write`, so it can publish from Actions once the founder approves; nothing was published).

### What CI does instead
- `@kiorly/contracts` is a `file:` dependency on the **vendored tarball** `vendor/kiorly-contracts-<version>.tgz` committed in this repo
  (`apps/api/package.json` -> `file:../../vendor/...`). `npm ci` therefore works on a plain checkout: no cross-repo checkout, no `CONTRACTS_READ_TOKEN`
  secret, no GitHub Packages token. The old workflow checked out the private `kiorly-contracts` repo with a secret that was never created and then
  needed a `dist-pack/` folder that is gitignored there, so CI could not pass.
- `apps/api/Dockerfile.seed` copies `vendor/` (no extra `--build-context`).

### Updating the contracts version
1. In `kiorly-contracts`: bump version, `npm test`, commit.
2. In this repo: `scripts/vendor-contracts.sh` (builds + packs the sibling `../kiorly-contracts`, replaces the tarball, repoints `apps/api/package.json`, refreshes
   `package-lock.json`). Commit `vendor/`, `apps/api/package.json` and `package-lock.json` together.
3. Local dev and the e2e stack (`kiorex-v2/e2e`) keep using `../kiorly-contracts/dist-pack` via `npm run pack:local`; the tarball content is identical.

### When the founder approves publishing
Run `publish` (workflow_dispatch) in `kiorly-contracts`, add `//npm.pkg.github.com/:_authToken` (read:packages PAT or `GITHUB_TOKEN` in Actions) and an `.npmrc`
with `@kiorex:registry=https://npm.pkg.github.com`, change the dependency to `"@kiorly/contracts": "1.7.0"`, delete `vendor/` and `scripts/vendor-contracts.sh`.

### Other repos (not changed here)
`kiorly-pharmacy` and `kiorly-lab` still use `file:../../../kiorly-contracts/dist-pack/...` (other agents own those repos). Apply the same recipe there
(copy `vendor-contracts.sh`, vendor the tarball, drop the cross-repo checkout step) before their CI can pass.

### @kiorly/pay-contract (Kiorly Pay shared adapter contract)
Same recipe, second package: repo `kiorly-pay-contract` (sibling of `kiorly-contracts`), vendored as `vendor/kiorly-pay-contract-<version>.tgz` in this repo and in the Clinic (`clinics-management/vendor/`), `file:` dependency in each `apps/api/package.json`, nothing published to any registry. Update: bump the version, `npm test && npm run pack:local` in the package repo, then `scripts/vendor-into.sh` for each consumer and commit the tarball, `package.json` and lockfile together.

### Current vendored version
`vendor/kiorly-contracts-1.13.1.tgz` (27 Nov 2026; tag `v1.13.1` local, NOT published): 1.13.1 adds `CARD_GATEWAY` and `BANK_IPN` to the `INTEGRATION_MODES` config schema, so the platform no longer patches the schema locally.

---

## Kiorly design system (patient web + ops console)

_Former file: `Docs/ARCHITECTURE.md`_

> **Q11 (20 Nov 2026): brand kit.** Tokens, Tailwind preset, logo components and icon assets are generated from `kiorex-v2/_brand/tokens.json` and **vendored** into
> `apps/web/src/brand` and `apps/ops/src/brand` (see `_brand/README.md`: tokens.css + shadcn-bridge.css + tailwind-preset.cjs + `components/{shared,web}`). `src/styles/index.css` only
> imports them; never hand-edit colours. The logo is the founder artwork (two facing chevrons + coral ECG pulse; lockup = mark | coral rule | KIORLY in outlined Jost Medium). Do not redraw it:
> use `<KiorexLogo variant tone product>` (`@/brand/components/web/KiorexLogo`) or `@/components/Logo`. Shared layout primitives live in `src/components/kit.tsx`
> (`PageHeader`, `StatCard`, `StatusChip`, `FormField`, `Stepper`, `StateArt`) next to `states.tsx` (`EmptyState` / `ErrorState` carry the chevron+pulse illustration).
> Motion: 150-250 ms eased (`--kx-dur-*`, `--kx-ease-*`), `kx-page` route enter, skeleton shimmer, pulse draw-in; all collapse under `prefers-reduced-motion`.
> Dark theme is designed (`#0C0D1F` ground, `#161835` surface, lifted indigo/ocean/coral), not inverted. Axe gate: `e2e/ui-review/axe.spec.ts` (AR+EN x light+dark; set `AXE_CORE_PATH`).

> **Q11 P2 (20 Nov 2026): signature screens (apps/web).** New primitives: `HeroSearch` (query + specialty + area + when), `HeroArt`, `DoctorAvatar` (verified seal), `SlotPicker` (next-available shortcut, week strip, morning/afternoon/evening chips, explicit Cairo timezone line), `ReviewSummary` (average + distribution bars computed from the loaded reviews only), `HoldRing` (countdown ring), `ConfirmedMoment` (ring/check/pulse draw-in, calendar, directions, what-to-bring), `AppointmentTicket`/`DateBlock`, ghost "still to come" steps in `StatusTimeline`. Utilities in `styles/index.css`: `kx-hero`, `kx-glass`, `kx-field`, `kx-slot`, `kx-rise`, `kx-draw`, `kx-pop` (all reduced-motion safe). Doctor profile = editorial header + sticky booking panel on desktop, bottom-bar + bottom-sheet slot picker below 1024 px (`useMediaQuery`). Map/list toggle on results: the map is an honest placeholder (interactive map is still P2). Dark mode is driven by the `.dark` class (boot script in `index.html`: stored `kx-theme`, else OS preference; the header toggle flips it), so `data-theme="auto"` is not needed in apps/web.

> **Q11 P3 (20 Nov 2026): service flows.** `kit.tsx` adds `StatusBanner`, `SegmentedControl`, `Row`, `IconTile`, `Timeline`; `OrderBits` has the order/lab tracker and pay panel; `SpecialtyIcon` / `SpecialtyTile` is the per-specialty icon set (24 px grid, 1.75 stroke, indigo + ocean + one coral accent; unknown codes fall back to a neutral icon). Phones use a bottom bar + bottom sheet for the pharmacy cart and lab summary (`useMediaQuery`), `useOnline` drives the offline banner/state, `useInView` gates the how-it-works pulse draw-in. DEV fixtures for e2e states: `apps/web/e2e/fixtures.ts`.

Owner: frontend/UX. Applies to `apps/web` (patient, Arabic-first) and `apps/ops` (ops console, English default). Source of truth in code:
`apps/web/src/styles/index.css` (tokens), `apps/web/tailwind.config.ts`, `apps/web/src/components/ui/*` (shadcn), `apps/web/src/components/{Logo,PulseLine}.tsx`.
`apps/ops` carries identical copies of the tokens and UI primitives (no shared package yet — keep them in sync).

Direction: **calm clinical trust**. Arabic-first and RTL-perfect, generous whitespace, one strong primary, coral used only as a quiet pulse.

### 1. Colour (HSL tokens, light / dark)

| Token | Light | Dark | Use |
|---|---|---|---|
| `--primary` Indigo | `#3730A3` | `#8B85F0` | primary buttons, active nav, headings accents, wordmark |
| `--secondary` / `--ocean` Ocean | `#0369A1` | `#38BDF8` | links, secondary actions, info, final X of the wordmark |
| `--pulse` Coral | `#E8735E` | same | **accent only**: ECG motif, active chip border/tint, rating stars, focus ring, map pin. Never for errors or body text |
| `--background` Ground | `#F4F6FC` | `#0C0D1F` | page |
| `--card` | `#FFFFFF` | `#161835` | cards, header, sheets |
| `--foreground` | `#1E1B4B` | `#E8EAFB` | text |
| `--muted-foreground` | `#475569` | `#A5ACC8` | secondary text |
| `--border` / `--input` | `#E2E8F0`-ish / 3:1 form border | | hairlines / form control borders |
| `--destructive` | `#B91C1C` | `#F87171` | errors, destructive actions, emergency (never coral) |
| `--success` / `--warning` / `--info` (+ `-soft`) | emerald-700 / amber-800 / ocean | lifted | status badges and notes |

Rules: body text uses `foreground` (>= 9:1 on Ground). Indigo on white is 9.6:1, Ocean on white 5.9:1 (both AA for body text). Coral on white is 3.0:1, therefore it is never the only carrier of text or meaning; text placed on coral uses `--pulse-foreground` (indigo-950, 5.1:1). The focus ring is coral (3:1 non-text contrast) and 3 px thick.
Dark mode: `.dark` on `<html>`, set from `localStorage["kx-theme"]` or `prefers-color-scheme` before first paint (inline script in `index.html`).

### 2. Typography

* Latin: **Jost** (geometric sans). Arabic: **IBM Plex Sans Arabic**. Loaded from Google Fonts; `html[lang="ar"]` puts Plex Arabic first and uses line-height 1.7.
* Wordmark `KIOREX` is always Latin, letter-spaced (0.28em), final **X in Ocean**, even in the Arabic UI.
* Scale: h1 30-48 px (landing hero), page title 24 px, section 20 px, card title 18 px, body 16 px, small 14 px, caption 12 px. Weight 600 for headings, tight tracking only for Latin.
* Numbers use `kx-label-num` (tabular) where they align (prices, countdown, tables). Times are rendered `dir="ltr"` inside Arabic text so `09:40` never reorders. Intl formatting is Arabic-Indic digits in AR (`ar-EG`), `en-GB` in EN, timezone `Africa/Cairo`.

### 3. Shape, spacing, elevation

* Radius **14 px** (`--radius`; `rounded-xl`), pills for chips/badges, `rounded-2xl` hero blocks.
* Cards: white, 1 px border, `shadow-card` (very soft). Page gutter 16 px; sections separated by 24-32 px.
* Touch targets >= **44 px** everywhere (buttons `min-h-11`, chips, inputs `h-11`, checkboxes sit in 44 px labels, nav rows 56 px on mobile).

### 4. Logo and the pulse motif

* `LogoMark`: indigo ">" and ocean "<" chevrons facing each other with the coral ECG pulse crossing the gap (founder artwork, `_brand/kiorly-brand/source/kiorly-icon.svg`); `Logo` = lockup (mark | coral rule | KIORLY), swapped to the inverse tone under `.dark`. App icon / favicon: indigo-to-ocean gradient tile, white chevrons, coral pulse.
* The pulse line is a **sparing** brand device: `PulseDivider` (section breaks, footer), `PulseLoader` (the line draws itself while loading), the hero watermark, and the ECG in the logo. It is not used as wallpaper or on every card.
* Reduced motion: all animation is disabled under `prefers-reduced-motion`.

### 5. Components (shadcn, restyled by tokens)

Harvested from `kiorex-web-app` `components/ui` (button, card, input, label, badge, dialog, sheet, checkbox, select, skeleton, tabs, switch, textarea, separator, alert, radio-group, tooltip, sonner, progress, avatar, popover, dropdown-menu, table) and converted to **logical properties** (`ms-/me-/ps-/pe-/start-/end-`, `border-s/e`, `text-start/end`) so they mirror in RTL. Sheets slide from the *end* edge; the switch thumb flips; direction-implying icons use `.rtl-flip`.

Product components: `DoctorCard`, `SlotButton`, `FiltersSheet`, `SearchBar` + `SpecialtyChips`, `FamilySwitcher`, `StatusTimeline`, `ClinicMap` (placeholder), `EmergencyBanner`, `Rating`, `VerifiedBadge`, `SlotTakenDialog`; states: `LoadingState` (pulse loader), `CardSkeleton`, `EmptyState`, `ErrorState` (red, retry), `UnavailableState` (flag OFF). Ops: `OpsLayout`, dense `DataTable`, `StatTile`.

Button variants: `default` (indigo), `secondary` (ocean), `outline`, `ghost`, `destructive`, `link`, `pulse` (coral fill with indigo-950 text, used once per screen at most, e.g. the post-visit review CTA and the landing sign-in). Badge variants: `success|warning|info|pulse|destructive|secondary`.

### 6. States and tone

* Every data view has **loading** (skeleton or pulse loader), **empty** (explains and offers the next action), **error** (retry) states.
* **Flag OFF** (KX-08 §08): a 403 `FEATURE_DISABLED {key, scope}` or `flags/effective.enabled=false` shows "Temporarily unavailable / غير متاح مؤقتًا"; data is never hidden and existing appointments remain viewable.
* Errors are red, never coral. Emergency guidance is a red-bordered alert with a `tel:123` button and no booking path.
* Voice (KX-14): plain, confident, proof-based ("only verified doctors; reviews only from completed visits; the fee upfront"). **No fictional testimonials or invented statistics.** Arabic copy is written natively, not translated word for word. Sign-in is branded "Kiorly Passport".

### 7. Accessibility

WCAG 2.1 AA: contrast as above; visible 3 px coral focus ring on every focusable element; skip link; landmarks (`header/nav/main/footer`, labelled `nav`s); `aria-live` for results count and slot selection; roles for radio groups, tabs, timers and timelines (`aria-current="step"`); `lang`/`dir` on `<html>` and `lang` on language labels; form fields have visible labels; no information by colour alone (status badges carry text/icons).

### 8. RTL rules

1. Arabic is the default language; `<html dir>` follows the language. 2. Use logical Tailwind utilities only (never `left/right/ml/mr`). 3. Latin tokens inside Arabic text (times, phone numbers, IDs, the wordmark) are isolated with `dir="ltr"`. 4. Flip directional icons (chevrons, arrows, sign-out) with `.rtl-flip`; do not flip clocks, check marks or logos. 5. Verify with Playwright (`apps/web/e2e/rtl.spec.ts`): `dir=rtl`, no horizontal overflow at desktop and Pixel 7, screenshots in `apps/web/e2e/screenshots/`.

### 9. Ops console deltas

English by default (Arabic available and RTL-correct), 240 px sidebar on desktop and a scrolling tab bar on phones, dense tables (sticky header, small type, horizontal scroll under 640 px), status as coloured badges with text, destructive confirmations as dialogs with reason + ticket.

### 10. Open items needing a human

Consent checkbox wording, cancellation/refund copy, emergency guidance wording and the medical content tone are **draft copy pending legal/CMO approval** (KX-16, CLAUDE.md "stop and ask"). Interactive map (KXMDS05) is P2; the clinic map is a placeholder with a directions link.

---

## Dependency and toolchain upgrade (20 Nov 2026)

_Former file: `Docs/ARCHITECTURE.md`_

Founder request: everything to the latest stable. This page records what moved, what had to change in the code, and what is
deliberately pinned. Done on `main` in one commit per group (toolchain, TypeScript/test tooling, NestJS, Prisma, frontend, Tailwind, mobile, audit).
Nothing was pushed, deployed or applied: infra changes are edits plus `tofu validate` only.

### Versions (before to after)

| Area | Before | After |
|---|---|---|
| Node.js | 22 (CI, Lambda image), `>=20` engines, no `.nvmrc` | **26 LTS** (`.nvmrc`, `engines >=26`, CI `setup-node` 26, `lambda/nodejs:24` seed image (aligned with the Lambda runtime; Node 26 stays the dev/CI toolchain), Lambda runtime `nodejs24.x` (AWS lists nodejs26.x as preview only)) |
| npm | 11 | **12** (`engines >=12`) |
| TypeScript | 5.9 | **6.0.3** (7.0 blocked, see below) |
| NestJS (`common/core/platform-express/testing`) | 10.4 | **12.5** (Express 5 types, ESM packages) |
| `@nestjs/swagger`, `@nestjs/cli` | 7.4, 10.4 | **12.1, 12.0** |
| Prisma (client, CLI) | 6.19 | **7.10.1** + `@prisma/adapter-pg`, `pg`, `dotenv` 18 |
| class-validator, jose, fast-check, supertest types | 0.14, 5, 3, 6 | **0.15, 6, 4, 7** |
| Jest | 29 | **30** (ts-jest 29.4) |
| Vite, Vitest, plugin-react-swc | 5, 2, 3 | **8, 5, 4** |
| ESLint, `@eslint/js`, react-hooks plugin | 9, 9, 5 | **10, 10, 7** |
| React, React DOM, `@types/react` | 18.3 | **19.3** |
| React Router | 6.30 | **7.18** (`react-router-dom` shim kept) |
| Tailwind CSS | 3.4 | **4.3** (`@tailwindcss/postcss`, brand preset loaded via `@config`) |
| TanStack Query, i18next, react-i18next | 5.108, 25, 15 | **5.108.1, 27, 18** |
| zod, date-fns, lucide-react, sonner, maplibre-gl, MSW, openapi-fetch | 3, 3, 0.462, 1.7, 5.9, 2, 0.13 | **4, 4, 1.x, 2, 6, 3, 0.17** |
| Playwright | 1.65.1 | 1.65.1 (already latest) |
| Expo SDK / React Native / React (mobile) | 58 / 0.88 / 19.3 | **SDK 58.0.26 / 0.88.1 / 19.3.0** (already the latest SDK; `expo install --fix` aligned the exact pins) |
| GitHub Actions | checkout v4/v6, setup-node v4, gitleaks v2, setup-opentofu v1, setup-tflint v4, trivy 0.28, github-script v7 | **checkout v7, setup-node v7, gitleaks v3, setup-opentofu v2, setup-tflint v6, trivy v0.36, github-script v9** (configure-aws-credentials v6 already latest) |
| OpenTofu / providers | 1.13.9; aws 6.73, random 3.9, archive 2.8 | unchanged (already latest; `tofu validate` passes for staging and prod) |

### What changed in the code

- **TypeScript 6**: `baseUrl` removed (all `paths` are relative already); `rootDir` set explicitly in the API tsconfigs (6.0 no longer infers it);
  `isolatedModules` moved from the ts-jest option into `tsconfig.json`. Web and ops import `defineConfig` from `vitest/config`.
- **NestJS 12**: core packages are ESM-only and CommonJS apps load them with `require(esm)` (Node 26 is fine). Jest needs
  `NODE_OPTIONS=--experimental-vm-modules`; the `test:*` scripts and the CI contract step set it. `@ApiProperty({ required: false })` on an object
  schema no longer type-checks in swagger 12, so the one use became `@ApiPropertyOptional`. Regenerated OpenAPI differs only in key order and one description.
- **Prisma 7** (the big one): driver adapter instead of the Rust engine; `prisma-client` generator with `moduleFormat = "cjs"` writing to
  `apps/api/src/prisma/generated/` (git-ignored, treated as part of the shared `prisma/` kernel by the module-boundary rule); datasource URL moved
  from `schema.prisma` to `apps/api/prisma7.config.ts`; `.env` is loaded with `dotenv`. `src/prisma/client-factory.ts` builds the `PrismaPg` adapter and
  translates the Prisma-style URL params we already use (`schema`, `sslmode=no-verify|require`, `connection_limit`, `connect_timeout`; default connect timeout
  stays 5 s as in Prisma 6). Seeds use the same factory. `db:migrate` now also runs `prisma generate` (Prisma 7 no longer does). The seed Dockerfile installs
  `prisma@7.10.1` and copies `prisma.config.ts`. Verified against scratch databases: all migrations apply from zero, base seed runs from ts-node and from the compiled
  `dist-seed`, compiled `dist` connects through the adapter. `lint`/`pretest:unit` run `prisma generate` so a clean checkout works.
  `prisma migrate diff` shows one pre-existing difference (the hand-written `Provider.searchText` trigram index is not modelled in the schema); unchanged by this upgrade.
- **React 19 / Tailwind 4 / frontend**: `JSX` namespace and the `GeoJSON` global replaced by explicit imports (`React.JSX`, `@types/geojson`); MSW 3 option renamed
  to `onUnhandledFrame`; mobile `initImmediate` became `initAsync` (i18next 24+). Tailwind was migrated with `@tailwindcss/upgrade`; the tool also renamed Button
  variants named `outline` to `outline-solid` in three call sites, which were reverted by hand.
- **Mobile**: `expo install --fix` pins; removed the unneeded direct `expo-modules-core` dependency and the obsolete `newArchEnabled` flag (always on in SDK 58);
  `expo export` for web and iOS bundles, `expo-doctor` only reports the intentional Metro isolation (`disableHierarchicalLookup`, needed because the root workspace hoists its own React).
- **Test isolation**: `TEST_DATABASE_URL` overrides the hard-coded integration database (defaults unchanged).

### Pinned or blocked

| Item | Pinned at | Why | What unblocks it |
|---|---|---|---|
| TypeScript 7.0 (native compiler) | 6.0.3 | **Type checking and emit already pass on 7.0.2** (see below); the JS compiler API is gone in 7 (`require('typescript')` has no `createProgram`/`transpileModule`), which breaks `typescript-eslint` 8.73 (peer `<6.1`, latest too), `ts-jest` 29 (peer `<7`) and `ts-node` 10 (API unit tests, `db:seed*` scripts), `@nestjs/cli` 12 `nest build`/`start` and `openapi-typescript` 7 (peer `^5`, overridden to 6.0.3) | typescript-eslint, ts-jest/ts-node replacement (or `@swc/jest` + `tsx`), Nest CLI and openapi-typescript shipping TS 7 support |
| Prisma 8 | 7.10.1 | npm `latest` for the CLI is `8.0.0-rc.34`, a release candidate; `@prisma/client` latest is still 7.10.1 | stable Prisma 8 |
| `@babel/core` (mobile) | 7.29.x | `babel-preset-expo` / `expo-doctor` require `^7.29.7`; Babel 8 bundles but is flagged | Expo SDK allowing Babel 8 |
| `@react-native-async-storage/async-storage` (mobile) | 2.2.0 | Expo SDK 58 bundled-native-module version; 3.x is outside it | Expo bumping its pin |
| React, react-native-reanimated, worklets, svg, gesture-handler (mobile) | Expo SDK pins (19.3.0, 4.7.1, 0.13.0, 15.16.0, 3.3.0) | `expo install --check` requires these exact versions | next Expo patch |
| PostgreSQL major | 16 (CI service image, RDS) | The database engine is an operations decision with a data-migration plan, not an npm bump; local dev cluster is 18 and the suites pass on it | a staged RDS upgrade plan |
| `eslint-plugin-react-hooks` compiler rules (`refs`, `set-state-in-effect`, `purity`, `immutability`) | **on** (21 Nov 2026) | All 15 findings in web and ops were refactored (effect-synced refs via `useLayoutEffect`, derived state instead of effect-set state, ticking `now` instead of `Date.now()` in render); web and ops lint with `--max-warnings 0` and no rule disabled | none |
| `openapi-typescript` 7.13 peer `typescript ^5` | works on 6.0.3 | peer range only; handled by an `overrides` entry in the root `package.json` (generated schemas are byte-compatible) | openapi-typescript release declaring TS 6 |

`overrides` in the root `package.json`: `openapi-typescript` to TypeScript 6, and `effect` `^3.22.5` (the Prisma CLI pins `effect@3.20.0`, which has a ReDoS advisory GHSA-7589-6fvf-x4pw).

#### TypeScript 7 readiness (checked 21 Nov 2026 with `typescript@7.0.2` from npm, outside the repo)
`npm run typecheck:ts7` runs `tsc --noEmit` of TS 7.0.2 over api, web, ops and mobile. Result: **0 errors in all four**, `tsc -b --noEmit` in web and ops passes, and `tsc -p tsconfig.build.json` / `tsconfig.seed.json` emit (decorator metadata included). No tsconfig option is deprecated or removed, so no config change was needed. The production compiler stays at `~6.0.3`.
Blockers before the upgrade (all tooling that calls the JS compiler API, none is our code): typescript-eslint (web, ops lint), ts-jest and ts-node (API tests, seed scripts), `@nestjs/cli` (`nest build`, `openapi:export`), openapi-typescript (client generation in web, ops, mobile), plus `@nestjs/swagger` and Expo declaring `^5/^6`. Migration order when they ship TS 7: lint, generators, then replace ts-jest/ts-node with SWC/tsx, and use plain `tsc` for emit.

### Operational notes

- npm 12 blocks dependency install scripts by default (`npm install-scripts ls`). Nothing here depends on them: engines download at `prisma generate` (none are needed with the adapter), and esbuild/swc ship prebuilt binaries.
- Ops declares no runtime dependencies of its own and relies on workspace hoisting from web (unchanged; worth cleaning up).
- Vite 8 (Rolldown) warns that `maplibre-gl` is a 1.1 MB chunk; it was already lazily isolated, so no change was made.
- Real-provider, AWS and Postgres-major work stays out of scope of this change.

### Security audit (`npm audit`)

Started at 21 findings (3 high, 18 moderate). The three high ones (Prisma CLI to `effect`) are fixed by the override above. The remaining
moderate ones are all dev-only Jest 30 transitive dependencies (`babel-plugin-istanbul`, `glob`, `minimatch` ReDoS in test globbing); npm's only offered
"fix" is downgrading to Jest 29, which re-introduces older advisories and breaks Nest 12 ESM loading, so they are accepted. Production dependency tree: no high findings.
Mobile (`apps/mobile`, own lockfile) reports moderate findings in Expo/Jest tooling only.

### Verification run (Node 26.13.1, npm 12.2.3, clean `npm ci`)

API unit 73/73, API integration 242/242 (includes contract, flag-OFF and OpenAPI contract suites, scratch DB), web 132/132, ops 32/32, mobile jest 115/115;
`typecheck` and `lint` clean in every workspace; `build` for api, web and ops; OpenAPI export produces no drift (`git diff --exit-code apps/api/openapi Docs/API.md`);
`expo export` web and iOS; `tofu fmt -check` and `tofu validate` (staging, prod); `infra/lambda/demo-seed` tests 4/4.
The seed Dockerfile (`apps/api/Dockerfile.seed`, Node 24 Lambda base to match the runtime, Prisma 7) could not be built because Docker was not running; its `npm ci`, `prisma generate` and `build:seed` steps were run locally instead. Build it once before the next deploy.
Playwright specs under `apps/web/e2e` need the full local stack (Passport, Kiorly, seeded data) and were not run; Playwright itself is at the latest version and a headless smoke of the landing page rendered correctly under Tailwind 4 with no console errors.
