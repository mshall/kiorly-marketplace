/**
 * V7-H s12: early access beyond the market waitlist. PURE rules (no I/O).
 * 1. Three SEPARATE per-purpose choices (beta, area availability notice, marketing). Nothing implies another.
 * 2. Area status: a real state from the launch gate plus counts, never a date or a queue position. Demand counts only opted-in people and is suppressed under K.
 * 3. Invites are referrals, not permissions: they grant no record, family or doctor access, expire, de-duplicate, can be declined and revoked, and go to a TEST sink.
 */
export const PREF_KEYS = ['betaInterest', 'areaNotify', 'marketingOptIn'] as const;
export type PrefKey = (typeof PREF_KEYS)[number];
export const SUPPRESSION_K = 5;
export const CAMPAIGN_PURPOSES = ['AREA_AVAILABILITY', 'BETA', 'MARKETING'] as const;
export type CampaignPurpose = (typeof CAMPAIGN_PURPOSES)[number];
export const PURPOSE_PREF: Record<CampaignPurpose, PrefKey> = { AREA_AVAILABILITY: 'areaNotify', BETA: 'betaInterest', MARKETING: 'marketingOptIn' };

export type PrefCheck = { ok: true; value: Partial<Record<PrefKey, boolean>> } | { ok: false; code: string; message: string; field?: string };
export function validatePrefs(body: Record<string, unknown>): PrefCheck {
  const keys = Object.keys(body);
  if (!keys.length) return { ok: false, code: 'PREFS_EMPTY', message: 'Send at least one choice' };
  const value: Partial<Record<PrefKey, boolean>> = {};
  for (const k of keys) {
    if (!(PREF_KEYS as readonly string[]).includes(k)) return { ok: false, code: 'FIELD_NOT_ALLOWED', message: `Field ${k} is not a choice`, field: k };
    if (typeof body[k] !== 'boolean') return { ok: false, code: 'PREF_NOT_BOOLEAN', message: `${k} must be true or false`, field: k };
    value[k as PrefKey] = body[k] as boolean;
  }
  return { ok: true, value };
}

export type AreaState = 'NOT_OPEN' | 'COMING_SOON' | 'OPEN' | 'PAUSED';
export interface AreaFacts { gateAllowed: boolean; gateState: string; optedInDemand: number; verifiedProviders: number; bookableProviders: number; confirmedSlotProviders: number }
export interface AreaStatus {
  state: AreaState;
  /** null when fewer than K people opted in (never a small number that could point at a person). */
  interestedCount: number | null;
  interestedSuppressed: boolean;
  verifiedProviders: number;
  providersWithRealSlots: number;
  /** Never a launch date or a queue position: the system cannot verify either. */
  promisesDate: false;
  promisesPosition: false;
}
export function areaStatus(f: AreaFacts, k = SUPPRESSION_K): AreaStatus {
  // OPEN needs BOTH the launch gate and at least one verified provider with a real bookable slot; a paused scope is shown as paused, never as coming soon.
  const preLaunch = ['INTERNAL_TEST', 'INVITE_ONLY', 'LIMITED_PILOT', 'SOFT_LAUNCH'].includes(f.gateState);
  const state: AreaState = f.gateState === 'PAUSED' ? 'PAUSED' : f.gateAllowed && f.bookableProviders > 0 ? 'OPEN' : f.verifiedProviders > 0 || preLaunch ? 'COMING_SOON' : 'NOT_OPEN';
  const suppressed = f.optedInDemand < k;
  return { state, interestedCount: suppressed ? null : f.optedInDemand, interestedSuppressed: suppressed, verifiedProviders: f.verifiedProviders, providersWithRealSlots: f.confirmedSlotProviders, promisesDate: false, promisesPosition: false };
}

// ───────────── invites ─────────────
export const INVITE_KINDS = ['FAMILY', 'FRIEND', 'DOCTOR', 'PROVIDER_REQUEST'] as const;
export type InviteKind = (typeof INVITE_KINDS)[number];
export const INVITE_TTL_DAYS = 14;
export const INVITE_CAPS = { perInviterPerDay: 5, perInviterPending: 20, redeclineDays: 180 };
export const INVITE_CHANNELS = ['EMAIL', 'SMS', 'WHATSAPP'] as const;
export const INVITE_ALLOWED_FIELDS = ['kind', 'channel', 'contact', 'city', 'area', 'serviceInterest'] as const;
export const SERVICE_TYPES = ['DOCTOR_VISIT', 'DENTAL', 'LAB_TESTS', 'IMAGING', 'PHARMACY', 'HOME_NURSING', 'PHYSIOTHERAPY'] as const;
const KEYLIKE = /^[a-z0-9][a-z0-9_-]{0,63}$/;
const EMAIL = /^[^\s@]{1,64}@[^\s@]{1,190}\.[^\s@]{2,}$/;
const PHONE = /^\+[1-9]\d{7,14}$/;

