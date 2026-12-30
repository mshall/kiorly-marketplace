import { Inject, Injectable, OnModuleInit, Optional } from '@nestjs/common';
import { BOOKING_INTENT_READS, type BookingIntentReads } from '@kiorly/platform/common/ports/owner-reads.port';
import { decryptField } from '@kiorly/platform/common/crypto';
import { badRequest, forbidden, notFound } from '@kiorly/platform/common/errors';
import { newId } from '@kiorly/platform/common/ids';
import { FlagsService } from '@kiorly/platform/control-plane/control-plane-public';
import { PatientService } from '@kiorly/platform/patient/patient-public';
import { GuardianReads } from '../common/ports/guardian-reads';
import { CareGrantWrites } from '../common/ports/care-grant-writes';
import { PrismaService } from '@kiorly/platform/prisma/prisma.service';
import { PayReadsHandle } from '@kiorly/platform/pay/pay-public';
import { SVC } from '@kiorly/platform/common/ports/service-handles';
import { resolveActing, validateGrantRequest, type ActingRequest, type ActingResult } from './acting.core';
import { buildTimeline, CATEGORIES, personRef, type Category, type RawItem } from './timeline.core';

export const CONTINUITY_FLAG = 'kiorly.continuity';
const MARKET = 'EG';
const D = 86_400_000;
export const SHARE_MAX_DAYS = 90;
export const SHARE_MAX_RECORDS = 50;
const PURPOSES = ['CONTINUITY_OF_CARE', 'SECOND_OPINION', 'OTHER_AGREED'] as const;

export interface ActingInput { dependantId?: string; grantId?: string }

@Injectable()
export class ContinuityService implements OnModuleInit {
  constructor(private readonly prisma: PrismaService, private readonly flags: FlagsService, private readonly patients: PatientService, @Inject(BOOKING_INTENT_READS) private readonly bookingReads: BookingIntentReads, private readonly guardians: GuardianReads, @Optional() @Inject(SVC.payReads) payReads?: Pick<PayReadsHandle, 'listBySubject'>, @Optional() careGrantWrites?: CareGrantWrites) {
    this.grantWrites = careGrantWrites ?? new CareGrantWrites(patients);
    this.payReads = payReads ?? new PayReadsHandle(prisma); // Pay is provider-owned (AH-C1 P1): bound = signed port to the Pay owner; unbound (single database) = the same handle over this database
  }
  private readonly payReads: Pick<PayReadsHandle, 'listBySubject'>;
  /** C10 S3a: CareFamilyGrant changes are owner commands (patient-identity port); this service never writes the kernel table. */
  private readonly grantWrites: CareGrantWrites;

  onModuleInit() {
    this.patients.registerExport('continuity', async (sub) => ({
      sharesGiven: (await this.prisma.recordShareGrant.findMany({ where: { ownerSub: sub } })).map((s) => ({ id: s.id, person: s.person, recipientKind: s.recipientKind, purpose: s.purpose, expiresAt: s.expiresAt, revokedAt: s.revokedAt, records: s.recordIds.length })),
      accessHistory: (await this.prisma.recordAccessEvent.findMany({ where: { ownerSub: sub }, orderBy: { at: 'desc' }, take: 500 })).map((e) => ({ action: e.action, outcome: e.outcome, actorRole: e.actorRole, at: e.at })),
    }));
    this.patients.registerAnonymizer('continuity', async (sub) => {
      await this.prisma.recordShareGrant.deleteMany({ where: { OR: [{ ownerSub: sub }, { recipientKind: 'PERSON', recipientRef: sub }] } });
      await this.prisma.recordAccessEvent.deleteMany({ where: { OR: [{ ownerSub: sub }, { actorSub: sub }] } });
      await this.prisma.recallItem.deleteMany({ where: { sub } });
      await this.prisma.recallOptOut.deleteMany({ where: { sub } });
    });
  }

  on() { return this.flags.assertEnabled(CONTINUITY_FLAG, { market: MARKET }); }

  private async access(e: { ownerSub: string; person: string; actorSub: string; actorRole: string; action: string; outcome: 'ALLOWED' | 'DENIED'; code?: string; grantId?: string; recordId?: string }) {
    await this.prisma.recordAccessEvent.create({ data: { id: newId('kx_ra'), ...e, code: e.code ?? null, grantId: e.grantId ?? null, recordId: e.recordId ?? null } });
  }

