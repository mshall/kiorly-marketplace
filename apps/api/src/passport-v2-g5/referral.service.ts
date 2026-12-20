import { Injectable } from '@nestjs/common';
import { badRequest, conflict, forbidden, notFound, unprocessable } from '@kiorly/platform/common/errors';
import { Prisma } from '@kiorly/prisma-client';
import { PrismaService } from '@kiorly/platform/prisma/prisma.service';
import { FINANCIAL_REF, REQUEST_KINDS, payloadViolations, minimumPayload, type RequestKind } from '../passport-care/passport-care-public';
import {
  decideCallback, orderKey, overdue, planBilling, planReferralMove, planWithdrawal, recipientMayRead, referralPayload, TIMEOUT_HOURS,
  type ReferralActor, type ReferralFacts, type ReferralState,
} from './referral-core';
import { auditV2 } from './passport-v2-g5-support';

type Row = NonNullable<Awaited<ReturnType<PrismaService['passportV2Referral']['findUnique']>>>;
const ORG = /^[A-Za-z0-9_.:-]{1,120}$/;
const REF = /^[A-Za-z0-9_.:-]{3,80}$/;
type Selection = NonNullable<ReferralFacts['selection']>;
interface MoveOpts { orgId?: string; patch?: Prisma.PassportV2ReferralUncheckedUpdateManyInput; facts?: Partial<ReferralFacts>; detail?: Record<string, unknown>; actorRef?: string }

/**
 * PASSPORT_V2 s13: closed-loop referrals. Persistence around `referral-core` (the one transition table). The patient chooses; the recipient sees the minimum payload while it is the current
 * recipient and consent is active; DELIVERED is a transport receipt, ACKNOWLEDGED is a named clinician of the issuing organisation; every move is optimistic (version + state) and audited.
 */
@Injectable()
export class PassportV2ReferralService {
  constructor(private readonly prisma: PrismaService) {}

  private factsOf(r: Row, extra: Partial<ReferralFacts> = {}): ReferralFacts {
    return {
      state: r.state as ReferralState, consentActive: r.consentActive && !r.withdrawnAt, priorRecipients: r.priorRecipients as string[], proposedRecipient: null, selection: (r.selection as Selection | null) ?? null,
      started: r.started, deliveredRevision: r.deliveredRevision, route: r.route as ReferralFacts['route'], followUpDecision: (r.followUpDecision as ReferralFacts['followUpDecision']) ?? null, issuerOrgId: r.issuerOrgId, ...extra,
    };
  }
  private view(r: Row) {
    return { id: r.id, kind: r.kind, state: r.state, route: r.route, issuerOrgId: r.issuerOrgId, currentRecipientOrgId: r.currentRecipientOrgId, resultRevision: r.resultRevision, deliveredRevision: r.deliveredRevision, consentActive: r.consentActive && !r.withdrawnAt, closeReason: r.closeReason, stateEnteredAt: r.stateEnteredAt, payload: r.payload, version: r.version, createdAt: r.createdAt };
  }
  private async load(id: string): Promise<Row> { const r = await this.prisma.passportV2Referral.findUnique({ where: { id } }); if (!r) throw notFound('REFERRAL_NOT_FOUND', 'Referral not found'); return r; }
  private async ownPatient(sub: string, id: string) { const r = await this.load(id); if (r.patientSub !== sub) throw notFound('REFERRAL_NOT_FOUND', 'Referral not found'); return r; }
  private async ownIssuer(orgId: string, id: string) { const r = await this.load(id); if (r.issuerOrgId !== orgId) throw notFound('REFERRAL_NOT_FOUND', 'Referral not found'); return r; }
  private async ownRecipient(orgId: string, id: string) { const r = await this.load(id); if (r.currentRecipientOrgId !== orgId || !recipientMayRead({ state: r.state as ReferralState, consentActive: r.consentActive, currentRecipientOrgId: r.currentRecipientOrgId, orgId, withdrawn: !!r.withdrawnAt })) throw notFound('REFERRAL_NOT_FOUND', 'Referral not found'); return r; }

