/**
 * PASSPORT V3 section 08: Marketplace activation and continuity. PURE.
 * Activation is per region AND per service. Participation is a person's own choice (never automatic). Direct care never depends on it.
 * The checkout functions model the failure cases a booking must survive; they decide, the owning booking and payment services persist. They hold no money and write nothing.
 */
import { evaluateModule, type ConfigDoc, type EvalContext, type MarketMode, type ModuleRule } from './visibility-core';
import { seal } from './config-core';
import type { ModeResolver } from './preview-core';

/** FIXTURE ONLY (TEST): the Egyptian overlay of the brief. Doctors and dental active, laboratory invite only, imaging/pharmacy/nursing coming soon, a second district entirely unavailable, UAE and Saudi hidden. */
export const EG_OVERLAY_RULES: ModuleRule[] = [
  { id: 'eg-doctor-nasr', module: 'DISCOVER', visibility: 'ACTIVE', scope: { env: 'test', country: 'EG', vertical: 'doctor', district: 'nasr-city' } },
  { id: 'eg-dental-nasr', module: 'DISCOVER', visibility: 'ACTIVE', scope: { env: 'test', country: 'EG', vertical: 'dental', district: 'nasr-city' } },
  { id: 'eg-lab-nasr', module: 'DISCOVER', visibility: 'INVITE_ONLY', scope: { env: 'test', country: 'EG', vertical: 'lab', district: 'nasr-city' } },
  { id: 'eg-imaging-soon', module: 'DISCOVER', visibility: 'COMING_SOON', scope: { env: 'test', country: 'EG', vertical: 'imaging' } },
  { id: 'eg-pharmacy-soon', module: 'DISCOVER', visibility: 'COMING_SOON', scope: { env: 'test', country: 'EG', vertical: 'pharmacy' } },
  { id: 'eg-nursing-soon', module: 'DISCOVER', visibility: 'COMING_SOON', scope: { env: 'test', country: 'EG', vertical: 'nursing' } },
  { id: 'eg-maadi-unavailable', module: 'DISCOVER', visibility: 'HIDDEN', scope: { env: 'test', country: 'EG', district: 'maadi' } },
  { id: 'ae-hidden', module: 'DISCOVER', visibility: 'HIDDEN', scope: { env: 'test', country: 'AE' } },
  { id: 'sa-hidden', module: 'DISCOVER', visibility: 'HIDDEN', scope: { env: 'test', country: 'SA' } },
  // Pay is a commerce module: open only where discovery commerce is open; direct payments of a provider's own invoices are not governed here.
  { id: 'eg-pay-nasr', module: 'PAY', visibility: 'ACTIVE', scope: { env: 'test', country: 'EG', district: 'nasr-city' } },
];
export const egOverlayConfig = (version: number, now: Date, ttlHours = 24): ConfigDoc =>
  seal({ schema: 1, version, env: 'test', issuedAt: now.toISOString(), effectiveAt: now.toISOString(), expiresAt: new Date(now.getTime() + ttlHours * 3_600_000).toISOString(), rules: EG_OVERLAY_RULES, kill: null });
export const egOverlayModes: ModeResolver = (country, vertical, district): MarketMode => {
  if (country !== 'EG') return country === 'SA' ? 'SHADOW' : 'DISABLED';
  if (district === 'maadi') return 'DISABLED';
  if (vertical === 'doctor' || vertical === 'dental') return 'SOFT_LAUNCH';
  if (vertical === 'lab') return 'INVITE_ONLY';
  return 'DISABLED';
};