  /**
   * Who is the actor acting as? Rows are read afresh on every call (no cached decision), so a revoked or expired delegation is refused on the very next request.
   * A denial is answered with one uniform 404 whatever the reason, so the code of a grant never reveals that a person exists; the real reason is kept in the access history.
   */
  async acting(actorSub: string, i: ActingInput, now = new Date()): Promise<ActingResult & { ownerSub: string | null; grantId: string | null }> {
    const req: ActingRequest = { dependantId: i.dependantId ?? null };
    let ownerSub: string | null = null;
    let grantId: string | null = null;
    if (i.grantId) {
      const g = await this.prisma.careFamilyGrant.findUnique({ where: { id: i.grantId } });
      if (!g || g.memberSub !== actorSub) { await this.access({ ownerSub: actorSub, person: personRef(actorSub), actorSub, actorRole: 'DELEGATE', action: 'VIEW_TIMELINE', outcome: 'DENIED', code: 'GRANT_NOT_FOUND' }); throw notFound('PERSON_NOT_AVAILABLE', 'This person is not available to you'); }
      req.ownerSub = g.ownerSub; ownerSub = g.ownerSub; grantId = g.id;
    }
    // AH-C2 P12-12b: the guardian DECISION is the owner's guardianFacts (G1) - linked ignores expiry (so D1 still answers NOT_GUARDIAN for another account or a deleted row)
    // and expired maps to D1's DEPENDANT_AGE_OF_MAJORITY history code inside resolveActing. A port failure throws the typed 503: no timeline, no access record, never allowed.
    // F1 (founder-only, NOT decided here): `indicator.expiresAt` is still the in-process row value for the screen; it is not used for the decision.
    const needGuardian = !!i.dependantId && !req.ownerSub; // both ids = AMBIGUOUS_PERSON, decided before any read
    const [guardian, indicator, grants] = await Promise.all([
      needGuardian ? this.guardians.guardianFacts(actorSub, i.dependantId!) : null,
      needGuardian ? this.prisma.dependant.findFirst({ where: { id: i.dependantId!, guardianSub: actorSub, deletedAt: null }, select: { expiresAt: true } }) : null,
      ownerSub ? this.prisma.careFamilyGrant.findMany({ where: { ownerSub, memberSub: actorSub } }) : [],
    ]);
    const r = resolveActing(actorSub, req, { guardian, indicatorExpiresAt: indicator?.expiresAt ?? null, grants: grants.map((g) => ({ id: g.id, ownerSub: g.ownerSub, memberSub: g.memberSub, status: g.status, expiresAt: g.expiresAt, revokedAt: g.revokedAt, scopes: g.scopes })) }, now);
    if (!r.allowed) {
      await this.access({ ownerSub: ownerSub ?? actorSub, person: personRef(ownerSub ?? actorSub, i.dependantId), actorSub, actorRole: grantId ? 'DELEGATE' : i.dependantId ? 'GUARDIAN' : 'SELF', action: 'VIEW_TIMELINE', outcome: 'DENIED', code: r.code, grantId: grantId ?? undefined });
      throw notFound('PERSON_NOT_AVAILABLE', 'This person is not available to you');
    }
    return { ...r, ownerSub: ownerSub ?? actorSub, grantId };
  }

  // ───────────── the chronological view ─────────────

