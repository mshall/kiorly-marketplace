# CI merge gate for kiorex-platform (OB-20 / D-2)

Status (8 Dec 2026): `main` **is not protected** (founder request: allow direct push). GitHub Actions `ci` still runs on every push/PR and remains the quality signal; it is no longer a hard merge/push gate.

Prior status (5 Dec 2026 → superseded): seven required checks with `enforce_admins` were applied; that configuration was removed 8 Dec 2026 so agents can push docs and fixes to `main` without waiting on the full check matrix.

## Rule (current)

- Prefer green `ci` on `main` before treating a tip as releasable to kx-test (**Deploy to kx-test** still follows successful `ci` via `workflow_run`).
- `[skip ci]` is fine for documentation-only commits (skips CI and therefore auto-Deploy).
- Do not re-enable branch protection unless the founder explicitly asks.

## Historical: how protection was applied (do not run unless re-authorised)

```bash
gh api -X PUT repos/mshall/kiorex-platform/branches/main/protection --input - <<'JSON'
{
  "required_status_checks": { "strict": true, "contexts": ["secrets", "api", "workspaces", "security + edge-case specs", "web, ops, widget, public site (unit, build, budgets, bundle hygiene)", "deep links + widget (Playwright)", "SEO audit + Lighthouse (public site)"] },
  "enforce_admins": true,
  "required_pull_request_reviews": null,
  "restrictions": null,
  "allow_force_pushes": false,
  "allow_deletions": false
}
JSON
```

To remove protection again: `gh api -X DELETE repos/mshall/kiorly-marketplace/branches/main/protection`
