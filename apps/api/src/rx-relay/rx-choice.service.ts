import { SVC, type ServiceHandles } from '@kiorly/platform/common/ports/service-handles';
import { Inject, Injectable, Logger } from '@nestjs/common';
import { decryptField, encryptField } from '@kiorly/platform/common/crypto';
import { ApiError } from '@kiorly/platform/common/errors';
import { PrismaService } from '@kiorly/platform/prisma/prisma.service';
import { changeVerdict, DATA_SHARED_CODES, EligiblePharmacy, handoffCancelEnvelope, handoffStatus, HandoffStatus, toEligible } from './rx-choice.core';
import { EngagementService } from '@kiorly/platform/engagement/engagement-public';
import { CLINIC_LINK,  type ClinicLinkPort } from '@kiorly/platform/common/clinic-link';
import { choiceDedupeKey, choiceEventId, choiceKindOf, clinicNoticesEnabled, patientNoticesEnabled, pharmacyChosenData, safePharmacyName } from './rx-notices';
import { RxRelayService } from './rx-relay.service';

type Rec = { id: string; clinicId: string; sourceRef: string };
export interface ChoiceView {
  prescription: { recordId: string; state: 'ACTIVE' | 'CANCELLED' | 'SUPERSEDED' };
  eligible: EligiblePharmacy[];
  eligibleUnavailable: boolean;
  chosen: { partnerId: string; pharmacyId: string | null; name: string | null; chosenAt: string; handoff: HandoffStatus } | null;
  canChange: boolean;
  changeBlocked: null | 'RX_ALREADY_DISPENSED' | 'PHARMACY_STATE_UNKNOWN' | 'RX_HANDOFF_PAYLOAD_GONE' | 'RX_NOT_ACTIVE';
  withdrawnPartnerIds: string[];
  dataShared: readonly string[];
}

/**
 * eRx P2-5: the PATIENT chooses the pharmacy for an issued prescription. The choice is a binding (RxPharmacyBinding, source CHOSEN) and everything after it is the relay's normal path:
 * the Clinic's PrescriptionIssued (parked, or arriving later) is delivered to that pharmacy. The patient may change the choice only while NOTHING was dispensed (the previous pharmacy is
 * asked, read only; an answer that is missing means no change). The previous pharmacy is then told the hand-off is cancelled (a PrescriptionCancelled with the patient-request code) and
 * receives nothing more for the prescription; it can never be chosen again for it. No commission, rate or ranking is part of any input or output here.
 */
@Injectable()
export class RxChoiceService {
  private readonly log = new Logger('rx-choice');
  constructor(private readonly prisma: PrismaService, private readonly relay: RxRelayService, @Inject(SVC.pharmacy) private readonly pharmacy: ServiceHandles['pharmacy'], private readonly engagement: EngagementService, @Inject(CLINIC_LINK) private readonly clinic: ClinicLinkPort) {}

  /**
   * The patient is told their choice was recorded and the prescribing doctor is told through the Clinic (contracts 1.23.0). Each is behind its own flag (off by default) and neither can fail the choice:
   * the choice is already committed when this runs. Business name of the pharmacy only; no patient, drug or doctor detail leaves.
   */
  private async announceChoice(sub: string, rec: Rec, target: { partnerId: string; id: string; name?: string | null }, kind: 'CHOSEN' | 'CHANGED') {
    const name = safePharmacyName(target.name);
    if (!name) return;
    if (patientNoticesEnabled()) await this.engagement.notify(sub, { kind: kind === 'CHANGED' ? 'RX_PHARMACY_CHANGED' : 'RX_PHARMACY_CHOSEN', params: { pharmacy: name }, dedupeKey: choiceDedupeKey(rec.id, target.partnerId, target.id, kind) }).catch((e) => this.log.warn(`patient notice not sent: ${String(e).slice(0, 80)}`));
    if (clinicNoticesEnabled()) {
      try { await this.clinic.request({ method: 'POST', path: '/erx/events', clinicId: rec.clinicId, body: { type: 'PrescriptionPharmacyChosen', eventId: choiceEventId(rec.id, target.partnerId, target.id, kind), data: pharmacyChosenData({ clinicId: rec.clinicId, encounterId: rec.sourceRef, kind, pharmacyRef: target.id, pharmacyName: name, now: new Date() }) } }); }
      catch (e) { this.log.warn(`clinic notice not sent: ${String(e).slice(0, 80)}`); }
    }
  }