  /** One transition. The table, actor and guard decide; the update applies only if nobody moved the referral since it was read. */
  private async move(r: Row, to: ReferralState, actor: ReferralActor, o: MoveOpts = {}): Promise<Row> {
    const plan = planReferralMove(this.factsOf(r, o.facts), to, actor);
    if (!plan.ok) { const status = plan.code === 'CONSENT_WITHDRAWN' ? forbidden : plan.code === 'ILLEGAL_TRANSITION' || plan.code === 'ALREADY_TERMINAL' || plan.code === 'WORK_ALREADY_STARTED' || plan.code === 'RECIPIENT_ALREADY_TRIED' ? conflict : unprocessable; throw status(plan.code, `Cannot move ${r.state} to ${to}`); }
    const patch: Prisma.PassportV2ReferralUncheckedUpdateManyInput = { ...(o.patch ?? {}), state: to, stateEnteredAt: new Date(), version: { increment: 1 } };
    if (plan.effects.includes('VOID_PREVIOUS_RECIPIENT_BILLING_CLAIM')) patch.billables = (r.billables as { voided: boolean }[]).map((b) => ({ ...b, voided: true })) as never;
    const n = await this.prisma.passportV2Referral.updateMany({ where: { id: r.id, version: r.version, state: r.state }, data: patch });
    if (n.count !== 1) throw conflict('CONCURRENT_UPDATE', 'The referral changed; reload and retry');
    await this.prisma.passportV2ReferralEvent.create({ data: { referralId: r.id, fromState: r.state, toState: to, actor, orgId: o.orgId ?? null, detail: { ...(o.detail ?? {}), effects: plan.effects, ...(o.actorRef ? { actorRef: o.actorRef } : {}) } as never } });
    return this.load(r.id);
  }

  // ── issuer ──
  async issue(orgId: string, clinicianId: string, b: { patientSub: string; kind: string; payload: Record<string, unknown>; orderRef: string; route?: string; financialRef?: string; expiresInDays?: number; parentRequestId?: string }) {
    if (!REF.test(clinicianId ?? '')) throw badRequest('CLINICIAN_REQUIRED', 'A named issuing clinician is required');
    if (!(REQUEST_KINDS as readonly string[]).includes(b.kind)) throw badRequest('INVALID_KIND', 'kind is not supported');
    if (!b.patientSub || !REF.test(b.orderRef ?? '')) throw badRequest('INVALID_ORDER', 'patientSub and orderRef are required');
    const kind = b.kind as RequestKind; const bad = payloadViolations(kind, b.payload ?? {});
    if (bad.length) throw badRequest('PAYLOAD_NOT_MINIMUM', 'Only the minimum necessary fields for this kind may be sent', { fields: bad });
    if (b.financialRef !== undefined && !FINANCIAL_REF.test(b.financialRef)) throw badRequest('INVALID_FINANCIAL_REF', 'financialRef must be an opaque reference');
    const key = orderKey(b.patientSub, orgId, kind, b.orderRef);
    const dup = await this.prisma.passportV2Referral.findUnique({ where: { orderKey: key } });
    if (dup) return { replayed: true, ...this.view(dup) };
    try {
      const created = await this.prisma.passportV2Referral.create({ data: { patientSub: b.patientSub, issuerOrgId: orgId, kind, orderKey: key, payload: minimumPayload(kind, b.payload ?? {}) as never, route: b.route === 'PATIENT_CARRIED' ? 'PATIENT_CARRIED' : 'PARTICIPATING', parentRequestId: b.parentRequestId ?? null } });
      await this.prisma.passportV2ReferralEvent.create({ data: { referralId: created.id, fromState: null, toState: 'CREATED', actor: 'ISSUER_CLINICIAN', orgId, detail: { clinicianId } } });
      const issued = await this.move(created, 'ISSUED', 'ISSUER_CLINICIAN', { orgId, actorRef: clinicianId });
      await auditV2(this.prisma, `org:${orgId}`, 'referral.issue', 'referral', issued.id, { kind });
      return { replayed: false, ...this.view(issued) };
    } catch (e) {
      if ((e as { code?: string }).code === 'P2002') { const again = await this.prisma.passportV2Referral.findUnique({ where: { orderKey: key } }); if (again) return { replayed: true, ...this.view(again) }; }
      throw e;
    }
  }
  async issuerGet(orgId: string, id: string) {
    const r = await this.ownIssuer(orgId, id); const ev = await this.prisma.passportV2ReferralEvent.findMany({ where: { referralId: id }, orderBy: { createdAt: 'asc' } });
    return { ...this.view(r), owner: overdue(r.state as ReferralState, r.stateEnteredAt, new Date()), events: ev.map((e) => ({ from: e.fromState, to: e.toState, actor: e.actor, at: e.createdAt })) };
  }
  async acknowledge(orgId: string, clinicianId: string, id: string) {
    if (!REF.test(clinicianId ?? '')) throw badRequest('CLINICIAN_REQUIRED', 'A named acknowledging clinician is required');
    const r = await this.ownIssuer(orgId, id);
    return this.view(await this.move(r, 'ACKNOWLEDGED', 'ISSUER_CLINICIAN', { orgId, actorRef: clinicianId, facts: { ackBy: { clinicianId, organisationId: orgId } } }));
  }
  async close(orgId: string, id: string, followUp: string, actor: 'ISSUER_CLINICIAN' | 'ISSUER_STAFF' = 'ISSUER_STAFF') {
    if (followUp !== 'NONE_NEEDED' && followUp !== 'PLANNED') throw badRequest('FOLLOW_UP_DECISION_REQUIRED', 'followUp must be NONE_NEEDED or PLANNED');
    const r = await this.ownIssuer(orgId, id);
    return this.view(await this.move(r, 'CLOSED', actor, { orgId, patch: { followUpDecision: followUp, closeReason: 'COMPLETED' }, facts: { followUpDecision: followUp } }));
  }
  async issuerShare(orgId: string, id: string, b: { recipientOrgId: string; patientConfirmed: boolean; financialInterest?: boolean; disclosed?: boolean }) { return this.share(await this.ownIssuer(orgId, id), 'ISSUER_STAFF', b, orgId); }
  async issuerReassign(orgId: string, id: string) { return this.reassign(await this.ownIssuer(orgId, id), 'ISSUER_STAFF', orgId); }
  async issuerCancel(orgId: string, id: string) { const r = await this.ownIssuer(orgId, id); return this.view(await this.move(r, 'CANCELED', 'ISSUER_STAFF', { orgId, detail: { reason: 'issuer_canceled' } })); }