export interface InviteInput { kind: InviteKind; channel: string | null; contact: string | null; city: string | null; area: string | null; serviceInterest: string | null }
export type InviteCheck = { ok: true; value: InviteInput } | { ok: false; code: string; message: string; field?: string };
export function validateInvite(b: Record<string, unknown>): InviteCheck {
  for (const k of Object.keys(b)) if (!(INVITE_ALLOWED_FIELDS as readonly string[]).includes(k)) return { ok: false, code: 'FIELD_NOT_ALLOWED', message: `Field ${k} is not accepted: an invitation never carries a message, a record or a diagnosis`, field: k };
  if (!(INVITE_KINDS as readonly string[]).includes(b.kind as string)) return { ok: false, code: 'KIND_INVALID', message: 'kind must be FAMILY, FRIEND, DOCTOR or PROVIDER_REQUEST', field: 'kind' };
  const kind = b.kind as InviteKind;
  const key = (v: unknown, f: string): { ok: true; v: string | null } | { ok: false; field: string } => v === undefined || v === null ? { ok: true, v: null } : typeof v === 'string' && KEYLIKE.test(v.trim().toLowerCase()) ? { ok: true, v: v.trim().toLowerCase() } : { ok: false, field: f };
  const city = key(b.city, 'city'); if (!city.ok) return { ok: false, code: 'CITY_INVALID', message: 'city must be a catalogue key', field: 'city' };
  const area = key(b.area, 'area'); if (!area.ok) return { ok: false, code: 'AREA_INVALID', message: 'area must be a catalogue key', field: 'area' };
  if (kind === 'PROVIDER_REQUEST') {
    if (b.contact !== undefined || b.channel !== undefined) return { ok: false, code: 'CONTACT_NOT_NEEDED', message: 'A provider request names an area and a care type only, never a person', field: 'contact' };
    if (!city.v) return { ok: false, code: 'CITY_REQUIRED', message: 'city is required', field: 'city' };
    if (!(SERVICE_TYPES as readonly string[]).includes(b.serviceInterest as string)) return { ok: false, code: 'SERVICE_INVALID', message: 'Pick a broad care type', field: 'serviceInterest' };
    return { ok: true, value: { kind, channel: null, contact: null, city: city.v, area: area.v, serviceInterest: b.serviceInterest as string } };
  }
  if (b.serviceInterest !== undefined) return { ok: false, code: 'FIELD_NOT_ALLOWED', message: 'serviceInterest applies to provider requests only', field: 'serviceInterest' };
  if (!(INVITE_CHANNELS as readonly string[]).includes(b.channel as string)) return { ok: false, code: 'CHANNEL_INVALID', message: 'channel must be EMAIL, SMS or WHATSAPP', field: 'channel' };
  const channel = b.channel as string;
  const t = typeof b.contact === 'string' ? b.contact.trim() : '';
  const contact = channel === 'EMAIL' ? (EMAIL.test(t.toLowerCase()) ? t.toLowerCase() : null) : PHONE.test(t.replace(/[\s()-]/g, '')) ? t.replace(/[\s()-]/g, '') : null;
  if (!contact) return { ok: false, code: 'CONTACT_INVALID', message: 'contact does not match the channel', field: 'contact' };
  return { ok: true, value: { kind, channel, contact, city: city.v, area: area.v, serviceInterest: null } };
}

export const maskInviteContact = (channel: string, c: string): string => channel === 'EMAIL' ? `${c.slice(0, 1)}***@${c.split('@')[1]}` : `${c.slice(0, 4)}****${c.slice(-2)}`;

export type InviteStatus = 'PENDING' | 'ACCEPTED' | 'DECLINED' | 'REVOKED' | 'EXPIRED';
export const effectiveStatus = (status: string, expiresAt: Date, now: Date): InviteStatus => status === 'PENDING' && expiresAt.getTime() <= now.getTime() ? 'EXPIRED' : (status as InviteStatus);
export type Action = 'ACCEPT' | 'DECLINE' | 'REVOKE';
/** Only a pending, unexpired invitation can change; the recipient accepts or declines, only the inviter revokes. Replays answer from the final state without changing it. */
export function transition(status: InviteStatus, action: Action): { ok: true; to: InviteStatus } | { ok: false; code: string } {
  if (status !== 'PENDING') return { ok: false, code: status === 'EXPIRED' ? 'INVITE_EXPIRED' : 'INVITE_NOT_PENDING' };
  return { ok: true, to: action === 'ACCEPT' ? 'ACCEPTED' : action === 'DECLINE' ? 'DECLINED' : 'REVOKED' };
}
export interface InviterLoad { today: number; pending: number }
export const inviterAllowed = (l: InviterLoad): { ok: true } | { ok: false; code: string } => l.today >= INVITE_CAPS.perInviterPerDay ? { ok: false, code: 'INVITE_DAILY_CAP' } : l.pending >= INVITE_CAPS.perInviterPending ? { ok: false, code: 'INVITE_PENDING_CAP' } : { ok: true };

/** The privacy-safe analytics shape of an early-access event: step and outcome words only. No contact, city detail, token, id or free text. */
export const EA_STEPS = ['viewed', 'joined', 'edited', 'withdrew', 'preferences_changed', 'invite_created', 'invite_accepted', 'invite_declined', 'invite_revoked'] as const;
export function earlyAccessEvent(step: string): { event: string } | null { return (EA_STEPS as readonly string[]).includes(step) ? { event: `ea_${step}` } : null; }
