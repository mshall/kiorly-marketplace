# Multi-provider identity — Marketplace Control Center pointer

Canonical Wave 1 contracts live in **Kiorly Passport / Account**:

- Package: `@kiorly/idp-provider` (Account PR [#67](https://github.com/mshall/kiorly-account/pull/67), branch `cursor/cc-idp-multi-provider-1a69`)
- Docs: Account `Docs/MULTI_PROVIDER_IDENTITY.md`

## Marketplace IDP-05 / IDP-07 (this repo)

| Concern | Location |
|---|---|
| Contract DTO projection (seam; no Account package import) | `apps/api/src/ops/idp-provider-contract.ts` |
| Permissions (adapted `identity.provider.*`) | `apps/api/src/ops/idp-provider-permissions.ts` |
| Lifecycle state machine (IDP-07) | `apps/api/src/ops/idp-provider-lifecycle.ts` |
| Nest shell + flag | `idp-provider-ops*.ts` · `CONTROL_CENTER_IDENTITY_PROVIDERS_ENABLED` |
| Ops UI | `/control-center/identity-providers` (Global › Identity & Access) |
| Control Center programme note | [`CONTROL_CENTER.md`](CONTROL_CENTER.md) |

### Founder rules (do not regress)

- Cognito **and** Keycloak supported; **no** forced cutover; Cognito continues until separately approved migration.
- Marketplace / Business super admins **do not** auto-receive `identity.provider.*`.
- Step-up + maker-checker on lifecycle mutations; activation is **not** a boolean toggle.
- No Terraform / cloud credentials / shell access in Control Center.
- Do **not** merge Account #64 as a Keycloak cutover from this surface.

### Remaining gaps

- **IDP-08** bidirectional migration engine / live Admin apply
- Real OIDC discovery / JWKS health probe
- Persisted lifecycle SoR in Passport (process-local projection today)
