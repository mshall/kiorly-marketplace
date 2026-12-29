import { Global, Injectable, Module, Optional } from '@nestjs/common';
import { ModuleRef } from '@nestjs/core';
import { PatientService, parseConsentTriStateAnswer, type ConsentTriState } from '@kiorly/platform/patient/patient-public';
import { PortClients } from '@kiorly/platform/service-ports/service-ports-public';

export const CONSENT_READ_PORT = Symbol('CONSENT_READ_PORT');
export const CONSENT_READ_TIMEOUT_MS = 3000;

export interface ConsentReadInput { sub: string; purpose: string }
export interface ConsentReadPortLike { effectiveConsent(input: ConsentReadInput): Promise<unknown> }
export type ConsentReadDecisionReason = 'GRANTED' | 'NO_GRANT' | 'UNKNOWN_SUBJECT' | 'INVALID_INPUT' | 'TIMEOUT' | 'PORT_ERROR' | 'MALFORMED_ANSWER';
export interface ConsentReadDecision { allowed: boolean; reason: ConsentReadDecisionReason; version: string | null; asOfMs: number | null }
export interface ConsentStatePortLike { consentState(input: ConsentReadInput): Promise<unknown> }
export type ConsentStateDecisionReason = ConsentTriState | 'INVALID_INPUT' | 'TIMEOUT' | 'PORT_ERROR' | 'MALFORMED_ANSWER';
export interface ConsentStateDecision { state: ConsentTriState | null; reason: ConsentStateDecisionReason; version: string | null; asOfMs: number | null; rowCreatedAtMs: number | null }

const PURPOSE_SHAPE = /^[A-Z][A-Z0-9_]{1,63}$/;
const ANSWER_KEYS = ['known', 'granted', 'version', 'asOf'];

const deny = (reason: ConsentReadDecisionReason): ConsentReadDecision => ({ allowed: false, reason, version: null, asOfMs: null });

function isValidInput(x: unknown): x is ConsentReadInput {
  if (!x || typeof x !== 'object') return false;
  try {
    const o = x as Record<string, unknown>;
    return typeof o.sub === 'string' && o.sub.length > 0 && o.sub.length <= 128 && typeof o.purpose === 'string' && PURPOSE_SHAPE.test(o.purpose);
  } catch { return false; }
}

interface ParsedConsentAnswer { known: boolean; granted: boolean; version: string | null; asOfMs: number }

/** Mirrors BC `parseEffectiveConsentAnswer` (`{ known, granted, version, asOf }` only): each field read once, unknown subject never grants. */
function parseAnswer(x: unknown): ParsedConsentAnswer | null {
  if (!x || typeof x !== 'object' || Array.isArray(x)) return null;
  let keys: string[]; let known: unknown; let granted: unknown; let version: unknown; let asOf: unknown;
  try {
    const o = x as Record<string, unknown>;
    keys = Object.keys(o); known = o.known; granted = o.granted; version = o.version; asOf = o.asOf;
  } catch { return null; }
  if (keys.length !== ANSWER_KEYS.length || !ANSWER_KEYS.every((k) => keys.includes(k))) return null;
  if (typeof known !== 'boolean' || typeof granted !== 'boolean') return null;
  if (!(version === null || (typeof version === 'string' && version.length <= 64))) return null;
  if (typeof asOf !== 'string') return null;
  const asOfMs = Date.parse(asOf);
  if (!Number.isFinite(asOfMs)) return null;
  if (!known && (granted || version !== null)) return null;
  return { known, granted, version: version as string | null, asOfMs };
}

/**
 * Consumer fail-closed decision for the `patient-identity.effectiveConsent` port op, with the same decision table and reason codes as BC
 * `decideConsentFailClosed` (`patient/consent/consent-port.ts`, not re-exported from a `-public` façade). Only a valid answer that is both
 * `known` and `granted` allows; unknown subject, invalid input, timeout, any throw/rejection and any malformed answer deny and never throw.
 * `asOfMs` is the owner's answer timestamp (never a consent row's `createdAt`, which the port does not return).
 */