  /** Every record Kiorly holds about ONE person of one account. Tables that do not name a dependant belong to the account holder only. */
  async gather(sub: string, dependantId: string | null): Promise<RawItem[]> {
    const p = this.prisma;
    const person = personRef(sub, dependantId);
    const out: RawItem[] = [];
    const push = (r: Omit<RawItem, 'person'>) => out.push({ ...r, person });

    for (const r of await p.sharedRecord.findMany({ where: { sub, dependantId, status: 'ACTIVE' }, orderBy: { createdAt: 'desc' }, take: 500 })) {
      const at = r.signedAt ?? r.createdAt;
      let content: Record<string, unknown> | undefined;
      if (r.payloadEnc && (r.kind === 'LAB_RESULT' || r.kind === 'LAB_STRUCTURED')) { try { content = JSON.parse(decryptField(r.payloadEnc)); } catch { content = undefined; } }
      if (r.kind === 'VISIT_SUMMARY') push({ id: r.id, category: 'VISITS', groupKey: `visit:${r.sourceRef ?? r.id}`, version: 1, at, status: 'COMPLETED', sourceType: 'CLINIC', facilityRef: r.clinicId, title: r.title });
      else if (r.kind === 'PRESCRIPTION') push({ id: r.id, category: 'PRESCRIPTIONS', groupKey: `rx:${r.sourceRef ?? r.id}`, version: 1, at, status: r.rxState ?? 'ACTIVE', sourceType: 'CLINIC', facilityRef: r.clinicId, title: r.title });
      else if (r.kind === 'LAB_RESULT' || r.kind === 'LAB_STRUCTURED') {
        // a correction is a later version of the SAME order: grouped so the latest shows and the earlier ones stay as history
        const order = typeof content?.orderId === 'string' ? content.orderId : r.sourceRef ?? r.id;
        const status = r.verifyStatus === 'WITHDRAWN' ? 'WITHDRAWN' : r.verifyStatus === 'SUPERSEDED' ? 'SUPERSEDED' : 'RELEASED';
        push({ id: r.id, category: 'RESULTS', groupKey: `lab:${order}`, version: r.reportVersion ?? 1, at, status, sourceType: 'LAB', facilityRef: r.clinicId, title: r.title });
      } else if (r.kind === 'UPLOAD') push({ id: r.id, category: 'RESULTS', groupKey: `upload:${r.id}`, version: 1, at, status: 'UNVERIFIED', sourceType: 'PATIENT', facilityRef: null, title: r.title });
    }
    for (const b of await this.bookingReads.findMany({ where: { sub, dependantId, status: { notIn: ['INTENT'] } }, orderBy: { startsAt: 'desc' }, take: 300 }))
      push({ id: b.id, category: 'VISITS', groupKey: `booking:${b.id}`, version: 1, at: b.startsAt, status: b.status, sourceType: 'MARKETPLACE', facilityRef: b.clinicId, title: null });
    if (dependantId) return out; // the tables below carry no dependant: they are the account holder's own

    for (const b of await p.labBooking.findMany({ where: { sub, resultRecordId: null, status: { in: ['SUBMITTED', 'COLLECTED', 'PAID'] } }, take: 100 }))
      push({ id: b.id, category: 'RESULTS', groupKey: `labbooking:${b.id}`, version: 1, at: b.slotStartsAt, status: 'PENDING', sourceType: 'LAB', facilityRef: b.labId, title: null });
    for (const b of await p.imagingBooking.findMany({ where: { sub }, take: 100 }))
      push({ id: b.id, category: 'IMAGING', groupKey: `img:${b.referralId}`, version: 1, at: b.slotStartsAt, status: b.status === 'REPORT_RELEASED' ? 'RELEASED' : b.status, sourceType: 'RADIOLOGY', facilityRef: b.facilityId, title: null });
    for (const o of await p.pharmacyOrder.findMany({ where: { sub, status: { notIn: ['PENDING_PAYMENT'] } }, orderBy: { createdAt: 'desc' }, take: 200 }))
      push({ id: o.id, category: 'DISPENSING', groupKey: `order:${o.id}`, version: 1, at: o.dispensedAt ?? o.updatedAt, status: o.status, sourceType: 'PHARMACY', facilityRef: o.pharmacyId, title: null });
    for (const c of await p.carePlanBooking.findMany({ where: { sub }, take: 50 }))
      push({ id: c.id, category: 'CARE_PLANS', groupKey: `careplan:${c.id}`, version: 1, at: c.createdAt, status: c.status, sourceType: 'MARKETPLACE', facilityRef: null, title: null });
    for (const f of await p.followUpReminder.findMany({ where: { sub, status: { not: 'CANCELLED' } }, take: 100 }))
      push({ id: f.id, category: 'FOLLOW_UPS', groupKey: `followup:${f.id}`, version: 1, at: f.dueAt, status: f.status, sourceType: f.source === 'DOCTOR' ? 'CLINIC' : 'PATIENT', facilityRef: f.clinicId, title: null });
    for (const r of (await this.payReads.listBySubject({ sub, statuses: ['CAPTURED', 'REFUNDED', 'PARTIALLY_REFUNDED'], limit: 200 })).items)
      push({ id: r.id, category: 'RECEIPTS', groupKey: `payment:${r.id}`, version: 1, at: new Date(r.capturedAt ?? r.createdAt), status: r.status, sourceType: 'MARKETPLACE', facilityRef: r.clinicId, title: null });
    return out;
  }

