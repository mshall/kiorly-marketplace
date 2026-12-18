/**
 * PASSPORT_SCALE_01 s24: voluntary market waitlist. PURE rules.
 * Voluntary only: one explicit signup call is the only way in. No import, no automatic enrollment, no medical inference (interests are broad care TYPES, never conditions or
 * free text), and this module has no sender: a campaign only produces a delivery decision list (dry run). Suppression is re-evaluated at delivery time, not at scheduling time.
 */
export const WAITLIST_PURPOSE = 'MARKET_LAUNCH_NOTICE';
export const CURRENT_NOTICE_VERSION = 'waitlist-notice/2026-12-1';
export const ACCEPTED_NOTICE_VERSIONS: readonly string[] = [CURRENT_NOTICE_VERSION];
export const SERVICE_INTERESTS = ['DOCTOR_VISIT', 'DENTAL', 'LAB_TESTS', 'IMAGING', 'PHARMACY', 'HOME_NURSING', 'PHYSIOTHERAPY'] as const;
export type ServiceInterest = (typeof SERVICE_INTERESTS)[number];
export const CHANNELS = ['EMAIL', 'SMS', 'WHATSAPP'] as const;
export type WaitlistChannel = (typeof CHANNELS)[number];
export const LANGUAGES = ['ar', 'en', 'fr', 'es'] as const;
export type WaitlistLanguage = (typeof LANGUAGES)[number];
export const ALLOWED_SIGNUP_FIELDS = ['market', 'city', 'area', 'interests', 'channel', 'language', 'contact', 'purpose', 'noticeVersion', 'consent'] as const;
export const DEFAULT_CAPS = { perCityActive: 5000, perIpPerDay: 10, globalPerDay: 20000, perCampaign: 5000 };

export interface SignupInput { market: string; city: string; area?: string | null; interests: string[]; channel: string; language: string; contact: string; purpose: string; noticeVersion: string; consent: boolean }
export interface Normalised { market: string; city: string; area: string | null; interests: ServiceInterest[]; channel: WaitlistChannel; language: WaitlistLanguage; contact: string }

const KEYLIKE = /^[a-z0-9][a-z0-9_-]{0,63}$/;
const EMAIL = /^[^\s@]{1,64}@[^\s@]{1,190}\.[^\s@]{2,}$/;
const PHONE = /^\+[1-9]\d{7,14}$/;
export const normaliseContact = (channel: WaitlistChannel, raw: string): string | null => {
  const t = raw.trim();
  if (channel === 'EMAIL') { const e = t.toLowerCase(); return EMAIL.test(e) ? e : null; }
  const p = t.replace(/[\s()-]/g, ''); return PHONE.test(p) ? p : null;
};
export const maskContact = (channel: WaitlistChannel, c: string): string => channel === 'EMAIL' ? `${c.slice(0, 1)}***@${c.split('@')[1]}` : `${c.slice(0, 4)}****${c.slice(-2)}`;

export type SignupCheck = { ok: true; value: Normalised } | { ok: false; code: string; message: string; field?: string };
export function validateSignup(body: Record<string, unknown>): SignupCheck {
  for (const k of Object.keys(body)) if (!(ALLOWED_SIGNUP_FIELDS as readonly string[]).includes(k)) return { ok: false, code: 'FIELD_NOT_ALLOWED', message: `Field ${k} is not accepted: the waitlist keeps only city, area, broad interests, channel, language and contact`, field: k };
  const b = body as unknown as SignupInput;
  if (b.consent !== true) return { ok: false, code: 'CONSENT_REQUIRED', message: 'Consent must be given explicitly', field: 'consent' };
  if (b.purpose !== WAITLIST_PURPOSE) return { ok: false, code: 'PURPOSE_MISMATCH', message: `Purpose must be ${WAITLIST_PURPOSE}`, field: 'purpose' };
  if (!ACCEPTED_NOTICE_VERSIONS.includes(b.noticeVersion)) return { ok: false, code: 'NOTICE_VERSION_UNKNOWN', message: `Notice version must be ${CURRENT_NOTICE_VERSION}`, field: 'noticeVersion' };
  if (typeof b.market !== 'string' || !/^[A-Za-z]{2}$/.test(b.market)) return { ok: false, code: 'MARKET_INVALID', message: 'market must be a 2 letter country code', field: 'market' };
  if (typeof b.city !== 'string' || !KEYLIKE.test(b.city.trim().toLowerCase())) return { ok: false, code: 'CITY_INVALID', message: 'city must be a catalogue key', field: 'city' };
  if (b.area !== undefined && b.area !== null && (typeof b.area !== 'string' || !KEYLIKE.test(b.area.trim().toLowerCase()))) return { ok: false, code: 'AREA_INVALID', message: 'area must be a catalogue key', field: 'area' };
  if (!Array.isArray(b.interests) || b.interests.length < 1 || b.interests.length > SERVICE_INTERESTS.length) return { ok: false, code: 'INTERESTS_INVALID', message: 'Pick one or more broad service interests', field: 'interests' };
  for (const i of b.interests) if (!(SERVICE_INTERESTS as readonly string[]).includes(i)) return { ok: false, code: 'INTEREST_NOT_ALLOWED', message: `Interest ${String(i).slice(0, 40)} is not a broad service type`, field: 'interests' };
  if (!(CHANNELS as readonly string[]).includes(b.channel)) return { ok: false, code: 'CHANNEL_INVALID', message: 'channel must be EMAIL, SMS or WHATSAPP', field: 'channel' };
  if (!(LANGUAGES as readonly string[]).includes(b.language)) return { ok: false, code: 'LANGUAGE_INVALID', message: 'language must be ar, en, fr or es', field: 'language' };
  const contact = typeof b.contact === 'string' ? normaliseContact(b.channel as WaitlistChannel, b.contact) : null;
  if (!contact) return { ok: false, code: 'CONTACT_INVALID', message: 'contact does not match the channel', field: 'contact' };
  return { ok: true, value: { market: b.market.toUpperCase(), city: b.city.trim().toLowerCase(), area: b.area ? b.area.trim().toLowerCase() : null, interests: [...new Set(b.interests)] as ServiceInterest[], channel: b.channel as WaitlistChannel, language: b.language as WaitlistLanguage, contact } };
}

