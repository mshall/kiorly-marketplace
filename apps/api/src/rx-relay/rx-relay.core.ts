import { createHash } from 'node:crypto';
import { assessControlled } from '@kiorly/erx-core';
/**
 * eRx relay, pure rules (no I/O). Kiorly receives the Clinic's prescription lifecycle events on the signed Kiorly webhook and forwards each one to the
 * pharmacy that holds, or was chosen for, that prescription. Everything here is a function of its arguments so the unit tests need no database.
 */

export const RELAY_EVENT_TYPES = ['PrescriptionIssued', 'PrescriptionCancelled', 'PrescriptionSuperseded', 'PrescriptionClarificationAnswered'] as const;
export type RelayEventType = (typeof RELAY_EVENT_TYPES)[number];
export const isRelayEventType = (t: unknown): t is RelayEventType => typeof t === 'string' && (RELAY_EVENT_TYPES as readonly string[]).includes(t);

export const UNBOUND_TARGET = 'UNBOUND';
export const RELAY_MAX_ATTEMPTS = 8;
export const RELAY_LAG_ALERT_MS = 2 * 60_000;
/** The Pharmacy's signed inbound webhook (`kiorly-pharmacy` `POST /api/v1/webhooks/kiorly`; the global prefix is part of the contract with that product). */
export const PHARMACY_INBOUND_WEBHOOK_PATH = '/api/v1/webhooks/kiorly';

export type RelayStatus = 'PARKED' | 'PENDING' | 'SENDING' | 'FAILED' | 'SENT' | 'DEAD' | 'SKIPPED';

export interface RelayEnvelope { eventId: string; type: RelayEventType; aggregateType: string; aggregateId: string; target: 'PHARMACY'; occurredAt: string; data: Record<string, unknown> }
export interface ParsedRxEvent { eventId: string; type: RelayEventType; clinicId: string; encounterId: string; prescriptionId: string; version: number; occurredAt: Date; envelope: RelayEnvelope; /** PrescriptionIssued only: hashes (never values) of the consent token and patient reference. */ consentTokenSha256?: string; patientRefSha256?: string }

const sha = (v: string) => createHash('sha256').update(v).digest('hex');

const ID = (v: unknown, max = 200): v is string => typeof v === 'string' && v.length > 0 && v.length <= max;

/** Prescription ids are the encounter id for version 1 and `<encounterId>:v<N>` afterwards (the Clinic's rule). */
export function splitPrescriptionId(prescriptionId: string): { encounterId: string; version: number } {
  const m = /^(.*):v(\d{1,4})$/.exec(prescriptionId);
  return m ? { encounterId: m[1]!, version: Number(m[2]) } : { encounterId: prescriptionId, version: 1 };
}

/** Reads the minimum the router needs. Anything else stays inside `envelope.data` untouched: the relay forwards the contract payload, it never reshapes or enriches it. */
export function parseRxEvent(env: { eventId?: unknown; type?: unknown; aggregateType?: unknown; aggregateId?: unknown; occurredAt?: unknown; data?: unknown }): { ok: true; event: ParsedRxEvent } | { ok: false; code: string } {
  if (!isRelayEventType(env.type)) return { ok: false, code: 'NOT_A_RELAY_TYPE' };
  if (!ID(env.eventId)) return { ok: false, code: 'EVENT_ID_REQUIRED' };
  const d = env.data;
  if (!d || typeof d !== 'object' || Array.isArray(d)) return { ok: false, code: 'DATA_REQUIRED' };
  const data = d as Record<string, unknown>;
  // E16 safety P0: a prescription with a controlled medicine is never relayed to a pharmacy (always on; no flag or policy lifts it).
  if (env.type === 'PrescriptionIssued' && Array.isArray(data.items) && data.items.some((i) => i && typeof i === 'object' && assessControlled(i as { controlled?: boolean; schedule?: string }).blocked)) return { ok: false, code: 'CONTROLLED_NOT_PERMITTED' };
  if (!ID(data.clinicId)) return { ok: false, code: 'CLINIC_ID_REQUIRED' };
  if (!ID(data.prescriptionId)) return { ok: false, code: 'PRESCRIPTION_ID_REQUIRED' };
  const split = splitPrescriptionId(data.prescriptionId);
  const encounterId = ID(data.encounterId) ? data.encounterId : split.encounterId;
  const version = Number.isInteger(data.version) && (data.version as number) >= 1 && (data.version as number) <= 9999 ? (data.version as number) : split.version;
  const at = typeof env.occurredAt === 'string' ? new Date(env.occurredAt) : new Date();
  const occurredAt = Number.isNaN(at.getTime()) ? new Date() : at;
  return {
    ok: true,
    event: {
      eventId: env.eventId, type: env.type, clinicId: data.clinicId, encounterId, prescriptionId: data.prescriptionId, version, occurredAt,
      ...(env.type === 'PrescriptionIssued' && ID(data.consentToken, 500) ? { consentTokenSha256: sha(data.consentToken) } : {}),
      ...(env.type === 'PrescriptionIssued' && ID(data.patientRef, 200) ? { patientRefSha256: sha(data.patientRef) } : {}),
      envelope: { eventId: env.eventId, type: env.type, aggregateType: ID(env.aggregateType, 60) ? env.aggregateType : 'Prescription', aggregateId: ID(env.aggregateId) ? env.aggregateId : data.prescriptionId, target: 'PHARMACY', occurredAt: occurredAt.toISOString(), data },
    },
  };
}