// ───────────── participation: the person chooses; nobody is enrolled for them ─────────────
export type Participation = 'NOT_ASKED' | 'TERMS_SHOWN' | 'OPTED_IN' | 'DECLINED' | 'WITHDRAWN';
export interface OptInInput {
  decisionAllowsParticipation: boolean; identityVerified: boolean; basis: 'USER_CHOICE' | 'AUTOMATIC' | 'IMPORT' | 'PASSPORT_ACTIVATION';
  termsVersionShown: string | null; termsVersionAccepted: string | null; currentTermsVersion: string;
  requiredFields: string[]; onProfile: string[]; supplied: string[];
  actingFor?: { delegationActive: boolean; consentCoversMarketplace: boolean } | null;
}
export function optIn(i: OptInInput): { ok: boolean; errors: string[]; missingFields: string[]; next: Participation } {
  const errors: string[] = [];
  if (i.basis !== 'USER_CHOICE') errors.push('AUTO_ENROLMENT_FORBIDDEN');
  if (!i.decisionAllowsParticipation) errors.push('NOT_AVAILABLE_IN_THIS_REGION_OR_SERVICE');
  if (!i.identityVerified) errors.push('VERIFIED_IDENTITY_REQUIRED');
  if (i.termsVersionShown !== i.currentTermsVersion) errors.push('CURRENT_TERMS_MUST_BE_SHOWN_FIRST');
  else if (i.termsVersionAccepted !== i.currentTermsVersion) errors.push('CURRENT_TERMS_NOT_ACCEPTED');
  if (i.actingFor && !(i.actingFor.delegationActive && i.actingFor.consentCoversMarketplace)) errors.push('DELEGATION_OR_CONSENT_NOT_VALID_FOR_MARKETPLACE');
  // Only fields missing from the verified profile are requested.
  const missingFields = i.requiredFields.filter((f) => !i.onProfile.includes(f) && !i.supplied.includes(f));
  if (missingFields.length) errors.push('MISSING_FIELDS');
  const ok = errors.length === 0;
  return { ok, errors, missingFields, next: ok ? 'OPTED_IN' : i.termsVersionShown === i.currentTermsVersion ? 'TERMS_SHOWN' : 'NOT_ASKED' };
}
const EDGES: Record<Participation, Participation[]> = { NOT_ASKED: ['TERMS_SHOWN'], TERMS_SHOWN: ['OPTED_IN', 'DECLINED'], OPTED_IN: ['WITHDRAWN'], DECLINED: ['TERMS_SHOWN'], WITHDRAWN: ['TERMS_SHOWN'] };
export const participationMove = (from: Participation, to: Participation): { ok: boolean; reason?: string } => (EDGES[from].includes(to) ? { ok: true } : { ok: false, reason: `ILLEGAL_${from}_TO_${to}` });
/** Refusing, withdrawing or never deciding changes nothing about direct appointments, records, receipts or payment of own invoices. */
export const directCareAfter = (_p: Participation): { appointments: true; records: true; receipts: true; payInvoices: true } => ({ appointments: true, records: true, receipts: true, payInvoices: true });
/** A provider listing is published only by that provider's own recorded consent; participation of patients never publishes anything. */
export const mayPublishListing = (consent: { providerConsentRecorded: boolean; approvedListing: boolean }): boolean => consent.providerConsentRecorded && consent.approvedListing;

export interface ReservationSource { source: 'DIRECT' | 'DISCOVER'; agreementVersion: string | null; configVersion: number | null }
export function reservationSource(source: ReservationSource['source'], agreementVersion: string | null, configVersion: number | null): ReservationSource {
  if (source === 'DISCOVER' && !agreementVersion) throw new Error('AGREEMENT_VERSION_REQUIRED_FOR_DISCOVER_RESERVATION');
  return { source, agreementVersion: source === 'DISCOVER' ? agreementVersion : null, configVersion };
}
/** Historic direct relationships are never converted into commissions: only a first reservation sourced from Discover after the person opted in can earn one. */
export const commissionEligible = (r: { source: 'DIRECT' | 'DISCOVER'; agreementVersion: string | null; optedInAt: Date | null; bookedAt: Date; priorDirectRelationship: boolean }): { eligible: boolean; reason: string } => {
  if (r.source !== 'DISCOVER') return { eligible: false, reason: 'DIRECT_BOOKING' };
  if (r.priorDirectRelationship) return { eligible: false, reason: 'HISTORIC_DIRECT_RELATIONSHIP' };
  if (!r.agreementVersion) return { eligible: false, reason: 'NO_AGREEMENT_RECORDED' };
  if (!r.optedInAt || r.optedInAt > r.bookedAt) return { eligible: false, reason: 'NO_OPT_IN_BEFORE_BOOKING' };
  return { eligible: true, reason: 'NEW_RELATIONSHIP_FROM_DISCOVER' };
};

// ───────────── checkout: the five failure cases ─────────────
export type CheckoutState = 'HELD' | 'PAYMENT_PENDING' | 'CONFIRMED' | 'EXPIRED' | 'REQUOTE_REQUIRED' | 'BLOCKED_NEW_COMMERCE' | 'REFUND_DUE' | 'PROVIDER_CANCELLED_SUPPORT';
export interface Checkout {
  id: string; slotId: string; source: 'PORTAL' | 'DISCOVER'; state: CheckoutState; priceVersion: number; quotedMinor: number; eligibilityVersion: number;
  paymentCaptured: boolean; capturedMinor: number; holdExpiresAt: Date; seenCallbacks: string[]; draftPreserved: true; log: string[];
}
export const newCheckout = (id: string, slotId: string, source: Checkout['source'], priceVersion: number, quotedMinor: number, eligibilityVersion: number, holdExpiresAt: Date): Checkout =>
  ({ id, slotId, source, state: 'HELD', priceVersion, quotedMinor, eligibilityVersion, paymentCaptured: false, capturedMinor: 0, holdExpiresAt, seenCallbacks: [], draftPreserved: true, log: ['HELD'] });