  private async record(sub: string, recordId: string): Promise<Rec & { rxState: string | null; status: string }> {
    const r = await this.prisma.sharedRecord.findFirst({ where: { id: recordId, sub, kind: 'PRESCRIPTION' }, select: { id: true, clinicId: true, sourceRef: true, rxState: true, status: true } });
    if (!r) throw new ApiError(404, 'RX_NOT_FOUND', 'Prescription not found');
    if (!r.clinicId || !r.sourceRef) throw new ApiError(409, 'RX_NOT_ROUTABLE', 'This prescription cannot be sent to a pharmacy from here');
    return { id: r.id, clinicId: r.clinicId, sourceRef: r.sourceRef, rxState: r.rxState, status: r.status };
  }

  private async eligible(partnerId?: string): Promise<{ list: EligiblePharmacy[]; unavailable: boolean }> {
    try { return { list: toEligible(await this.pharmacy.pharmacies(partnerId)), unavailable: false }; } catch (e) { this.log.warn(`eligible pharmacies unavailable: ${(e as Error).message}`); return { list: [], unavailable: true }; }
  }

  /** Issued rows of the prescription (any target), newest version first. The payload may be gone (dropped on acknowledgement for ops-bound hand-offs, or by retention). */
  private issuedRows(clinicId: string, encounterId: string) {
    return this.prisma.rxRelayDelivery.findMany({ where: { clinicId, encounterId, type: 'PrescriptionIssued' }, orderBy: [{ version: 'desc' }, { seq: 'desc' }] });
  }

  /** Asks the pharmacy the patient would move away from. null = could not learn (fail closed). */
  private async probe(registrationId: string, prescriptionIds: string[]) {
    if (!prescriptionIds.length) return [];
    try { return await this.pharmacy.erxHandoffState(registrationId, prescriptionIds); } catch (e) { this.log.warn(`hand-off state unavailable: ${(e as Error).message}`); return null; }
  }

  private async current(rec: Rec) { return this.prisma.rxPharmacyBinding.findFirst({ where: { clinicId: rec.clinicId, encounterId: rec.sourceRef, status: 'ACTIVE' }, orderBy: { createdAt: 'desc' } }); }

  async view(sub: string, recordId: string): Promise<ChoiceView> {
    const rec = await this.record(sub, recordId);
    const state = rec.status !== 'ACTIVE' ? 'CANCELLED' : rec.rxState === 'CANCELLED' || rec.rxState === 'SUPERSEDED' ? rec.rxState : 'ACTIVE';
    const [{ list, unavailable }, cur, withdrawn] = await Promise.all([this.eligible(), this.current(rec), this.prisma.rxPharmacyBinding.findMany({ where: { clinicId: rec.clinicId, encounterId: rec.sourceRef, status: 'WITHDRAWN' }, select: { registrationId: true } })]);
    let chosen: ChoiceView['chosen'] = null; let canChange = state === 'ACTIVE'; let changeBlocked: ChoiceView['changeBlocked'] = state === 'ACTIVE' ? null : 'RX_NOT_ACTIVE';
    if (cur) {
      const rows = await this.issuedRows(rec.clinicId, rec.sourceRef);
      const forChosen = rows.filter((r) => r.registrationId === cur.registrationId);
      const latestVersion = forChosen[0]?.version;
      chosen = { partnerId: cur.registrationId, pharmacyId: cur.pharmacyId, name: list.find((p) => p.partnerId === cur.registrationId && p.id === cur.pharmacyId)?.name ?? null, chosenAt: cur.createdAt.toISOString(), handoff: handoffStatus(forChosen.filter((r) => r.version === latestVersion)) };
      if (canChange) {
        const sent = [...new Set(forChosen.filter((r) => r.status === 'SENT').map((r) => r.prescriptionId))];
        const verdict = changeVerdict(await this.probe(cur.registrationId, sent));
        if (!verdict.ok) { canChange = false; changeBlocked = verdict.code; }
        else if (sent.length && !rows.some((r) => !!r.envelopeEnc)) { canChange = false; changeBlocked = 'RX_HANDOFF_PAYLOAD_GONE'; }
      }
    }
    return { prescription: { recordId: rec.id, state }, eligible: list, eligibleUnavailable: unavailable, chosen, canChange, changeBlocked, withdrawnPartnerIds: withdrawn.map((w) => w.registrationId), dataShared: DATA_SHARED_CODES };
  }