  // ── patient ──
  async patientList(sub: string) { return (await this.prisma.passportV2Referral.findMany({ where: { patientSub: sub }, orderBy: { createdAt: 'desc' }, take: 100 })).map((r) => this.view(r)); }
  async patientGet(sub: string, id: string) {
    const r = await this.ownPatient(sub, id); const ev = await this.prisma.passportV2ReferralEvent.findMany({ where: { referralId: id }, orderBy: { createdAt: 'asc' } });
    return { ...this.view(r), events: ev.map((e) => ({ from: e.fromState, to: e.toState, actor: e.actor, at: e.createdAt })) };
  }
  async patientShare(sub: string, id: string, b: { recipientOrgId: string; financialInterest?: boolean; disclosed?: boolean }) { return this.share(await this.ownPatient(sub, id), 'PATIENT', { ...b, patientConfirmed: true }); }
  async patientReassign(sub: string, id: string) { return this.reassign(await this.ownPatient(sub, id), 'PATIENT'); }
  async patientCancel(sub: string, id: string) { const r = await this.ownPatient(sub, id); if (r.state === 'CANCELED') return this.view(r); return this.view(await this.move(r, 'CANCELED', 'PATIENT', { detail: { reason: 'patient_canceled' } })); }
  /** Patient-carried route only: the patient confirms that the result reached the referring clinician. */
  async patientConfirmDelivery(sub: string, id: string) { const r = await this.ownPatient(sub, id); return this.view(await this.move(r, 'DELIVERED', 'PATIENT', { patch: { deliveredRevision: r.resultRevision }, facts: { deliveryEvidence: { kind: 'PATIENT_CONFIRMATION' } } })); }
  /** Withdrawal ends recipient access at once and stops queued delivery. It never claims to recall copies already delivered or downloaded. */
  async withdraw(sub: string, id: string) {
    const r = await this.ownPatient(sub, id); const plan = planWithdrawal(r.state as ReferralState);
    if (plan.notes.includes('ALREADY_TERMINAL')) return { ...this.view(r), withdrawal: plan };
    const n = await this.prisma.passportV2Referral.updateMany({ where: { id, version: r.version, state: r.state }, data: { consentActive: false, withdrawnAt: new Date(), state: plan.nextState, closeReason: plan.closeReason ?? 'CONSENT_WITHDRAWN', stateEnteredAt: new Date(), version: { increment: 1 } } });
    if (n.count !== 1) throw conflict('CONCURRENT_UPDATE', 'The referral changed; reload and retry');
    await this.prisma.passportV2ReferralEvent.create({ data: { referralId: id, fromState: r.state, toState: plan.nextState, actor: 'PATIENT', detail: { withdrawal: true, notes: plan.notes } as never } });
    await auditV2(this.prisma, `patient:${sub}`, 'referral.withdraw', 'referral', id, { from: r.state, to: plan.nextState });
    return { ...this.view(await this.load(id)), withdrawal: plan };
  }

