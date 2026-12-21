import { Injectable } from '@nestjs/common';
import { badRequest, conflict, notFound } from '@kiorly/platform/common/errors';
import { PrismaService } from '@kiorly/platform/prisma/prisma.service';
import { PassportBookingService, ORIGINS, payloadHash, type ResourceKind } from '../passport-care/passport-care-public';
import { REQUIREMENTS, earliestStart, isSameDay, planHold, reconcileShown, type HoldPlan, type Need, type ResourceSlot, type ShownSlot, type Vertical } from './resource-core';

const ID = /^[A-Za-z0-9_.:-]{1,120}$/;
const KEY = /^[A-Za-z0-9_.:-]{8,120}$/;
export interface HoldRequest { vertical: string; orgId: string; startsAt: string; durationMin: number; bufferMinutes?: number; skill?: string; area?: string; withEquipment?: boolean; idempotencyKey: string; origin: string; needsPayment?: boolean; serviceCode?: string; dependantId?: string }

/**
 * PASSPORT_V2 s16: multi-resource holds on the ONE booking engine. This service plans which slots of which resources cover the same interval (`resource-core.planHold`) and then hands them to
 * `PassportBookingService.reserve`, whose guarded single-statement capacity UPDATE inside one transaction makes the whole bundle all-or-nothing, whatever the channel (direct,
 * marketplace, portal). A lost race rolls the whole bundle back (no stranded half-hold) and the plan is retried against fresh capacity before reporting a partial failure.
 */
@Injectable()
export class PassportV2ResourceService {
  constructor(private readonly prisma: PrismaService, private readonly booking: PassportBookingService) {}

  private async load(orgId: string, from: Date, to: Date, now: Date): Promise<ResourceSlot[]> {
    const rows = await this.prisma.passportCapacitySlot.findMany({ where: { orgId, startsAt: { gte: from, lte: to } }, orderBy: { startsAt: 'asc' }, take: 2000 });
    const profiles = await this.prisma.passportV2ResourceProfile.findMany({ where: { orgId, resourceId: { in: [...new Set(rows.map((r) => r.resourceId))] } } });
    const by = new Map(profiles.map((p) => [p.resourceId, p]));
    return rows.map((s) => ({ id: s.id, resourceId: s.resourceId, orgId: s.orgId, kind: s.resourceKind as ResourceKind, startsAt: s.startsAt, endsAt: s.endsAt, capacity: s.capacity, reserved: s.reserved, blocked: s.blocked, skills: (by.get(s.resourceId)?.skills as string[] | undefined) ?? [], areas: (by.get(s.resourceId)?.areas as string[] | undefined) ?? [], observedAt: s.updatedAt }));
  }
  private needOf(b: HoldRequest, startsAt: Date): Need {
    if (!(b.vertical in REQUIREMENTS)) throw badRequest('INVALID_VERTICAL', `vertical must be one of ${Object.keys(REQUIREMENTS).join(', ')}`);
    if (!ID.test(b.orgId ?? '')) throw badRequest('INVALID_ORG', 'orgId is invalid');
    if (!Number.isInteger(b.durationMin) || b.durationMin < 5 || b.durationMin > 480) throw badRequest('INVALID_DURATION', 'durationMin must be 5 to 480');
    return { vertical: b.vertical as Vertical, orgId: b.orgId, startsAt, durationMin: b.durationMin, bufferMinutes: b.bufferMinutes ?? 0, skill: b.skill, area: b.area, withEquipment: b.withEquipment };
  }

  async setProfile(orgId: string, resourceId: string, b: { skills?: string[]; areas?: string[] }) {
    if (!ID.test(resourceId)) throw badRequest('INVALID_RESOURCE', 'resourceId is invalid');
    const owner = await this.prisma.passportCapacitySlot.findFirst({ where: { resourceId }, select: { orgId: true } });
    if (!owner || owner.orgId !== orgId) throw notFound('RESOURCE_NOT_FOUND', 'Resource not found');
    const clean = (a?: string[]) => [...new Set((a ?? []).filter((x) => typeof x === 'string' && ID.test(x)))].slice(0, 50);
    const p = await this.prisma.passportV2ResourceProfile.upsert({ where: { resourceId }, create: { resourceId, orgId, skills: clean(b.skills) as never, areas: clean(b.areas) as never }, update: { skills: clean(b.skills) as never, areas: clean(b.areas) as never } });
    return { resourceId: p.resourceId, skills: p.skills, areas: p.areas };
  }

  /** Dry run: which slots would be held, or exactly which resource failed and why, with earliest alternatives. Holds nothing. */
  async plan(b: HoldRequest, now = new Date()) {
    const startsAt = new Date(b.startsAt); if (Number.isNaN(startsAt.getTime())) throw badRequest('INVALID_START', 'startsAt must be a valid time');
    const need = this.needOf(b, startsAt);
    const slots = await this.load(b.orgId, new Date(startsAt.getTime() - 6 * 3_600_000), new Date(startsAt.getTime() + (b.durationMin + (b.bufferMinutes ?? 0)) * 60_000 + 3_600_000), now);
    const p = planHold(slots, need, now);
    return p.ok ? p : { ...p, alternatives: await this.alternatives(b, startsAt, now) };
  }
  private async alternatives(b: HoldRequest, after: Date, now: Date) {
    const slots = await this.load(b.orgId, after, new Date(after.getTime() + 7 * 86_400_000), now);
    const { startsAt: _s, ...rest } = this.needOf(b, after); void _s;
    const e = earliestStart(slots, rest, after, now, { horizonDays: 7 });
    return e ? [{ startsAt: e.startsAt, slotIds: e.plan.slotIds }] : [];
  }

