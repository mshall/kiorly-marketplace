export { RecordsService, SHARE_SCOPES } from './records.service';
export { RecordsModule } from './records.module';
/** The encrypted object store (KX-10), shared with the OB-14 applicant portal's document uploads. */
export { STORAGE, storageAdapter } from './storage';
export type { StorageAdapter } from './storage';
/** Prescription token contract and the public-verify throttle, shared with the rx-verify gateway (WP4). */
export { parseRxToken, rxTokenValid, RX_AUDIENCE_ANY } from './rx';
export { RxVerifyLimiter } from './rx-verify-limiter';
/** Marketplace-served wave 5 reads (provider handle-reads, contracts 2.20.0): the record-sharing consent boolean and the vault METADATA reads. */
export { ConsentScopeHandle, CONSENT_SCOPES, CONSENT_SCOPE_SUBS_MAX, RecordsMetadataHandle, RECORDS_METADATA_LIMITS } from './owner-reads/records-owner-reads-public';
