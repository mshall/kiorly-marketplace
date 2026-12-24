import { Injectable, Logger, OnModuleDestroy, OnModuleInit, Inject } from '@nestjs/common';
import { PROVIDER_OWNED_READS, type ProviderOwnedReads } from '@kiorly/platform/common/ports/owner-reads.port';
import { createHash } from 'node:crypto';
import { signWebhook } from '@kiorly/contracts';
import { cfg } from '@kiorly/platform/common/config';
import { decryptField, encryptField } from '@kiorly/platform/common/crypto';
import { ApiError } from '@kiorly/platform/common/errors';
import { outboundFetch } from '@kiorly/platform/common/outbound-http';
import { PartnerRegistry } from '@kiorly/platform/partners/partners-public';
import { PrismaService } from '@kiorly/platform/prisma/prisma.service';
import { afterAttempt, BindingSet, classifyResponse, ParsedRxEvent, parseRxEvent, PHARMACY_INBOUND_WEBHOOK_PATH, RELAY_LAG_ALERT_MS, RelayEnvelope, SendVerdict, targetsFor, UNBOUND_TARGET } from './rx-relay.core';

export interface RelayIntakeResult { status: 'ROUTED' | 'PARKED' | 'REJECTED'; targets: number; code?: string }

/**
 * eRx relay: the missing hop between the Clinic's prescription events (received on the signed Kiorly webhook) and the Pharmacy's signed inbound webhook.
 *
 *  - Intake (`onClinicEvent`) runs inside the webhook transaction boundary of `WebhooksService.receive`: the event id is the inbox key (a Clinic retry is a no-op), the delivery rows are the
 *    transactional outbox (written together, one per target pharmacy, unique per (event, target)), and a failure throws so the Clinic's own outbox re-sends.
 *  - A prescription is routed ONLY to a pharmacy it is bound to: an explicit choice (RxPharmacyBinding), a pharmacy that already acknowledged its PrescriptionIssued, or (lifecycle events
 *    only) the pharmacy that owns a Kiorly order built from the vault copy. With none bound the event is PARKED: recorded, visible to ops, never broadcast. Binding later releases it.
 *  - Delivery signs the contract envelope with the registration's webhook secret (same scheme as every partner webhook), retries with backoff and goes DEAD after the attempt budget.
 *  - What is stored: opaque ids and a closed error code. The envelope (the contract payload exactly as the Clinic sent it) is encrypted at rest and dropped once the pharmacy acknowledged it.
 */
@Injectable()
export class RxRelayService implements OnModuleInit, OnModuleDestroy {
  private readonly log = new Logger('rx-relay');
  private timer?: NodeJS.Timeout;
  constructor(private readonly prisma: PrismaService, private readonly registry: PartnerRegistry, @Inject(PROVIDER_OWNED_READS) private readonly providerOwned: ProviderOwnedReads) {}

  // ───────────────────────────── intake (inbox + outbox) ─────────────────────────────

  async onClinicEvent(env: { eventId?: unknown; type?: unknown; aggregateType?: unknown; aggregateId?: unknown; occurredAt?: unknown; data?: unknown }): Promise<RelayIntakeResult> {
    const parsed = parseRxEvent(env);
    if (!parsed.ok) { this.log.warn(`rx event not relayed: ${parsed.code}`); return { status: 'REJECTED', targets: 0, code: parsed.code }; }
    const ev = parsed.event;
    const targets = await this.resolveTargets(ev);
    if (!targets.length) {
      await this.insertRows(ev, [{ targetKey: UNBOUND_TARGET, registrationId: null, status: 'PARKED', reason: 'NO_PHARMACY_BOUND' }]);
      // a binding may have been written between the resolve and the insert: re-check so the event can never be stranded
      const released = await this.releaseParked(ev.clinicId, ev.encounterId);
      return released > 0 ? { status: 'ROUTED', targets: released } : { status: 'PARKED', targets: 0 };
    }
    await this.insertRows(ev, targets.map((registrationId) => ({ targetKey: registrationId, registrationId, status: 'PENDING', reason: null })));
    return { status: 'ROUTED', targets: targets.length };
  }

