/**
 * PASSPORT V3 g2 s06: Coming Soon, early access and waitlist for the one patient app. PURE.
 *
 * One underlying record per (person, scope) where scope = market, city, optional district and service area. Joining twice for the same scope updates that record.
 * Kinds are separate on purpose: NOTIFY_ME is a one-time notice, EARLY_ACCESS asks for beta access. Neither implies Marketplace participation or marketing consent, and
 * marketing is a separate optional flag that is never required. Interests are broad service types the person picks; nothing is inferred from health data and no contacts are uploaded.
 */
import { areaOpenFor, type DiscoverAudience, type Visibility } from './stage-core';

/** The six areas of the approved copy, mapped to the existing broad waitlist interest vocabulary (ps-07). */
export const AREAS = ['DOCTOR_VISIT', 'DENTAL', 'LAB_TESTS', 'IMAGING', 'PHARMACY', 'HOME_NURSING'] as const;
export type Area = (typeof AREAS)[number];
export const BROAD_INTERESTS = [...AREAS, 'PHYSIOTHERAPY'] as const;
export const KINDS = ['NOTIFY_ME', 'EARLY_ACCESS'] as const;
export type Kind = (typeof KINDS)[number];
export const STATUSES = ['JOINED', 'PENDING_VERIFICATION', 'INVITED', 'ELIGIBLE', 'UNAVAILABLE', 'WITHDRAWN'] as const;
export type Status = (typeof STATUSES)[number];
export const ALLOWED_FIELDS = ['market', 'city', 'district', 'area', 'kind', 'interests', 'marketingConsent', 'noticeVersion'] as const;
export const NOTICE_VERSION = 'coming-soon-notice/2026-12-1';
const KEY = /^[a-z0-9][a-z0-9_-]{0,63}$/;

export const scopeKey = (s: { market: string; city: string; district?: string | null; area: Area }): string => [s.market.toUpperCase(), s.city.toLowerCase(), (s.district ?? '').toLowerCase(), s.area].join('|');

export interface JoinInput { market: string; city: string; district: string | null; area: Area; kind: Kind; interests: string[]; marketingConsent: boolean; noticeVersion: string }
export type JoinCheck = { ok: true; value: JoinInput } | { ok: false; code: string; field?: string };
export function validateJoin(body: Record<string, unknown>): JoinCheck {
  for (const k of Object.keys(body)) if (!(ALLOWED_FIELDS as readonly string[]).includes(k)) return { ok: false, code: 'FIELD_NOT_ALLOWED', field: k };
  const b = body;
  if (typeof b.market !== 'string' || !/^[A-Za-z]{2}$/.test(b.market)) return { ok: false, code: 'MARKET_INVALID', field: 'market' };
  if (typeof b.city !== 'string' || !KEY.test(b.city.trim().toLowerCase())) return { ok: false, code: 'CITY_INVALID', field: 'city' };
  if (b.district != null && (typeof b.district !== 'string' || !KEY.test(b.district.trim().toLowerCase()))) return { ok: false, code: 'DISTRICT_INVALID', field: 'district' };
  if (typeof b.area !== 'string' || !(AREAS as readonly string[]).includes(b.area)) return { ok: false, code: 'AREA_INVALID', field: 'area' };
  if (typeof b.kind !== 'string' || !(KINDS as readonly string[]).includes(b.kind)) return { ok: false, code: 'KIND_INVALID', field: 'kind' };
  const interests = b.interests === undefined ? [] : b.interests;
  if (!Array.isArray(interests) || interests.length > BROAD_INTERESTS.length || interests.some((i) => !(BROAD_INTERESTS as readonly string[]).includes(String(i)))) return { ok: false, code: 'INTEREST_NOT_ALLOWED', field: 'interests' };
  if (b.marketingConsent !== undefined && typeof b.marketingConsent !== 'boolean') return { ok: false, code: 'MARKETING_FLAG_INVALID', field: 'marketingConsent' };
  if (b.noticeVersion !== NOTICE_VERSION) return { ok: false, code: 'NOTICE_VERSION_UNKNOWN', field: 'noticeVersion' };
  return { ok: true, value: { market: b.market.toUpperCase(), city: b.city.trim().toLowerCase(), district: b.district ? String(b.district).trim().toLowerCase() : null, area: b.area as Area, kind: b.kind as Kind, interests: [...new Set(interests.map(String))], marketingConsent: b.marketingConsent === true, noticeVersion: NOTICE_VERSION } };
}