  private async participating(orgId: string) { return (await this.prisma.passportListingVersion.count({ where: { orgId, subjectKind: 'PROVIDER', status: 'PUBLISHED' } })) > 0; }
  private async share(r: Row, actor: 'PATIENT' | 'ISSUER_STAFF', b: { recipientOrgId: string; patientConfirmed: boolean; financialInterest?: boolean; disclosed?: boolean }, orgId?: string) {
    if (!ORG.test(b.recipientOrgId ?? '')) throw badRequest('INVALID_RECIPIENT', 'recipientOrgId is invalid');
    if (r.route === 'PATIENT_CARRIED') throw conflict('PATIENT_CARRIED', 'This referral is handled by the patient, not routed to a provider');
    if (b.recipientOrgId === r.issuerOrgId) throw unprocessable('RECIPIENT_IS_ISSUER', 'A referral cannot be routed back to its issuer');
    if (!(await this.participating(b.recipientOrgId))) throw unprocessable('NON_PARTICIPATING', 'That provider does not take referrals through Kiorly; use download, share or external fulfilment', { carried: true });
    const sel: Selection = { selectedBy: actor === 'PATIENT' ? 'PATIENT' : 'ISSUER_ON_PATIENT_BEHALF', patientConfirmed: b.patientConfirmed === true, financialInterest: b.financialInterest === true, disclosed: b.disclosed === true };
    const prior = [...new Set([...(r.priorRecipients as string[]), ...(r.currentRecipientOrgId ? [r.currentRecipientOrgId] : [])])];
    const u = await this.move(r, 'SHARED', actor, { orgId, patch: { currentRecipientOrgId: b.recipientOrgId, priorRecipients: prior as never, selection: sel as never }, facts: { proposedRecipient: b.recipientOrgId, selection: sel, priorRecipients: prior }, detail: { recipientOrgId: b.recipientOrgId, selection: sel } });
    return this.view(u);
  }
  private async reassign(r: Row, actor: 'PATIENT' | 'ISSUER_STAFF', orgId?: string) {
    const prior = [...new Set([...(r.priorRecipients as string[]), ...(r.currentRecipientOrgId ? [r.currentRecipientOrgId] : [])])];
    return this.view(await this.move(r, 'REASSIGNED', actor, { orgId, patch: { currentRecipientOrgId: null, priorRecipients: prior as never } }));
  }

  // ── recipient ──
  async recipientInbox(orgId: string) {
    const rows = await this.prisma.passportV2Referral.findMany({ where: { currentRecipientOrgId: orgId, consentActive: true, withdrawnAt: null, state: { in: ['SHARED', 'VIEWED', 'ACCEPTED', 'SCHEDULED', 'IN_PROGRESS', 'COMPLETED', 'RESULT_AVAILABLE', 'DELIVERED', 'ACKNOWLEDGED'] } }, orderBy: { createdAt: 'desc' }, take: 100 });
    return rows.map((r) => ({ id: r.id, kind: r.kind, state: r.state }));
  }
  /** Reading is the VIEWED event for the first read of a SHARED referral. The payload is the minimum for the kind. */
  async recipientRead(orgId: string, id: string) {
    let r = await this.ownRecipient(orgId, id);
    if (r.state === 'SHARED') r = await this.move(r, 'VIEWED', 'RECIPIENT', { orgId });
    return { id: r.id, kind: r.kind, state: r.state, payload: referralPayload(r.kind as RequestKind, r.payload as Record<string, unknown>), resultRevision: r.resultRevision };
  }
  async recipientAct(orgId: string, id: string, action: 'accept' | 'reject' | 'schedule' | 'start' | 'complete' | 'publish-result' | 'correct', detail?: { note?: string }) {
    const r = await this.ownRecipient(orgId, id);
    const note = typeof detail?.note === 'string' ? detail.note.slice(0, 200) : undefined;
    const base = { orgId, detail: note ? { note } : undefined };
    switch (action) {
      case 'accept': return this.slim(await this.move(r, 'ACCEPTED', 'RECIPIENT', base));
      case 'reject': return this.slim(await this.move(r, 'REJECTED', 'RECIPIENT', { ...base, patch: { currentRecipientOrgId: null, priorRecipients: [...new Set([...(r.priorRecipients as string[]), orgId])] as never } }));
      case 'schedule': return this.slim(await this.move(r, 'SCHEDULED', 'RECIPIENT', base));
      case 'start': return this.slim(await this.move(r, 'IN_PROGRESS', 'RECIPIENT', { ...base, patch: { started: true } }));
      case 'complete': return this.slim(await this.move(r, 'COMPLETED', 'RECIPIENT', base));
      case 'publish-result': return this.slim(await this.move(r, 'RESULT_AVAILABLE', 'RECIPIENT', { ...base, patch: { resultRevision: Math.max(1, r.resultRevision) }, facts: { newRevision: Math.max(1, r.resultRevision) } }));
      case 'correct': { const next = r.resultRevision + 1; return this.slim(await this.move(r, 'RESULT_AVAILABLE', 'RECIPIENT', { ...base, patch: { resultRevision: next }, facts: { newRevision: next, deliveredRevision: r.deliveredRevision }, detail: { ...(note ? { note } : {}), correction: true, revision: next } })); }
      default: throw badRequest('INVALID_ACTION', 'unknown action');
    }
  }
  private slim(r: Row) { return { id: r.id, state: r.state, resultRevision: r.resultRevision }; }
  /** One billable per referral: a second claim, or a claim after a correction, is refused. */
  async recordBillable(orgId: string, id: string) {
    const r = await this.ownRecipient(orgId, id); const list = r.billables as { key: string; voided: boolean; recipientOrgId: string }[];
    const d = planBilling({ referralId: id, state: r.state as ReferralState, existingBillables: list });
    if (!d.ok) throw conflict(d.code, 'This referral cannot be billed again or yet');
    const n = await this.prisma.passportV2Referral.updateMany({ where: { id, version: r.version }, data: { billables: [...list, { key: d.billingKey, voided: false, recipientOrgId: orgId }] as never, version: { increment: 1 } } });
    if (n.count !== 1) throw conflict('CONCURRENT_UPDATE', 'The referral changed; reload and retry');
    return { billingKey: d.billingKey };
  }

