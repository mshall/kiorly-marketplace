import { SVC, type ServiceHandles } from '@kiorly/platform/common/ports/service-handles';
import { PatientProfileReads } from '../common/patient-profile-reads';
import { Injectable, Logger, Inject } from '@nestjs/common';
import { PROVIDER_OWNED_READS, type ProviderOwnedReads } from '@kiorly/platform/common/ports/owner-reads.port';
import { createHash } from 'node:crypto';
import { validateEvent } from '@kiorly/contracts';
import { decryptField, encryptField } from '@kiorly/platform/common/crypto';
import { badRequest, conflict, notFound } from '@kiorly/platform/common/errors';
import { newId } from '@kiorly/platform/common/ids';
import { FlagsService } from '@kiorly/platform/control-plane/control-plane-public';
import { PrismaService } from '@kiorly/platform/prisma/prisma.service';
import { WalletService } from './wallet.service';

export const LAB_IDENTITY_FLAG = 'kiorly.lab_identity_events';
type Outcome = 'APPLIED' | 'IGNORED' | 'UNMAPPED_PATIENT' | 'UNKNOWN_BOOKING';
const sha = (s: string) => createHash('sha256').update(s).digest('hex');
const regKey = (r: string | null | undefined) => r ?? '';

/**
 * G-P1-07, Lab merges (founder decision 3 Dec 2026; contracts 1.42.0; flag kiorly.lab_identity_events, launch-locked, OFF).
 * The Clinic merge handling (ADR-102) re-points links. Kiorly holds no Lab patient id to re-point, so for a Lab merge the same two rules read:
 *  - links follow the survivor: a recorded merge resolves a result that names the merged Lab id to the survivor's id;
 *  - never across two accounts: a result for an order a Kiorly account placed goes to that account and to no other. A result whose reference names a different
 *    account (for example after the Lab merged two people's records) is HELD: placed in no account, an alert is raised, the Lab is told (LabResultDeliveryHeld)
 *    and a super admin decides (deliver to the order's account, or reject); the Lab is told the outcome (LabResultDeliveryResolved).
 * Ids, codes and hashes only; the held result is kept encrypted and only until it is decided. With the flag OFF nothing here changes any behaviour.
 */
@Injectable()
export class LabIdentityService {
  private readonly log = new Logger('lab-identity');
  constructor(private readonly prisma: PrismaService, private readonly flags: FlagsService, @Inject(SVC.labClient) private readonly lab: ServiceHandles['labClient'], private readonly wallet: WalletService, @Inject(PROVIDER_OWNED_READS) private readonly providerOwned: ProviderOwnedReads, private readonly profiles: PatientProfileReads) {}

  enabled() { return this.flags.isEnabled(LAB_IDENTITY_FLAG, { market: 'EG' }).catch(() => false); }

  /** Lab PatientIdentityMerged (contract-validated by the caller). Recorded once per merged id; a merge is final in the Lab registry. */
  async onMerged(env: { tenantId?: string; occurredAt?: string; data?: Record<string, any> }, registrationId: string | null): Promise<Outcome> {
    if (!(await this.enabled())) return 'IGNORED';
    const d = env.data ?? {};
    const survivor = String(d.survivorPatientId ?? ''); const merged = String(d.mergedPatientId ?? ''); const mergeId = String(d.mergeId ?? '');
    if (!survivor || !merged || survivor === merged || !mergeId) return 'IGNORED';
    const at = new Date(env.occurredAt ?? ''); const occurredAt = Number.isNaN(at.getTime()) ? new Date() : at;
    const reg = regKey(registrationId);
    if (await this.prisma.labPatientMerge.findUnique({ where: { registrationId_mergedPatientId: { registrationId: reg, mergedPatientId: merged } } })) return 'IGNORED'; // replay
    await this.prisma.labPatientMerge.create({ data: { id: newId('kx_lpm'), registrationId: reg, labOrgRef: String(env.tenantId ?? d.tenantId ?? ''), survivorPatientId: survivor, mergedPatientId: merged, mergeId, occurredAt } });
    await this.prisma.auditLog.create({ data: { actor: 'lab', action: 'lab.patient_merge_recorded', resource: 'LabPatientMerge', resourceId: mergeId, metadata: { registrationId: reg } } });
    return 'APPLIED';
  }

  /** The survivor of a merged Lab id (follows a chain of merges); the reference itself when it was never merged. */
  async survivorOf(ref: string, registrationId: string | null): Promise<{ ref: string; mergeId: string | null }> {
    let cur = ref; let mergeId: string | null = null;
    for (let hop = 0; hop < 5; hop++) {
      const m = await this.prisma.labPatientMerge.findUnique({ where: { registrationId_mergedPatientId: { registrationId: regKey(registrationId), mergedPatientId: cur } } });
      if (!m) break; cur = m.survivorPatientId; mergeId = m.mergeId;
    }
    return { ref: cur, mergeId };
  }

