# Patient Trust Center and patient service notices (V7-I, sections 13 and 14)

Module: `apps/api/src/patient-trust/`. Migration `20271221700000`. Evidence: see the PR; nothing here is deployed to production.

## Trust Center (`GET /api/v1/trust-center?lang=ar|en|fr|es`, public)
- Content lives in `trust-center.content.ts`: sections, plain-language statements in four languages, direct links (access history, revoke grant, sessions, export, closure, preferences, support).
- Every statement has verifiers, evaluated per request: the route exists in this process, its feature flag is on, the hosting region is configured (`KIORLY_DATA_REGION`, else `AWS_REGION`). Facts in the text (share limit, withdrawal time, quiet hours) are read from code constants.
- Not stated as fact: a statement whose route is missing (`UNVERIFIED`), whose flag is off (`NOT_ACTIVE`), or that only a human can confirm (`IN_REVIEW`, with reviewer role and the NEEDS_HUMAN row). `policy.approvals` is empty until a named person signs; reviewer names are null until the founder names them.
- `policy.revision` = date + hash of the content, so any text change changes the revision. Contact: `POST support/guest-tickets` (no sign-in, no health details), `GET support/policy`, optional `TRUST_CONTACT_EMAIL`.
- fr and es are machine drafts: served as English with a notice until a native reviewer signs them (`TRUST_REVIEWED_LANGS`).

## Patient notices (`PatientNoticeService`)
Nine notices (activation, result available, booking confirmation, upcoming appointment, saved document, share request, expiry, installment, opted-in area availability). Text is generic (no digit, no name, no placeholder); a test blocks guilt, urgency, diagnostic wording and emoji in all four languages. The reference travels as an opaque id; `POST me/notices/:id/open` re-checks the permission after sign-in.
- One sender: queued with `EngagementService.notify` (notify layer, Messaging Hub, test sinks in TEST). Nothing is sent until a caller invokes `send(sub, kind, { refId, eventKey })`.
- Duplicate events: `pn:<kind>:<sub>:<eventKey>` is the dedupe key; the second send answers `DUPLICATE`.
- Per-purpose preferences (`GET/PUT me/notice-preferences`); ACCOUNT cannot be turned off; AREA_AVAILABILITY is opt-in. A purpose turned off sends nothing.
- Caps and rate limit on outer channels only (4 a day, 10 a week, 3 per 10 minutes; ACCOUNT skips the day and week caps): the in-app inbox item is always created. Channel: push if the person has a device, else e-mail, else inbox only.
- Language, quiet hours and the fr/es review gate come from the existing notify layer.
- Withdrawal checked immediately before delivery: `EngagementService.registerDeliveryGuard` runs at the top of `deliver()`; it re-reads the preference and the grant (record share grant, care family grant; other lanes add probes with `registerProbe`). A revoked or expired grant, a changed family permission or a withdrawn purpose ends the message as `SKIPPED_WITHDRAWN` and the inbox item disappears. The guard fails closed.
- TEST trigger: `POST dev/patient-notices/send` (404 unless dev routes are on).

## Open items for named humans (not invented here)
Retention periods and legal basis, breach-notification commitments, automatic-access wording, native review of fr and es, approval of the Arabic and English text, WhatsApp template approval. Tracked in `Docs/NEEDS_HUMAN.md` rows 11, 12 and 26.