  // ── transport and time ──
  /** Delivery receipt from the messaging layer (test sink in TEST). Duplicate callbacks and receipts for a superseded revision are ignored. */
  async deliveryReceipt(id: string, b: { callbackId: string; revision: number; receiptId: string }, now = new Date()) {
    if (!REF.test(b.callbackId ?? '') || !REF.test(b.receiptId ?? '') || !Number.isInteger(b.revision)) throw badRequest('INVALID_CALLBACK', 'callbackId, receiptId and revision are required');
    const r = await this.load(id);
    if (r.withdrawnAt || !r.consentActive) return { applied: false, reason: 'CONSENT_WITHDRAWN_DELIVERY_STOPPED', state: r.state };
    const d = decideCallback({ state: r.state as ReferralState, appliedIds: r.appliedCallbacks as string[], currentRevision: r.resultRevision, cb: { id: b.callbackId, kind: 'DELIVERY_RECEIPT', to: 'DELIVERED', revision: b.revision, sentAt: now } });
    if (d.action === 'IGNORE') return { applied: false, reason: d.reason, state: r.state };
    const u = await this.move(r, 'DELIVERED', 'TRANSPORT', { patch: { deliveredRevision: b.revision, appliedCallbacks: [...(r.appliedCallbacks as string[]), b.callbackId] as never }, facts: { deliveryEvidence: { kind: 'TRANSPORT_RECEIPT', id: b.receiptId } }, detail: { receiptId: b.receiptId, revision: b.revision } });
    return { applied: true, state: u.state };
  }
  /** Timers: EXPIRE-type states expire; ESCALATE-type states get ONE escalation event naming the accountable owner (no state change, the owner keeps the duty). */
  async sweep(now = new Date()) {
    const states = Object.keys(TIMEOUT_HOURS);
    const rows = await this.prisma.passportV2Referral.findMany({ where: { state: { in: states } }, take: 500 });
    let expired = 0, escalated = 0;
    for (const r of rows) {
      const o = overdue(r.state as ReferralState, r.stateEnteredAt, now);
      if (!o.overdue) continue;
      if (o.action === 'EXPIRE') { try { await this.move(r, 'EXPIRED', 'SYSTEM'); expired++; } catch { /* moved meanwhile */ } continue; }
      const seen = await this.prisma.passportV2ReferralEvent.count({ where: { referralId: r.id, toState: r.state, actor: 'SYSTEM', fromState: r.state } });
      if (seen === 0) { await this.prisma.passportV2ReferralEvent.create({ data: { referralId: r.id, fromState: r.state, toState: r.state, actor: 'SYSTEM', detail: { escalation: true, owner: o.owner, recovery: o.recovery } as never } }); escalated++; }
    }
    return { expired, escalated };
  }
}