  private async insertRows(ev: ParsedRxEvent, rows: { targetKey: string; registrationId: string | null; status: string; reason: string | null }[]) {
    const json = JSON.stringify(ev.envelope);
    const envelopeEnc = encryptField(json);
    const envelopeSha256 = createHash('sha256').update(json).digest('hex');
    await this.prisma.rxRelayDelivery.createMany({
      data: rows.map((r) => ({ eventId: ev.eventId, targetKey: r.targetKey, registrationId: r.registrationId, type: ev.type, clinicId: ev.clinicId, encounterId: ev.encounterId, prescriptionId: ev.prescriptionId, version: ev.version, status: r.status, reason: r.reason, envelopeEnc, envelopeSha256, consentTokenSha256: ev.consentTokenSha256 ?? null, patientRefSha256: ev.patientRefSha256 ?? null, occurredAt: ev.occurredAt })),
      skipDuplicates: true, // the idempotency key: (eventId, target)
    });
  }

  /** Who may receive this prescription's events (see class comment). Only registrations that exist and are pharmacies are ever returned. */
  private async bindingSet(clinicId: string, encounterId: string): Promise<BindingSet> {
    const [bindings, issued, records] = await Promise.all([
      this.prisma.rxPharmacyBinding.findMany({ where: { clinicId, encounterId }, select: { registrationId: true, status: true } }),
      this.prisma.rxRelayDelivery.findMany({ where: { clinicId, encounterId, type: 'PrescriptionIssued', status: 'SENT', registrationId: { not: null } }, select: { registrationId: true }, distinct: ['registrationId'] }),
      this.prisma.sharedRecord.findMany({ where: { kind: 'PRESCRIPTION', clinicId, sourceRef: encounterId }, select: { id: true } }),
    ]);
    const orders = records.length ? await this.providerOwned.pharmacyOrder.findMany({ where: { prescriptionRecordId: { in: records.map((r) => r.id) }, registrationId: { not: null } }, select: { registrationId: true }, distinct: ['registrationId'] }) : [];
    // P2-5: a pharmacy the patient moved away from (WITHDRAWN) has been told the hand-off is cancelled and receives nothing more for this prescription.
    const withdrawn = new Set(bindings.filter((b) => b.status === 'WITHDRAWN').map((b) => b.registrationId));
    return { chosen: bindings.filter((b) => b.status !== 'WITHDRAWN').map((b) => b.registrationId), issuedTo: issued.map((b) => b.registrationId!).filter((r) => !withdrawn.has(r)), orders: orders.map((o) => o.registrationId!).filter((r) => !withdrawn.has(r)) };
  }

  /** True when this pharmacy registration may act on the prescription: chosen by the patient, acknowledged its hand-off, or owns an order built from it. A withdrawn pharmacy is never bound. */
  async isBound(clinicId: string, encounterId: string, registrationId: string): Promise<boolean> {
    const b = await this.bindingSet(clinicId, encounterId);
    return [...b.chosen, ...b.issuedTo, ...b.orders].includes(registrationId);
  }

  private async resolveTargets(ev: Pick<ParsedRxEvent, 'type' | 'clinicId' | 'encounterId'>): Promise<string[]> {
    const ids = targetsFor(ev.type, await this.bindingSet(ev.clinicId, ev.encounterId));
    if (!ids.length) return [];
    const regs = await this.providerOwned.partnerRegistration.findMany({ where: { id: { in: ids }, kind: 'PHARMACY' }, select: { id: true } });
    return regs.map((r) => r.id).sort();
  }

  /** Promotes PARKED rows of this prescription now that a pharmacy is bound. Idempotent; returns how many parked rows were released. */
  async releaseParked(clinicId: string, encounterId: string): Promise<number> {
    const parked = await this.prisma.rxRelayDelivery.findMany({ where: { clinicId, encounterId, status: 'PARKED' }, orderBy: { seq: 'asc' } });
    let released = 0;
    for (const row of parked) {
      const targets = await this.resolveTargets({ type: row.type as ParsedRxEvent['type'], clinicId, encounterId });
      if (!targets.length) continue;
      await this.prisma.$transaction(async (tx) => {
        const claimed = await tx.rxRelayDelivery.updateMany({ where: { id: row.id, status: 'PARKED' }, data: { status: 'SKIPPED', reason: 'RELEASED' } });
        if (claimed.count !== 1) return;
        await tx.rxRelayDelivery.createMany({
          data: targets.map((registrationId) => ({ eventId: row.eventId, targetKey: registrationId, registrationId, type: row.type, clinicId: row.clinicId, encounterId: row.encounterId, prescriptionId: row.prescriptionId, version: row.version, status: 'PENDING', reason: null, envelopeEnc: row.envelopeEnc, envelopeSha256: row.envelopeSha256, consentTokenSha256: row.consentTokenSha256, patientRefSha256: row.patientRefSha256, occurredAt: row.occurredAt })),
          skipDuplicates: true,
        });
        released++;
      });
    }
    return released;
  }

