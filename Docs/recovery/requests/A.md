# Workstream A: requests for other owners

Evidence date 17 Dec 2026. Nothing below was applied by workstream A (no infra, no deploy, no workflow edit).

## R1. Infra: make `api.test.kiorly.com` exist (BLOCKER for switching the live Test deployment to the canonical URL)

Observed (read-only):

| Probe | Result |
|---|---|
| `dig +short api.test.kiorly.com` | no answer (name does not resolve); `curl -I https://api.test.kiorly.com/api/v1/health/ready` -> `Could not resolve host` |
| `dig +short api.test.kiorex.com` | 3 CloudFront A records (18.161.111.x); `GET /api/v1/health/ready` -> 200 `{"status":"ready"}` |
| `https://admin.test.kiorly.com/api/v1/health/ready` | 200 `{"status":"ready"}` (the admin distribution routes `/api/*` to the same API) |
| DNS provider of `kiorly.com` | Namecheap (`pdns1.registrar-servers.com`) |

Exact infra change needed (human, via the registry + OpenTofu pull request; no manual console edits):

1. DNS (Namecheap, zone `kiorly.com`): add `api.test` as ALIAS/CNAME to the same CloudFront distribution (or load balancer) that serves `api.test.kiorex.com` today (same origin: the webhook handler is host-independent, there is no redirect).
2. TLS: add `api.test.kiorly.com` to the ACM certificate attached to that distribution (CloudFront certificates live in us-east-1) or issue a new one; validate by DNS.
3. Ingress / CDN: add `api.test.kiorly.com` as an alternate domain name (CNAME) of that distribution; keep `api.test.kiorex.com` as a second alias (TEMPORARY_COMPATIBILITY). Same WAF web ACL, same CORS and header policies, same origin request policy (the API must still receive the `Host` it expects; no path rewrite).
4. Verify: `dig +short api.test.kiorly.com`; `curl -sI https://api.test.kiorly.com/api/v1/health/ready` -> 200; unsigned `POST /api/v1/pay/webhooks/paymob` (sandbox environment only, never a live PSP) -> 400 `INVALID_PSP_SIGNATURE`, identical to the legacy host.
5. Then set `API_CANONICAL_ROUTABLE=true` in the kx-test API environment (`apps/api/env/kx-test.env.template`, outside workstream A). Until then the API displays the canonical URL but keeps sending the configured legacy origin to PSPs (`apiOrigins().canonicalRouting = UNVERIFIED`, shown in the ops screen).

## R2. Registry (workspace repo `kiorly-workspace`, `_docs/registry/service-url-registry.yaml`): ROOT CAUSE of the displayed legacy URL

`PUBLIC_BASE_URL=@registry` in `apps/api/env/kx-test.env.template`; the registry service `kiorex.api` (`domain: kiorex`, label `api`) emits `PUBLIC_BASE_URL: "{url:kiorex.api}"`, so the Test API container receives `https://api.test.kiorex.com`, and the ops screen printed `${PUBLIC_BASE_URL}/api/v1/pay/webhooks/paymob`. The 12 Dec passport move changed `kiorex.passport` to `domain: kiorly` but `kiorex.api` was not moved.

Needed: add a service `kiorly.api` (`domain: kiorly`, label `api`, same `env:` block, `envs: [dev, test, staging, pilot, prod]`), move `PUBLIC_BASE_URL` (and the other `{url:kiorex.api}` consumers: `KIOREX_API_BASE_URL`) to `{url:kiorly.api}`, list `api.test.kiorex.com` / `api.pilot.kiorex.com` / `api.kiorex.com` under `legacy_hosts` with `keep_until` and the removal condition of `scripts/naming-allowlist.json`, regenerate the env files, and do it AFTER R1 step 4 passes. Server-side protection is already in this PR: a legacy `PUBLIC_BASE_URL` is displayed as the canonical URL and flagged.

## R3. Release workflow (outside workstream A: `.github/workflows/deploy-kx-test.yml` line `smoke_urls`)

Change `https://api.test.kiorex.com/api/v1/health/ready` to `https://api.test.kiorly.com/api/v1/health/ready` after R1 step 4. Allow-listed in `scripts/naming-allowlist.json` until then.

## R4. Mobile (`apps/mobile/config/env/{test,pilot,prod}.env`, `apps/mobile/eas.json`, `config/link-hosts.default.json`)

`EXPO_PUBLIC_API_URL`, `EXPO_PUBLIC_OIDC_ISSUER`, `APP_LINK_HOST`, `EXPO_PUBLIC_LINK_HOSTS` still use `*.kiorex.com`. Defect inside: `EXPO_PUBLIC_OIDC_ISSUER=https://passport.test.kiorex.com` although the registry says "passport.test.kiorex.com is retired" (issuer is `passport.test.kiorly.com`). Re-point after R1/R2 (api) and link-host DNS (universal links need the AASA file on the new host). Allow-listed until then.

## R5. Calendar exports (web / mobile owners)

`apps/web/src/lib/ics.ts` and `apps/mobile/src/lib/calendar.ts` still write `Kiorex visit` in the calendar title. The API ICS (`booking.service.ts`) is fixed in this PR (title and PRODID). Keep `UID:...@kiorex.com` unchanged (stable identity of invitations already sent).

## R6. Vendored contracts (`@kiorly/contracts` tarball: `flags/catalogue.json`, `dist/*`)

Flag descriptions in the contracts catalogue still say "Kiorex" (the API `flag-catalogue.ts` prose must equal the contract byte for byte, so both change in one coordinated release). Needs a contracts release, then a re-vendor.

## R7. Widget and creative CDN hosts

`book.kiorex.com` and `cdn.kiorex.com` stay as dual-read aliases (`hosts.ts`, `Dockerfile`, widget SDK loader, `Docs/WIDGET.md`) until `book.kiorly.com` / `cdn.kiorly.com` exist. Same shape as R1; owner: growth / widget.

## R8. Humans at the PSP (no automation)

After R1-R2, re-register the Paymob "Transaction processed callback" and the Fawry callback in each PSP dashboard with the canonical URL copied from the ops screen. Keep the legacy URL registered until the dashboard shows no delivery on it for 30 days. Never send an unsigned or hand-made event to a live endpoint.

## R9. Pre-existing lint side effect (not mine)

`npm run lint -w apps/api` rewrites `Docs/CONTROL_CENTER_ADMIN_ROUTE_INVENTORY.json` (982 operations vs 968 committed): the committed inventory on `main` is stale. Regenerate in the owning workstream.
