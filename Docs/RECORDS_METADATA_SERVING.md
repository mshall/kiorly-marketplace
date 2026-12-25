# Records metadata and consent scope: owner-side serving (W469, provider handle-reads wave 5)

Status: BUILT, FIXTURE_TESTED (unit, private-Postgres integration, mutation runs). Not deployed by this change. Contracts: `consent.revoked-scope.v1` and `records.metadata.v1` (`@kiorly/contracts` 2.20.0). Platform: `@kiorly/platform` 0.17.0 (`SVC.consentScope`, `SVC.recordsMetadata`).

The marketplace owns the patient vault (`SharedRecord`) and the record-sharing consent (`RecordShareConsent`). The provider reads them over the signed `service-handle-marketplace` port, strict and fail closed (typed 503); it never reads the tables. Code: `apps/api/src/records/owner-reads/`; both handles are provided by `MarketplaceServedHandlesModule`.

## What each read may return (closed field sets, enforced by tests)

| Handle.method | Returns | Never returns |
|---|---|---|
| `consentScope.isRevoked` | `revoked` (one boolean), `asOf` | rows, counts, accounts (a count would tell which account revoked) |
| `recordsMetadata.describe` | `recordId`, `kind`, `title`, `fileName`, `mimeType`, `sizeBytes`, `sha256` | payload, storage key, account, patient or dependant reference, clinic reference, revocation data, verification reference, prescription state, source event |
| `recordsMetadata.labReports` | per matched order: `recordId`, `orderRef`, `sourceRef`, `reportVersion`, `verifyStatus`, `status`, `signedAt` | the payload (decrypted here only to compare its order id with the caller's `orderRefs`, never returned or logged), and any record that matches no order |
| `recordsMetadata.releasedDocuments` | `recordId`, `kind`, `title`, `signedAt` | clinic id, account, payload, storage key |
| `recordsMetadata.resolveLabResult` | `recordId` or null, `asOf` | clinic, report content, another account's record |

## Rules the tests pin

- Every read is scoped by `sub` in the database query itself (not filtered afterwards). `describe` answers ACTIVE records of that account and kind; a missing record, another account's record, a revoked record and another kind all answer the same 404 `RECORD_NOT_FOUND` (identical body: no cross-patient oracle).
- Every `select` is a closed field list; the integration test asserts the raw response text contains no payload marker, storage key, clinic reference, verification reference or revocation reason.
- Bounded inputs (the only throttle these handles add; the signed port itself carries the caller allow-list `SEPARATION_PORT_ALLOWED_CALLERS`): at most 10 accounts (never truncated), 50 order references, 100 candidate lab records, 20 released documents, a 366 day window.
- Read only: no write method exists on either class; as a command the same keys are refused.
- Closed enums: a legacy status or verification value outside the contract answers `REVOKED` or null, never the stored text.

## Deviations from the provider's old direct reads (all intended by the contract)

Newest first (the old reads were oldest first); the order match happens here; no `sub` echo; no clinic id; the single-record read no longer returns the payload or the storage key. One old path cannot be expressed by the contract: matching a record through the booking's own `resultRecordId`. The provider uses `resolveLabResult` for that.