  // ───────────────────────────── binding (patient choice or ops) ─────────────────────────────

  /** Sends this prescription to a pharmacy: PrescriptionIssued and every later event for it follow. Parked events are released in order. */
  async bind(i: { clinicId: string; encounterId: string; registrationId: string; source: 'CHOSEN' | 'OPS'; actor?: string; pharmacyId?: string; sub?: string; note?: string }): Promise<{ bound: true; released: number }> {
    if (!i.clinicId || !i.encounterId || !i.registrationId) throw new ApiError(400, 'RX_BINDING_INCOMPLETE', 'clinicId, encounterId and registrationId are required');
    const reg = await this.providerOwned.partnerRegistration.findUnique({ where: { id: i.registrationId }, select: { kind: true, active: true } });
    if (!reg || reg.kind !== 'PHARMACY') throw new ApiError(404, 'PHARMACY_NOT_FOUND', 'No such pharmacy registration');
    if (!reg.active) throw new ApiError(409, 'PHARMACY_INACTIVE', 'That pharmacy registration is paused');
    const existing = await this.prisma.rxPharmacyBinding.findUnique({ where: { clinicId_encounterId_registrationId: { clinicId: i.clinicId, encounterId: i.encounterId, registrationId: i.registrationId } }, select: { status: true } });
    if (existing?.status === 'WITHDRAWN') throw new ApiError(409, 'RX_PHARMACY_WITHDRAWN', 'That pharmacy was told this hand-off is cancelled; the prescription cannot be sent to it again');
    await this.prisma.rxPharmacyBinding.upsert({ where: { clinicId_encounterId_registrationId: { clinicId: i.clinicId, encounterId: i.encounterId, registrationId: i.registrationId } }, create: { clinicId: i.clinicId, encounterId: i.encounterId, registrationId: i.registrationId, source: i.source, createdBy: i.actor, pharmacyId: i.pharmacyId, sub: i.sub }, update: {} });
    await this.prisma.auditLog.create({ data: { actor: i.actor ?? 'system', action: 'rx_relay.bind', resource: 'RxPharmacyBinding', resourceId: `${i.clinicId}:${i.encounterId}`, metadata: { registrationId: i.registrationId, source: i.source, ...(i.note ? { note: i.note } : {}) } } });
    return { bound: true, released: await this.releaseParked(i.clinicId, i.encounterId) };
  }

  // ───────────────────────────── delivery ─────────────────────────────

  async processBatch(limit = 50, now = new Date()): Promise<{ processed: number; sent: number; failed: number; dead: number }> {
    const rows = await this.prisma.rxRelayDelivery.findMany({
      where: { OR: [{ status: { in: ['PENDING', 'FAILED'] }, nextAttemptAt: { lte: now } }, { status: 'SENDING', claimedUntil: { lt: now } }] },
      orderBy: { seq: 'asc' }, take: limit, select: { id: true },
    });
    let sent = 0, failed = 0, dead = 0;
    for (const r of rows) {
      const out = await this.deliverOne(r.id, now);
      if (out === 'SENT') sent++; else if (out === 'DEAD') dead++; else if (out === 'FAILED') failed++;
    }
    return { processed: rows.length, sent, failed, dead };
  }