  async hold(sub: string, b: HoldRequest, now = new Date()) {
    if (!KEY.test(b.idempotencyKey ?? '')) throw badRequest('IDEMPOTENCY_KEY_REQUIRED', 'idempotencyKey (8-120 characters) is required');
    if (!(ORIGINS as readonly string[]).includes(b.origin)) throw badRequest('INVALID_ORIGIN', 'origin is not recognised');
    const startsAt = new Date(b.startsAt); if (Number.isNaN(startsAt.getTime())) throw badRequest('INVALID_START', 'startsAt must be a valid time');
    const need = this.needOf(b, startsAt);
    // replay: the same key and the same request returns the original bundle (checked BEFORE planning, because the bundle's own capacity is no longer free); another request under the key is a conflict
    const reqHash = payloadHash({ v: b.vertical, o: b.orgId, s: startsAt.toISOString(), d: b.durationMin, f: b.bufferMinutes ?? 0, k: b.skill ?? null, a: b.area ?? null, e: !!b.withEquipment, p: !!b.needsPayment, c: b.serviceCode ?? null, g: b.origin });
    const prior = await this.prisma.passportReservation.findUnique({ where: { patientSub_idempotencyKey: { patientSub: sub, idempotencyKey: b.idempotencyKey } } });
    if (prior) {
      const g = await this.prisma.passportV2HoldGroup.findUnique({ where: { reservationId: prior.id } });
      if ((g?.picks as { requestHash?: string } | null)?.requestHash !== reqHash) throw conflict('IDEMPOTENCY_CONFLICT', 'This idempotency key was used for a different booking');
      return { replayed: true, ...(await this.booking.get(sub, null, prior.id)), picks: (g!.picks as { picks: unknown }).picks };
    }
    let last: HoldPlan | null = null;
    for (let attempt = 0; attempt < 3; attempt++) {
      const slots = await this.load(b.orgId, new Date(startsAt.getTime() - 6 * 3_600_000), new Date(startsAt.getTime() + (b.durationMin + (b.bufferMinutes ?? 0)) * 60_000 + 3_600_000), now);
      const plan = planHold(slots, need, now); last = plan;
      if (!plan.ok) break;
      try {
        const res = await this.booking.reserve(sub, { slotIds: plan.slotIds, idempotencyKey: b.idempotencyKey, origin: b.origin, needsPayment: b.needsPayment, serviceCode: b.serviceCode, dependantId: b.dependantId }, now);
        await this.prisma.passportV2HoldGroup.upsert({ where: { reservationId: res.id }, create: { reservationId: res.id, orgId: b.orgId, vertical: b.vertical, picks: { picks: plan.picks, requestHash: reqHash } as never }, update: {} });
        return { ...res, picks: plan.picks };
      } catch (e) {
        const code = (e as { response?: { code?: string } }).response?.code;
        if (code !== 'SLOT_TAKEN') throw e; // anything else is a real refusal (gate, idempotency conflict, past slot)
      }
    }
    throw conflict('PARTIAL_RESOURCE_FAILURE', 'The full set of resources is not available for that time; nothing was held', { failed: last && !last.ok ? last.failed : [{ role: 'bundle', code: 'LOST_RACE' }], alternatives: await this.alternatives(b, startsAt, now) });
  }

  /** Earliest bookable start (optionally restricted to the same local day in the market zone). */
  async earliest(b: Omit<HoldRequest, 'startsAt' | 'idempotencyKey' | 'origin'> & { after?: string; zone?: string; sameDay?: boolean }, now = new Date()) {
    const after = b.after ? new Date(b.after) : now; if (Number.isNaN(after.getTime())) throw badRequest('INVALID_START', 'after must be a valid time');
    const slots = await this.load(b.orgId, after, new Date(after.getTime() + 14 * 86_400_000), now);
    const { startsAt: _s, ...rest } = this.needOf({ ...b, startsAt: after.toISOString(), idempotencyKey: 'x'.repeat(8), origin: 'PORTAL' }, after); void _s;
    const e = earliestStart(slots, rest, after, now, { horizonDays: b.sameDay ? 1 : 14 });
    if (!e || (b.sameDay && b.zone && !isSameDay(b.zone, e.startsAt, now))) return { found: false as const, alternatives: await this.alternatives({ ...b, startsAt: after.toISOString(), idempotencyKey: 'x'.repeat(8), origin: 'PORTAL' }, after, now) };
    return { found: true as const, startsAt: e.startsAt, slotIds: e.plan.slotIds, picks: e.plan.picks };
  }

  /** Reconnection: what a client showed earlier is checked against live rows; nothing stale is bookable and unverifiable old results are labelled. */
  async reconcile(shown: { slotId: string; shownAt: string; epoch?: number; startsAt: string }[], now = new Date()) {
    const items: ShownSlot[] = shown.slice(0, 200).map((s) => ({ slotId: s.slotId, shownAt: new Date(s.shownAt), epoch: s.epoch ?? 0, startsAt: new Date(s.startsAt) }));
    if (items.some((i) => Number.isNaN(i.shownAt.getTime()) || Number.isNaN(i.startsAt.getTime()))) throw badRequest('INVALID_SHOWN', 'shownAt and startsAt must be valid times');
    const live = await this.prisma.passportCapacitySlot.findMany({ where: { id: { in: items.map((i) => i.slotId) } } });
    return reconcileShown(items, live.map((l) => ({ id: l.id, reserved: l.reserved, capacity: l.capacity, blocked: l.blocked, startsAt: l.startsAt })), now);
  }
}
