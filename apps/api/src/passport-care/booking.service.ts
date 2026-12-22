import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { badRequest, conflict, notFound, unavailable } from '@kiorly/platform/common/errors';
import { PrismaService, type Tx } from '@kiorly/platform/prisma/prisma.service';
import {
  ORIGINS, RESOURCE_KINDS, alternateOffers, applyOverride, canTransitionReservation, decideCommissionBasis, decidePaymentCallback, effectiveBasis, generateSlots, holdExpiry, idempotency,
  initialStatus, isExpired, isExternalStale, newBookingAllowed, nextWaiting, payloadHash, planExternalReconcile,
  type CommissionBasis, type ExternalBusy, type Origin, type OverrideAudit, type ReservationStatus, type ResourceKind, type SlotWindow,
} from './booking-core';
import { PassportListingService } from './listing.service';
import { PassportTrustService } from './trust.service';

const KEY = /^[A-Za-z0-9_.:-]{8,120}$/;
const ID = /^[A-Za-z0-9_.:-]{1,120}$/;
type Res = NonNullable<Awaited<ReturnType<PrismaService['passportReservation']['findUnique']>>>;
const basisOf = (r: Pick<Res, 'commissionBasis' | 'commissionBps' | 'agreementVersion'>): CommissionBasis => ({ basis: r.commissionBasis as CommissionBasis['basis'], bps: r.commissionBps, agreementVersion: r.agreementVersion });

/**
 * Unified booking (PASSPORT_SCALE_01 s10). `PassportCapacitySlot` is the one authoritative availability row; every channel (reception, website, portal, mobile, WhatsApp, Marketplace,
 * referral, integrations, follow-up, campaign, walk-in) reserves through `reserve`. Capacity moves ONLY by a guarded single-statement UPDATE inside a transaction, so two requests for the
 * last slot cannot both win, whatever the channel, and a reschedule keeps the original slot until the replacement has committed.
 */
@Injectable()
export class PassportBookingService implements OnModuleInit, OnModuleDestroy {
  private readonly log = new Logger('passport-booking');
  private timer?: NodeJS.Timeout;
  constructor(private readonly prisma: PrismaService, private readonly listings: PassportListingService, private readonly trust: PassportTrustService) {}
  onModuleInit() {
    if (process.env.JOBS_ENABLED !== 'false') {
      this.timer = setInterval(() => void this.expireDue().catch((e) => this.log.error(`expiry sweep failed: ${(e as Error).name}`)), 60_000);
      this.timer.unref();
    }
  }
  onModuleDestroy() { if (this.timer) clearInterval(this.timer); }