  /**
   * LabStructuredResultsShared (the only lab event that places values in an account by its reference). With the flag ON and a Kiorly booking of the order:
   * the result goes to the booking's account only; if the reference does not name that account the result is held. Flag OFF or no Kiorly booking: as before.
   */
  async onStructuredResults(d: Record<string, any>, registrationId: string | null): Promise<Outcome> {
    if (!(await this.enabled())) return this.wallet.onStructuredResults(d);
    const { ref, mergeId } = typeof d.patientRef === 'string' ? await this.survivorOf(d.patientRef, registrationId) : { ref: d.patientRef, mergeId: null };
    const data = { ...d, patientRef: ref };
    const booking = d.orderId ? await this.providerOwned.labBooking.findFirst({ where: { OR: [{ partnerOrderId: String(d.orderId) }, { id: String(d.orderId) }] }, select: { sub: true } }) : null;
    if (!booking) return this.wallet.onStructuredResults(data); // not a Kiorly order: the reference is the only routing there is
    const named = await this.namedSubs(String(ref));
    if (named.includes(booking.sub)) return this.wallet.onStructuredResults(data, { onlySub: booking.sub });
    return this.hold(data, booking.sub, registrationId, mergeId, String(d.patientRef ?? ''));
  }

  private async namedSubs(ref: string): Promise<string[]> {
    if (await this.profiles.exists(ref)) return [ref]; // the subject itself when it is a profile sub
    return [...new Set((await this.providerOwned.kiorlyPatientLink.findMany({ where: { kiorlyPatientId: ref, status: 'LINKED' }, select: { sub: true } })).map((l) => l.sub))];
  }

  private async hold(d: Record<string, any>, ownerSub: string, registrationId: string | null, mergeId: string | null, namedRef: string): Promise<Outcome> {
    if (typeof d.reportId !== 'string' || !Number.isInteger(d.reportVersion)) return 'IGNORED';
    const reg = regKey(registrationId);
    const key = { registrationId_reportId_reportVersion: { registrationId: reg, reportId: d.reportId, reportVersion: d.reportVersion } };
    if (await this.prisma.labResultHold.findUnique({ where: key })) return 'APPLIED'; // a replay of a held result is held once
    const labId = String(d.performingLab?.labId ?? d.labId ?? '');
    const h = await this.prisma.labResultHold.create({ data: { id: newId('lrh'), registrationId: reg, labId, orderId: String(d.orderId), reportId: d.reportId, reportVersion: d.reportVersion, kind: 'STRUCTURED', ownerSub, namedRefSha256: sha(namedRef), mergeId, payloadEnc: encryptField(JSON.stringify(d)) } });
    await this.prisma.auditLog.create({ data: { actor: 'lab', action: 'lab.result_held', resource: 'LabResultHold', resourceId: h.id, metadata: { registrationId: reg, orderId: h.orderId, reportId: h.reportId, reportVersion: h.reportVersion, mergeId } } });
    // OPS ALERT (log contract, PHI-free): one structured line per hold, term LAB_RESULT_HELD for a log metric filter; the ops console shows the open count
    this.log.error(JSON.stringify({ event: 'lab_result.held', alert: 'LAB_RESULT_HELD', holdId: h.id, registrationId: reg, reasonCode: h.reasonCode }));
    await this.notifyLab(h.id);
    return 'APPLIED';
  }

  /** Tells the Lab, signed, through its result-delivery-events inbox (contracts 1.42.0; kiorly-lab 30bf1be). The outcome is recorded; ops can send it again. */
  async notifyLab(holdId: string) {
    const h = await this.prisma.labResultHold.findUniqueOrThrow({ where: { id: holdId } });
    const base = { holdId: h.id, labId: h.labId, orderId: h.orderId, reportId: h.reportId, reportVersion: h.reportVersion };
    return h.status === 'HELD'
      ? this.emitDelivery('LabResultDeliveryHeld', h, { ...base, reasonCode: h.reasonCode, ...(h.mergeId ? { mergeId: h.mergeId } : {}), heldAt: h.createdAt.toISOString() })
      : this.emitDelivery('LabResultDeliveryResolved', h, { ...base, resolution: h.status === 'DELIVERED' ? 'DELIVERED_TO_ORDER_ACCOUNT' : 'REJECTED', resolvedAt: (h.decidedAt ?? new Date()).toISOString() });
  }

