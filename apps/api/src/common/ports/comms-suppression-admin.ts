import { Global, Inject, Injectable, Module, Optional } from '@nestjs/common';
import { ApiError } from '@kiorly/platform/common/errors';
import { addressHash } from '@kiorly/platform/common/privacy-hash';
import { commsOwnerPort } from '@kiorly/platform/comms-owner-port';

/**
 * W1 comms owner-port slice 2 (Q-677): the ONE Marketplace caller of the comms-owned `CommunicationSuppression` table. The super-admin suppression console
 * (`growth/lifecycle/lifecycle-admin.controller.ts`) and the inbound WhatsApp STOP write go through the comms-owner ops `listSuppressions` / `suppressionStatus` /
 * `addSuppression` / `liftSuppression` (LOCAL in this process while `COMMS_OWNER_PORT_REMOTE` is unset, a signed call to the owner when it is `true`); no local
 * `communicationSuppression` delegate remains in these callers.
 *  - fail closed: no port wired, an owner that refuses, errors, does not answer within the deadline, or answers something malformed is the typed 503
 *    `OWNER_PORT_UNAVAILABLE`; a list is never silently empty, a status never silently "missing", a lift never silently false.
 *  - privacy: the raw address never crosses the port — `add` hashes it here with the shared platform `addressHash()` and sends the keyed hash; the owner returns only
 *    `hashTail` (last 6 hash characters), never the address or the full hash.
 *  - admin scope: these four ops are the owner port's one deliberate cross-subject exception (the console is super-admin; the STOP path is inbound); the caller keeps
 *    its own RBAC (manage roles, second-person lift approval) and audit rows.
 *  - writes use a fresh idempotency key per logical call (`commsOwnerKey.addSuppression` / `liftSuppression`); the remote transport retries a lost answer with the same key.
 */
export const SUPPRESSION_READ_DEADLINE_MS = 3000; // PORT_DEFS comms-owner.suppressionStatus
export const SUPPRESSION_LIST_DEADLINE_MS = 4000; // PORT_DEFS comms-owner.listSuppressions
export const SUPPRESSION_WRITE_DEADLINE_MS = 5000; // PORT_DEFS comms-owner.addSuppression / liftSuppression
export const suppressionOwnerUnavailable = (reason: string) =>
  new ApiError(503, 'OWNER_PORT_UNAVAILABLE', 'The comms owner did not answer; try again later', { port: 'comms-owner', reason });

type Port = Pick<commsOwnerPort.CommsOwnerPort, 'listSuppressions' | 'suppressionStatus' | 'addSuppression' | 'liftSuppression'>;
type SuppressionView = commsOwnerPort.SuppressionView;

let nonceSeq = 0;
const freshNonce = (): string => `${Date.now().toString(36)}${(nonceSeq++).toString(36)}${Math.random().toString(36).slice(2, 10)}`;
const isView = (v: unknown): v is SuppressionView => {
  const x = v as Partial<SuppressionView> | null;
  return !!x && typeof x.id === 'string' && typeof x.market === 'string' && typeof x.channel === 'string' && typeof x.reason === 'string'
    && typeof x.source === 'string' && typeof x.createdAt === 'string' && typeof x.hashTail === 'string' && (x.liftedAt === null || typeof x.liftedAt === 'string');
};

@Injectable()
export class CommsSuppressionAdmin {
  deadlineMs = SUPPRESSION_READ_DEADLINE_MS;

  constructor(@Optional() @Inject(commsOwnerPort.COMMS_OWNER_PORT) private readonly port?: Port | null) {}

