/**
 * PASSPORT_V2 section 16 (g5): resource availability on the SINGLE booking engine. PURE planning on top of ps-05 `booking-core` (slot generation, DST, holds, payment-after-expiry, waitlist
 * order, alternates) and the guarded one-statement capacity UPDATE in `PassportBookingService.reserve` (which already takes up to six slots of one organisation atomically, all or nothing).
 * This module adds: per-vertical resource requirement templates, aligned multi-resource slot selection, partial-failure diagnosis, travel conflicts, same-day and earliest search in
 * a market zone, stale-result suppression and reconnection reconciliation, and the pharmacy inventory reservation and preparation estimate. No second calendar.
 */
import { zoneOffsetMinutes } from '@kiorly/platform/common/market-time';
import { alternateOffers, localToUtc, nextWaiting, type OfferSlot, type ResourceKind, type WaitEntry } from '../passport-care/passport-care-public';

export type Vertical = 'CLINIC' | 'DENTAL' | 'LAB_COLLECTION' | 'LAB_HOME' | 'RADIOLOGY' | 'NURSING' | 'PHARMACY';
export interface Requirement { kind: ResourceKind; role: string; skill?: string; optional?: boolean }
/** Which resources one booking of each vertical occupies at the same time. A technician or nurse is a CLINICIAN-kind resource carrying a skill. */
export const REQUIREMENTS: Record<Vertical, Requirement[]> = {
  CLINIC: [{ kind: 'CLINICIAN', role: 'clinician' }, { kind: 'ROOM', role: 'room' }],
  DENTAL: [{ kind: 'CLINICIAN', role: 'dentist' }, { kind: 'CHAIR', role: 'chair' }, { kind: 'MACHINE', role: 'equipment', optional: true }],
  LAB_COLLECTION: [{ kind: 'ROOM', role: 'collection-point' }],
  LAB_HOME: [{ kind: 'HOME_VISIT', role: 'collection-route' }],
  RADIOLOGY: [{ kind: 'MACHINE', role: 'modality' }, { kind: 'CLINICIAN', role: 'technician', skill: 'radiography' }],
  NURSING: [{ kind: 'HOME_VISIT', role: 'nurse', skill: 'required-by-service' }],
  PHARMACY: [{ kind: 'POOL', role: 'preparation-capacity' }],
};

export interface ResourceSlot { id: string; resourceId: string; orgId: string; kind: ResourceKind; startsAt: Date; endsAt: Date; capacity: number; reserved: number; blocked: boolean; skills?: string[]; areas?: string[]; observedAt?: Date }
export interface Need { vertical: Vertical; startsAt: Date; durationMin: number; bufferMinutes?: number; skill?: string; area?: string; withEquipment?: boolean; orgId: string }

/** Contiguous slots of ONE resource covering [start, end]; variable durations need several. null when the resource cannot cover the interval. */
export function coveringSlots(slots: ResourceSlot[], resourceId: string, start: number, end: number): ResourceSlot[] | null {
  const mine = slots.filter((s) => s.resourceId === resourceId).sort((a, b) => a.startsAt.getTime() - b.startsAt.getTime());
  const chain: ResourceSlot[] = []; let cursor = start;
  for (const s of mine) {
    if (s.endsAt.getTime() <= cursor) continue;
    if (s.startsAt.getTime() > cursor) return null;
    if (s.blocked || s.reserved >= s.capacity) return null;
    chain.push(s); cursor = s.endsAt.getTime();
    if (cursor >= end) return chain;
  }
  return null;
}

export type FailureCode = 'NO_RESOURCE_OF_KIND' | 'NO_CAPACITY' | 'BLOCKED' | 'SKILL_MISMATCH' | 'AREA_MISMATCH' | 'STALE_RESOURCE' | 'NOT_IN_ORGANISATION';
export type HoldPlan = { ok: true; slotIds: string[]; picks: { role: string; resourceId: string; slotIds: string[] }[] } | { ok: false; failed: { role: string; kind: ResourceKind; code: FailureCode }[]; alternates: string[] };

