/**
 * The single authoritative availability decision (Depth Master 04).
 * Pure: it composes the facts the service gathers (policy mode and pause, market, marketplace readiness, care category, district coverage, eligibility) into ONE answer that the
 * search page, the booking endpoints, the mobile app, SEO and content all read. A client never re-derives this; the server applies the same decision at submission time.
 * Unknown input never opens a transaction: for a transaction every required fact must be a definite true.
 */
export const AVAILABILITY_MODES = ['INTERNAL_TEST', 'INVESTOR_DEMO', 'PUBLIC_PRELAUNCH', 'LIVE'] as const;
export type AvailabilityMode = (typeof AVAILABILITY_MODES)[number];
export type AvailabilityState = 'LIVE' | 'PRELAUNCH' | 'PAUSED' | 'DEMO' | 'INTERNAL_TEST' | 'UNSUPPORTED_AREA' | 'CATEGORY_UNAVAILABLE' | 'NOT_ELIGIBLE';
export type AvailabilityCta = 'NOTIFY' | 'COVERAGE_REQUEST' | 'ALTERNATIVE' | 'NONE';
export type PublicNotice = 'prelaunch' | 'paused' | 'demo' | 'test' | null;

export interface DecisionInput {
  /** The mode in force (from the policy, else derived from the market flag). */
  mode: AvailabilityMode;
  /** Emergency pause: new orders stop, existing records, refunds, support and affected bookings stay reachable. */
  paused: boolean;
  /** market.<cc>.live effective. undefined = could not be read. */
  marketLive: boolean | undefined;
  /** kiorex.marketplace effective (marketplace acquisition). Independent software access does not depend on it. */
  marketplaceEnabled: boolean | undefined;
  /** The care category (doctors, physiotherapy, home nursing, dental) is enabled. undefined = not asked. */
  careTypeEnabled?: boolean;
  /** An at-home request: is the district covered by at least one verified home provider? undefined = not asked. */
  districtCovered?: boolean;
  /** At least one live provider exists for this market and care type. undefined = not asked. false = nothing to book: never a booking promise. */
  inventoryAvailable?: boolean;
  /** A required payment (deposit) can be taken. undefined = not asked. */
  paymentsReady?: boolean;
  /** The user is eligible (market of residence, age gates). undefined = unknown. */
  userEligible?: boolean;
  /** true when the decision gates a transaction (hold, confirm): every required fact must be a definite yes. */
  forTransaction?: boolean;
}

export interface AvailabilityDecision {
  state: AvailabilityState;
  bookingOpen: boolean;
  /** Only a state that can have providers may print a provider count; a closed market never prints "0 doctors". */
  showProviderCount: boolean;
  publicNotice: PublicNotice;
  cta: AvailabilityCta;
  /** Persistent label for the demo and test modes (never mixed with live supply). */
  label: 'DEMO' | 'TEST' | null;
  /** Internal and demo modes are never indexed. */
  indexable: boolean;
  /** Always true: a pause or a closed market never hides existing records, refunds, support or affected bookings. */
  existingRecordsAccessible: true;
  /** Internal reason codes for the operations readiness view. Never sent on the public endpoint. */
  reasons: string[];
}

const closed = (state: AvailabilityState, extra: Partial<AvailabilityDecision>, reasons: string[]): AvailabilityDecision => ({
  state, bookingOpen: false, showProviderCount: false, publicNotice: null, cta: 'NONE', label: null, indexable: true, existingRecordsAccessible: true, reasons, ...extra,
});

export function decideAvailability(i: DecisionInput): AvailabilityDecision {
  const reasons: string[] = [];
  if (i.paused) return closed('PAUSED', { publicNotice: 'paused', cta: 'ALTERNATIVE' }, ['EMERGENCY_PAUSE']);
  const sandbox = i.mode === 'INTERNAL_TEST' || i.mode === 'INVESTOR_DEMO';
  if (!sandbox && (i.mode === 'PUBLIC_PRELAUNCH' || i.marketLive === false)) {
    return closed('PRELAUNCH', { publicNotice: 'prelaunch', cta: 'NOTIFY' }, [i.marketLive === false ? 'MARKET_NOT_LIVE' : 'MODE_PUBLIC_PRELAUNCH']);
  }
  if (!sandbox && i.marketLive === undefined) {
    return closed('PRELAUNCH', { publicNotice: 'prelaunch', cta: 'NOTIFY' }, ['MARKET_UNKNOWN']); // unknown is never read as open
  }
  if (i.marketplaceEnabled === false) reasons.push('MARKETPLACE_OFF');
  if (i.marketplaceEnabled === undefined && i.forTransaction) reasons.push('MARKETPLACE_UNKNOWN');
  if (reasons.length) return closed('PRELAUNCH', { publicNotice: 'prelaunch', cta: 'NOTIFY', label: labelOf(i.mode), indexable: !sandbox }, reasons);
  if (i.careTypeEnabled === false) return closed('CATEGORY_UNAVAILABLE', { cta: 'ALTERNATIVE', showProviderCount: false, label: labelOf(i.mode), indexable: !sandbox }, ['CATEGORY_OFF']);
  if (i.inventoryAvailable === false) return closed('CATEGORY_UNAVAILABLE', { cta: 'ALTERNATIVE', label: labelOf(i.mode), indexable: !sandbox }, ['NO_LIVE_SUPPLY']);
  if (i.districtCovered === false) return closed('UNSUPPORTED_AREA', { cta: 'COVERAGE_REQUEST', label: labelOf(i.mode), indexable: !sandbox }, ['DISTRICT_NOT_COVERED']);
  if (i.userEligible === false) return closed('NOT_ELIGIBLE', { cta: 'ALTERNATIVE' }, ['USER_NOT_ELIGIBLE']);
  if (i.paymentsReady === false) return closed('NOT_ELIGIBLE', { cta: 'ALTERNATIVE', label: labelOf(i.mode), indexable: !sandbox }, ['PAYMENT_NOT_READY']);
  if (i.forTransaction) {
    const unknown = [['CATEGORY_UNKNOWN', i.careTypeEnabled], ['USER_ELIGIBILITY_UNKNOWN', i.userEligible]].filter(([, v]) => v === undefined).map(([k]) => k as string);
    if (unknown.length) return closed('NOT_ELIGIBLE', { cta: 'NONE' }, unknown); // unknown eligibility must not silently enable a transaction
  }
  const state: AvailabilityState = i.mode === 'INTERNAL_TEST' ? 'INTERNAL_TEST' : i.mode === 'INVESTOR_DEMO' ? 'DEMO' : 'LIVE';
  return {
    state, bookingOpen: true, showProviderCount: true, publicNotice: sandbox ? (i.mode === 'INTERNAL_TEST' ? 'test' : 'demo') : null, cta: 'NONE',
    label: labelOf(i.mode), indexable: !sandbox, existingRecordsAccessible: true, reasons: [],
  };
}

const labelOf = (m: AvailabilityMode): 'DEMO' | 'TEST' | null => (m === 'INTERNAL_TEST' ? 'TEST' : m === 'INVESTOR_DEMO' ? 'DEMO' : null);

/** The mode when no policy version exists: exactly today's behaviour (market flag decides). */
export const defaultMode = (marketLive: boolean | undefined): AvailabilityMode => (marketLive ? 'LIVE' : 'PUBLIC_PRELAUNCH');

/** The public shape: no internal reason codes. */
export function publicDecision(d: AvailabilityDecision) {
  const { reasons: _r, ...rest } = d;
  return rest;
}
