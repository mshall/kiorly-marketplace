import { Global, Injectable, Module, Optional } from '@nestjs/common';
import { ModuleRef } from '@nestjs/core';
import { PatientService } from '@kiorly/platform/patient/patient-public';
import { PortClients } from '@kiorly/platform/service-ports/service-ports-public';

export const CONSENT_READ_PORT = Symbol('CONSENT_READ_PORT');
export const CONSENT_READ_TIMEOUT_MS = 3000;

export interface ConsentReadInput { sub: string; purpose: string }
export interface ConsentReadPortLike { effectiveConsent(input: ConsentReadInput): Promise<unknown> }
export type ConsentReadDecisionReason = 'GRANTED' | 'NO_GRANT' | 'UNKNOWN_SUBJECT' | 'INVALID_INPUT' | 'TIMEOUT' | 'PORT_ERROR' | 'MALFORMED_ANSWER';
export interface ConsentReadDecision { allowed: boolean; reason: ConsentReadDecisionReason; version: string | null; asOfMs: number | null }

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

/**
 * `patient-identity` `effectiveConsent` port client: `PortClients` (in-process registry or signed remote transport per port config) when
 * `ServicePortsModule` is mounted, otherwise the SHARED owner `PatientService.effectiveConsentRead` in the plain monolith `AppModule`
 * (the same fallback idiom as `GuardianReads`). Owner-side rows are ordered and selected by BC `createConsentReadPort` (`createdAt desc, id desc`,
 * same as `hasConsent`); this class holds no Prisma client and never reads `ConsentRecord` locally.
 */
@Injectable()
export class ConsentReads implements ConsentReadPortLike {
  private method: ((input: ConsentReadInput) => Promise<unknown>) | null | undefined;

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
}

/** Global so the four converted services and their tests resolve `CONSENT_READ_PORT` without per-module imports (same pattern as `NotificationPreferenceReadsModule`). */
@Global()
@Module({
  providers: [ConsentReads, { provide: CONSENT_READ_PORT, useExisting: ConsentReads }],
  exports: [ConsentReads, CONSENT_READ_PORT],
})
export class ConsentReadsModule {}
