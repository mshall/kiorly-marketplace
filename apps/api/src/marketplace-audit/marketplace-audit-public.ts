import { Module, Global } from '@nestjs/common';
import type { PrismaService } from '@kiorly/platform/prisma/prisma.service';
import { AuditOutboxProducerModule, resolveAuditOutboxMode, withAuditOutbox, AUDIT_OUTBOX_MODE_ENV } from '@kiorly/platform/audit-outbox/audit-outbox-public';
import { AuditReads } from './audit-reads';

/** The read port and its types: the ONLY import path for code outside this module (P12-19 PR D). */
export { AuditReads, auditReadsFor, AUDIT_OWNER_READER } from './audit-reads';
export type { AuditReadPort, AuditOwnerReader, AuditReadRow, AuditReadQuery } from './audit-reads';

/**
 * AH-C2 P12-19 PR C (Marketplace composition root). The Marketplace `AuditLog` is the 7-column actor shape (no tenant), the owner of the audit table is the PLATFORM database.
 * `AUDIT_OUTBOX_MODE` defaults to "off": `withAuditOutbox` then returns the SAME client object, so nothing changes until activation (a separate PR, PR G of the plan).
 * Mode "outbox" turns every `auditLog.create` / `createMany` into one outbox row in the caller's own transaction; it never catches (no best-effort audit).
 * A typo in the mode throws at provider creation (boot), not silently on the old path.
 */
export const MARKETPLACE_AUDIT_PROFILE = 'actor' as const;
export const MARKETPLACE_AUDIT_SOURCE_DB = 'MARKETPLACE' as const;
export const MARKETPLACE_AUDIT_OWNER_DB = 'PLATFORM' as const;

/** The `extend` option of `PrismaModule.register`. Pure: takes the real client, returns it (mode off) or the extended client (mode outbox). */
export function marketplaceAuditExtend(base: PrismaService): PrismaService {
  return withAuditOutbox(base as never, {
    mode: process.env[AUDIT_OUTBOX_MODE_ENV],
    profile: MARKETPLACE_AUDIT_PROFILE,
    sourceDb: MARKETPLACE_AUDIT_SOURCE_DB,
    ownerDb: MARKETPLACE_AUDIT_OWNER_DB,
  }) as unknown as PrismaService;
}

/** True when audit writes go through the outbox (the Marketplace `AuditLog` table stays empty and reads must use the owner read port). */
export const auditOutboxActive = (): boolean => resolveAuditOutboxMode(process.env[AUDIT_OUTBOX_MODE_ENV]) === 'outbox';

/** Producer side of the audit outbox for the Marketplace: `AuditDrain` (digest watermark, used by PR E) and the fail-closed read port `AuditReads`. */
@Global()
@Module({ imports: [AuditOutboxProducerModule], providers: [AuditReads], exports: [AuditOutboxProducerModule, AuditReads] })
export class MarketplaceAuditOutboxModule {}