  async choose(sub: string, recordId: string, i: { partnerId: string; pharmacyId: string; acknowledgedShare: boolean }): Promise<{ changed: boolean; unchanged: boolean; previousNotified: boolean; released: number }> {
    if (i.acknowledgedShare !== true) throw new ApiError(400, 'SHARE_ACK_REQUIRED', 'The patient must confirm what is shared before the prescription is sent');
    const rec = await this.record(sub, recordId);
    if (rec.status !== 'ACTIVE' || rec.rxState === 'CANCELLED') throw new ApiError(409, 'RX_CANCELLED', 'This prescription was withdrawn');
    if (rec.rxState === 'SUPERSEDED') throw new ApiError(409, 'RX_SUPERSEDED', 'This prescription was replaced by a newer version');
    const { list, unavailable } = await this.eligible(i.partnerId);
    if (unavailable) throw new ApiError(503, 'PHARMACY_SYSTEM_BUSY', 'Pharmacy system busy, try again shortly', { retryable: true });
    const target = list.find((p) => p.id === i.pharmacyId && p.partnerId === i.partnerId);
    if (!target) throw new ApiError(409, 'PHARMACY_NOT_ELIGIBLE', 'That pharmacy is not available for prescriptions');
    const encounterId = rec.sourceRef;
    const prior = await this.prisma.rxPharmacyBinding.findMany({ where: { clinicId: rec.clinicId, encounterId } });
    if (prior.some((b) => b.registrationId === target.partnerId && b.status === 'WITHDRAWN')) throw new ApiError(409, 'RX_PHARMACY_WITHDRAWN', 'This prescription was already withdrawn from that pharmacy; ask your clinic to issue it again to choose it');
    const cur = prior.find((b) => b.status === 'ACTIVE');
    if (cur && cur.registrationId === target.partnerId) {
      if (cur.pharmacyId === target.id) return { changed: false, unchanged: true, previousNotified: false, released: 0 };
      throw new ApiError(409, 'RX_CHANGE_WITHIN_SAME_PARTNER', 'The prescription is already with that pharmacy company; ask the pharmacy to transfer it');
    }
    if (!cur) {
      const r = await this.relay.bind({ clinicId: rec.clinicId, encounterId, registrationId: target.partnerId, source: 'CHOSEN', actor: sub, pharmacyId: target.id, sub });
      await this.prisma.auditLog.create({ data: { actor: sub, action: 'rx_relay.patient_choice', resource: 'SharedRecord', resourceId: rec.id, metadata: { registrationId: target.partnerId, pharmacyId: target.id, first: true } } });
      await this.announceChoice(sub, rec, target, choiceKindOf(true, false));
      return { changed: true, unchanged: false, previousNotified: false, released: r.released };
    }

    // ── change of pharmacy: only while nothing was dispensed, and only if we can still hand the same signed content to the new one ──
    const rows = await this.issuedRows(rec.clinicId, encounterId);
    const toPrev = rows.filter((r) => r.registrationId === cur.registrationId);
    const sentPrev = toPrev.filter((r) => r.status === 'SENT');
    const verdict = changeVerdict(await this.probe(cur.registrationId, [...new Set(sentPrev.map((r) => r.prescriptionId))]));
    if (!verdict.ok) throw new ApiError(verdict.code === 'RX_ALREADY_DISPENSED' ? 409 : 503, verdict.code, verdict.code === 'RX_ALREADY_DISPENSED' ? 'Part of this prescription was already dispensed, so the pharmacy can no longer be changed' : 'We could not confirm with the current pharmacy that nothing was dispensed; try again shortly');
    const source = rows.find((r) => !!r.envelopeEnc && r.version === rows[0]!.version) ?? null;
    if (rows.length && !source) throw new ApiError(409, 'RX_HANDOFF_PAYLOAD_GONE', 'The prescription content is no longer held here; ask your clinic to send it again');
    const srcEnv = source ? (JSON.parse(decryptField(source.envelopeEnc!)) as { data?: Record<string, unknown> }) : null;
    const patientRef = typeof srcEnv?.data?.patientRef === 'string' ? (srcEnv.data.patientRef as string) : null;
    const latestSent = sentPrev[0] ?? null; // newest version the previous pharmacy acknowledged
    if (latestSent && !patientRef) throw new ApiError(409, 'RX_HANDOFF_PAYLOAD_GONE', 'The prescription content is no longer held here; ask your clinic to send it again');

    const now = new Date();
    await this.prisma.$transaction(async (tx) => {
      await tx.rxPharmacyBinding.update({ where: { id: cur.id }, data: { status: 'WITHDRAWN', withdrawnAt: now } });
      await tx.rxPharmacyBinding.create({ data: { clinicId: rec.clinicId, encounterId, registrationId: target.partnerId, source: 'CHOSEN', createdBy: sub, sub, pharmacyId: target.id } });
      // not yet delivered to the old pharmacy: it will never be (and never needs a cancellation)
      await tx.rxRelayDelivery.updateMany({ where: { clinicId: rec.clinicId, encounterId, registrationId: cur.registrationId, type: 'PrescriptionIssued', status: { in: ['PENDING', 'FAILED', 'SENDING', 'DEAD'] } }, data: { status: 'SKIPPED', reason: 'PHARMACY_CHANGED' } });
      if (latestSent) {
        const env = handoffCancelEnvelope({ clinicId: rec.clinicId, encounterId, prescriptionId: latestSent.prescriptionId, version: latestSent.version, patientRef: patientRef!, registrationId: cur.registrationId, now });
        const json = JSON.stringify(env);
        await tx.rxRelayDelivery.createMany({ data: [{ eventId: env.eventId, targetKey: cur.registrationId, registrationId: cur.registrationId, type: 'PrescriptionCancelled', clinicId: rec.clinicId, encounterId, prescriptionId: latestSent.prescriptionId, version: latestSent.version, status: 'PENDING', reason: 'PHARMACY_CHANGED_BY_PATIENT', envelopeEnc: encryptField(json), envelopeSha256: (await import('node:crypto')).createHash('sha256').update(json).digest('hex'), occurredAt: now }], skipDuplicates: true });
      }
      if (source) {
        await tx.rxRelayDelivery.createMany({ data: [{ eventId: source.eventId, targetKey: target.partnerId, registrationId: target.partnerId, type: source.type, clinicId: source.clinicId, encounterId: source.encounterId, prescriptionId: source.prescriptionId, version: source.version, status: 'PENDING', reason: null, envelopeEnc: source.envelopeEnc, envelopeSha256: source.envelopeSha256, consentTokenSha256: source.consentTokenSha256, patientRefSha256: source.patientRefSha256, occurredAt: source.occurredAt }], skipDuplicates: true });
      }
      await tx.auditLog.create({ data: { actor: sub, action: 'rx_relay.patient_choice', resource: 'SharedRecord', resourceId: rec.id, metadata: { from: cur.registrationId, to: target.partnerId, pharmacyId: target.id, previousNotified: !!latestSent } } });
    });
    const released = await this.relay.releaseParked(rec.clinicId, encounterId);
    await this.announceChoice(sub, rec, target, choiceKindOf(true, true));
    return { changed: true, unchanged: false, previousNotified: !!latestSent, released };
  }
}