  /** One contract event to the Lab (validated before it leaves), the outcome recorded on the hold. */
  private async emitDelivery(type: 'LabResultDeliveryHeld' | 'LabResultDeliveryResolved', h: { id: string; registrationId: string }, data: Record<string, unknown>) {
    const envelope = { eventId: `evt_${type === 'LabResultDeliveryHeld' ? 'lrh' : 'lrr'}_${h.id}`, type, aggregateType: 'LabResultDelivery', aggregateId: h.id, target: 'LAB', occurredAt: new Date().toISOString(), data };
    if (!validateEvent(type, envelope).valid) { await this.prisma.labResultHold.update({ where: { id: h.id }, data: { labNotice: 'FAILED', labNoticeError: 'CONTRACT_INVALID' } }); return { labNotice: 'FAILED' as const }; }
    try {
      await this.lab.relayResultDeliveryEvent(envelope, h.registrationId || null);
      await this.prisma.labResultHold.update({ where: { id: h.id }, data: { labNotice: 'SENT', labNoticeError: null } });
      return { labNotice: 'SENT' as const };
    } catch (e) {
      const code = String((e as { code?: string; status?: number }).code ?? (e as { status?: number }).status ?? 'UNREACHABLE').slice(0, 60);
      await this.prisma.labResultHold.update({ where: { id: h.id }, data: { labNotice: 'FAILED', labNoticeError: code } });
      this.log.warn(`lab notice for ${h.id} failed: ${code}`);
      return { labNotice: 'FAILED' as const };
    }
  }

  // ───────── ops review (super admin) ─────────
  private view(h: { id: string; registrationId: string; labId: string; orderId: string; reportId: string; reportVersion: number; mergeId: string | null; reasonCode: string; status: string; labNotice: string; labNoticeError: string | null; decidedBy: string | null; decidedAt: Date | null; note: string | null; createdAt: Date }) {
    return { id: h.id, registrationId: h.registrationId || null, labId: h.labId, orderId: h.orderId, reportId: h.reportId, reportVersion: h.reportVersion, mergeId: h.mergeId, reasonCode: h.reasonCode, status: h.status, labNotice: h.labNotice, labNoticeError: h.labNoticeError, decidedBy: h.decidedBy, decidedAt: h.decidedAt?.toISOString() ?? null, note: h.note, heldAt: h.createdAt.toISOString() };
  }
  async list(status?: string) {
    if (status && !['HELD', 'DELIVERED', 'REJECTED'].includes(status)) throw badRequest('VALIDATION_FAILED', 'status must be HELD, DELIVERED or REJECTED');
    return (await this.prisma.labResultHold.findMany({ where: status ? { status } : {}, orderBy: { createdAt: 'desc' }, take: 200 })).map((h) => this.view(h));
  }
  async openCount() { return { held: await this.prisma.labResultHold.count({ where: { status: 'HELD' } }) }; }

  /** DELIVER places the result in the account that placed the order (never the named one); REJECT places it nowhere. Either way the copy is dropped, audited, and the Lab told. */
  async decide(actor: string, id: string, b: { decision?: unknown; note?: unknown }) {
    const decision = b.decision === 'DELIVER' ? 'DELIVERED' : b.decision === 'REJECT' ? 'REJECTED' : null;
    const note = typeof b.note === 'string' ? b.note.trim().slice(0, 300) : '';
    if (!decision) throw badRequest('VALIDATION_FAILED', 'decision must be DELIVER or REJECT');
    if (note.length < 3) throw badRequest('VALIDATION_FAILED', 'a note of at least 3 characters is required');
    const h = await this.prisma.labResultHold.findUnique({ where: { id } });
    if (!h) throw notFound('HOLD_NOT_FOUND', 'No such held result');
    const claim = await this.prisma.labResultHold.updateMany({ where: { id, status: 'HELD' }, data: { status: decision, decidedBy: actor, decidedAt: new Date(), note } });
    if (!claim.count) throw conflict('HOLD_ALREADY_DECIDED', `This result is already ${h.status}`);
    let placed: Outcome | null = null;
    if (decision === 'DELIVERED' && h.payloadEnc) placed = await this.wallet.onStructuredResults(JSON.parse(decryptField(h.payloadEnc)), { onlySub: h.ownerSub });
    await this.prisma.labResultHold.update({ where: { id }, data: { payloadEnc: null } });
    await this.prisma.auditLog.create({ data: { actor, action: decision === 'DELIVERED' ? 'lab.result_hold_delivered' : 'lab.result_hold_rejected', resource: 'LabResultHold', resourceId: id, metadata: { orderId: h.orderId, reportId: h.reportId, reportVersion: h.reportVersion, placed, note } } });
    const notice = await this.notifyLab(id);
    return { ...this.view(await this.prisma.labResultHold.findUniqueOrThrow({ where: { id } })), placed, labNotice: notice.labNotice };
  }
  async resend(actor: string, id: string) {
    if (!(await this.prisma.labResultHold.findUnique({ where: { id } }))) throw notFound('HOLD_NOT_FOUND', 'No such held result');
    const r = await this.notifyLab(id);
    await this.prisma.auditLog.create({ data: { actor, action: 'lab.result_hold_notice_resent', resource: 'LabResultHold', resourceId: id, metadata: { labNotice: r.labNotice } } });
    return r;
  }
}
