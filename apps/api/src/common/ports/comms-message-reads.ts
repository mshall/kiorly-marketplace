import { Global, Inject, Injectable, Module, Optional } from '@nestjs/common';
import { ApiError } from '@kiorly/platform/common/errors';
import { commsOwnerPort } from '@kiorly/platform/comms-owner-port';

/**
 * W1 comms owner-port slice 3 (Q-677, P12-02-2 remainder): the ONE reader/writer of `Message` rows for the Marketplace. Every read and the two writes
 * (`markRead`, `requeueFailed`) go through the comms owner port (`COMMS_OWNER_PORT`; LOCAL in this process while `COMMS_OWNER_PORT_REMOTE` is unset, a
 * signed call to the owner when it is `true`); no local `message` delegate read or write remains in the converted callers.
 *  - fail closed: no port wired, an owner that refuses, errors, does not answer within the deadline, or answers something malformed is the typed 503
 *    `OWNER_PORT_UNAVAILABLE`; a count is never silently 0, a duplicate check never silently "no duplicate", a missing row is an explicit null only when
 *    the owner said so. Callers decide the consequence (patient notices and the send gate do not send on a failure).
 *  - subject scoped: every call carries `sub`; there is no list-all and no cross-subject read.
 *  - writes use a fresh idempotency key per logical call (`commsOwnerKey.*` recipes); the remote transport retries a lost answer with the SAME key.
 *  - bounded: count windows ≤ 4 and ≤ 31 days, prefix pages ≤ 20, requeue ≤ 5 rows per call (the owner's closed limits).
 *  - ACTIVATION preconditions (IR 1425Z, for REMOTE mode): `COMMS_OWNER_PORT_REMOTE=true` must be enabled together with routing `notify` through the owner; switching only
 *    this wrapper's port makes counts/dedupe come from the owner while rows are written locally, bypassing the frequency cap. A remote owner must run @kiorly/platform
 *    0.95.0 or later (`templateId`), or non-empty `messageStatus` answers fail closed (503).
 *  - the answer is the owner's view verbatim (`id`, `status`, `channel`, `createdAt`, `sentAt`, `templateId`, and only `kind`/`ref`/`refType` of params).
 */
export const MESSAGE_READ_DEADLINE_MS = 3000; // PORT_DEFS comms-owner.countRecent / messageStatus
export const MESSAGE_WRITE_DEADLINE_MS = 5000; // PORT_DEFS comms-owner.markRead
export const MESSAGE_REQUEUE_DEADLINE_MS = 10000; // PORT_DEFS comms-owner.requeueFailed
export const messageOwnerUnavailable = (reason: string) =>
  new ApiError(503, 'OWNER_PORT_UNAVAILABLE', 'The comms owner did not answer; try again later', { port: 'comms-owner', reason });

type Reads = Pick<commsOwnerPort.CommsOwnerPort, 'countRecent' | 'messageStatus' | 'markRead' | 'requeueFailed'>;
type StatusView = commsOwnerPort.MessageStatusView;

let nonceSeq = 0;
const freshNonce = (): string => `${Date.now().toString(36)}${(nonceSeq++).toString(36)}${Math.random().toString(36).slice(2, 10)}`;
const isView = (v: unknown): v is StatusView => {
  const x = v as Partial<StatusView> | null;
  return !!x && typeof x.id === 'string' && typeof x.status === 'string' && typeof x.channel === 'string'
    && typeof x.createdAt === 'string' && typeof x.templateId === 'string' && (x.sentAt === null || typeof x.sentAt === 'string');
};

@Injectable()
export class CommsMessageReads {
  deadlineMs = MESSAGE_READ_DEADLINE_MS;

  constructor(@Optional() @Inject(commsOwnerPort.COMMS_OWNER_PORT) private readonly port?: Reads | null) {}

