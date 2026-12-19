# Family Health Hub contract (V7-D, section 06)

Flag `kiorly.family_hub` (launch-locked, OFF; gate recorded by the founder only). TEST synthetic data only. Evidence: see the PR.

## Who may do what, per person
Four separate permissions: `VIEW`, `BOOK`, `PAY`, `RESHARE`. Holding one never implies another. Adding an appointment or uploading a document needs `BOOK`; sharing needs `RESHARE`; paying needs `PAY`.

| Relation | Source | Permissions |
|---|---|---|
| SELF | the account | all |
| GUARDIAN | `Dependant.guardianSub` | all while the dependant carries evidence (verified); unverified = `VIEW` only |
| CO_GUARDIAN | `FamilyAuthority` | the recorded subset, only once accepted by the invitee AND verified by Kiorly operations (`POST /ops/family-hub/authorities/:id/verify`, evidence reference only) |
| PAYER | `FamilyAuthority` | `PAY` only. Sees amount and status of payments, never an appointment, document, reminder, insurance, clinic or title |
| DELEGATE | `CareFamilyGrant` (+ overlay) | `VIEW` for the granted categories; the owner turns `BOOK`/`PAY`/`RESHARE` on one by one (`PUT /me/family-hub/delegations/:id/permissions`). Never transitive to the owner's dependants |

Age transition: every guardian authority (primary, second, payer of a dependant) ends on the day of majority (`Dependant.expiresAt`, else the 18th birthday). Read, never cached.

## Person keys
`self`, `dep:<id>`, `grant:<id>`, `pay:<id>`: opaque, never a sub or phone. A person the caller cannot reach is the same 404 `PERSON_NOT_AVAILABLE` as one that does not exist (T02).

## Routes (`/api/v1`)
- `GET /me/family-hub/overview[?person=]`: people with permissions and a `stamp`, permitted items (appointments in the next 60 days, recent documents, payments due and recent, reminders, insurance expiring or just expired), schedule conflicts, requests waiting for the caller. Conflicts and totals are computed only over visible items.
- `POST /me/family-hub/preflight {person, permission, stamp?}`: before every add, upload, share or pay. 400 `ACTIVE_SUBJECT_REQUIRED` when several people are reachable and none is named; 404 not reachable; 403 `PERMISSION_NOT_GRANTED`; 409 `AUTHORITY_CHANGED` (`clearCaches: true`) when the stamp is stale. 200 returns the subject to show.
- `POST /me/family-hub/recheck {actions[]}`: queued or in-flight actions re-checked against current rows; each result has `clearCaches`. Used for revocation while a file is open and for the offline queue.
- `POST /me/family-hub/dependants/:id/invitations`, `POST /me/family-hub/payers`, `POST /me/family-hub/requests/:id/respond`, `DELETE /me/family-hub/authorities/:id`, `GET /me/family-hub/authorities`.
- Ops: `GET /ops/family-hub/pending-verification`, `POST /ops/family-hub/authorities/:id/verify`.

Audit: every view, preflight, invite, response and revoke writes a `RecordAccessEvent` (`FAMILY_HUB_*`), denials included, on the caller's own trail (a hidden person's owner never gets a row from a stranger's attempt).

## Client rules (`apps/web/src/features/family-hub`)
Active subject always visible; actions name the person in a confirmation after `preflight`. `recheckFamilyQueue` runs on a timer, on focus and when the network returns: a denied queued action is removed and the person's caches (query data, remembered subject, queue) are cleared at once. Text lives in `familyHubText.ts` (ar, en, fr, es; fr and es are machine drafts pending native review).

Not in this lane: navigation entry (V7-G), the public `/family` page (V7-H), invitation delivery messages (V7-I). The route is `/care/family-hub`.
