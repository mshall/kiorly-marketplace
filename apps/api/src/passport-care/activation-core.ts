/**
 * Activation without repeat registration (PASSPORT_SCALE_01 s25). A verified Passport session plus the profile fields the patient already approved are reused; only what is
 * MISSING is asked. Marketplace terms are explicit and separate from communication choices. Opting out later never deletes local care. Pure rules.
 */
export const MARKETPLACE_TERMS_VERSION = 'marketplace-patient-terms-2026-12';
export const REQUIRED_PROFILE_FIELDS = ['fullName', 'dateOfBirth', 'mobile'] as const;
export const OPTIONAL_PROFILE_FIELDS = ['email', 'district'] as const;
export const CHANNELS = ['SMS', 'WHATSAPP', 'EMAIL', 'PUSH'] as const;
export type Channel = (typeof CHANNELS)[number];
export type CommunicationChoices = { transactional: Channel[]; promotional: Channel[] };

export type Prefill = { approved: Record<string, string>; missing: string[]; reused: string[] };
/** Reuse fields the patient approved for the Marketplace purpose; list the rest as missing. A field approved only for another purpose is NOT reused (purpose limitation). */
export function planPrefill(profile: Record<string, { value: string; purposes: string[] } | undefined>): Prefill {
  const approved: Record<string, string> = {}, reused: string[] = [], missing: string[] = [];
  for (const f of REQUIRED_PROFILE_FIELDS) {
    const p = profile[f];
    if (p?.value && p.purposes.includes('MARKETPLACE')) { approved[f] = p.value; reused.push(f); } else missing.push(f);
  }
  return { approved, missing, reused };
}
export type ActivationInput = { sessionVerified: boolean; termsVersionAccepted: string | null; supplied: Record<string, string>; prefill: Prefill; communications: CommunicationChoices | null };
export type ActivationDecision = { ok: true; profile: Record<string, string> } | { ok: false; code: 'SESSION_NOT_VERIFIED' | 'TERMS_NOT_ACCEPTED' | 'TERMS_OUTDATED' | 'MISSING_FIELDS' | 'COMMUNICATION_CHOICES_REQUIRED'; missing?: string[] };
export function decideActivation(i: ActivationInput): ActivationDecision {
  if (!i.sessionVerified) return { ok: false, code: 'SESSION_NOT_VERIFIED' };
  if (!i.termsVersionAccepted) return { ok: false, code: 'TERMS_NOT_ACCEPTED' };
  if (i.termsVersionAccepted !== MARKETPLACE_TERMS_VERSION) return { ok: false, code: 'TERMS_OUTDATED' };
  const profile = { ...i.prefill.approved, ...Object.fromEntries(Object.entries(i.supplied).filter(([k, v]) => i.prefill.missing.includes(k) && v?.trim())) };
  const missing = REQUIRED_PROFILE_FIELDS.filter((f) => !profile[f]);
  if (missing.length) return { ok: false, code: 'MISSING_FIELDS', missing: [...missing] };
  if (!i.communications) return { ok: false, code: 'COMMUNICATION_CHOICES_REQUIRED' }; // promotion is never implied by the terms
  return { ok: true, profile };
}
/** Terms upgrade: an accepted older version keeps local care working and blocks only NEW marketplace use until the new version is accepted. */
export type Standing = 'ACTIVE' | 'TERMS_UPGRADE_REQUIRED' | 'DECLINED' | 'OPTED_OUT' | 'NONE';
export function standing(o: { acceptedVersion: string | null; declinedAt: Date | null; optedOutAt: Date | null }): Standing {
  if (o.optedOutAt) return 'OPTED_OUT';
  if (o.declinedAt && !o.acceptedVersion) return 'DECLINED';
  if (!o.acceptedVersion) return 'NONE';
  return o.acceptedVersion === MARKETPLACE_TERMS_VERSION ? 'ACTIVE' : 'TERMS_UPGRADE_REQUIRED';
}
/** What may happen for this patient: opt-out and declined terms stop marketplace discovery and promotion only; care already local and existing bookings are untouched. */
export const mayUseMarketplace = (s: Standing) => s === 'ACTIVE';
export const mayReceivePromotion = (s: Standing, c: CommunicationChoices | null, ch: Channel) => s === 'ACTIVE' && !!c?.promotional.includes(ch);
export const localCareAffectedByOptOut = false as const;

/** A relationship records the channel and origin PER EVENT, so a prior direct customer who books through the Marketplace keeps the direct history (no reclassification). */
export type RelationshipEvent = { at: Date; origin: 'PROVIDER_ORIGINATED' | 'MARKETPLACE_ORIGINATED' | 'PATIENT_INITIATED_CROSS_PROVIDER'; providerOrgId: string };
export const originOfNewBooking = (priorEvents: RelationshipEvent[], providerOrgId: string, viaMarketplace: boolean): RelationshipEvent['origin'] =>
  viaMarketplace ? 'MARKETPLACE_ORIGINATED' : priorEvents.some((e) => e.providerOrgId === providerOrgId) ? 'PROVIDER_ORIGINATED' : 'PATIENT_INITIATED_CROSS_PROVIDER';
/** Competitor promotion: a provider's page, receipt, booking confirmation or message never shows another provider. Promotion needs the patient's promotional choice AND an active standing. */
export const mayShowCompetitor = (ctx: 'PROVIDER_PAGE' | 'BOOKING_CONFIRMATION' | 'MARKETPLACE_SEARCH' | 'PATIENT_COMPARISON') => ctx === 'MARKETPLACE_SEARCH' || ctx === 'PATIENT_COMPARISON';
