import { createHash } from 'node:crypto';

/**
 * eRx notices (founder request 30 Nov 2026): the patient is told when the Clinic cancelled or replaced a prescription and when their pharmacy choice was recorded or changed;
 * the prescribing doctor is told (through the Clinic) about the patient's choice. Both are OFF unless their flag is on, so nothing new is sent while the capability is not live.
 * Pure helpers here; the senders are `RecordsService.onRxLifecycle` (patient, lifecycle) and `RxChoiceService` (patient and doctor, choice).
 */
export { clinicNoticesEnabled, patientNoticesEnabled } from '@kiorly/platform/common/erx-flags';

/** Business name only: trimmed, single line, bounded. Anything else about the pharmacy is never put in a message. */
export function safePharmacyName(name: string | null | undefined): string | null {
  const n = (name ?? '').replace(/[\r\n\t]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 120);
  return n.length >= 2 ? n : null;
}

/** The notice the patient gets for a choice: the first choice, or a change from a previous pharmacy. */
export const choiceKindOf = (changed: boolean, hadPrevious: boolean): 'CHOSEN' | 'CHANGED' => (changed && hadPrevious ? 'CHANGED' : 'CHOSEN');

/** One notice per (record, pharmacy, kind): choosing the same pharmacy twice, or a retried request, never sends twice. */
export const choiceDedupeKey = (recordId: string, registrationId: string, pharmacyId: string, kind: 'CHOSEN' | 'CHANGED') => `RX_CHOICE:${recordId}:${registrationId}:${pharmacyId}:${kind}`;
/** Deterministic event id so the Clinic can de-duplicate. */
export const choiceEventId = (recordId: string, registrationId: string, pharmacyId: string, kind: string) => `kxch_${createHash('sha256').update(`${recordId}|${registrationId}|${pharmacyId}|${kind}`).digest('hex').slice(0, 24)}`;

export interface PharmacyChosenData {
  prescriptionId: string; encounterId: string; clinicId: string; choiceKind: 'CHOSEN' | 'CHANGED'; pharmacyRef: string; pharmacyName: string; chosenAt: string;
  aggregateType: 'Prescription'; aggregateId: string;
}
/** The contract 1.23.0 event data. Ids, closed kind, business name and a time: nothing else. */
export function pharmacyChosenData(i: { clinicId: string; encounterId: string; kind: 'CHOSEN' | 'CHANGED'; pharmacyRef: string; pharmacyName: string; now: Date }): PharmacyChosenData {
  return { prescriptionId: i.encounterId, encounterId: i.encounterId, clinicId: i.clinicId, choiceKind: i.kind, pharmacyRef: i.pharmacyRef, pharmacyName: i.pharmacyName, chosenAt: i.now.toISOString(), aggregateType: 'Prescription', aggregateId: i.encounterId };
}