  // ── capacity publication (provider side) ──
  async publishCapacity(orgId: string, b: { resourceId: string; resourceKind: string; zone: string; date: string; windows: SlotWindow[]; durationMin: number; capacity?: number; prepMinutes?: number; travelBufferMinutes?: number; holidays?: string[] }) {
    if (!ID.test(b.resourceId)) throw badRequest('INVALID_RESOURCE', 'resourceId is invalid');
    if (!(RESOURCE_KINDS as readonly string[]).includes(b.resourceKind)) throw badRequest('INVALID_RESOURCE_KIND', 'resourceKind is invalid');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(b.date)) throw badRequest('INVALID_DATE', 'date must be YYYY-MM-DD');
    try { new Intl.DateTimeFormat('en', { timeZone: b.zone }); } catch { throw badRequest('INVALID_TIME_ZONE', 'zone must be an IANA time zone'); }
    const cap = b.capacity ?? 1;
    if (!Number.isInteger(cap) || cap < 1 || cap > 500) throw badRequest('INVALID_CAPACITY', 'capacity must be 1 to 500');
    const owner = await this.prisma.passportCapacitySlot.findFirst({ where: { resourceId: b.resourceId }, select: { orgId: true } });
    if (owner && owner.orgId !== orgId) throw notFound('RESOURCE_NOT_FOUND', 'Resource not found');
    const slots = generateSlots({ zone: b.zone, date: b.date, windows: b.windows, durationMin: b.durationMin, prepMinutes: b.prepMinutes, travelBufferMinutes: b.travelBufferMinutes, holidays: b.holidays });
    let created = 0, updated = 0;
    for (const s of slots) {
      const ex = await this.prisma.passportCapacitySlot.findUnique({ where: { resourceId_startsAt: { resourceId: b.resourceId, startsAt: s.startsAt } } });
      if (!ex) { await this.prisma.passportCapacitySlot.create({ data: { orgId, resourceId: b.resourceId, resourceKind: b.resourceKind, startsAt: s.startsAt, endsAt: s.endsAt, capacity: cap, timeZone: b.zone, prepMinutes: b.prepMinutes ?? 0, travelBufferMinutes: b.travelBufferMinutes ?? 0 } }); created++; }
      else if (cap >= ex.reserved) { await this.prisma.passportCapacitySlot.update({ where: { id: ex.id }, data: { capacity: cap, endsAt: s.endsAt } }); updated++; } // capacity never drops below what is already reserved
    }
    return { generated: slots.length, created, updated, slots: slots.map((s) => ({ startsAt: s.startsAt, localStart: s.localStart })) };
  }

  async search(q: { orgId: string; from: Date; to: Date; resourceId?: string }, now = new Date()) {
    await this.expireDue(now);
    const rows = await this.prisma.passportCapacitySlot.findMany({ where: { orgId: q.orgId, ...(q.resourceId ? { resourceId: q.resourceId } : {}), startsAt: { gt: now, gte: q.from, lte: q.to }, blocked: false }, orderBy: { startsAt: 'asc' }, take: 500 });
    return rows.filter((s) => s.reserved < s.capacity).map((s) => ({ slotId: s.id, resourceId: s.resourceId, resourceKind: s.resourceKind, startsAt: s.startsAt, endsAt: s.endsAt, remaining: s.capacity - s.reserved, timeZone: s.timeZone }));
  }

  // ── atomic capacity ──
  /** One guarded statement per slot, ordered by id so concurrent multi-slot reservations cannot deadlock. Throws SLOT_TAKEN (rolling the transaction back) if any slot is full or blocked. */
  private async take(tx: Tx, slotIds: string[]) {
    for (const id of [...slotIds].sort()) {
      const n = await tx.$executeRaw`UPDATE "PassportCapacitySlot" SET "reserved" = "reserved" + 1, "updatedAt" = now() WHERE "id" = ${id} AND "blocked" = false AND "reserved" < "capacity"`;
      if (n !== 1) throw conflict('SLOT_TAKEN', 'That time was just taken', { slotId: id });
    }
  }
  private async free(tx: Tx, slotIds: string[]) {
    for (const id of [...slotIds].sort()) await tx.$executeRaw`UPDATE "PassportCapacitySlot" SET "reserved" = "reserved" - 1, "updatedAt" = now() WHERE "id" = ${id} AND "reserved" > 0`;
  }
  private async alternates(orgId: string, resourceId: string, startsAt: Date, now: Date) {
    const rows = await this.prisma.passportCapacitySlot.findMany({ where: { orgId, blocked: false, startsAt: { gt: now, lte: new Date(now.getTime() + 14 * 86_400_000) } }, orderBy: { startsAt: 'asc' }, take: 300 });
    return alternateOffers(rows.map((r) => ({ id: r.id, resourceId: r.resourceId, orgId: r.orgId, startsAt: r.startsAt, capacity: r.capacity, reserved: r.reserved, blocked: r.blocked })), { resourceId, orgId, startsAt }, now).map((s) => ({ slotId: s.id, resourceId: s.resourceId, startsAt: s.startsAt }));
  }
  private async event(tx: Tx | PrismaService, reservationId: string, kind: string, from: string | null, to: string | null, detail?: Record<string, unknown>) {
    await tx.passportReservationEvent.create({ data: { reservationId, kind, fromStatus: from, toStatus: to, detail: (detail ?? {}) as never } });
  }
  private shape(r: Res & { slots?: { slotId: string; releasedAt: Date | null }[] }, overrides: OverrideAudit[] = []) {
    const eff = effectiveBasis(basisOf(r), overrides);
    return { id: r.id, orgId: r.orgId, status: r.status, holdExpiresAt: r.holdExpiresAt, pendingReason: r.pendingReason, origin: r.origin, assistingChannel: r.assistingChannel, agreementVersion: r.agreementVersion, commission: { original: basisOf(r), effective: eff }, refundDue: r.refundDue, slotIds: (r.slots ?? []).filter((s) => !s.releasedAt).map((s) => s.slotId), version: r.version };
  }
  private async withSlots(id: string) { return this.prisma.passportReservation.findUnique({ where: { id }, include: { slots: true, overrides: { orderBy: { createdAt: 'asc' } } } }); }
  private overridesOf(r: { overrides?: { actor: string; reason: string; fromBasis: unknown; toBasis: unknown; createdAt: Date }[] }): OverrideAudit[] {
    return (r.overrides ?? []).map((o) => ({ at: o.createdAt.toISOString(), actor: o.actor, reason: o.reason, from: o.fromBasis as CommissionBasis, to: o.toBasis as CommissionBasis }));
  }

  // ── create ──
  async reserve(sub: string, b: { slotIds: string[]; idempotencyKey: string; origin: string; assistingChannel?: string; needsPayment?: boolean; serviceCode?: string; dependantId?: string; agreementVersion?: string; waitlistEntryId?: string }, now = new Date()) {
    if (!KEY.test(b.idempotencyKey ?? '')) throw badRequest('IDEMPOTENCY_KEY_REQUIRED', 'idempotencyKey (8-120 characters) is required');
    if (!(ORIGINS as readonly string[]).includes(b.origin)) throw badRequest('INVALID_ORIGIN', 'origin is not recognised');
    if (!Array.isArray(b.slotIds) || b.slotIds.length < 1 || b.slotIds.length > 6 || new Set(b.slotIds).size !== b.slotIds.length) throw badRequest('INVALID_SLOTS', 'one to six distinct slotIds');
    const hash = payloadHash({ slotIds: [...b.slotIds].sort(), origin: b.origin, serviceCode: b.serviceCode ?? null, dependantId: b.dependantId ?? null, needsPayment: !!b.needsPayment });
    const prior = await this.prisma.passportReservation.findUnique({ where: { patientSub_idempotencyKey: { patientSub: sub, idempotencyKey: b.idempotencyKey } }, include: { slots: true, overrides: true } });
    const idem = idempotency(prior ? { hash: prior.payloadHash } : null, hash);
    if (idem === 'CONFLICT') throw conflict('IDEMPOTENCY_CONFLICT', 'This idempotency key was used for a different booking');
    if (idem === 'REPLAY' && prior) return { replayed: true, ...this.shape(prior, this.overridesOf(prior)) };

    const slots = await this.prisma.passportCapacitySlot.findMany({ where: { id: { in: b.slotIds } } });
    if (slots.length !== b.slotIds.length) throw notFound('SLOT_NOT_FOUND', 'Slot not found');
    const orgId = slots[0].orgId;
    if (slots.some((s) => s.orgId !== orgId)) throw badRequest('MIXED_ORGANISATIONS', 'All slots of one booking belong to one organisation');
    if (slots.some((s) => s.startsAt <= now)) throw conflict('SLOT_IN_THE_PAST', 'That time has passed');
    const gate = newBookingAllowed({ origin: b.origin as Origin, listing: await this.listings.stateFor(orgId) });
    if (!gate.ok) throw conflict(gate.code, 'New marketplace bookings are closed for this provider; other ways to book are unaffected', { alternates: await this.alternates(orgId, slots[0].resourceId, slots[0].startsAt, now) });

    const cals = await this.prisma.passportExternalCalendar.findMany({ where: { resourceId: { in: slots.map((s) => s.resourceId) } } });
    const stale = cals.some((c) => isExternalStale(c.syncedAt, now));
    const status = initialStatus({ origin: b.origin as Origin, externalStale: stale, needsPayment: !!b.needsPayment });
    const basis = decideCommissionBasis(b.origin as Origin, b.agreementVersion ? { agreementVersion: b.agreementVersion } : null);
    try {
      const id = await this.prisma.$transaction(async (tx) => {
        await this.take(tx, b.slotIds);
        const r = await tx.passportReservation.create({
          data: {
            orgId, patientSub: sub, dependantId: b.dependantId ?? null, status, idempotencyKey: b.idempotencyKey, payloadHash: hash, serviceCode: b.serviceCode ?? null,
            holdExpiresAt: status === 'HELD' ? holdExpiry(now) : null, pendingReason: status === 'PENDING' ? 'EXTERNAL_CALENDAR_STALE' : null,
            origin: b.origin, assistingChannel: b.assistingChannel ?? null, agreementVersion: basis.agreementVersion, commissionBasis: basis.basis, commissionBps: basis.bps, waitlistEntryId: b.waitlistEntryId ?? null,
            slots: { create: b.slotIds.map((slotId) => ({ slotId })) },
          },
        });
        await this.event(tx, r.id, 'CREATED', null, status, { origin: b.origin, stale });
        if (b.origin !== 'WALK_IN' && status === 'CONFIRMED') await this.trust.observe(orgId, 'RESPONSE', true, `res:${r.id}`, now).catch(() => undefined);
        return r.id;
      }, { timeout: 10_000, maxWait: 10_000 }); // pool max 10 (DB_POOL_MAX default, no connection_limit in the CI URL): 10 s is 5x the 2 s default and bounds a held connection; concurrent writers for one slot queue on the connection and on the slot row: they wait, a loaded host must not turn the wait into a raw P2028 (same as reward redemption)
      return { replayed: false, ...this.shape((await this.withSlots(id))!) };
    } catch (e) {
      const code = (e as { code?: string }).code;
      if (code === 'P2002') { // a concurrent request with the same key won: return its result
        const again = await this.withSlots((await this.prisma.passportReservation.findUnique({ where: { patientSub_idempotencyKey: { patientSub: sub, idempotencyKey: b.idempotencyKey } } }))!.id);
        if (again && again.payloadHash === hash) return { replayed: true, ...this.shape(again, this.overridesOf(again)) };
        throw conflict('IDEMPOTENCY_CONFLICT', 'This idempotency key was used for a different booking');
      }
      if ((e as { code?: string }).code === 'SLOT_TAKEN' || (e as { response?: { code?: string } }).response?.code === 'SLOT_TAKEN') {
        throw conflict('SLOT_TAKEN', 'That time was just taken', { alternates: await this.alternates(orgId, slots[0].resourceId, slots[0].startsAt, now) });
      }
      if (code === 'P2028') throw unavailable('BOOKING_BUSY', 'The booking could not start in time; nothing was reserved, retry with the same idempotency key'); // a typed, retryable answer, never a raw Prisma code (the transaction never started or rolled back: capacity is untouched)
      throw e;
    }
  }

  private async ownRes(sub: string | null, orgId: string | null, id: string) {
    const r = await this.withSlots(id);
    if (!r || (sub && r.patientSub !== sub) || (orgId && r.orgId !== orgId)) throw notFound('RESERVATION_NOT_FOUND', 'Reservation not found');
    return r;
  }
  async get(sub: string | null, orgId: string | null, id: string) { const r = await this.ownRes(sub, orgId, id); return this.shape(r, this.overridesOf(r)); }
  async mine(sub: string) { return (await this.prisma.passportReservation.findMany({ where: { patientSub: sub }, orderBy: { createdAt: 'desc' }, take: 100, include: { slots: true } })).map((r) => this.shape(r)); }

  // ── confirm: patient confirms a no-payment hold, or a payment callback ──
  async confirm(sub: string, id: string, now = new Date()) {
    const r = await this.ownRes(sub, null, id);
    if (r.status === 'CONFIRMED') return this.shape(r);
    if (r.status !== 'HELD' && r.status !== 'PENDING') throw conflict('ILLEGAL_TRANSITION', `Cannot confirm a ${r.status} reservation`);
    if (r.status === 'HELD' && isExpired(r.holdExpiresAt, now)) throw conflict('HOLD_EXPIRED', 'The hold expired', { alternates: await this.alternates(r.orgId, 'x', now, now) });
    if (r.status === 'PENDING') throw conflict('AWAITING_PROVIDER', 'The provider has not confirmed this time yet');
    const u = await this.prisma.passportReservation.update({ where: { id }, data: { status: 'CONFIRMED', holdExpiresAt: null, version: { increment: 1 } }, include: { slots: true } });
    await this.event(this.prisma, id, 'CONFIRMED', r.status, 'CONFIRMED');
    return this.shape(u);
  }

  /**
   * Payment callback (also a late one). Decided by `decidePaymentCallback`: fresh hold confirms; an expired hold is reclaimed only if that capacity is still free; otherwise the
   * payment is flagged refund-due and alternates are returned. Replays of the same callbackId are no-ops. The payment itself is Kiorly Pay's: nothing here moves money.
   */
  async paymentCallback(orgId: string | null, id: string, b: { callbackId: string; paymentRef: string }, now = new Date()) {
    if (!KEY.test(b.callbackId ?? '') || !ID.test(b.paymentRef ?? '')) throw badRequest('INVALID_CALLBACK', 'callbackId and paymentRef are required');
    return this.prisma.$transaction(async (tx) => {
      const r = await tx.passportReservation.findUnique({ where: { id }, include: { slots: true } });
      if (!r || (orgId && r.orgId !== orgId)) throw notFound('RESERVATION_NOT_FOUND', 'Reservation not found');
      const applied = (r.appliedCallbacks as string[]).includes(b.callbackId);
      let capacityFree = false;
      const live = r.slots.filter((s) => !s.releasedAt).map((s) => s.slotId);
      if (!applied && r.status === 'HELD' && isExpired(r.holdExpiresAt, now)) capacityFree = live.length > 0; // the hold still occupies its capacity until the sweep releases it
      if (!applied && r.status === 'EXPIRED') {
        const ids = r.slots.map((s) => s.slotId);
        try { await this.take(tx, ids); capacityFree = true; } catch { capacityFree = false; }
      }
      const d = decidePaymentCallback({ status: r.status as ReservationStatus, holdExpiresAt: r.holdExpiresAt, now, capacityFree, alreadyAppliedCallback: applied });
      if (d.action === 'ALREADY_CONFIRMED') return { decision: d.action, ...this.shape(r) };
      const callbacks = [...(r.appliedCallbacks as string[]), b.callbackId];
      if (d.action === 'REFUND_DUE') {
        const u = await tx.passportReservation.update({ where: { id }, data: { refundDue: true, paymentRef: b.paymentRef, appliedCallbacks: callbacks as never }, include: { slots: true } });
        await this.event(tx, id, 'PAYMENT_REFUND_DUE', r.status, u.status, { reason: d.reason, paymentRef: b.paymentRef });
        return { decision: d.action, reason: d.reason, ...this.shape(u), alternates: await this.alternates(r.orgId, 'x', now, now) };
      }
      if (r.status === 'EXPIRED') await tx.passportReservationSlot.updateMany({ where: { reservationId: id }, data: { releasedAt: null } });
      const u = await tx.passportReservation.update({ where: { id }, data: { status: 'CONFIRMED', holdExpiresAt: null, paymentRef: b.paymentRef, appliedCallbacks: callbacks as never, version: { increment: 1 } }, include: { slots: true } });
      await this.event(tx, id, d.action === 'CONFIRM_RECLAIMED' ? 'PAYMENT_CONFIRMED_LATE_RECLAIMED' : 'PAYMENT_CONFIRMED', r.status, 'CONFIRMED', { paymentRef: b.paymentRef });
      return { decision: d.action, ...this.shape(u) };
    });
  }

  // ── cancel, reschedule, complete ──
  /** Idempotent: cancelling a cancelled reservation returns it. Capacity is released exactly once (only slots still held), then the waitlist is offered the freed time. */
  async cancel(actor: { sub?: string; orgId?: string }, id: string, now = new Date()) {
    const r = await this.ownRes(actor.sub ?? null, actor.orgId ?? null, id);
    if (r.status === 'CANCELLED') return this.shape(r);
    if (!canTransitionReservation(r.status as ReservationStatus, 'CANCELLED')) throw conflict('ILLEGAL_TRANSITION', `Cannot cancel a ${r.status} reservation`);
    const held = r.slots.filter((s) => !s.releasedAt).map((s) => s.slotId);
    const u = await this.prisma.$transaction(async (tx) => {
      await this.free(tx, held);
      await tx.passportReservationSlot.updateMany({ where: { reservationId: id, releasedAt: null }, data: { releasedAt: now } });
      const x = await tx.passportReservation.update({ where: { id }, data: { status: 'CANCELLED', holdExpiresAt: null, version: { increment: 1 } }, include: { slots: true } });
      await this.event(tx, id, 'CANCELLED', r.status, 'CANCELLED', { by: actor.orgId ? 'PROVIDER' : 'PATIENT' });
      return x;
    });
    if (actor.orgId && r.status === 'CONFIRMED') await this.trust.observeSafe(r.orgId, 'PROVIDER_CANCELLATION', false, `res:${id}`, now); // a provider cancellation of a confirmed visit counts against it
    await this.trust.observeSafe(r.orgId, 'SLOT_RELIABILITY', !actor.orgId, `res:${id}`, now);
    await this.offerFreed(held, now);
    return this.shape(u);
  }

  /** Reschedule: the new slots are taken first and the old ones released only in the same transaction after that succeeded; any failure leaves the original booking exactly as it was. Idempotent per key. */
  async reschedule(actor: { sub?: string; orgId?: string }, id: string, b: { slotIds: string[]; idempotencyKey: string }, now = new Date()) {
    if (!KEY.test(b.idempotencyKey ?? '')) throw badRequest('IDEMPOTENCY_KEY_REQUIRED', 'idempotencyKey (8-120 characters) is required');
    const r = await this.ownRes(actor.sub ?? null, actor.orgId ?? null, id);
    const prev = (await this.prisma.passportReservationEvent.findMany({ where: { reservationId: id, kind: 'RESCHEDULED' } })).find((e) => (e.detail as { key?: string } | null)?.key === b.idempotencyKey);
    if (prev) return { replayed: true, ...this.shape((await this.withSlots(id))!) };
    if (!['CONFIRMED', 'HELD', 'PENDING'].includes(r.status)) throw conflict('ILLEGAL_TRANSITION', `Cannot reschedule a ${r.status} reservation`);
    if (!Array.isArray(b.slotIds) || b.slotIds.length < 1 || b.slotIds.length > 6 || new Set(b.slotIds).size !== b.slotIds.length) throw badRequest('INVALID_SLOTS', 'one to six distinct slotIds');
    const target = await this.prisma.passportCapacitySlot.findMany({ where: { id: { in: b.slotIds } } });
    if (target.length !== b.slotIds.length || target.some((s) => s.orgId !== r.orgId)) throw notFound('SLOT_NOT_FOUND', 'Slot not found');
    if (target.some((s) => s.startsAt <= now)) throw conflict('SLOT_IN_THE_PAST', 'That time has passed');
    const old = r.slots.filter((s) => !s.releasedAt).map((s) => s.slotId);
    try {
      await this.prisma.$transaction(async (tx) => {
        const keep = b.slotIds.filter((s) => old.includes(s)), add = b.slotIds.filter((s) => !old.includes(s)), drop = old.filter((s) => !b.slotIds.includes(s));
        await this.take(tx, add); // first: if this throws the original is untouched
        await this.free(tx, drop);
        await tx.passportReservationSlot.updateMany({ where: { reservationId: id, slotId: { in: drop }, releasedAt: null }, data: { releasedAt: now } });
        for (const slotId of add) await tx.passportReservationSlot.upsert({ where: { reservationId_slotId: { reservationId: id, slotId } }, create: { reservationId: id, slotId }, update: { releasedAt: null } });
        await tx.passportReservation.update({ where: { id }, data: { version: { increment: 1 } } });
        await this.event(tx, id, 'RESCHEDULED', r.status, r.status, { key: b.idempotencyKey, from: old, to: b.slotIds, kept: keep });
      });
    } catch (e) {
      if ((e as { response?: { code?: string } }).response?.code === 'SLOT_TAKEN') throw conflict('SLOT_TAKEN', 'That time was just taken; your original booking is unchanged', { alternates: await this.alternates(r.orgId, target[0].resourceId, target[0].startsAt, now) });
      throw e;
    }
    await this.offerFreed(old.filter((s) => !b.slotIds.includes(s)), now);
    return { replayed: false, ...this.shape((await this.withSlots(id))!) };
  }

  /** Provider marks the visit done; `startedAt` (when given) feeds wait accuracy against the booked time. */
  async complete(orgId: string, id: string, b: { startedAt?: string }, now = new Date()) {
    const r = await this.ownRes(null, orgId, id);
    if (r.status === 'COMPLETED') return this.shape(r);
    if (!canTransitionReservation(r.status as ReservationStatus, 'COMPLETED')) throw conflict('ILLEGAL_TRANSITION', `Cannot complete a ${r.status} reservation`);
    const u = await this.prisma.passportReservation.update({ where: { id }, data: { status: 'COMPLETED', completedAt: now, version: { increment: 1 } }, include: { slots: true } });
    await this.event(this.prisma, id, 'COMPLETED', r.status, 'COMPLETED');
    await this.trust.observeSafe(orgId, 'SLOT_RELIABILITY', true, `res:${id}`, now);
    await this.trust.observeSafe(orgId, 'PROVIDER_CANCELLATION', true, `res:${id}`, now);
    if (b.startedAt) {
      const slot = await this.prisma.passportCapacitySlot.findFirst({ where: { id: r.slots[0]?.slotId } });
      const started = new Date(b.startedAt);
      if (slot && !Number.isNaN(started.getTime())) await this.trust.observeSafe(orgId, 'WAIT_ACCURACY', Math.abs(started.getTime() - slot.startsAt.getTime()) <= 15 * 60_000, `res:${id}`, now);
    }
    await this.prisma.passportRelationshipEvent.upsert({ where: { origin_refId: { origin: r.origin === 'MARKETPLACE' ? 'MARKETPLACE_ORIGINATED' : 'PROVIDER_ORIGINATED', refId: `res:${id}` } }, create: { patientSub: r.patientSub, providerOrgId: r.orgId, origin: r.origin === 'MARKETPLACE' ? 'MARKETPLACE_ORIGINATED' : 'PROVIDER_ORIGINATED', refId: `res:${id}` }, update: {} });
    return this.shape(u);
  }

  /** Audited commission override. The stored origin and basis are never changed (database trigger); a new row records who, why and from/to. */
  async overrideCommission(actor: string, id: string, b: { reason: string; basis: CommissionBasis['basis']; bps: number | null; agreementVersion?: string | null }, now = new Date()) {
    const r = await this.withSlots(id);
    if (!r) throw notFound('RESERVATION_NOT_FOUND', 'Reservation not found');
    const cur = effectiveBasis(basisOf(r), this.overridesOf(r));
    const to: CommissionBasis = { basis: b.basis, bps: b.bps, agreementVersion: b.agreementVersion ?? cur.agreementVersion };
    const a = applyOverride(cur, r.origin as Origin, { actor, reason: b.reason, to, at: now });
    if (!a.ok) throw badRequest(a.code, `Override refused: ${a.code}`);
    await this.prisma.passportReservationOverride.create({ data: { reservationId: id, actor, reason: a.audit.reason, fromBasis: a.audit.from as never, toBasis: a.audit.to as never } });
    return this.get(null, null, id);
  }

  // ── expiry, waitlist ──
  async expireDue(now = new Date()) {
    const due = await this.prisma.passportReservation.findMany({ where: { status: 'HELD', holdExpiresAt: { lte: now } }, include: { slots: true }, take: 200 });
    let n = 0;
    for (const r of due) {
      const held = r.slots.filter((s) => !s.releasedAt).map((s) => s.slotId);
      const ok = await this.prisma.$transaction(async (tx) => {
        const c = await tx.passportReservation.updateMany({ where: { id: r.id, status: 'HELD' }, data: { status: 'EXPIRED', version: { increment: 1 } } }); // only one sweeper wins
        if (c.count !== 1) return false;
        await this.free(tx, held);
        await tx.passportReservationSlot.updateMany({ where: { reservationId: r.id, releasedAt: null }, data: { releasedAt: now } });
        await this.event(tx, r.id, 'EXPIRED', 'HELD', 'EXPIRED');
        if (r.waitlistEntryId) await tx.passportWaitlistEntry.updateMany({ where: { id: r.waitlistEntryId, status: 'OFFERED' }, data: { status: 'EXPIRED' } });
        return true;
      });
      if (ok) { n++; await this.offerFreed(held, now); }
    }
    return { expired: n };
  }

  async joinWaitlist(sub: string, b: { orgId: string; resourceId?: string; windowFrom: string; windowTo: string }) {
    const from = new Date(b.windowFrom), to = new Date(b.windowTo);
    if (Number.isNaN(from.getTime()) || Number.isNaN(to.getTime()) || to <= from || to.getTime() - from.getTime() > 60 * 86_400_000) throw badRequest('INVALID_WINDOW', 'windowFrom and windowTo must be a valid window of at most 60 days');
    const dup = await this.prisma.passportWaitlistEntry.findFirst({ where: { patientSub: sub, orgId: b.orgId, status: { in: ['WAITING', 'OFFERED'] }, resourceId: b.resourceId ?? null } });
    if (dup) return dup;
    return this.prisma.passportWaitlistEntry.create({ data: { orgId: b.orgId, patientSub: sub, resourceId: b.resourceId ?? null, windowFrom: from, windowTo: to } });
  }
  async leaveWaitlist(sub: string, id: string) {
    const e = await this.prisma.passportWaitlistEntry.findUnique({ where: { id } });
    if (!e || e.patientSub !== sub) throw notFound('WAITLIST_NOT_FOUND', 'Waitlist entry not found');
    return this.prisma.passportWaitlistEntry.update({ where: { id }, data: { status: 'CANCELLED' } });
  }
  /** A freed slot is offered to the first waiting patient as a REAL hold (so the offer cannot be double-booked and expires like any hold). */
  private async offerFreed(slotIds: string[], now: Date) {
    for (const slotId of slotIds) {
      const slot = await this.prisma.passportCapacitySlot.findUnique({ where: { id: slotId } });
      if (!slot || slot.blocked || slot.reserved >= slot.capacity || slot.startsAt <= now) continue;
      const entries = await this.prisma.passportWaitlistEntry.findMany({ where: { orgId: slot.orgId, status: 'WAITING' }, orderBy: { createdAt: 'asc' }, take: 200 });
      const next = nextWaiting(entries.map((e) => ({ id: e.id, patientSub: e.patientSub, createdAt: e.createdAt, windowFrom: e.windowFrom, windowTo: e.windowTo, resourceId: e.resourceId, status: e.status as 'WAITING' })), { resourceId: slot.resourceId, startsAt: slot.startsAt });
      if (!next) continue;
      try {
        const out = await this.prisma.$transaction(async (tx) => {
          const claim = await tx.passportWaitlistEntry.updateMany({ where: { id: next.id, status: 'WAITING' }, data: { status: 'OFFERED' } });
          if (claim.count !== 1) return null;
          await this.take(tx, [slotId]);
          const r = await tx.passportReservation.create({ data: { orgId: slot.orgId, patientSub: next.patientSub, status: 'HELD', idempotencyKey: `waitlist-offer-${next.id}-${slotId}`, payloadHash: payloadHash({ w: next.id, slotId }), holdExpiresAt: holdExpiry(now), origin: 'PORTAL', assistingChannel: 'WAITLIST_OFFER', commissionBasis: 'DIRECT_ZERO', commissionBps: 0, waitlistEntryId: next.id, slots: { create: [{ slotId }] } } });
          await tx.passportWaitlistEntry.update({ where: { id: next.id }, data: { offerReservationId: r.id } });
          await this.event(tx, r.id, 'WAITLIST_OFFER', null, 'HELD', { entry: next.id });
          return r.id;
        });
        void out;
      } catch { /* the slot was taken meanwhile: the entry keeps waiting */ await this.prisma.passportWaitlistEntry.updateMany({ where: { id: next.id, status: 'OFFERED', offerReservationId: null }, data: { status: 'WAITING' } }); }
    }
  }
  /** The patient accepts an offer: it is an ordinary confirm of the held reservation. */
  async acceptOffer(sub: string, entryId: string, now = new Date()) {
    const e = await this.prisma.passportWaitlistEntry.findUnique({ where: { id: entryId } });
    if (!e || e.patientSub !== sub || !e.offerReservationId) throw notFound('OFFER_NOT_FOUND', 'Offer not found');
    const out = await this.confirm(sub, e.offerReservationId, now);
    await this.prisma.passportWaitlistEntry.update({ where: { id: entryId }, data: { status: 'ACCEPTED' } });
    return out;
  }

  // ── external calendar reconciliation ──
  /** A fresh external sync: free overlapping slots are blocked; reservations on overlapping slots become PENDING (EXTERNAL_CONFLICT) with alternates, never silently cancelled. */
  async reconcileExternal(orgId: string, b: { resourceId: string; syncedAt: string; busy: { startsAt: string; endsAt: string }[] }, now = new Date()) {
    if (!ID.test(b.resourceId)) throw badRequest('INVALID_RESOURCE', 'resourceId is invalid');
    const synced = new Date(b.syncedAt);
    if (Number.isNaN(synced.getTime()) || synced.getTime() > now.getTime() + 5 * 60_000) throw badRequest('INVALID_SYNC_TIME', 'syncedAt must be a valid time that is not in the future');
    const busy: ExternalBusy[] = (b.busy ?? []).slice(0, 2000).map((x) => ({ startsAt: new Date(x.startsAt), endsAt: new Date(x.endsAt) }));
    if (busy.some((x) => Number.isNaN(x.startsAt.getTime()) || Number.isNaN(x.endsAt.getTime()) || x.endsAt <= x.startsAt)) throw badRequest('INVALID_BUSY_RANGE', 'busy ranges need valid start and end');
    const owner = await this.prisma.passportCapacitySlot.findFirst({ where: { resourceId: b.resourceId }, select: { orgId: true } });
    if (!owner || owner.orgId !== orgId) throw notFound('RESOURCE_NOT_FOUND', 'Resource not found');
    const prev = await this.prisma.passportExternalCalendar.findUnique({ where: { resourceId: b.resourceId } });
    if (prev?.syncedAt && prev.syncedAt > synced) return { applied: false, reason: 'OLDER_THAN_CURRENT_SYNC', blocked: 0, conflicts: [] }; // an older snapshot never overwrites a newer one
    await this.prisma.passportExternalCalendar.upsert({ where: { resourceId: b.resourceId }, create: { orgId, resourceId: b.resourceId, syncedAt: synced, busy: busy as never }, update: { syncedAt: synced, busy: busy as never } });
    const slots = await this.prisma.passportCapacitySlot.findMany({ where: { resourceId: b.resourceId, startsAt: { gt: now } } });
    const links = await this.prisma.passportReservationSlot.findMany({ where: { slotId: { in: slots.map((s) => s.id) }, releasedAt: null, reservation: { status: { in: ['HELD', 'PENDING', 'CONFIRMED'] } } }, select: { slotId: true, reservationId: true } });
    const plan = planExternalReconcile(slots.map((s) => ({ id: s.id, startsAt: s.startsAt, endsAt: s.endsAt, reserved: s.reserved, reservationIds: links.filter((l) => l.slotId === s.id).map((l) => l.reservationId) })), busy);
    if (plan.blockSlotIds.length) await this.prisma.passportCapacitySlot.updateMany({ where: { id: { in: plan.blockSlotIds }, reserved: 0 }, data: { blocked: true } });
    const out = [];
    for (const c of plan.conflicts) {
      const r = await this.prisma.passportReservation.findUnique({ where: { id: c.reservationId } });
      if (!r || r.status !== 'CONFIRMED') continue;
      await this.prisma.passportReservation.update({ where: { id: r.id }, data: { status: 'PENDING', pendingReason: 'EXTERNAL_CONFLICT', version: { increment: 1 } } });
      await this.event(this.prisma, r.id, 'EXTERNAL_CONFLICT', 'CONFIRMED', 'PENDING', { slotId: c.slotId });
      const s = slots.find((x) => x.id === c.slotId)!;
      out.push({ reservationId: r.id, alternates: await this.alternates(orgId, s.resourceId, s.startsAt, now) });
    }
    return { applied: true, blocked: plan.blockSlotIds.length, conflicts: out };
  }
  /** Provider resolves an EXTERNAL_CONFLICT or a stale-calendar PENDING: confirm it, or it is cancelled and the patient offered alternates. */
  async resolvePending(orgId: string, id: string, decision: 'CONFIRM' | 'CANCEL', now = new Date()) {
    const r = await this.ownRes(null, orgId, id);
    if (r.status !== 'PENDING') throw conflict('ILLEGAL_TRANSITION', `Only a PENDING reservation can be resolved, this one is ${r.status}`);
    if (decision === 'CANCEL') return this.cancel({ orgId }, id, now);
    const u = await this.prisma.passportReservation.update({ where: { id }, data: { status: 'CONFIRMED', pendingReason: null, version: { increment: 1 } }, include: { slots: true } });
    await this.event(this.prisma, id, 'CONFIRMED', 'PENDING', 'CONFIRMED', { by: 'PROVIDER' });
    return this.shape(u);
  }
}
