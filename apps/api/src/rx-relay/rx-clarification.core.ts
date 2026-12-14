/**
 * Depth Master 06.06 (contracts 1.87.0): pure rules for the pharmacy clarification round trip. A pharmacy asks the prescriber to clarify an issued prescription; the
 * Clinic answers with a closed outcome. Ids, closed codes and times only: no free text, no drug names, no patient data. The relay never reshapes anything beyond
 * the one authoritative field it owns: `pharmacyRef` is the authenticated pharmacy registration, whatever the sender wrote.
 */
export const CLARIFICATION_REASONS = ['ILLEGIBLE_OR_INCOMPLETE', 'DOSE_OR_QUANTITY_QUERY', 'INTERACTION_OR_SAFETY_QUERY', 'NOT_AVAILABLE_ALTERNATIVE_NEEDED', 'OTHER'] as const;

export interface ClarificationRequest { clarificationId: string; prescriptionId: string; encounterId: string; clinicId: string; pharmacyRef: string; version: number; reasonCode: (typeof CLARIFICATION_REASONS)[number]; requestedAt: string }

const ID = (v: unknown, max = 200): v is string => typeof v === 'string' && v.length > 0 && v.length <= max;

export function parseClarificationRequest(data: unknown, authenticatedRegistrationId: string): { ok: true; req: ClarificationRequest } | { ok: false; code: string } {
  if (!data || typeof data !== 'object' || Array.isArray(data)) return { ok: false, code: 'DATA_REQUIRED' };
  const d = data as Record<string, unknown>;
  if (!ID(d.clarificationId, 120)) return { ok: false, code: 'CLARIFICATION_ID_REQUIRED' };
  if (!ID(d.prescriptionId)) return { ok: false, code: 'PRESCRIPTION_ID_REQUIRED' };
  if (!ID(d.clinicId)) return { ok: false, code: 'CLINIC_ID_REQUIRED' };
  if (typeof d.reasonCode !== 'string' || !(CLARIFICATION_REASONS as readonly string[]).includes(d.reasonCode)) return { ok: false, code: 'REASON_NOT_ALLOWED' };
  const at = typeof d.requestedAt === 'string' ? new Date(d.requestedAt) : null;
  if (!at || Number.isNaN(at.getTime())) return { ok: false, code: 'REQUESTED_AT_REQUIRED' };
  const m = /^(.*):v(\d{1,4})$/.exec(d.prescriptionId);
  const encounterId = m ? m[1]! : d.prescriptionId;
  const version = Number.isInteger(d.version) && (d.version as number) >= 1 && (d.version as number) <= 9999 ? (d.version as number) : m ? Number(m[2]) : 1;
  return { ok: true, req: { clarificationId: d.clarificationId, prescriptionId: d.prescriptionId, encounterId, clinicId: d.clinicId, pharmacyRef: authenticatedRegistrationId, version, reasonCode: d.reasonCode as ClarificationRequest['reasonCode'], requestedAt: at.toISOString() } };
}

/** The contract data sent on to the Clinic: exactly the closed fields. */
export function clarificationRequestData(r: ClarificationRequest): Record<string, unknown> {
  return { clarificationId: r.clarificationId, prescriptionId: r.prescriptionId, encounterId: r.encounterId, clinicId: r.clinicId, pharmacyRef: r.pharmacyRef, version: r.version, reasonCode: r.reasonCode, requestedAt: r.requestedAt, aggregateType: 'Prescription', aggregateId: r.prescriptionId };
}
