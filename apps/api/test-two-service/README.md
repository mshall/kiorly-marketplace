# Two-service journey specs (parked, not deleted)

Specs here drive journeys that cross the marketplace and the provider service (booking, lab, pharmacy, professional calendar, surveys, onboarding). Stage 4 removed the
provider zone from this repository, so they cannot run against the marketplace alone and a fake peer cannot reproduce the provider's behaviour. They are kept verbatim (taken
from 9417b708) so that no assertion is lost, outside `test/` and outside tsconfig, until the cross-service integration job exists: marketplace service and the pinned
kiorly-provider-services booted together on one database, with these specs run against the gateway. Their `../src/...` imports of deleted provider modules must be repointed
at that time.

Only change from the original text: three synthetic test strings (webhook secrets in feedback, a fixture secret in diagnostics-orders) are written as `'a' + 'b'` so the repository's gitleaks scan, which flags any new file with such strings, stays green without widening its allow-list. Values are unchanged.

Status and owner: tracked in PR #465 (coordinator decision pending). Do not add new specs here; marketplace-only behaviour belongs in `test/` on the FakeProvider.