/**
 * All-or-nothing selection: every non-optional requirement must be covered for the SAME interval (duration plus buffer), else nothing is held. Preference: the first resource by id for
 * determinism. The plan never exceeds six slots (the engine's atomic limit). The result is a plan; the atomic take happens in `reserve`, so a lost race rolls everything back.
 */
export function planHold(slots: ResourceSlot[], n: Need, now: Date, staleAfterMs = 15 * 60_000): HoldPlan {
  const start = n.startsAt.getTime(), end = start + (n.durationMin + (n.bufferMinutes ?? 0)) * 60_000;
  const picks: { role: string; resourceId: string; slotIds: string[] }[] = []; const failed: { role: string; kind: ResourceKind; code: FailureCode }[] = [];
  for (const req of REQUIREMENTS[n.vertical]) {
    if (req.optional && !n.withEquipment) continue;
    const skill = req.skill === 'required-by-service' ? n.skill : req.skill ?? undefined;
    const ofKind = slots.filter((s) => s.kind === req.kind);
    if (!ofKind.length) { failed.push({ role: req.role, kind: req.kind, code: 'NO_RESOURCE_OF_KIND' }); continue; }
    const inOrg = ofKind.filter((s) => s.orgId === n.orgId);
    if (!inOrg.length) { failed.push({ role: req.role, kind: req.kind, code: 'NOT_IN_ORGANISATION' }); continue; }
    const bySkill = skill ? inOrg.filter((s) => s.skills?.includes(skill)) : inOrg;
    if (!bySkill.length) { failed.push({ role: req.role, kind: req.kind, code: 'SKILL_MISMATCH' }); continue; }
    const byArea = n.area && req.kind === 'HOME_VISIT' ? bySkill.filter((s) => !s.areas?.length || s.areas.includes(n.area!)) : bySkill;
    if (!byArea.length) { failed.push({ role: req.role, kind: req.kind, code: 'AREA_MISMATCH' }); continue; }
    const fresh = byArea.filter((s) => !s.observedAt || now.getTime() - s.observedAt.getTime() <= staleAfterMs);
    if (!fresh.length) { failed.push({ role: req.role, kind: req.kind, code: 'STALE_RESOURCE' }); continue; }
    const ids = [...new Set(fresh.map((s) => s.resourceId))].sort();
    let chosen: ResourceSlot[] | null = null, resourceId = '';
    for (const id of ids) { const c = coveringSlots(fresh, id, start, end); if (c) { chosen = c; resourceId = id; break; } }
    if (!chosen) { failed.push({ role: req.role, kind: req.kind, code: fresh.some((s) => s.blocked) ? 'BLOCKED' : 'NO_CAPACITY' }); continue; }
    picks.push({ role: req.role, resourceId, slotIds: chosen.map((s) => s.id) });
  }
  if (failed.length) return { ok: false, failed, alternates: [] };
  const slotIds = [...new Set(picks.flatMap((p) => p.slotIds))];
  if (slotIds.length > 6) return { ok: false, failed: [{ role: 'bundle', kind: 'POOL', code: 'NO_CAPACITY' }], alternates: [] };
  return { ok: true, slotIds, picks };
}

/** Earliest start (>= `after`, step `stepMin`) at which `planHold` succeeds, searching `horizonDays`; also reports why the first candidates failed when nothing is found. */
export function earliestStart(slots: ResourceSlot[], n: Omit<Need, 'startsAt'>, after: Date, now: Date, o: { stepMin?: number; horizonDays?: number } = {}): { startsAt: Date; plan: Extract<HoldPlan, { ok: true }> } | null {
  const step = (o.stepMin ?? 15) * 60_000, until = after.getTime() + (o.horizonDays ?? 14) * 86_400_000;
  for (let t = Math.ceil(Math.max(after.getTime(), now.getTime()) / step) * step; t <= until; t += step) {
    const p = planHold(slots, { ...n, startsAt: new Date(t) }, now);
    if (p.ok) return { startsAt: new Date(t), plan: p };
  }
  return null;
}

