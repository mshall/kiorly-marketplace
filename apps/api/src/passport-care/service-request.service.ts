import { Injectable } from '@nestjs/common';
import { badRequest, conflict, forbidden, notFound, unprocessable } from '@kiorly/platform/common/errors';
import { PrismaService } from '@kiorly/platform/prisma/prisma.service';
import { PassportActivationService } from './activation.service';
import { mayUseMarketplace } from './activation-core';
import { Prisma } from '@kiorly/prisma-client';
import {
  FINANCIAL_REF, REQUEST_KINDS, compareCandidates, requestExpired, minimumPayload, payloadViolations, planMove, recipientMayRead,
  type Actor, type Candidate, type RequestKind, type RequestState, type SortKey,
} from './service-request-core';

type Row = NonNullable<Awaited<ReturnType<PrismaService['passportServiceRequest']['findUnique']>>>;
const ORG = /^[A-Za-z0-9_.:-]{1,120}$/;

/** Cross-provider service requests (PASSPORT_SCALE_01 s13). The patient chooses; the recipient sees the minimum necessary and only while it is the current recipient. */
@Injectable()
export class PassportServiceRequestService {
  constructor(private readonly prisma: PrismaService, private readonly activation: PassportActivationService) {}

  private patientView(r: Row) { return { id: r.id, kind: r.kind, state: r.state, route: r.route, currentRecipientOrgId: r.currentRecipientOrgId, attempts: r.attempts, financialRef: r.financialRef, expiresAt: r.expiresAt, payload: r.payload, createdAt: r.createdAt }; }
  private async own(sub: string, id: string): Promise<Row> {
    const r = await this.prisma.passportServiceRequest.findUnique({ where: { id } });
    if (!r || r.patientSub !== sub) throw notFound('REQUEST_NOT_FOUND', 'Request not found');
    return r;
  }
  private async move(r: Row, to: RequestState, actor: Actor, patch: Prisma.PassportServiceRequestUncheckedUpdateManyInput = {}, detail?: Record<string, unknown>, recipientOrgId?: string) {
    const m = planMove({ from: r.state as RequestState, to, actor });
    if (!m.ok) throw conflict(m.code, `Cannot move ${r.state} to ${to}`);
    // optimistic: the update applies only if nobody moved the request since we read it
    const n = await this.prisma.passportServiceRequest.updateMany({ where: { id: r.id, version: r.version, state: r.state }, data: { ...patch, state: to, version: { increment: 1 } } });
    if (n.count !== 1) throw conflict('CONCURRENT_UPDATE', 'The request changed; reload and retry');
    await this.prisma.passportServiceRequestEvent.create({ data: { requestId: r.id, fromState: r.state, toState: to, actor, recipientOrgId: recipientOrgId ?? r.currentRecipientOrgId, detail: (detail ?? {}) as never } });
    return (await this.prisma.passportServiceRequest.findUnique({ where: { id: r.id } }))!;
  }

