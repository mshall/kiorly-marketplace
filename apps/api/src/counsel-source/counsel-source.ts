import { DataClients } from '@kiorly/platform/prisma/data-split/data-clients';
import {
  COUNSEL_RECORD_SOURCE, ReplicaCounselRecordSource, type CounselRecordSource, type ReplicaSnapshotReader,
} from '@kiorly/platform/commissions/commission-policy-public';

/**
 * AH-C2 P12-23 (precondition of P12-16 PR-4): the owner-composition binding of `COUNSEL_RECORD_SOURCE`. Today the token is bound in NEITHER default service graph, so a real-mode
 * `PayService.onModuleInit` (`assertCounselBoot`, library 0.43.0 and later) would refuse to boot and a mock-mode process only logs a warning. This module binds the library's
 * `ReplicaCounselRecordSource` (`sourceKind` `REPLICA`, the only kind the real-mode boot assertion accepts) over the process's own `ReplicaRecord` snapshot on the PLATFORM database,
 * the table the counsel publisher (`growth/config/counsel-publisher.ts`) already feeds.
 *
 * Default OFF. `COUNSEL_RECORD_SOURCE_REPLICA` must be exactly the string `true` to register anything; with any other value (or unset) NO provider is registered and behaviour is
 * exactly as before (the commissions policy reads its legacy path, the Pay boot check warns in mock mode and refuses in real mode). It sets no value, default or wording of any counsel
 * record (class F): an unreadable, stale or unparsable snapshot is `UNAVAILABLE` and closes the real gates; no row is `NOT_REVIEWED`. Money stays MOCK.
 */
export const COUNSEL_SOURCE_FLAG = 'COUNSEL_RECORD_SOURCE_REPLICA';
export { COUNSEL_RECORD_SOURCE };

export const isCounselSourceFlagOn = (env: NodeJS.ProcessEnv = process.env): boolean => env[COUNSEL_SOURCE_FLAG] === 'true';

/** Structural view of the one delegate the reader uses, so the unit test needs no database. */
export interface ReplicaRecordDelegate {
  findUnique(args: { where: { model_recordId: { model: string; recordId: string } } }): Promise<{ payload: unknown; version: bigint | number; deleted: boolean; updatedAt: Date | string | null } | null>;
}

/**
 * Reads one `ReplicaRecord` row WITH its `updatedAt` (the owner's own apply time, which `ReplicaService.get` does not return and the age bound needs). A deleted row reads as no row.
 * Errors propagate: `ReplicaCounselRecordSource.read` turns any throw into `UNAVAILABLE` (closed).
 */
export function replicaSnapshotReader(delegate: ReplicaRecordDelegate): ReplicaSnapshotReader {
  return async (model, recordId) => {
    const r = await delegate.findUnique({ where: { model_recordId: { model, recordId } } });
    if (!r || r.deleted) return null;
    return { data: r.payload, version: Number(r.version), updatedAt: r.updatedAt };
  };
}

export function buildCounselSource(clients: Pick<DataClients, 'platform'>): CounselRecordSource {
  const delegate = (clients.platform as unknown as { replicaRecord: ReplicaRecordDelegate }).replicaRecord;
  return new ReplicaCounselRecordSource(replicaSnapshotReader(delegate));
}