// ── same-day and DST-correct local day ──
export interface LocalDay { date: string; startUtc: number; endUtc: number; lengthMinutes: number }
const ymd = (ms: number, zone: string): string => { const l = new Date(ms + zoneOffsetMinutes(zone, ms, 0) * 60_000); return `${l.getUTCFullYear()}-${String(l.getUTCMonth() + 1).padStart(2, '0')}-${String(l.getUTCDate()).padStart(2, '0')}`; };
/** The local calendar day in `zone` that contains `at`: a 23-hour or 25-hour day on a DST change, never a fixed 24 hours. */
export function localDayOf(zone: string, at: Date): LocalDay {
  const date = ymd(at.getTime(), zone); const [y, m, d] = date.split('-').map(Number);
  const startUtc = localToUtc(zone, y, m, d, 0, 0) ?? localToUtc(zone, y, m, d, 1, 0)!;
  const next = new Date(Date.UTC(y, m - 1, d + 1));
  const endUtc = localToUtc(zone, next.getUTCFullYear(), next.getUTCMonth() + 1, next.getUTCDate(), 0, 0) ?? localToUtc(zone, next.getUTCFullYear(), next.getUTCMonth() + 1, next.getUTCDate(), 1, 0)!;
  return { date, startUtc, endUtc, lengthMinutes: Math.round((endUtc - startUtc) / 60_000) };
}
export const isSameDay = (zone: string, a: Date, b: Date): boolean => ymd(a.getTime(), zone) === ymd(b.getTime(), zone);
/** Absolute duration across a DST change: a 60 minute visit that starts at 01:30 on the spring-forward night ends 60 real minutes later, not at "02:30". */
export const endOf = (startsAt: Date, durationMin: number): Date => new Date(startsAt.getTime() + durationMin * 60_000);

// ── travel ──
export interface Visit { id: string; resourceId: string; startsAt: Date; endsAt: Date; area: string }
/** Travel time in minutes between two areas, from the provider's matrix; unknown pairs are treated conservatively (the matrix default). */
export type TravelMatrix = { default: number; pairs: Record<string, number> };
export const travelMinutes = (m: TravelMatrix, a: string, b: string): number => (a === b ? (m.pairs[`${a}>${b}`] ?? 0) : m.pairs[`${a}>${b}`] ?? m.pairs[`${b}>${a}`] ?? m.default);
/** A candidate visit conflicts when it overlaps a visit of the same resource or leaves less than the travel time before or after the neighbours. */
export function travelConflict(existing: Visit[], cand: Visit, m: TravelMatrix): { conflict: boolean; with?: string; reason?: 'OVERLAP' | 'NOT_ENOUGH_TRAVEL_BEFORE' | 'NOT_ENOUGH_TRAVEL_AFTER' } {
  for (const v of existing.filter((x) => x.resourceId === cand.resourceId)) {
    if (v.startsAt < cand.endsAt && v.endsAt > cand.startsAt) return { conflict: true, with: v.id, reason: 'OVERLAP' };
    if (v.endsAt <= cand.startsAt && (cand.startsAt.getTime() - v.endsAt.getTime()) / 60_000 < travelMinutes(m, v.area, cand.area)) return { conflict: true, with: v.id, reason: 'NOT_ENOUGH_TRAVEL_BEFORE' };
    if (cand.endsAt <= v.startsAt && (v.startsAt.getTime() - cand.endsAt.getTime()) / 60_000 < travelMinutes(m, cand.area, v.area)) return { conflict: true, with: v.id, reason: 'NOT_ENOUGH_TRAVEL_AFTER' };
  }
  return { conflict: false };
}

// ── stale suppression and reconnection ──
export interface ShownSlot { slotId: string; shownAt: Date; epoch: number; startsAt: Date }
export interface LiveSlot { id: string; reserved: number; capacity: number; blocked: boolean; startsAt: Date }
export type Reconciled = { slotId: string; status: 'STILL_AVAILABLE' | 'TAKEN' | 'BLOCKED' | 'PAST' | 'REMOVED' | 'STALE_UNVERIFIED' };
/**
 * A client that was offline or backgrounded shows slots it saw earlier. On reconnect each one is checked against the live row: nothing stale is bookable, and anything older than the
 * freshness limit that cannot be checked (no live row returned) is labelled STALE_UNVERIFIED rather than assumed free. Never assume a slot is still available.
 */
