/**
 * Unified booking (PASSPORT_SCALE_01 s10). Pure rules: slot generation across DST, hold expiry, the reservation state machine, idempotency, origin and commission basis,
 * stale external calendars and alternate offers. Persistence (atomic capacity update) is in booking.service.ts; these functions decide, they never touch a database.
 */
import { zoneOffsetMinutes } from '@kiorly/platform/common/market-time';
import { createHash } from 'node:crypto';

export const RESOURCE_KINDS = ['CLINICIAN', 'BRANCH', 'CHAIR', 'ROOM', 'MACHINE', 'POOL', 'HOME_VISIT'] as const;
export type ResourceKind = (typeof RESOURCE_KINDS)[number];
export const ORIGINS = ['PROVIDER_DIRECT', 'WALK_IN', 'PROVIDER_WEBSITE', 'PORTAL', 'MOBILE', 'WHATSAPP', 'MARKETPLACE', 'REFERRAL', 'EXTERNAL_INTEGRATION', 'FOLLOW_UP', 'CAMPAIGN'] as const;
export type Origin = (typeof ORIGINS)[number];
/** Only these may carry a marketplace commission; every other origin is a direct visit. Enrolling in the Marketplace never reclassifies a visit. */
export const isMarketplaceOrigin = (o: Origin) => o === 'MARKETPLACE';

export const HOLD_TTL_MS = 10 * 60_000;
export const EXTERNAL_CALENDAR_MAX_AGE_MS = 60 * 60_000;

export type ReservationStatus = 'HELD' | 'PENDING' | 'CONFIRMED' | 'CANCELLED' | 'EXPIRED' | 'COMPLETED' | 'NO_SHOW';
const EDGES: Record<ReservationStatus, ReservationStatus[]> = {
  HELD: ['CONFIRMED', 'PENDING', 'CANCELLED', 'EXPIRED'], PENDING: ['CONFIRMED', 'CANCELLED', 'EXPIRED'],
  CONFIRMED: ['CANCELLED', 'COMPLETED', 'NO_SHOW', 'PENDING'], CANCELLED: [], EXPIRED: [], COMPLETED: [], NO_SHOW: [],
};
export const canTransitionReservation = (a: ReservationStatus, b: ReservationStatus) => EDGES[a]?.includes(b) ?? false;
/** A reservation in these states occupies capacity. */
export const OCCUPIES: ReservationStatus[] = ['HELD', 'PENDING', 'CONFIRMED'];

// ── time zones and DST ──
const pad = (n: number) => String(n).padStart(2, '0');
/**
 * Wall-clock time in an IANA zone to a UTC instant (epoch ms). A time that does not exist (spring-forward gap) returns null; an ambiguous time (fall-back) resolves to
 * the FIRST occurrence (the earlier instant), so a slot is never offered twice for the same wall-clock label.
 */
export function localToUtc(zone: string, y: number, m: number, d: number, hh: number, mm: number): number | null {
  const naive = Date.UTC(y, m - 1, d, hh, mm);
  const cands = new Set<number>();
  for (const probe of [naive - 86_400_000, naive, naive + 86_400_000]) {
    const off = zoneOffsetMinutes(zone, probe, 0) * 60_000;
    const t = naive - off;
    if (zoneOffsetMinutes(zone, t, 0) * 60_000 === off) cands.add(t);
  }
  if (cands.size === 0) return null;
  return Math.min(...cands);
}

export type GeneratedSlot = { startsAt: Date; endsAt: Date; localDate: string; localStart: string };
export type SlotWindow = { from: string; to: string };
/**
 * Slots of one local day. `step = durationMin + prepMinutes (+ travelBufferMinutes for home visits)`; a slot must END inside its window. Holidays yield none.
 * Local times that fall in a DST gap are skipped; the slot count on a 25-hour or 23-hour day follows wall-clock hours, never a fixed 24 h of minutes.
 */
export function generateSlots(o: { zone: string; date: string; windows: SlotWindow[]; durationMin: number; prepMinutes?: number; travelBufferMinutes?: number; holidays?: string[] }): GeneratedSlot[] {
  if (o.holidays?.includes(o.date)) return [];
  const [y, m, d] = o.date.split('-').map(Number);
  const step = o.durationMin + (o.prepMinutes ?? 0) + (o.travelBufferMinutes ?? 0);
  if (!(step > 0) || o.durationMin <= 0) return [];
  const out: GeneratedSlot[] = [];
  for (const w of o.windows) {
    const [fh, fm] = w.from.split(':').map(Number); const [th, tm] = w.to.split(':').map(Number);
    for (let t = fh * 60 + fm; t + o.durationMin <= th * 60 + tm; t += step) {
      const start = localToUtc(o.zone, y, m, d, Math.floor(t / 60), t % 60);
      if (start === null) continue; // not a real wall-clock time on this day
      out.push({ startsAt: new Date(start), endsAt: new Date(start + o.durationMin * 60_000), localDate: o.date, localStart: `${pad(Math.floor(t / 60))}:${pad(t % 60)}` });
    }
  }
  return out;
}