  /** One attempt for one row. Returns the new status, or null when another worker owns the row. */
  private async deliverOne(id: string, now = new Date()): Promise<'SENT' | 'FAILED' | 'DEAD' | null> {
    const claimed = await this.prisma.rxRelayDelivery.updateMany({
      where: { id, OR: [{ status: { in: ['PENDING', 'FAILED'] }, nextAttemptAt: { lte: now } }, { status: 'SENDING', claimedUntil: { lt: now } }] },
      data: { status: 'SENDING', claimedUntil: new Date(now.getTime() + 60_000) },
    });
    if (claimed.count !== 1) return null;
    const row = await this.prisma.rxRelayDelivery.findUniqueOrThrow({ where: { id } });
    const verdict = await this.send(row);
    const r = afterAttempt(verdict, row.attempts, new Date(), undefined, Math.random());
    // P2-5: the Issued payload of a patient-CHOSEN hand-off stays (encrypted) so the patient can still move it to another pharmacy; the retention job drops it after RX_RELAY_CHOICE_KEEP_DAYS.
    const keep = r.status === 'SENT' && row.type === 'PrescriptionIssued' && !!row.registrationId && (await this.prisma.rxPharmacyBinding.count({ where: { clinicId: row.clinicId, encounterId: row.encounterId, registrationId: row.registrationId, source: 'CHOSEN', status: 'ACTIVE' } })) > 0;
    await this.prisma.rxRelayDelivery.update({
      where: { id },
      data: {
        status: r.status, attempts: r.attempts, claimedUntil: null, lastError: r.status === 'SENT' ? null : r.lastError ?? null, outcome: r.outcome ?? null,
        ...(r.status === 'SENT' ? { sentAt: new Date(), ...(keep ? {} : { envelopeEnc: null }), reason: null } : {}),
        ...(r.status === 'DEAD' ? { deadAt: new Date(), reason: 'ATTEMPTS_EXHAUSTED_OR_REFUSED' } : {}),
        ...(r.nextAttemptAt ? { nextAttemptAt: r.nextAttemptAt } : {}),
        lastHttpStatus: verdict.kind === 'SENT' ? 200 : /^HTTP_(\d{3})/.exec(r.lastError ?? '')?.[1] ? Number(/^HTTP_(\d{3})/.exec(r.lastError ?? '')![1]) : null,
      },
    });
    if (r.status === 'DEAD') this.log.error(`rx relay ${id} ${row.type} DEAD (${r.lastError})`);
    return r.status;
  }

  private async send(row: { id: string; type: string; registrationId: string | null; envelopeEnc: string | null; eventId: string; clinicId: string; encounterId: string }): Promise<SendVerdict> {
    if (!row.registrationId) return { kind: 'DEAD', error: 'NO_REGISTRATION' };
    if (!row.envelopeEnc) return { kind: 'DEAD', error: 'ENVELOPE_MISSING' };
    const target = await this.registry.webhookTarget('PHARMACY', row.registrationId);
    if (!target) return { kind: 'DEAD', error: 'PARTNER_REGISTRATION_MISSING' };
    if (!target.active && row.type === 'PrescriptionIssued') return { kind: 'DEAD', error: 'PARTNER_INACTIVE' }; // a paused pharmacy takes no NEW prescriptions; it still hears about withdrawals
    let envelope: RelayEnvelope;
    try { envelope = JSON.parse(decryptField(row.envelopeEnc)) as RelayEnvelope; } catch { return { kind: 'DEAD', error: 'ENVELOPE_UNREADABLE' }; }
    const body = JSON.stringify(envelope);
    const chosen = row.type === 'PrescriptionIssued' ? await this.prisma.rxPharmacyBinding.findUnique({ where: { clinicId_encounterId_registrationId: { clinicId: row.clinicId, encounterId: row.encounterId, registrationId: row.registrationId } }, select: { pharmacyId: true } }) : null;
    const signed = signWebhook({ secret: target.webhookSecret, body, eventType: envelope.type, eventId: envelope.eventId, clientKey: target.clientKey });
    try {
      const res = await outboundFetch(`${target.baseUrl}${PHARMACY_INBOUND_WEBHOOK_PATH}`, { method: 'POST', headers: { ...signed.headers, accept: 'application/json', 'idempotency-key': `${row.eventId}:${row.registrationId}`, ...(chosen?.pharmacyId ? { 'x-kiorly-branch-id': chosen.pharmacyId } : {}) }, body, signal: AbortSignal.timeout(cfg().partnerTimeoutMs) });
      const text = await res.text();
      let parsed: unknown; try { parsed = text ? JSON.parse(text) : undefined; } catch { parsed = undefined; }
      return classifyResponse(res.status, parsed);
    } catch (e) {
      return classifyResponse(null, undefined, (e as Error).name === 'TimeoutError' || (e as Error).name === 'AbortError' ? 'timeout' : 'network');
    }
  }