export interface BindingSet {
  /** Explicit choices (patient or ops): receive PrescriptionIssued and every later event. */
  chosen: string[];
  /** Pharmacies that already acknowledged a PrescriptionIssued for this encounter (an amend re-issues to the same pharmacy). */
  issuedTo: string[];
  /** Pharmacies that hold the prescription through a Kiorly order: lifecycle events only (the content already travelled with the order; a second copy would be a duplicate). */
  orders: string[];
}

/** Which registrations receive this event. Sorted, de-duplicated. An empty list means "park it": nothing is ever broadcast. */
export function targetsFor(type: RelayEventType, b: BindingSet): string[] {
  const set = new Set<string>(type === 'PrescriptionIssued' ? [...b.chosen, ...b.issuedTo] : [...b.chosen, ...b.issuedTo, ...b.orders]);
  return [...set].sort();
}

/** 1 s, 2 s, 4 s ... capped at 5 min (the platform outbox curve), with optional jitter (0..1 fraction of the delay, default none so tests are exact). */
export function relayBackoffMs(attempts: number, jitter = 0): number {
  const base = Math.min(300_000, 1_000 * 2 ** Math.max(0, attempts));
  return Math.round(base * (1 + Math.max(0, Math.min(1, jitter)) * 0.2));
}

export type SendVerdict = { kind: 'SENT'; outcome: 'acknowledged' | 'duplicate' | 'ignored' } | { kind: 'RETRY'; error: string } | { kind: 'DEAD'; error: string };

/** Classifies the pharmacy's answer. 2xx is delivered; 408, 425, 429, 5xx and network faults are retried; every other 4xx is a decision or a configuration fault that retrying will not change (DEAD, ops replays after fixing it). */
export function classifyResponse(status: number | null, body: unknown, networkError?: string): SendVerdict {
  if (status === null) return { kind: 'RETRY', error: `NETWORK:${(networkError ?? 'error').slice(0, 80)}` };
  const b = body && typeof body === 'object' ? (body as Record<string, unknown>) : {};
  if (status >= 200 && status < 300) return { kind: 'SENT', outcome: b.duplicate === true || b.status === 'duplicate' ? 'duplicate' : b.ignored === true ? 'ignored' : 'acknowledged' };
  const code = typeof b.code === 'string' ? b.code.replace(/[^A-Z0-9_]/gi, '').slice(0, 60) : '';
  const label = `HTTP_${status}${code ? `:${code}` : ''}`;
  if (status === 408 || status === 425 || status === 429 || status >= 500) return { kind: 'RETRY', error: label };
  return { kind: 'DEAD', error: label };
}

export interface AttemptResult { status: 'SENT' | 'FAILED' | 'DEAD'; attempts: number; nextAttemptAt?: Date; lastError?: string; outcome?: string }

/** What to store after one send attempt. `attemptsBefore` is the count before this try. */
export function afterAttempt(v: SendVerdict, attemptsBefore: number, now: Date, maxAttempts = RELAY_MAX_ATTEMPTS, jitter = 0): AttemptResult {
  const attempts = attemptsBefore + 1;
  if (v.kind === 'SENT') return { status: 'SENT', attempts, outcome: v.outcome };
  if (v.kind === 'DEAD' || attempts >= maxAttempts) return { status: 'DEAD', attempts, lastError: v.error };
  return { status: 'FAILED', attempts, lastError: v.error, nextAttemptAt: new Date(now.getTime() + relayBackoffMs(attempts, jitter)) };
}