// ── idempotency ──
const canon = (v: unknown): unknown => (Array.isArray(v) ? v.map(canon) : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v as object).sort(([x], [y]) => x.localeCompare(y)).map(([k, val]) => [k, canon(val)])) : v);
export const payloadHash = (v: unknown): string => createHash('sha256').update(JSON.stringify(canon(v))).digest('hex').slice(0, 32);
export type IdemOutcome = 'NEW' | 'REPLAY' | 'CONFLICT';
/** Same key + same payload = replay of the original result; same key + different payload = conflict (never silently a second booking). */
export const idempotency = (prior: { hash: string } | null, hash: string): IdemOutcome => (!prior ? 'NEW' : prior.hash === hash ? 'REPLAY' : 'CONFLICT');

// ── holds ──
export const holdExpiry = (now: Date, ttlMs = HOLD_TTL_MS) => new Date(now.getTime() + Math.min(ttlMs, 15 * 60_000));
export const isExpired = (expiresAt: Date | null, now: Date) => !!expiresAt && expiresAt.getTime() <= now.getTime();

export type PaymentCallbackDecision =
  | { action: 'CONFIRM' }
  | { action: 'CONFIRM_RECLAIMED' }
  | { action: 'ALREADY_CONFIRMED' }
  | { action: 'REFUND_DUE'; reason: 'EXPIRED_SLOT_TAKEN' | 'RESERVATION_CANCELLED' | 'RESERVATION_EXPIRED_NO_RECLAIM'; alternates: true };
/**
 * A payment callback for a reservation. Fresh hold: confirm. Expired hold (the payment page outlived the hold): if the SAME capacity is still free, reclaim it and confirm
 * (late but honest); if somebody else took it the money is not kept against a booking that does not exist: refund is due and alternates are offered. A late callback for a
 * cancelled reservation never resurrects it. Replays of the same callback are no-ops.
 */
export function decidePaymentCallback(o: { status: ReservationStatus; holdExpiresAt: Date | null; now: Date; capacityFree: boolean; alreadyAppliedCallback: boolean }): PaymentCallbackDecision {
  if (o.alreadyAppliedCallback || o.status === 'CONFIRMED') return { action: 'ALREADY_CONFIRMED' };
  if (o.status === 'CANCELLED') return { action: 'REFUND_DUE', reason: 'RESERVATION_CANCELLED', alternates: true };
  if (o.status === 'HELD' && !isExpired(o.holdExpiresAt, o.now)) return { action: 'CONFIRM' };
  if (o.status === 'PENDING') return { action: 'CONFIRM' };
  // HELD past expiry, or already EXPIRED
  return o.capacityFree ? { action: 'CONFIRM_RECLAIMED' } : { action: 'REFUND_DUE', reason: o.status === 'EXPIRED' ? 'EXPIRED_SLOT_TAKEN' : 'RESERVATION_EXPIRED_NO_RECLAIM', alternates: true };
}

// ── origin, commission basis, override audit ──
export type CommissionBasis = { basis: 'DIRECT_ZERO' | 'DIRECT_CONTRACTED' | 'MARKETPLACE_POLICY' | 'MARKETPLACE_CONTRACTED'; bps: number | null; agreementVersion: string | null };
export type ProviderContract = { agreementVersion: string; directBps?: number; marketplaceBps?: number } | null;
/** Direct visits carry ZERO commission unless a contract explicitly says otherwise. A marketplace visit takes the contracted rate, else defers to the commission policy (bps null: not invented here). */
export function decideCommissionBasis(origin: Origin, contract: ProviderContract): CommissionBasis {
  if (!isMarketplaceOrigin(origin)) {
    return contract && typeof contract.directBps === 'number' && contract.directBps > 0
      ? { basis: 'DIRECT_CONTRACTED', bps: contract.directBps, agreementVersion: contract.agreementVersion }
      : { basis: 'DIRECT_ZERO', bps: 0, agreementVersion: contract?.agreementVersion ?? null };
  }
  return contract && typeof contract.marketplaceBps === 'number'
    ? { basis: 'MARKETPLACE_CONTRACTED', bps: contract.marketplaceBps, agreementVersion: contract.agreementVersion }
    : { basis: 'MARKETPLACE_POLICY', bps: null, agreementVersion: contract?.agreementVersion ?? null };
}
export type OverrideAudit = { at: string; actor: string; reason: string; from: CommissionBasis; to: CommissionBasis };
/** The stored origin and basis never change; the effective basis is the latest audited override, and an override needs a reason, an actor, and may never move a direct visit to a marketplace basis. */
export function applyOverride(original: CommissionBasis, origin: Origin, o: { actor: string; reason: string; to: CommissionBasis; at: Date }): { ok: true; audit: OverrideAudit } | { ok: false; code: string } {
  if (!o.actor?.trim()) return { ok: false, code: 'ACTOR_REQUIRED' };
  if (!o.reason?.trim() || o.reason.trim().length < 10) return { ok: false, code: 'REASON_REQUIRED' };
  if (!isMarketplaceOrigin(origin) && o.to.basis.startsWith('MARKETPLACE')) return { ok: false, code: 'DIRECT_VISIT_CANNOT_BECOME_MARKETPLACE' };
  if (o.to.bps !== null && (!Number.isInteger(o.to.bps) || o.to.bps < 0 || o.to.bps > 10_000)) return { ok: false, code: 'INVALID_BPS' };
  return { ok: true, audit: { at: o.at.toISOString(), actor: o.actor, reason: o.reason.trim(), from: original, to: o.to } };
}
export const effectiveBasis = (original: CommissionBasis, overrides: OverrideAudit[]): CommissionBasis => (overrides.length ? overrides[overrides.length - 1].to : original);