export function reconcileShown(shown: ShownSlot[], live: LiveSlot[], now: Date, maxAgeMs = 5 * 60_000): Reconciled[] {
  const by = new Map(live.map((l) => [l.id, l]));
  return shown.map((s) => {
    const l = by.get(s.slotId);
    if (!l) return { slotId: s.slotId, status: now.getTime() - s.shownAt.getTime() > maxAgeMs ? 'STALE_UNVERIFIED' : 'REMOVED' };
    if (l.startsAt <= now) return { slotId: s.slotId, status: 'PAST' };
    if (l.blocked) return { slotId: s.slotId, status: 'BLOCKED' };
    if (l.reserved >= l.capacity) return { slotId: s.slotId, status: 'TAKEN' };
    return { slotId: s.slotId, status: 'STILL_AVAILABLE' };
  });
}
export const suppressStale = <T extends { observedAt: Date }>(rows: T[], now: Date, maxAgeMs = 15 * 60_000): T[] => rows.filter((r) => now.getTime() - r.observedAt.getTime() <= maxAgeMs);

// ── competition for the last capacity (model, used to test the rule; the database enforces it) ──
export interface Attempt { id: string; origin: string; at: number }
/** Capacity model of the guarded UPDATE: attempts are serialised, the first n win, the rest get SLOT_TAKEN with alternates. Origin never changes the outcome (direct = marketplace). */
export function lastCapacityOutcome(capacity: number, reserved: number, attempts: Attempt[]): { winners: string[]; losers: string[] } {
  let left = capacity - reserved; const winners: string[] = [], losers: string[] = [];
  for (const a of [...attempts].sort((x, y) => x.at - y.at || x.id.localeCompare(y.id))) { if (left > 0) { winners.push(a.id); left--; } else losers.push(a.id); }
  return { winners, losers };
}

// ── cancellation recovery ──
export function planRecovery(freed: { resourceId: string; startsAt: Date }, waiting: WaitEntry[], offered: ResourceSlot[], now: Date): { offerTo: string | null; alternatesForOthers: string[] } {
  const next = nextWaiting(waiting, freed);
  const offers: OfferSlot[] = offered.map((s) => ({ id: s.id, resourceId: s.resourceId, orgId: s.orgId, startsAt: s.startsAt, capacity: s.capacity, reserved: s.reserved, blocked: s.blocked }));
  return { offerTo: next?.id ?? null, alternatesForOthers: alternateOffers(offers, { resourceId: freed.resourceId, orgId: offered[0]?.orgId ?? '', startsAt: freed.startsAt }, now).map((s) => s.id) };
}

// ── pharmacy ──
export interface StockLine { sku: string; onHand: number; reservedQty: number; reservable: boolean }
export type InventoryResult = { ok: true; reserve: { sku: string; qty: number }[] } | { ok: false; code: 'NOT_RESERVABLE' | 'INSUFFICIENT_STOCK' | 'UNKNOWN_SKU'; sku: string };
/** Only items the pharmacy marked reservable can be held (controlled and cold-chain items are not), and never more than free stock. All lines or none. */
export function reserveInventory(stock: StockLine[], lines: { sku: string; qty: number }[]): InventoryResult {
  for (const l of lines) {
    const s = stock.find((x) => x.sku === l.sku);
    if (!s) return { ok: false, code: 'UNKNOWN_SKU', sku: l.sku };
    if (!s.reservable) return { ok: false, code: 'NOT_RESERVABLE', sku: l.sku };
    if (!Number.isInteger(l.qty) || l.qty < 1 || s.onHand - s.reservedQty < l.qty) return { ok: false, code: 'INSUFFICIENT_STOCK', sku: l.sku };
  }
  return { ok: true, reserve: lines };
}
/** Preparation estimate in minutes: base per line plus queue wait; a range, never a promise. */
export function prepEstimate(o: { lines: number; queueDepth: number; minutesPerLine?: number; minutesPerQueued?: number }): { min: number; max: number } {
  const per = o.minutesPerLine ?? 3, q = o.minutesPerQueued ?? 4; const mid = o.lines * per + o.queueDepth * q;
  return { min: Math.max(2, Math.round(mid * 0.8)), max: Math.round(mid * 1.5) + 5 };
}