  private async run<T>(reason: string, deadlineMs: number, fn: (port: Reads) => Promise<T>): Promise<T> {
    const port = this.port;
    if (!port) throw messageOwnerUnavailable('PORT_NOT_WIRED');
    let timer: NodeJS.Timeout | undefined;
    const deadline = new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error('COMMS_OWNER_DEADLINE')), deadlineMs); timer.unref?.(); });
    try {
      return await Promise.race([fn(port), deadline]);
    } catch (e) {
      if (e instanceof ApiError) throw e;
      throw messageOwnerUnavailable((e as Error)?.message === 'COMMS_OWNER_DEADLINE' ? 'DEADLINE' : 'OWNER_ERROR');
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  /** SENT/SCHEDULED outer-channel counts of `sub` under the notice templates for each window (in order); a malformed answer is a 503, never 0. */
  async counts(sub: string, o: { windowsMs: number[]; templateIds: string[] }): Promise<number[]> {
    const answer = await this.run('countRecent', this.deadlineMs, (p) => p.countRecent({ sub, windowsMs: o.windowsMs, templateIds: o.templateIds, excludeChannel: 'INAPP', statuses: ['SENT', 'SCHEDULED'] }));
    const counts = answer?.counts;
    if (!Array.isArray(counts) || counts.length !== o.windowsMs.length || counts.some((n) => !Number.isInteger(n) || n < 0)) throw messageOwnerUnavailable('BAD_RESPONSE');
    return counts;
  }

  private async one(r: Promise<commsOwnerPort.MessageStatusAnswer>): Promise<StatusView | null> {
    const answer = await r;
    const items = answer?.items;
    if (!Array.isArray(items) || items.length > 1 || !items.every(isView)) throw messageOwnerUnavailable('BAD_RESPONSE');
    return items[0] ?? null;
  }

  /** One message of `sub` by id; null only when the owner answered "no such message of this subject". */
  byId(sub: string, id: string): Promise<StatusView | null> {
    return this.one(this.run('messageStatus', this.deadlineMs, (p) => p.messageStatus({ sub, id })));
  }

  /** One message of `sub` by its exact dedupe key (the duplicate check of patient notices and the lifecycle send gate). */
  byDedupeKey(sub: string, dedupeKey: string): Promise<StatusView | null> {
    return this.one(this.run('messageStatus', this.deadlineMs, (p) => p.messageStatus({ sub, dedupeKey })));
  }

  /** Messages of `sub` under an allow-listed dedupe prefix (lab-result release notifications of one record version). */
  async byPrefix(sub: string, dedupeKeyPrefix: string, limit = 20): Promise<StatusView[]> {
    const answer = await this.run('messageStatus', this.deadlineMs, (p) => p.messageStatus({ sub, dedupeKeyPrefix, limit }));
    const items = answer?.items;
    if (!Array.isArray(items) || items.length > limit || !items.every(isView)) throw messageOwnerUnavailable('BAD_RESPONSE');
    return items;
  }

  /** Mark one message of `sub` read (idempotent on the row; a fresh key per logical call). */
  async markRead(sub: string, id: string): Promise<void> {
    const ok = await this.run('markRead', MESSAGE_WRITE_DEADLINE_MS, (p) => p.markRead({ sub, id, idempotencyKey: commsOwnerPort.commsOwnerKey.markRead(sub, id, freshNonce()), issuedAt: new Date().toISOString() }));
    if (!ok || ok.ok !== true) throw messageOwnerUnavailable('BAD_RESPONSE');
  }

  /** FAILED → SCHEDULED then delivered, for `sub` only under the allow-listed prefix, at most 5 rows per call. */
  async requeueFailed(sub: string, dedupeKeyPrefix: string, deadlineMs = MESSAGE_REQUEUE_DEADLINE_MS): Promise<{ retried: number; delivered: number }> {
    const r = await this.run('requeueFailed', deadlineMs, (p) => p.requeueFailed({ sub, dedupeKeyPrefix, idempotencyKey: commsOwnerPort.commsOwnerKey.requeueFailed(sub, dedupeKeyPrefix, freshNonce()), issuedAt: new Date().toISOString() }));
    if (!r || !Number.isInteger(r.retried) || !Number.isInteger(r.delivered) || r.retried < 0 || r.delivered < 0) throw messageOwnerUnavailable('BAD_RESPONSE');
    return { retried: r.retried, delivered: r.delivered };
  }
}

/**
 * Global so the converted services need no module import. `COMMS_OWNER_PORT` is bound globally by `NotificationPreferenceReadsModule` (LOCAL default; REMOTE when
 * `COMMS_OWNER_PORT_REMOTE=true`); this module only provides the message-side wrapper over that same port.
 */
@Global()
@Module({ providers: [CommsMessageReads], exports: [CommsMessageReads] })
export class CommsMessageReadsModule {}
