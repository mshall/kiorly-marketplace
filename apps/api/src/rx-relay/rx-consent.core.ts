import { createHash } from 'node:crypto';

/**
 * Consent introspection for a relayed prescription (backlog item 9, 30 Nov 2026). The pharmacy asks Kiorly whether the consent token that travelled with a PrescriptionIssued still holds.
 * Kiorly answers ONLY from what it genuinely knows: it relayed that token to THIS pharmacy (hash match, the pharmacy's own registration), the patient reference is the one relayed, and the patient's
 * PRESCRIPTIONS sharing consent in the vault is still granted. Anything else is a closed refusal; nothing about the patient or the prescription is returned. Pure rules; the controller reads the rows.
 */
export const sha256Hex = (v: string) => createHash('sha256').update(v).digest('hex');
export const consentIntrospectEnabled = (env: NodeJS.ProcessEnv = process.env): boolean => ['1', 'true', 'on'].includes((env.ERX_CONSENT_INTROSPECT ?? '').trim().toLowerCase());

export type IntrospectReason = 'missing' | 'malformed' | 'revoked' | 'expired';
export type IntrospectAnswer = { active: true } | { active: false; reason: IntrospectReason };

export interface IntrospectFacts {
  /** A PrescriptionIssued row relayed to the asking pharmacy whose consent-token hash matches (clinic scoped). */
  relayed: { patientRefSha256: string | null } | null;
  /** The patient reference hash the pharmacy presented. */
  presentedPatientRefSha256: string;
  /** The vault link for that patient at that clinic, and its PRESCRIPTIONS sharing consent (null = no link or no consent row). */
  consentGranted: boolean | null;
}

export function decideIntrospect(f: IntrospectFacts): IntrospectAnswer {
  if (!f.relayed) return { active: false, reason: 'malformed' }; // not a token Kiorly relayed to this pharmacy
  if (f.relayed.patientRefSha256 && f.relayed.patientRefSha256 !== f.presentedPatientRefSha256) return { active: false, reason: 'malformed' }; // right token, wrong patient
  if (f.consentGranted === null) return { active: false, reason: 'missing' }; // no vault link: Kiorly cannot see revocation, so it does not vouch (fail closed)
  return f.consentGranted ? { active: true } : { active: false, reason: 'revoked' };
}