  // ── patient ──
  async create(sub: string, b: { kind: string; payload: Record<string, unknown>; route?: 'PARTICIPATING' | 'PATIENT_CARRIED'; financialRef?: string; expiresInDays?: number; issuerOrgId?: string }) {
    if (!(REQUEST_KINDS as readonly string[]).includes(b.kind)) throw badRequest('INVALID_KIND', 'kind is not supported');
    const kind = b.kind as RequestKind;
    const bad = payloadViolations(kind, b.payload ?? {});
    if (bad.length) throw badRequest('PAYLOAD_NOT_MINIMUM', 'Only the minimum necessary fields for this kind may be sent', { fields: bad });
    if (b.financialRef !== undefined && !FINANCIAL_REF.test(b.financialRef)) throw badRequest('INVALID_FINANCIAL_REF', 'financialRef must be an opaque reference');
    const days = b.expiresInDays ?? 30;
    if (!Number.isInteger(days) || days < 1 || days > 90) throw badRequest('INVALID_EXPIRY', 'expiresInDays must be 1 to 90');
    const r = await this.prisma.passportServiceRequest.create({ data: { patientSub: sub, issuerOrgId: b.issuerOrgId ?? null, kind, payload: minimumPayload(kind, b.payload ?? {}) as never, route: b.route === 'PATIENT_CARRIED' ? 'PATIENT_CARRIED' : 'PARTICIPATING', financialRef: b.financialRef ?? null, expiresAt: new Date(Date.now() + days * 86_400_000) } });
    await this.prisma.passportServiceRequestEvent.create({ data: { requestId: r.id, fromState: null, toState: 'ISSUED', actor: 'PATIENT' } });
    return this.patientView(r);
  }
  async list(sub: string) { return (await this.prisma.passportServiceRequest.findMany({ where: { patientSub: sub }, orderBy: { createdAt: 'desc' }, take: 100 })).map((r) => this.patientView(r)); }
  async get(sub: string, id: string) {
    const r = await this.own(sub, id);
    const events = await this.prisma.passportServiceRequestEvent.findMany({ where: { requestId: id }, orderBy: { createdAt: 'asc' } });
    return { ...this.patientView(r), events: events.map((e) => ({ from: e.fromState, to: e.toState, actor: e.actor, at: e.createdAt })) };
  }
  /** Before discovery (and after opt-out): the patient keeps full control with download, scoped sharing, external fulfilment and upload, none of which routes through the Marketplace. */
  async carried(sub: string, id: string) { const r = await this.own(sub, id); return { id: r.id, kind: r.kind, payload: r.payload, how: ['DOWNLOAD', 'SHARE_TO_CHOSEN_PROVIDER', 'EXTERNAL_FULFILMENT', 'PATIENT_UPLOAD'] }; }

  private async participating(orgId: string): Promise<boolean> {
    return (await this.prisma.passportListingVersion.count({ where: { orgId, subjectKind: 'PROVIDER', status: 'PUBLISHED' } })) > 0;
  }
  /** Comparable options for this request: published, gate-passing participating providers only, sorted by the patient's key. Needs an active marketplace standing. */
  async options(sub: string, id: string, q: { sortBy: SortKey; insurer?: string; homeOnly?: boolean }, now = new Date()) {
    const r = await this.own(sub, id);
    if (!mayUseMarketplace(await this.activation.standing(sub))) throw forbidden('NOT_OPTED_IN', 'Join the Marketplace to compare providers; you can still download, share or fulfil this request yourself', { carried: true });
    const listings = await this.prisma.passportListingVersion.findMany({ where: { subjectKind: 'PROVIDER', status: 'PUBLISHED' }, take: 200 });
    const out: Candidate[] = [];
    for (const l of listings) {
      const f = (l.fields ?? {}) as { displayName?: string; services?: { priceMinor: number }[]; insurance?: string[]; location?: { district?: string } };
      const slot = await this.prisma.passportCapacitySlot.findFirst({ where: { orgId: l.orgId, blocked: false, startsAt: { gt: now } }, orderBy: { startsAt: 'asc' } });
      out.push({ orgId: l.orgId, name: f.displayName ?? l.orgId, priceMinor: f.services?.length ? Math.min(...f.services.map((s) => s.priceMinor)) : null, distanceKm: null, earliestAt: slot?.startsAt ?? null, acceptsInsurance: f.insurance ?? [], homeAvailable: (await this.prisma.passportCapacitySlot.count({ where: { orgId: l.orgId, resourceKind: 'HOME_VISIT', startsAt: { gt: now } } })) > 0, participating: true, sponsored: l.sponsored });
    }
    return { requestId: r.id, sortBy: q.sortBy, options: compareCandidates(out, q), note: 'Ordered only by your chosen key; no provider pays for position' };
  }
  async offer(sub: string, id: string, recipientOrgId: string) {
    const r = await this.own(sub, id);
    if (!ORG.test(recipientOrgId ?? '')) throw badRequest('INVALID_RECIPIENT', 'recipientOrgId is invalid');
    if (r.route === 'PATIENT_CARRIED') throw conflict('PATIENT_CARRIED', 'This request is handled by you, not routed to a provider');
    if (!mayUseMarketplace(await this.activation.standing(sub))) throw forbidden('NOT_OPTED_IN', 'Join the Marketplace to send this request to a provider', { carried: true });
    if (!(await this.participating(recipientOrgId))) throw unprocessable('NON_PARTICIPATING', 'That provider does not take requests through Kiorly; use download, share or external fulfilment', { carried: true });
    if (requestExpired(r.expiresAt, r.state as RequestState, new Date())) { await this.move(r, 'EXPIRED', 'SYSTEM'); throw conflict('REQUEST_EXPIRED', 'The request expired'); }
    return this.patientView(await this.move(r, 'OFFERED', 'PATIENT', { currentRecipientOrgId: recipientOrgId, attempts: { increment: 1 } }, { recipientOrgId }, recipientOrgId));
  }
  async cancel(sub: string, id: string) { const r = await this.own(sub, id); if (r.state === 'CANCELED') return this.patientView(r); return this.patientView(await this.move(r, 'CANCELED', 'PATIENT', {}, { reason: 'patient_revoked' })); }
  async acknowledge(sub: string, id: string) { const r = await this.own(sub, id); return this.patientView(await this.move(r, 'ACKNOWLEDGED', 'PATIENT')); }