// ── listing pause ──
export type ListingState = 'PUBLISHED' | 'PAUSED' | 'UNPUBLISHED' | 'NONE';
/** A paused or unpublished listing stops NEW marketplace-origin bookings only. Direct origins, existing reservations, reschedules, cancels and refunds are untouched. */
export function newBookingAllowed(o: { origin: Origin; listing: ListingState }): { ok: true } | { ok: false; code: 'LISTING_PAUSED' | 'LISTING_NOT_PUBLISHED' } {
  if (!isMarketplaceOrigin(o.origin)) return { ok: true };
  if (o.listing === 'PUBLISHED') return { ok: true };
  return { ok: false, code: o.listing === 'PAUSED' ? 'LISTING_PAUSED' : 'LISTING_NOT_PUBLISHED' };
}

// ── external calendars ──
export type ExternalBusy = { startsAt: Date; endsAt: Date };
export type ExternalSync = { syncedAt: Date | null; busy: ExternalBusy[] };
export const isExternalStale = (syncedAt: Date | null, now: Date, maxAgeMs = EXTERNAL_CALENDAR_MAX_AGE_MS) => !syncedAt || now.getTime() - syncedAt.getTime() > maxAgeMs;
/**
 * New reservations on a resource whose external calendar is stale are honest PENDING (not CONFIRMED) until a fresh sync verifies them. Direct walk-ins at the desk are
 * the provider's own act and confirm at once.
 */
export function initialStatus(o: { origin: Origin; externalStale: boolean; needsPayment: boolean }): ReservationStatus {
  if (o.origin === 'WALK_IN') return 'CONFIRMED';
  if (o.externalStale) return 'PENDING';
  return o.needsPayment ? 'HELD' : 'CONFIRMED';
}
export type ReconcilePlan = { blockSlotIds: string[]; conflicts: { reservationId: string; slotId: string }[] };
/** A fresh external sync: a slot overlapping a busy range with free capacity is blocked; a slot overlapping one that already holds reservations is a CONFLICT to re-offer. */
export function planExternalReconcile(slots: { id: string; startsAt: Date; endsAt: Date; reserved: number; reservationIds: string[] }[], busy: ExternalBusy[]): ReconcilePlan {
  const plan: ReconcilePlan = { blockSlotIds: [], conflicts: [] };
  for (const s of slots) {
    if (!busy.some((b) => b.startsAt < s.endsAt && b.endsAt > s.startsAt)) continue;
    if (s.reserved === 0) plan.blockSlotIds.push(s.id);
    else for (const r of s.reservationIds) plan.conflicts.push({ reservationId: r, slotId: s.id });
  }
  return plan;
}

// ── alternate offers ──
export type OfferSlot = { id: string; resourceId: string; orgId: string; startsAt: Date; capacity: number; reserved: number; blocked?: boolean };
/** Up to `n` free slots: same resource first, then the same organisation, nearest in time. Never offers a blocked, full or past slot. */
export function alternateOffers(slots: OfferSlot[], wanted: { resourceId: string; orgId: string; startsAt: Date }, now: Date, n = 3): OfferSlot[] {
  return slots
    .filter((s) => !s.blocked && s.reserved < s.capacity && s.startsAt > now && s.orgId === wanted.orgId && !(s.resourceId === wanted.resourceId && s.startsAt.getTime() === wanted.startsAt.getTime()))
    .sort((a, b) => Number(a.resourceId !== wanted.resourceId) - Number(b.resourceId !== wanted.resourceId) || Math.abs(a.startsAt.getTime() - wanted.startsAt.getTime()) - Math.abs(b.startsAt.getTime() - wanted.startsAt.getTime()))
    .slice(0, n);
}

// ── waitlist ──
export type WaitEntry = { id: string; patientSub: string; createdAt: Date; windowFrom: Date; windowTo: Date; resourceId: string | null; status: 'WAITING' | 'OFFERED' | 'ACCEPTED' | 'EXPIRED' | 'CANCELLED' };
/** First come, first served among entries whose window contains the released slot; an entry already holding an offer is skipped. */
export function nextWaiting(entries: WaitEntry[], slot: { resourceId: string; startsAt: Date }): WaitEntry | null {
  return entries.filter((e) => e.status === 'WAITING' && (!e.resourceId || e.resourceId === slot.resourceId) && e.windowFrom <= slot.startsAt && slot.startsAt <= e.windowTo)
    .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime() || a.id.localeCompare(b.id))[0] ?? null;
}