/** Atomic first-claim-wins for one slot, shared by the provider portal and Discover. The loser gets alternatives, never a silent double booking. */
export class SlotBook {
  private owner = new Map<string, { id: string; source: Checkout['source'] }>();
  claim(slotId: string, id: string, source: Checkout['source']): { won: boolean; heldBy?: string; offerAlternatives: boolean } {
    const o = this.owner.get(slotId);
    if (!o || o.id === id) { this.owner.set(slotId, { id, source }); return { won: true, offerAlternatives: false }; }
    return { won: false, heldBy: o.source, offerAlternatives: true };
  }
  release(slotId: string, id: string): boolean { const o = this.owner.get(slotId); if (o?.id === id) { this.owner.delete(slotId); return true; } return false; }
  ownerOf(slotId: string): string | null { return this.owner.get(slotId)?.id ?? null; }
}

const note = (c: Checkout, s: string): Checkout => ({ ...c, log: [...c.log, s] });
/** Price or eligibility changed while the person was in checkout: nothing is charged at the old price; the person must accept the new quote. */
export function onQuoteChange(c: Checkout, cur: { priceVersion: number; priceMinor: number; eligibilityVersion: number; eligible: boolean }): Checkout {
  if (c.state === 'CONFIRMED' || c.paymentCaptured) return note(c, 'QUOTE_CHANGE_IGNORED_ALREADY_PAID_OR_CONFIRMED');
  if (!cur.eligible) return note({ ...c, state: 'BLOCKED_NEW_COMMERCE' }, 'ELIGIBILITY_LOST_BEFORE_PAYMENT');
  if (cur.priceVersion !== c.priceVersion || cur.priceMinor !== c.quotedMinor || cur.eligibilityVersion !== c.eligibilityVersion) return note({ ...c, state: 'REQUOTE_REQUIRED' }, 'REQUOTE_BEFORE_ANY_CHARGE');
  return c;
}
export function acceptNewQuote(c: Checkout, q: { priceVersion: number; priceMinor: number; eligibilityVersion: number }): Checkout {
  return c.state !== 'REQUOTE_REQUIRED' ? c : note({ ...c, state: 'HELD', priceVersion: q.priceVersion, quotedMinor: q.priceMinor, eligibilityVersion: q.eligibilityVersion }, 'NEW_QUOTE_ACCEPTED_BY_PERSON');
}
export function startPayment(c: Checkout, now: Date, newCommerceAllowed: boolean): Checkout {
  if (c.state !== 'HELD') return note(c, `PAYMENT_NOT_STARTED_FROM_${c.state}`);
  if (now > c.holdExpiresAt) return note({ ...c, state: 'EXPIRED' }, 'HOLD_EXPIRED_BEFORE_PAYMENT');
  if (!newCommerceAllowed) return note({ ...c, state: 'BLOCKED_NEW_COMMERCE' }, 'NEW_COMMERCE_STOPPED_BEFORE_PAYMENT');
  return note({ ...c, state: 'PAYMENT_PENDING' }, 'PAYMENT_PENDING');
}
/** A payment provider callback, possibly late, duplicated or after a pause or rollback. Money received is never left without an outcome. */
export function onPaymentCallback(c: Checkout, cb: { key: string; status: 'SUCCEEDED' | 'FAILED'; amountMinor: number; at: Date }, w: { slotStillMine: boolean; slotFreeNow: boolean; newCommerceAllowed: boolean }): Checkout {
  if (c.seenCallbacks.includes(cb.key)) return note(c, 'DUPLICATE_CALLBACK_IGNORED');
  const seen = { ...c, seenCallbacks: [...c.seenCallbacks, cb.key] };
  if (cb.status === 'FAILED') return note({ ...seen, state: c.state === 'PAYMENT_PENDING' ? 'HELD' : c.state }, 'PAYMENT_FAILED_NOTHING_CAPTURED');
  const paid = { ...seen, paymentCaptured: true, capturedMinor: cb.amountMinor };
  if (c.state === 'CONFIRMED') return note(paid, 'LATE_SUCCESS_ON_CONFIRMED_RECORDED');
  const inTime = cb.at <= c.holdExpiresAt;
  // A payment that started while the hold was live and the slot is still ours is an obligation, even if Discover was paused or rolled back meanwhile.
  if (c.state === 'PAYMENT_PENDING' && ((inTime && w.slotStillMine) || w.slotFreeNow)) return note({ ...paid, state: 'CONFIRMED' }, inTime ? 'CONFIRMED_ON_CALLBACK' : 'CONFIRMED_LATE_CALLBACK_SLOT_STILL_FREE');
  if (c.state === 'HELD' || c.state === 'REQUOTE_REQUIRED' || c.state === 'BLOCKED_NEW_COMMERCE' || c.state === 'EXPIRED' || c.state === 'PAYMENT_PENDING') return note({ ...paid, state: 'REFUND_DUE' }, 'SLOT_LOST_OR_COMMERCE_CLOSED_FULL_REFUND_DUE');
  return note(paid, 'CALLBACK_RECORDED');
}
export const tickExpiry = (c: Checkout, now: Date): Checkout => (c.state === 'HELD' && now > c.holdExpiresAt ? note({ ...c, state: 'EXPIRED' }, 'HOLD_EXPIRED') : c);
/** Provider suspended: confirmed appointments stay with reschedule and refund support; nothing is silently cancelled; new bookings stop. */
export function onProviderSuspended(c: Checkout): Checkout & { support: 'RESCHEDULE_AND_REFUND_OPTIONS' | 'NONE' } {
  if (c.state === 'CONFIRMED') return { ...note({ ...c, state: 'PROVIDER_CANCELLED_SUPPORT' }, 'PROVIDER_SUSPENDED_PATIENT_OFFERED_RESCHEDULE_OR_REFUND'), support: 'RESCHEDULE_AND_REFUND_OPTIONS' };
  if (c.paymentCaptured) return { ...note({ ...c, state: 'REFUND_DUE' }, 'PROVIDER_SUSPENDED_PAID_NOT_CONFIRMED_REFUND'), support: 'RESCHEDULE_AND_REFUND_OPTIONS' };
  return { ...note({ ...c, state: 'BLOCKED_NEW_COMMERCE' }, 'PROVIDER_SUSPENDED_BEFORE_PAYMENT'), support: 'NONE' };
}
/** Configuration moved to a more restrictive state (pause, rollback, kill) during a checkout. */
export function onVisibilityRollback(c: Checkout, newCommerceAllowed: boolean): Checkout & { safeReturn: 'HOME_OR_EXISTING_APPOINTMENTS' | null } {
  if (newCommerceAllowed) return { ...c, safeReturn: null };
  if (c.state === 'CONFIRMED' || c.paymentCaptured || c.state === 'PAYMENT_PENDING') return { ...note(c, 'IN_FLIGHT_OBLIGATION_CONTINUES'), safeReturn: null };
  return { ...note({ ...c, state: 'BLOCKED_NEW_COMMERCE' }, 'NEW_COMMERCE_STOPPED_DRAFT_KEPT'), safeReturn: 'HOME_OR_EXISTING_APPOINTMENTS' };
}