export interface EntryFact { id: string; market: string; city: string; area: string | null; interests: string[]; channel: string; language: string; status: string; contactBlind: string; noticeVersion: string; betaInterest?: boolean; areaNotify?: boolean; marketingOptIn?: boolean }
/** `purpose` (V7-H): when set, only entries that ticked the matching separate choice can be reached. Absent = the older behaviour. */
export interface CampaignFact { market: string; cities: string[]; areas: string[]; interests: string[]; channel: string; language: string | null; cap: number; purpose?: 'AREA_AVAILABILITY' | 'BETA' | 'MARKETING' }
const PURPOSE_FIELD = { AREA_AVAILABILITY: 'areaNotify', BETA: 'betaInterest', MARKETING: 'marketingOptIn' } as const;
export type DeliveryReason = 'UNSUBSCRIBED' | 'DELETED' | 'SUPPRESSION_LIST' | 'REGION_MOVED' | 'AREA_MOVED' | 'NO_MATCHING_INTEREST' | 'CHANNEL_MISMATCH' | 'LANGUAGE_MISMATCH' | 'CAP_REACHED' | 'NOTICE_VERSION_OUTDATED' | 'LAUNCH_GATE_CLOSED' | 'NOT_ACTIVE' | 'PURPOSE_NOT_OPTED_IN';
export interface DeliveryDecision { entryId: string; decision: 'WOULD_SEND' | 'SUPPRESSED'; reason: DeliveryReason | null }

/** Evaluated immediately before delivery with the entry's CURRENT state, never the state at scheduling time. */
export function decideDelivery(c: CampaignFact, entries: EntryFact[], suppressedBlind: Set<string>, gateOpen: (e: EntryFact) => boolean): DeliveryDecision[] {
  const out: DeliveryDecision[] = []; let sent = 0;
  for (const e of entries) {
    const no = (reason: DeliveryReason): DeliveryDecision => ({ entryId: e.id, decision: 'SUPPRESSED', reason });
    if (e.status === 'UNSUBSCRIBED') { out.push(no('UNSUBSCRIBED')); continue; }
    if (e.status === 'DELETED') { out.push(no('DELETED')); continue; }
    if (e.status !== 'ACTIVE') { out.push(no('NOT_ACTIVE')); continue; }
    if (suppressedBlind.has(e.contactBlind)) { out.push(no('SUPPRESSION_LIST')); continue; }
    if (c.purpose && e[PURPOSE_FIELD[c.purpose]] !== true) { out.push(no('PURPOSE_NOT_OPTED_IN')); continue; }
    if (e.market !== c.market || (c.cities.length && !c.cities.includes(e.city))) { out.push(no('REGION_MOVED')); continue; }
    if (c.areas.length && (!e.area || !c.areas.includes(e.area))) { out.push(no('AREA_MOVED')); continue; }
    if (e.channel !== c.channel) { out.push(no('CHANNEL_MISMATCH')); continue; }
    if (c.language && e.language !== c.language) { out.push(no('LANGUAGE_MISMATCH')); continue; }
    if (c.interests.length && !e.interests.some((i) => c.interests.includes(i))) { out.push(no('NO_MATCHING_INTEREST')); continue; }
    if (!ACCEPTED_NOTICE_VERSIONS.includes(e.noticeVersion)) { out.push(no('NOTICE_VERSION_OUTDATED')); continue; }
    if (!gateOpen(e)) { out.push(no('LAUNCH_GATE_CLOSED')); continue; }
    if (sent >= c.cap) { out.push(no('CAP_REACHED')); continue; }
    sent += 1; out.push({ entryId: e.id, decision: 'WOULD_SEND', reason: null });
  }
  return out;
}