  private async run<T>(reason: string, deadlineMs: number, fn: (port: Port) => Promise<T>): Promise<T> {
    const port = this.port;
    if (!port) throw suppressionOwnerUnavailable('PORT_NOT_WIRED');
    let timer: NodeJS.Timeout | undefined;
    const deadline = new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error('COMMS_OWNER_DEADLINE')), deadlineMs); timer.unref?.(); });
    try {
      return await Promise.race([fn(port), deadline]);
    } catch (e) {
      if (e instanceof ApiError) throw e;
      throw suppressionOwnerUnavailable((e as Error)?.message === 'COMMS_OWNER_DEADLINE' ? 'DEADLINE' : 'OWNER_ERROR');
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  /** Suppression list for the admin console: newest first; `includeLifted` false/absent = active only; `take` bounded by the owner (1..200). */
  async list(o: { includeLifted?: boolean; take?: number } = {}): Promise<SuppressionView[]> {
    const answer = await this.run('listSuppressions', SUPPRESSION_LIST_DEADLINE_MS, (p) => p.listSuppressions({ includeLifted: o.includeLifted === true, ...(o.take !== undefined ? { take: o.take } : {}) }));
    const items = answer?.items;
    if (!Array.isArray(items) || !items.every(isView)) throw suppressionOwnerUnavailable('BAD_RESPONSE');
    return items;
  }

  /** One row's id/liftedAt for the lift-request guard; null only when the owner answered "no such row". */
  async status(id: string): Promise<{ id: string; liftedAt: string | null } | null> {
    const answer = await this.run('suppressionStatus', this.deadlineMs, (p) => p.suppressionStatus({ id }));
    const s = answer?.suppression;
    if (s === null) return null;
    if (!s || typeof s.id !== 'string' || !(s.liftedAt === null || typeof s.liftedAt === 'string')) throw suppressionOwnerUnavailable('BAD_RESPONSE');
    return { id: s.id, liftedAt: s.liftedAt };
  }

  /** The keyed address hash exactly as the owner port expects it. The caller hashes here; the raw address never crosses the port or a queue payload. */
  addressHashOf(address: string): string { return addressHash(address); }

  /**
   * Add/refresh a suppression by its keyed hash (the STOP outbox retry payload carries ONLY addressHash + market, never the raw phone). Each call uses a fresh
   * idempotency key: addSuppression is an idempotent upsert by (market, channel, addressHash), so a retry after a lost answer converges safely.
   */
  async addByHash(i: { addressHash: string; market?: string; channel: commsOwnerPort.CommsSuppressionChannel; reason: commsOwnerPort.CommsSuppressionReason; source: string }): Promise<SuppressionView> {
    if (!/^[A-Za-z0-9_-]{32,64}$/.test(i.addressHash)) throw new ApiError(400, 'BAD_ADDRESS_HASH', 'addressHash must be the keyed hash of an address');
    const market = i.market ?? 'EG';
    const answer = await this.run('addSuppression', SUPPRESSION_WRITE_DEADLINE_MS, (p) => p.addSuppression({
      market, channel: i.channel, reason: i.reason, source: i.source, addressHash: i.addressHash,
      idempotencyKey: commsOwnerPort.commsOwnerKey.addSuppression(market, i.channel, freshNonce()), issuedAt: new Date().toISOString(),
    }));
    if (!answer || !isView(answer.suppression)) throw suppressionOwnerUnavailable('BAD_RESPONSE');
    return answer.suppression;
  }

  /** Add/refresh a suppression (manual admin add, inbound STOP). Hashes the address here; the owner stores and returns only the keyed hash / hash tail. */
  async add(i: { address: string; market?: string; channel: commsOwnerPort.CommsSuppressionChannel; reason: commsOwnerPort.CommsSuppressionReason; source: string }): Promise<SuppressionView> {
    const { address, ...rest } = i;
    return this.addByHash({ ...rest, addressHash: this.addressHashOf(address) });
  }

  /** CAS lift of one active suppression; true only when a row was active and is now lifted. */
  async lift(id: string): Promise<boolean> {
    const answer = await this.run('liftSuppression', SUPPRESSION_WRITE_DEADLINE_MS, (p) => p.liftSuppression({ id, idempotencyKey: commsOwnerPort.commsOwnerKey.liftSuppression(id, freshNonce()), issuedAt: new Date().toISOString() }));
    if (!answer || typeof answer.lifted !== 'boolean') throw suppressionOwnerUnavailable('BAD_RESPONSE');
    return answer.lifted;
  }
}

/**
 * Global so the converted services need no module import. `COMMS_OWNER_PORT` is bound globally by `NotificationPreferenceReadsModule` (LOCAL default; REMOTE when
 * `COMMS_OWNER_PORT_REMOTE=true`); this module only provides the suppression admin wrapper over that same port.
 */
@Global()
@Module({ providers: [CommsSuppressionAdmin], exports: [CommsSuppressionAdmin] })
export class CommsSuppressionAdminModule {}