/** What the area can honestly say about itself to this person. No fake supply: there is no count, no date, no booking button unless OPEN. */
export type Availability = 'AVAILABLE' | 'LIMITED_ACCESS' | 'COMING_SOON' | 'WAITLIST_OPEN' | 'NOT_AVAILABLE_HERE' | 'PAUSED' | 'MAINTENANCE';
export interface AreaCard { area: Area; availability: Availability; canBook: boolean; canJoin: boolean; kindsOffered: Kind[]; copyKey: string }
export function describeArea(area: Area, v: Visibility, aud: DiscoverAudience): AreaCard {
  const mk = (availability: Availability, canBook: boolean, canJoin: boolean, kinds: Kind[]): AreaCard => ({ area, availability, canBook, canJoin, kindsOffered: kinds, copyKey: `comingSoon.${availability}` });
  if (areaOpenFor(v, aud)) return mk(v === 'ACTIVE' ? 'AVAILABLE' : 'LIMITED_ACCESS', true, false, []);
  switch (v) {
    case 'COMING_SOON': return mk('COMING_SOON', false, true, ['NOTIFY_ME']);
    case 'WAITLIST': return mk('WAITLIST_OPEN', false, true, ['NOTIFY_ME', 'EARLY_ACCESS']);
    case 'BETA': case 'INVITE_ONLY': return mk('LIMITED_ACCESS', false, true, ['EARLY_ACCESS']); // exists, but this person is not (yet) in the audience: they may ask, never see a booking button
    case 'PAUSED': return mk('PAUSED', false, false, []);
    case 'MAINTENANCE': return mk('MAINTENANCE', false, false, []);
    default: return mk('NOT_AVAILABLE_HERE', false, false, []); // HIDDEN and INTERNAL_TEST are not shown to patients at all: the caller filters them out
  }
}
/** Areas that appear in a patient's list. HIDDEN and INTERNAL_TEST are omitted so nothing is invented or leaked. */
export const patientVisible = (v: Visibility): boolean => v !== 'HIDDEN' && v !== 'INTERNAL_TEST';

export interface JoinDecision { allowed: boolean; reason: 'OK' | 'AREA_NOT_JOINABLE' | 'KIND_NOT_OFFERED'; status: Status | null }
/** Joining: a person can only join where the state offers it. A person whose contact is not verified is PENDING_VERIFICATION and receives nothing until verified. */
export function decideJoin(v: Visibility, aud: DiscoverAudience, kind: Kind, contactVerified: boolean): JoinDecision {
  const card = describeArea('DOCTOR_VISIT', v, aud);
  if (!card.canJoin) return { allowed: false, reason: 'AREA_NOT_JOINABLE', status: null };
  if (!card.kindsOffered.includes(kind)) return { allowed: false, reason: 'KIND_NOT_OFFERED', status: null };
  return { allowed: true, reason: 'OK', status: contactVerified ? 'JOINED' : 'PENDING_VERIFICATION' };
}