// ───────────── pause: stop acquisition, keep every obligation ─────────────
export const PAUSE_PRESERVES = ['CONFIRMED_APPOINTMENTS', 'RESCHEDULING', 'STATEMENTS', 'REFUNDS', 'RESULTS', 'COMPLAINTS', 'DIRECT_CARE'] as const;
export const pauseEffects = (): { stops: string[]; preserves: readonly string[] } => ({ stops: ['NEW_DISCOVERY_ENTRY', 'NEW_MARKETPLACE_BOOKING', 'NEW_PAYMENT_FOR_DISCOVER', 'OUTREACH_FROM_DISCOVER'], preserves: PAUSE_PRESERVES });
export interface LedgerLine { checkoutId: string; settledMinor: number; refundedMinor: number; refundPendingMinor: number; state: CheckoutState }
export function reconcile(lines: LedgerLine[]): { settled: number; refunded: number; refundPending: number; netKept: number; balanced: boolean; problems: string[] } {
  const problems: string[] = []; let s = 0, r = 0, p = 0;
  for (const l of lines) {
    s += l.settledMinor; r += l.refundedMinor; p += l.refundPendingMinor;
    if (l.refundedMinor + l.refundPendingMinor > l.settledMinor) problems.push(`OVER_REFUND:${l.checkoutId}`);
    if (l.state === 'REFUND_DUE' && l.refundedMinor + l.refundPendingMinor < l.settledMinor) problems.push(`REFUND_DUE_NOT_FULLY_QUEUED:${l.checkoutId}`);
    if (l.state === 'CONFIRMED' && l.settledMinor === 0) problems.push(`CONFIRMED_WITHOUT_PAYMENT:${l.checkoutId}`);
  }
  return { settled: s, refunded: r, refundPending: p, netKept: s - r - p, balanced: problems.length === 0, problems };
}

/** Convenience used by the service: decision for one vertical/district in the overlay, with the persona context given. */
export const discoverDecision = (doc: ConfigDoc | null, c: EvalContext) => evaluateModule(doc, 'DISCOVER', c);