export async function decideConsentReadFailClosed(port: ConsentReadPortLike, input: ConsentReadInput, opts: { timeoutMs?: number } | null = {}): Promise<ConsentReadDecision> {
  if (!isValidInput(input)) return deny('INVALID_INPUT');
  let sub: string; let purpose: string; let timeoutMs: number;
  try { sub = input.sub; purpose = input.purpose; timeoutMs = opts?.timeoutMs ?? CONSENT_READ_TIMEOUT_MS; } catch { return deny('INVALID_INPUT'); }
  if (!isValidInput({ sub, purpose }) || !Number.isFinite(timeoutMs) || timeoutMs <= 0) return deny('INVALID_INPUT');
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timedOut = Symbol('timeout');
  try {
    const call = Promise.resolve().then(() => port.effectiveConsent({ sub, purpose }));
    call.catch(() => undefined);
    const guard = new Promise<typeof timedOut>((resolve) => { timer = setTimeout(() => resolve(timedOut), timeoutMs); timer.unref?.(); });
    const got = await Promise.race([call, guard]);
    if (got === timedOut) return deny('TIMEOUT');
    const answer = parseAnswer(got);
    if (!answer) return deny('MALFORMED_ANSWER');
    if (!answer.known) return { allowed: false, reason: 'UNKNOWN_SUBJECT', version: null, asOfMs: answer.asOfMs };
    return answer.granted
      ? { allowed: true, reason: 'GRANTED', version: answer.version, asOfMs: answer.asOfMs }
      : { allowed: false, reason: 'NO_GRANT', version: answer.version, asOfMs: answer.asOfMs };
  } catch {
    return deny('PORT_ERROR');
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/** `decideConsentReadFailClosed` for an optionally wired port: an unwired port is a port failure (deny), never a local fallback read. */
export async function readConsentAllowed(port: ConsentReadPortLike | undefined, input: ConsentReadInput): Promise<ConsentReadDecision> {
  try {
    if (!port || typeof port.effectiveConsent !== 'function') return deny('PORT_ERROR');
  } catch {
    return deny('PORT_ERROR');
  }
  return decideConsentReadFailClosed(port, input);
}

const triFailure = (reason: ConsentStateDecisionReason): ConsentStateDecision => ({ state: null, reason, version: null, asOfMs: null, rowCreatedAtMs: null });

/**
 * Q-693 Option A tri-state consumer read for the `patient-identity.consentState` port op (BC 0.100.0), using BC `parseConsentTriStateAnswer` from the public
 * façade (single validator, never forked). Valid answers map `NO_ROW` / `NO_GRANT` / `GRANTED` to the same `state` and `reason` and carry `rowCreatedAtMs`:
 * the withdrawal row's `createdAt` epoch ms on `NO_GRANT` (parser guarantees non-null canonical ISO — also checked finite here, never `asOf` read clock),
 * or the selected row's `createdAt` epoch ms / null on `GRANTED`, or null on `NO_ROW`. Every failure (`INVALID_INPUT`, `PORT_ERROR`, `TIMEOUT`,
 * `MALFORMED_ANSWER` — including a timestamp-less 3-key `NO_GRANT` or `rowCreatedAt: null` rejected by BC parser — unwired port or missing `consentState`)
 * returns `state: null` and `rowCreatedAtMs: null` with a failure reason. A port failure is NEVER `NO_ROW`. Never throws; never uses `effectiveConsent`.
 */
export async function readConsentState(port: ConsentStatePortLike | ConsentReadPortLike | undefined, input: ConsentReadInput, opts: { timeoutMs?: number } | null = {}): Promise<ConsentStateDecision> {
  if (!isValidInput(input)) return triFailure('INVALID_INPUT');
  let fn: (input: ConsentReadInput) => Promise<unknown>;
  try {
    if (!port) return triFailure('PORT_ERROR');
    const cand = (port as ConsentStatePortLike).consentState;
    if (typeof cand !== 'function') return triFailure('PORT_ERROR');
    fn = (cand as (input: ConsentReadInput) => Promise<unknown>).bind(port);
  } catch { return triFailure('PORT_ERROR'); }
  let sub: string; let purpose: string; let timeoutMs: number;
  try { sub = input.sub; purpose = input.purpose; timeoutMs = opts?.timeoutMs ?? CONSENT_READ_TIMEOUT_MS; } catch { return triFailure('INVALID_INPUT'); }
  if (!isValidInput({ sub, purpose }) || !Number.isFinite(timeoutMs) || timeoutMs <= 0) return triFailure('INVALID_INPUT');
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timedOut = Symbol('tri-timeout');
  try {
    const call = Promise.resolve().then(() => fn({ sub, purpose }));
    call.catch(() => undefined);
    const guard = new Promise<typeof timedOut>((resolve) => { timer = setTimeout(() => resolve(timedOut), timeoutMs); timer.unref?.(); });
    const got = await Promise.race([call, guard]);
    if (got === timedOut) return triFailure('TIMEOUT');
    let answer: ReturnType<typeof parseConsentTriStateAnswer>;
    try { answer = parseConsentTriStateAnswer(got); } catch { return triFailure('MALFORMED_ANSWER'); }
    const asOfMs = Date.parse(answer.asOf);
    if (answer.state === 'NO_ROW') return { state: 'NO_ROW', reason: 'NO_ROW', version: null, asOfMs, rowCreatedAtMs: null };
    if (answer.state === 'NO_GRANT') {
      if (typeof answer.rowCreatedAt !== 'string') return triFailure('MALFORMED_ANSWER');
      const rowCreatedAtMs = Date.parse(answer.rowCreatedAt);
      if (!Number.isFinite(rowCreatedAtMs)) return triFailure('MALFORMED_ANSWER');
      return { state: 'NO_GRANT', reason: 'NO_GRANT', version: answer.version, asOfMs, rowCreatedAtMs };
    }
    const rowCreatedAtMs = answer.rowCreatedAt === null ? null : Date.parse(answer.rowCreatedAt);
    if (rowCreatedAtMs !== null && !Number.isFinite(rowCreatedAtMs)) return triFailure('MALFORMED_ANSWER');
    return { state: 'GRANTED', reason: 'GRANTED', version: answer.version, asOfMs, rowCreatedAtMs };
  } catch {
    return triFailure('PORT_ERROR');
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/**
 * `patient-identity` `effectiveConsent` / `consentState` port client: `PortClients` (in-process registry or signed remote transport per port config) when
 * `ServicePortsModule` is mounted, otherwise the SHARED owner `PatientService.effectiveConsentRead` / `consentStateRead` in the plain monolith `AppModule`
 * (the same fallback idiom as `GuardianReads`). Owner-side rows are ordered and selected by BC `createConsentReadPort` (`createdAt desc, id desc`,
 * same as `hasConsent`); this class holds no Prisma client and never reads `ConsentRecord` locally.
 */
@Injectable()
export class ConsentReads implements ConsentReadPortLike, ConsentStatePortLike {
  private method: ((input: ConsentReadInput) => Promise<unknown>) | null | undefined;
  private stateMethod: ((input: ConsentReadInput) => Promise<unknown>) | null | undefined;

  constructor(private readonly patients: PatientService, @Optional() private readonly ref?: ModuleRef) {}

  /** Resolves and caches the port method reference once (avoids building a new PortClients Proxy and closure per decision). Never caches an answer. */
  private portMethod(): ((input: ConsentReadInput) => Promise<unknown>) | null {
    if (this.method !== undefined) return this.method;
    this.method = null;
    try {
      const ports = this.ref?.get(PortClients, { strict: false }) ?? null;
      if (!ports) return null;
      const handle = ports.get('patient-identity') as unknown as { effectiveConsent?: unknown };
      const fn = handle.effectiveConsent;
      if (typeof fn !== 'function') return null;
      const call = fn as (input: ConsentReadInput) => Promise<unknown>;
      this.method = (input: ConsentReadInput) => call.call(handle, input);
    } catch {
      this.method = null;
    }
    return this.method;
  }

  async effectiveConsent(input: ConsentReadInput): Promise<unknown> {
    const fn = this.portMethod();
    return fn ? fn(input) : this.patients.effectiveConsentRead(input);
  }

  /** Resolves and caches the `consentState` method handle (never an answer), same idiom as `portMethod()`. */
  private statePortMethod(): ((input: ConsentReadInput) => Promise<unknown>) | null {
    if (this.stateMethod !== undefined) return this.stateMethod;
    this.stateMethod = null;
    try {
      const ports = this.ref?.get(PortClients, { strict: false }) ?? null;
      if (!ports) return null;
      const handle = ports.get('patient-identity') as unknown as { consentState?: unknown };
      const fn = handle.consentState;
      if (typeof fn !== 'function') return null;
      const call = fn as (input: ConsentReadInput) => Promise<unknown>;
      this.stateMethod = (input: ConsentReadInput) => call.call(handle, input);
    } catch {
      this.stateMethod = null;
    }
    return this.stateMethod;
  }

  async consentState(input: ConsentReadInput): Promise<unknown> {
    const fn = this.statePortMethod();
    return fn ? fn(input) : this.patients.consentStateRead(input);
  }
}

/** Global so the four converted services and their tests resolve `CONSENT_READ_PORT` without per-module imports (same pattern as `NotificationPreferenceReadsModule`). */
@Global()
@Module({
  providers: [ConsentReads, { provide: CONSENT_READ_PORT, useExisting: ConsentReads }],
  exports: [ConsentReads, CONSENT_READ_PORT],
})
export class ConsentReadsModule {}