  async timeline(actorSub: string, i: ActingInput & { categories?: string[] }) {
    await this.on();
    const a = await this.acting(actorSub, i);
    const wanted = i.categories?.length ? new Set(i.categories.filter((c): c is Category => (CATEGORIES as readonly string[]).includes(c))) : null;
    const allowed = a.categories && wanted ? new Set([...wanted].filter((c) => a.categories!.has(c))) : (a.categories ?? wanted);
    const raw = await this.gather(a.ownerSub!, i.dependantId ?? null);
    const items = buildTimeline(raw, { person: a.person!, categories: allowed });
    await this.access({ ownerSub: a.ownerSub!, person: a.person!, actorSub, actorRole: a.relation!, action: 'VIEW_TIMELINE', outcome: 'ALLOWED', grantId: a.grantId ?? undefined });
    return { indicator: a.indicator, items };
  }

  // ───────────── delegation scopes ─────────────

  async delegations(sub: string) {
    await this.on();
    const now = new Date();
    const [given, received] = await Promise.all([
      this.prisma.careFamilyGrant.findMany({ where: { ownerSub: sub }, orderBy: { createdAt: 'desc' }, take: 100 }),
      this.prisma.careFamilyGrant.findMany({ where: { memberSub: sub, status: { in: ['PENDING', 'ACTIVE'] }, expiresAt: { gt: now } }, orderBy: { createdAt: 'desc' }, take: 100 }),
    ]);
    const view = (g: (typeof given)[number]) => ({ id: g.id, status: g.revokedAt ? 'REVOKED' : g.expiresAt <= now ? 'EXPIRED' : g.status, scopes: g.scopes, expiresAt: g.expiresAt.toISOString() });
    return { given: given.map((g) => ({ ...view(g), memberPhoneMasked: g.memberPhoneMasked })), received: received.map(view) };
  }

  /** The owner narrows or widens what a member may read. Takes effect on the member's next request. */
  async setScopes(ownerSub: string, id: string, scopes: string[]) {
    await this.on();
    const v = validateGrantRequest(scopes, 1);
    if (!v.ok) throw badRequest(v.code, 'Choose the record categories to allow');
    const done = await this.grantWrites.setScopes(ownerSub, id, v.scopes); // owner command; 404 GRANT_NOT_FOUND from the owner, 503 when the owner did not answer; audit only after it answered
    await this.access({ ownerSub, person: personRef(ownerSub), actorSub: ownerSub, actorRole: 'SELF', action: 'GRANT_CREATED', outcome: 'ALLOWED', grantId: id });
    return { id, scopes: done.scopes };
  }

  async revokeDelegation(sub: string, id: string) {
    await this.on();
    const g = await this.prisma.careFamilyGrant.findUnique({ where: { id } });
    if (!g || (g.ownerSub !== sub && g.memberSub !== sub)) throw notFound('GRANT_NOT_FOUND', 'Unknown grant');
    await this.grantWrites.revoke(sub, id); // owner command; a repeat on an already revoked grant answers `revoked: false`, still REVOKED here
    await this.access({ ownerSub: g.ownerSub, person: personRef(g.ownerSub), actorSub: sub, actorRole: g.ownerSub === sub ? 'SELF' : 'DELEGATE', action: 'GRANT_REVOKED', outcome: 'ALLOWED', grantId: id });
    return { id, status: 'REVOKED' };
  }

  // ───────────── sharing with expiry, revocation and access history ─────────────