/** Status shown to the person is derived from stored facts plus the CURRENT state of the scope, so it can never lag a change of area or stage. */
export interface SubFact { status: Status; kind: Kind }
export function currentStatus(s: SubFact, v: Visibility | null, aud: DiscoverAudience): Status {
  if (s.status === 'WITHDRAWN') return 'WITHDRAWN';
  if (v === null || v === 'HIDDEN') return 'UNAVAILABLE';
  if (areaOpenFor(v, aud)) return 'ELIGIBLE';
  if (s.status === 'INVITED' && (v === 'BETA' || v === 'INVITE_ONLY')) return 'INVITED';
  return s.status === 'INVITED' ? 'JOINED' : s.status;
}
export const ALLOWED_ACTIONS: Record<Status, ('EDIT' | 'WITHDRAW' | 'REJOIN' | 'VERIFY' | 'OPEN_DISCOVER' | 'LEARN_MORE')[]> = {
  JOINED: ['EDIT', 'WITHDRAW', 'LEARN_MORE'], PENDING_VERIFICATION: ['VERIFY', 'WITHDRAW', 'LEARN_MORE'], INVITED: ['EDIT', 'WITHDRAW', 'OPEN_DISCOVER', 'LEARN_MORE'],
  ELIGIBLE: ['OPEN_DISCOVER', 'WITHDRAW', 'LEARN_MORE'], UNAVAILABLE: ['WITHDRAW', 'LEARN_MORE'], WITHDRAWN: ['REJOIN', 'LEARN_MORE'],
};

// ───────────── Notification decision, evaluated immediately before delivery ─────────────
export type DispatchReason = 'WITHDRAWN' | 'SUPPRESSED' | 'PENDING_VERIFICATION' | 'SCOPE_MOVED' | 'AREA_NOT_ELIGIBLE' | 'KIND_MISMATCH' | 'ALREADY_NOTIFIED' | 'MARKETING_NOT_CONSENTED' | 'NOTICE_OUTDATED' | 'DUPLICATE' | 'CAP_REACHED';
export interface DispatchFact { id: string; sub: string; scopeKey: string; kind: Kind; status: Status; marketingConsent: boolean; noticeVersion: string; notifiedAt: Date | null }
export interface Dispatch { scopeKey: string; kind: Kind | 'ANY'; /** one-time notice vs ongoing marketing */ purpose: 'ONE_TIME_NOTICE' | 'MARKETING'; cap: number }
export interface DispatchDecision { id: string; decision: 'WOULD_SEND' | 'SUPPRESSED'; reason: DispatchReason | null }
/**
 * `suppressed` is the set of persons on the suppression list NOW. `visibilityNow` is the CURRENT visibility of each entry's scope. A one-time notice is sent at most once per record and
 * only when the area is live for the person (or is invite-only for an INVITED person); marketing additionally needs the separate consent.
 */
export function decideDispatch(d: Dispatch, rows: DispatchFact[], suppressed: Set<string>, visibilityNow: (r: DispatchFact) => Visibility | null, audienceNow: (r: DispatchFact) => DiscoverAudience): DispatchDecision[] {
  const out: DispatchDecision[] = []; const seenSub = new Set<string>(); let sent = 0;
  for (const r of rows) {
    const no = (reason: DispatchReason): DispatchDecision => ({ id: r.id, decision: 'SUPPRESSED', reason });
    if (r.status === 'WITHDRAWN') { out.push(no('WITHDRAWN')); continue; }
    if (suppressed.has(r.sub)) { out.push(no('SUPPRESSED')); continue; }
    if (r.status === 'PENDING_VERIFICATION') { out.push(no('PENDING_VERIFICATION')); continue; }
    if (r.scopeKey !== d.scopeKey) { out.push(no('SCOPE_MOVED')); continue; }
    if (d.kind !== 'ANY' && r.kind !== d.kind) { out.push(no('KIND_MISMATCH')); continue; }
    if (r.noticeVersion !== NOTICE_VERSION) { out.push(no('NOTICE_OUTDATED')); continue; }
    if (d.purpose === 'ONE_TIME_NOTICE' && r.notifiedAt) { out.push(no('ALREADY_NOTIFIED')); continue; }
    if (d.purpose === 'MARKETING' && !r.marketingConsent) { out.push(no('MARKETING_NOT_CONSENTED')); continue; }
    const v = visibilityNow(r);
    if (v === null || !areaOpenFor(v, audienceNow(r))) { out.push(no('AREA_NOT_ELIGIBLE')); continue; }
    if (seenSub.has(r.sub)) { out.push(no('DUPLICATE')); continue; }
    if (sent >= d.cap) { out.push(no('CAP_REACHED')); continue; }
    seenSub.add(r.sub); sent += 1; out.push({ id: r.id, decision: 'WOULD_SEND', reason: null });
  }
  return out;
}