  // ───────────────────────────── admin (ops) ─────────────────────────────

  list(q: { status?: string; registrationId?: string; clinicId?: string; take?: number }) {
    return this.prisma.rxRelayDelivery.findMany({
      where: { ...(q.status ? { status: q.status } : {}), ...(q.registrationId ? { registrationId: q.registrationId } : {}), ...(q.clinicId ? { clinicId: q.clinicId } : {}) },
      orderBy: { seq: 'desc' }, take: Math.min(Math.max(q.take ?? 50, 1), 200),
      select: { id: true, seq: true, eventId: true, type: true, clinicId: true, encounterId: true, prescriptionId: true, version: true, registrationId: true, status: true, reason: true, attempts: true, nextAttemptAt: true, lastError: true, lastHttpStatus: true, outcome: true, occurredAt: true, receivedAt: true, sentAt: true, deadAt: true },
    });
  }

  async stats() {
    const [groups, oldest] = await Promise.all([
      this.prisma.rxRelayDelivery.groupBy({ by: ['status'], _count: { _all: true } }),
      this.prisma.rxRelayDelivery.findFirst({ where: { status: { in: ['PENDING', 'FAILED', 'SENDING'] } }, orderBy: { receivedAt: 'asc' }, select: { receivedAt: true } }),
    ]);
    const n = (s: string) => groups.find((g) => g.status === s)?._count._all ?? 0;
    const lagMs = oldest ? Date.now() - oldest.receivedAt.getTime() : 0;
    return { parked: n('PARKED'), pending: n('PENDING') + n('SENDING'), failed: n('FAILED'), dead: n('DEAD'), sent: n('SENT'), lagMs, lagAlert: lagMs > RELAY_LAG_ALERT_MS, attention: n('DEAD') + n('PARKED') > 0 || lagMs > RELAY_LAG_ALERT_MS };
  }

  /** Ops replay of a DEAD or FAILED row (after fixing the pharmacy's configuration) or an attempt to release a PARKED one. Delivers immediately. */
  async replay(id: string): Promise<{ ok: boolean; status?: string }> {
    const row = await this.prisma.rxRelayDelivery.findUnique({ where: { id } });
    if (!row) return { ok: false };
    if (row.status === 'PARKED') { await this.releaseParked(row.clinicId, row.encounterId); return { ok: true, status: (await this.prisma.rxRelayDelivery.findUniqueOrThrow({ where: { id } })).status }; }
    if (row.status !== 'DEAD' && row.status !== 'FAILED') throw new ApiError(409, 'RX_RELAY_NOT_REPLAYABLE', `A ${row.status} delivery cannot be replayed`);
    if (!row.envelopeEnc) throw new ApiError(409, 'RX_RELAY_ENVELOPE_GONE', 'The payload is no longer held; the Clinic must re-send the event');
    await this.prisma.rxRelayDelivery.update({ where: { id }, data: { status: 'PENDING', attempts: 0, nextAttemptAt: new Date(), deadAt: null, lastError: null, reason: null } });
    await this.deliverOne(id);
    return { ok: true, status: (await this.prisma.rxRelayDelivery.findUniqueOrThrow({ where: { id } })).status };
  }

  /** Ops decision that a PARKED or DEAD row is no longer wanted. The payload is dropped. */
  async dismiss(id: string): Promise<{ ok: boolean }> {
    const r = await this.prisma.rxRelayDelivery.updateMany({ where: { id, status: { in: ['PARKED', 'DEAD'] } }, data: { status: 'SKIPPED', reason: 'DISMISSED_BY_OPS', envelopeEnc: null } });
    return { ok: r.count === 1 };
  }

  onModuleInit() {
    if (!cfg().jobsEnabled) return;
    this.timer = setInterval(() => void this.processBatch().catch((e) => this.log.error((e as Error).message)), Math.max(250, Number(process.env.RX_RELAY_POLL_INTERVAL_MS ?? 5_000) || 5_000));
    this.timer.unref();
  }
  onModuleDestroy() { if (this.timer) clearInterval(this.timer); }
}