  async createShare(sub: string, i: ActingInput & { recipientKind: 'PERSON' | 'ORGANISATION'; recipient: string; recordIds: string[]; days: number; purpose: string }) {
    await this.on();
    if (!(PURPOSES as readonly string[]).includes(i.purpose)) throw badRequest('PURPOSE_INVALID', 'Unknown purpose');
    if (!Number.isInteger(i.days) || i.days < 1 || i.days > SHARE_MAX_DAYS) throw badRequest('DAYS_INVALID', `Between 1 and ${SHARE_MAX_DAYS} days`);
    const ids = [...new Set(i.recordIds)];
    if (!ids.length || ids.length > SHARE_MAX_RECORDS) throw badRequest('RECORDS_INVALID', `Between 1 and ${SHARE_MAX_RECORDS} records`);
    if (i.grantId) throw forbidden('DELEGATE_CANNOT_SHARE', 'Only the owner or a guardian can share records'); // a delegate reads; sharing onward is the owner's decision
    const a = await this.acting(sub, { dependantId: i.dependantId });
    const raw = await this.gather(a.ownerSub!, i.dependantId ?? null);
    const mine = new Set(raw.filter((r) => r.person === a.person).map((r) => r.id));
    if (!ids.every((x) => mine.has(x))) throw notFound('RECORD_NOT_FOUND', 'Record not found'); // a record of another person is indistinguishable from a missing one
    let recipientRef = i.recipient;
    if (i.recipientKind === 'PERSON') {
      const phone = i.recipient.replace(/[\s-]/g, '');
      if (!/^\+[1-9]\d{7,14}$/.test(phone)) throw badRequest('INVALID_PHONE', 'Use the international format, for example +201001234567');
      const target = await this.prisma.patientProfile.findFirst({ where: { phone, deletedAt: null }, select: { sub: true } });
      // the patient chose this number on purpose; the answer is the same whether or not the number has an account (no account discovery)
      if (!target || target.sub === sub) return { status: 'SHARED', expiresAt: new Date(Date.now() + i.days * D).toISOString() };
      recipientRef = target.sub;
    } else if (!/^[A-Za-z0-9_-]{3,64}$/.test(i.recipient)) throw badRequest('RECIPIENT_INVALID', 'Unknown organisation reference');
    const row = await this.prisma.recordShareGrant.create({ data: { id: newId('kx_rs'), ownerSub: a.ownerSub!, person: a.person!, recipientKind: i.recipientKind, recipientRef, recordIds: ids, purpose: i.purpose, expiresAt: new Date(Date.now() + i.days * D) } });
    await this.access({ ownerSub: a.ownerSub!, person: a.person!, actorSub: sub, actorRole: a.relation!, action: 'SHARE_CREATED', outcome: 'ALLOWED', grantId: row.id });
    return { id: row.id, status: 'SHARED', expiresAt: row.expiresAt.toISOString() };
  }

  async shares(sub: string) {
    await this.on();
    const now = new Date();
    return (await this.prisma.recordShareGrant.findMany({ where: { ownerSub: sub }, orderBy: { createdAt: 'desc' }, take: 100 })).map((s) => ({ id: s.id, person: s.person, recipientKind: s.recipientKind, purpose: s.purpose, records: s.recordIds.length, expiresAt: s.expiresAt.toISOString(), status: s.revokedAt ? 'REVOKED' : s.expiresAt <= now ? 'EXPIRED' : 'ACTIVE' }));
  }

  async revokeShare(sub: string, id: string) {
    await this.on();
    const r = await this.prisma.recordShareGrant.updateMany({ where: { id, ownerSub: sub, revokedAt: null }, data: { revokedAt: new Date() } });
    if (!r.count) throw notFound('SHARE_NOT_FOUND', 'Unknown share');
    const s = await this.prisma.recordShareGrant.findUniqueOrThrow({ where: { id } });
    await this.access({ ownerSub: sub, person: s.person, actorSub: sub, actorRole: 'SELF', action: 'SHARE_REVOKED', outcome: 'ALLOWED', grantId: id });
    return { id, status: 'REVOKED' };
  }

  async sharedWithMe(sub: string) {
    await this.on();
    const now = new Date();
    return (await this.prisma.recordShareGrant.findMany({ where: { recipientKind: 'PERSON', recipientRef: sub, revokedAt: null, expiresAt: { gt: now } }, orderBy: { createdAt: 'desc' }, take: 100 })).map((s) => ({ id: s.id, purpose: s.purpose, records: s.recordIds.length, expiresAt: s.expiresAt.toISOString() }));
  }

