import { createHash } from 'node:crypto';
import { badRequest } from '@kiorly/platform/common/errors';
import { detectPhi } from '@kiorly/platform/safety/safety-public';

/**
 * The CLOSED classified set of `analytics.event.recorded.v1` (contract `analytics.event.v1`, @kiorly/contracts 2.3.0; privacy class NO_PATIENT_REFERENCE; G01 S12 R006). Parsing here is the second
 * line of defence: the provider validates before it sends, the marketplace refuses anything outside the set again. A key outside the set, a value outside its pattern or a value that looks like
 * personal data is a typed 400 (`ANALYTICS_EVENT_INVALID`) and nothing is stored: the provider outbox dead-letters the row after its attempts, visible and replayable, never silently dropped.
 */
export const RECORDER_EVENT_NAMES = ['results_viewed', 'slot_viewed', 'booking_confirmed', 'booking_failed', 'visit_checked_in', 'visit_attended', 'no_show', 'aborted_unsafe', 'home_out_of_coverage', 'emergency_guidance_shown', 'home_visit_safety_alert'] as const;
export type RecorderEventName = (typeof RECORDER_EVENT_NAMES)[number];
/** The only keys an event may carry. `aggregateType` and `aggregateId` are mirrors injected by the outbox (the contract allows them): they are accepted and never stored. */
const STORED_KEYS = ['eventKey', 'action', 'market', 'occurredAt', 'specialtyCode', 'providerId', 'code', 'district', 'careType', 'serviceLocation'] as const;
const MIRROR_KEYS = ['aggregateType', 'aggregateId'] as const;
export const RECORDER_ALLOWED_KEYS: readonly string[] = [...STORED_KEYS, ...MIRROR_KEYS];
const EVENT_KEY = /^[A-Za-z0-9_.:-]{8,128}$/;
const TOKEN = /^[A-Za-z0-9_.:-]{1,64}$/;
const MARKET = /^[A-Z]{2}$/;
const DISTRICT = /^[a-z0-9][a-z0-9-]{0,62}$/;
const CARE_TYPES = ['DOCTORS', 'PHYSIOTHERAPY', 'HOME_NURSING'];
const LOCATIONS = ['IN_CLINIC', 'HOME'];
/** A future timestamp beyond this skew, or one older than a full aggregate window, is stored with the arrival time instead of the claimed one (a poisoned clock cannot move counts out of their window). */
export const RECORDER_FUTURE_SKEW_MS = 5 * 60_000;
export const RECORDER_PAST_MAX_MS = 366 * 86_400_000;

export interface ParsedAnalyticsEvent {
  eventKey: string; /** SHA-256 hex of the producer key: the stored form (no booking or action id is kept in the analytics table) */ eventKeyDigest: string;
  action: RecorderEventName; market: string; occurredAt: Date;
  specialtyCode: string | null; providerId: string | null; code: string | null; district: string | null; careType: string | null; serviceLocation: string | null;
}
const bad = (m: string) => badRequest('ANALYTICS_EVENT_INVALID', m);
/** What is stored in place of the producer key: one-way, stable, 64 hex characters. Equal keys give equal digests, so the unique index still dedupes; the table never holds the booking id. */
export const eventKeyDigest = (eventKey: string): string => createHash('sha256').update(eventKey).digest('hex');

export function parseAnalyticsEvent(raw: unknown): ParsedAnalyticsEvent {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw bad('event must be an object');
  const e = raw as Record<string, unknown>;
  for (const k of Object.keys(e)) if (!RECORDER_ALLOWED_KEYS.includes(k)) throw bad(`key "${k.slice(0, 40)}" is not part of the event`);
  const str = (k: string, re: RegExp, required = false): string | null => {
    const v = e[k];
    if (v === undefined || v === null) { if (required) throw bad(`${k} is required`); return null; }
    if (typeof v !== 'string' || !re.test(v)) throw bad(`${k} is malformed`);
    return v;
  };
  const eventKey = str('eventKey', EVENT_KEY, true)!;
  const action = e.action;
  if (typeof action !== 'string' || !(RECORDER_EVENT_NAMES as readonly string[]).includes(action)) throw bad('action is not in the closed list');
  const market = str('market', MARKET, true)!;
  const at = typeof e.occurredAt === 'string' && /^\d{4}-\d{2}-\d{2}T/.test(e.occurredAt) ? new Date(e.occurredAt) : null;
  if (!at || Number.isNaN(at.getTime())) throw bad('occurredAt is malformed');
  const specialtyCode = str('specialtyCode', TOKEN); const providerId = str('providerId', /^[A-Za-z0-9_.:-]{1,64}$/); const code = str('code', TOKEN); const district = str('district', DISTRICT);
  const careType = str('careType', /^[A-Z_]{1,24}$/); const serviceLocation = str('serviceLocation', /^[A-Z_]{1,24}$/);
  if (careType && !CARE_TYPES.includes(careType)) throw bad('careType is not in the closed list');
  if (serviceLocation && !LOCATIONS.includes(serviceLocation)) throw bad('serviceLocation is not in the closed list');
  for (const v of [specialtyCode, code, district]) if (v && detectPhi(v).length) throw bad('a value looks like personal data and was rejected');
  for (const k of MIRROR_KEYS) if (e[k] !== undefined && typeof e[k] !== 'string') throw bad(`${k} is malformed`);
  return { eventKey, eventKeyDigest: eventKeyDigest(eventKey), action: action as RecorderEventName, market, occurredAt: at, specialtyCode, providerId, code, district, careType, serviceLocation };
}

/** The timestamp stored as `createdAt` (the aggregate window column): the claimed time when plausible, else the arrival time. Out-of-order arrival therefore lands in the right window. */
export function storedTimestamp(occurredAt: Date, now: Date = new Date()): Date {
  const t = occurredAt.getTime(); const n = now.getTime();
  return t > n + RECORDER_FUTURE_SKEW_MS || t < n - RECORDER_PAST_MAX_MS ? now : occurredAt;
}