  // ── recipient (authenticated organisation) ──
  /** The minimum payload for the CURRENT recipient only: a former recipient, another provider, a revoked or finished request all see the same 404. */
  async recipientRead(orgId: string, id: string) {
    const r = await this.prisma.passportServiceRequest.findUnique({ where: { id } });
    if (!r || !recipientMayRead({ state: r.state as RequestState, currentRecipientOrgId: r.currentRecipientOrgId, orgId }).ok) throw notFound('REQUEST_NOT_FOUND', 'Request not found');
    return { id: r.id, kind: r.kind, state: r.state, payload: minimumPayload(r.kind as RequestKind, r.payload as Record<string, unknown>), financialRef: r.financialRef, expiresAt: r.expiresAt };
  }
  async recipientInbox(orgId: string) {
    const rows = await this.prisma.passportServiceRequest.findMany({ where: { currentRecipientOrgId: orgId, state: { in: ['OFFERED', 'ACCEPTED', 'SCHEDULED', 'IN_PROGRESS', 'FULFILLED', 'RELEASED'] } }, orderBy: { createdAt: 'desc' }, take: 100 });
    return rows.map((r) => ({ id: r.id, kind: r.kind, state: r.state, expiresAt: r.expiresAt }));
  }
  async recipientAct(orgId: string, id: string, to: RequestState, detail?: Record<string, unknown>) {
    const r = await this.prisma.passportServiceRequest.findUnique({ where: { id } });
    if (!r || r.currentRecipientOrgId !== orgId || r.state === 'CANCELED') throw notFound('REQUEST_NOT_FOUND', 'Request not found');
    if (requestExpired(r.expiresAt, r.state as RequestState, new Date())) { await this.move(r, 'EXPIRED', 'SYSTEM'); throw conflict('REQUEST_EXPIRED', 'The request expired'); }
    const patch: Prisma.PassportServiceRequestUncheckedUpdateManyInput = to === 'REJECTED' ? { currentRecipientOrgId: null } : to === 'FULFILLED' ? { fulfilledAt: new Date() } : {};
    const u = await this.move(r, to, 'RECIPIENT', patch, detail, orgId);
    return { id: u.id, state: u.state };
  }
  async expireDue(now = new Date()) {
    const due = await this.prisma.passportServiceRequest.findMany({ where: { expiresAt: { lte: now }, state: { in: ['ISSUED', 'OFFERED', 'REJECTED', 'ACCEPTED', 'SCHEDULED'] } }, take: 200 });
    let n = 0;
    for (const r of due) { try { await this.move(r, 'EXPIRED', 'SYSTEM'); n++; } catch { /* moved meanwhile */ } }
    return { expired: n };
  }
}