  /** The recipient sees exactly the named records, at their latest version, while the share is active. Revoked or expired is refused on the next request. */
  async viewShared(recipientSub: string, shareId: string, now = new Date()) {
    await this.on();
    const s = await this.prisma.recordShareGrant.findUnique({ where: { id: shareId } });
    const ok = !!s && s.recipientKind === 'PERSON' && s.recipientRef === recipientSub && !s.revokedAt && s.expiresAt > now;
    if (!ok) {
      if (s && s.recipientRef === recipientSub) await this.access({ ownerSub: s.ownerSub, person: s.person, actorSub: recipientSub, actorRole: 'SHARE_RECIPIENT', action: 'VIEW_TIMELINE', outcome: 'DENIED', code: s.revokedAt ? 'SHARE_REVOKED' : 'SHARE_EXPIRED', grantId: s.id });
      throw notFound('SHARE_NOT_FOUND', 'This share is not available');
    }
    const dep = s.person.startsWith('dep:') ? s.person.slice(4) : null;
    const raw = await this.gather(s.ownerSub, dep);
    // the named ids may be an OLD version once a correction arrived: map every named record to its source group and show that group's latest
    const groups = new Set(raw.filter((r) => s.recordIds.includes(r.id)).map((r) => `${r.category}|${r.groupKey}`));
    const scoped = raw.filter((r) => groups.has(`${r.category}|${r.groupKey}`));
    const items = buildTimeline(scoped, { person: s.person });
    await this.access({ ownerSub: s.ownerSub, person: s.person, actorSub: recipientSub, actorRole: 'SHARE_RECIPIENT', action: 'VIEW_TIMELINE', outcome: 'ALLOWED', grantId: s.id });
    return { purpose: s.purpose, expiresAt: s.expiresAt.toISOString(), items };
  }

  /**
   * Partner read (Depth Master 06.05): a provider organisation that was named as the recipient of a share reads exactly the named records while the share is
   * active. `orgRefs` are the organisations the signed request authenticated as (never a value in the body or the path). Revoked, expired, another organisation's
   * or unknown is one uniform 404; the owner's access history records the real reason and the organisation.
   */
  async partnerShares(orgRefs: string[], now = new Date()) {
    await this.on();
    const rows = await this.prisma.recordShareGrant.findMany({ where: { recipientKind: 'ORGANISATION', recipientRef: { in: orgRefs }, revokedAt: null, expiresAt: { gt: now } }, orderBy: { createdAt: 'desc' }, take: 100 });
    return rows.map((s) => ({ id: s.id, purpose: s.purpose, records: s.recordIds.length, expiresAt: s.expiresAt.toISOString() }));
  }

  async partnerViewShared(orgRefs: string[], actorOrg: string, shareId: string, now = new Date()) {
    await this.on();
    const s = await this.prisma.recordShareGrant.findUnique({ where: { id: shareId } });
    const mine = !!s && s.recipientKind === 'ORGANISATION' && orgRefs.includes(s.recipientRef);
    if (!s || !mine || s.revokedAt || s.expiresAt <= now) {
      if (s && mine) await this.access({ ownerSub: s.ownerSub, person: s.person, actorSub: `org:${actorOrg}`, actorRole: 'SHARE_RECIPIENT', action: 'VIEW_TIMELINE', outcome: 'DENIED', code: s.revokedAt ? 'SHARE_REVOKED' : 'SHARE_EXPIRED', grantId: s.id });
      throw notFound('SHARE_NOT_FOUND', 'This share is not available');
    }
    const dep = s.person.startsWith('dep:') ? s.person.slice(4) : null;
    const raw = await this.gather(s.ownerSub, dep);
    const groups = new Set(raw.filter((r) => s.recordIds.includes(r.id)).map((r) => `${r.category}|${r.groupKey}`));
    const items = buildTimeline(raw.filter((r) => groups.has(`${r.category}|${r.groupKey}`)), { person: s.person });
    await this.access({ ownerSub: s.ownerSub, person: s.person, actorSub: `org:${actorOrg}`, actorRole: 'SHARE_RECIPIENT', action: 'VIEW_TIMELINE', outcome: 'ALLOWED', grantId: s.id });
    return { purpose: s.purpose, expiresAt: s.expiresAt.toISOString(), items };
  }

  /** The patient's own access history: who looked, in which role, allowed or refused. No names, no content. */
  async accessHistory(actorSub: string, i: ActingInput) {
    await this.on();
    const a = await this.acting(actorSub, i);
    if (a.relation === 'DELEGATE') throw forbidden('OWNER_ONLY', 'Only the owner or a guardian sees the access history');
    const rows = await this.prisma.recordAccessEvent.findMany({ where: { ownerSub: a.ownerSub!, person: a.person! }, orderBy: { at: 'desc' }, take: 200 });
    return rows.map((e) => ({ at: e.at.toISOString(), action: e.action, outcome: e.outcome, actorRole: e.actorRole, self: e.actorSub === actorSub, code: e.code, shareId: e.grantId }));
  }
}
