import { Global, Injectable, Module, Optional } from '@nestjs/common';
import { ModuleRef } from '@nestjs/core';
import {
  CONSENT_CHANGES_DEFAULT_LIMIT,
  CONSENT_CHANGES_MAX_LIMIT,
  CONSENT_CHANGES_PORT,
  PatientService,
  parseConsentChangesAnswer,
  parseConsentChangesInput,
  type ConsentChangeRow,
  type ConsentChangesAnswer,
  type ConsentChangesCursor,
  type ConsentChangesInput,
} from '@kiorly/platform/patient/patient-public';
import { PortClients } from '@kiorly/platform/service-ports/service-ports-public';

export { CONSENT_CHANGES_DEFAULT_LIMIT, CONSENT_CHANGES_MAX_LIMIT, CONSENT_CHANGES_PORT } from '@kiorly/platform/patient/patient-public';
export type { ConsentChangeRow, ConsentChangesAnswer, ConsentChangesCursor, ConsentChangesInput } from '@kiorly/platform/patient/patient-public';

/**
 * Q-706 Marketplace consumer adapter for the additive owner change-feed read op `patient-identity.consentChanges` (BC 0.101.0, op
 * registered read-only at 3000 ms). It is the consumer half of the Q-693 `CONSENT_CHANGED` Option 1 condition (b): a bounded,
 * watermark-paged feed of appended consent decisions. This slice is additive and UNWIRED: no automation or app module imports it,
 * and it changes no trigger behaviour — it neither pauses nor enables `CONSENT_CHANGED`. On `main` today the trigger still reads its
 * owner rows directly; the `return []` pause exists only in the separate, unmerged PR 731. A later PR that connects the trigger to
 * this feed must still add replay with an overlap window and idempotency by row `id` (BC Q-706 review, non-blocking finding 1).
 *
 * Where the answer comes from (same rules as `ConsentReads` / `GuardianReads`):
 *  - a running Marketplace service has `PortClients`: every call goes through the `patient-identity` port (in process while
 *    `SEPARATION_PORT_PATIENT_IDENTITY_REMOTE` is OFF, signed HTTP when ON);
 *  - a process without `ServicePortsModule` (the plain monolith module in tests) falls back to the same SHARED owner code
 *    (`PatientService.consentChangesRead`). This class holds no database client and never reads the owner consent tables locally;
 *  - when `PortClients` IS present but the `consentChanges` op handle is absent, the adapter fails closed (`PORT_ERROR`) and never
 *    falls back to an in-process read: a service with ports must use the owner port.
 *
 * Fail closed: the input is closed to `{ cursor?, limit? }` and validated by BC `parseConsentChangesInput` (unknown keys, a caller
 * filter/subject or an open `since` window, a non-canonical cursor and a limit outside 1..200 are refused before any owner call).
 * The answer is validated by BC `parseConsentChangesAnswer` (single validator, never forked): exactly `{ items, nextCursor, hasMore }`
 * with rows strictly ascending by `(createdAt, id)`. The consumer adds only request-relative bounds: no page longer than the requested
 * limit, `hasMore` only on a full page, and a continuation page that strictly advances past the requested cursor. Every failure —
 * invalid input, timeout, missing/unwired port, any throw/rejection, malformed or out-of-bounds answer — is a typed
 * `{ ok: false, reason }` with no items, no raw message and no cause, and never throws or returns a partial page. Nothing is cached
 * between calls; errors carry no subject, purpose or row, and this module logs nothing.
 *
 */
export const CONSENT_CHANGES_READ_PORT = Symbol('CONSENT_CHANGES_READ_PORT');
/** The owner op timeout; an override can only shorten the wait, never exceed it. */
export const CONSENT_CHANGES_TIMEOUT_MS = CONSENT_CHANGES_PORT.timeoutMs;

export type ConsentChangesFailureReason = 'INVALID_INPUT' | 'TIMEOUT' | 'PORT_ERROR' | 'MALFORMED_ANSWER';
export type ConsentChangesPageResult =
  | { ok: true; items: ConsentChangeRow[]; nextCursor: ConsentChangesCursor | null; hasMore: boolean }
  | { ok: false; reason: ConsentChangesFailureReason };

export interface ConsentChangesPortLike {
  consentChanges(input: ConsentChangesInput): Promise<unknown>;
}

const fail = (reason: ConsentChangesFailureReason): ConsentChangesPageResult => ({ ok: false, reason });

/**
 * One bounded owner read: validate the closed input, call `patient-identity.consentChanges` once with the normalised `{ limit, cursor? }`
 * (default limit 100, never a filter or an open window), parse the answer with the BC validator and enforce the request-relative
 * page bounds. Never throws; a failure result carries only the reason.
 */
export async function consumeConsentChangesPage(
  port: ConsentChangesPortLike | undefined,
  input: unknown,
  opts: { timeoutMs?: number } | null = {},
): Promise<ConsentChangesPageResult> {
  let parsed: ReturnType<typeof parseConsentChangesInput>;
  try {
    parsed = parseConsentChangesInput(input);
  } catch {
    return fail('INVALID_INPUT');
  }
  let timeoutMs: number = CONSENT_CHANGES_TIMEOUT_MS;
  try {
    const raw = (opts as { timeoutMs?: unknown } | null | undefined)?.timeoutMs;
    if (raw !== undefined && raw !== null) {
      if (typeof raw !== 'number' || !Number.isFinite(raw) || raw <= 0) return fail('INVALID_INPUT');
      timeoutMs = Math.min(raw, CONSENT_CHANGES_TIMEOUT_MS);
    }
  } catch {
    return fail('INVALID_INPUT');
  }
  let fn: (input: ConsentChangesInput) => Promise<unknown>;
  try {
    if (!port) return fail('PORT_ERROR');
    const candidate = (port as ConsentChangesPortLike).consentChanges;
    if (typeof candidate !== 'function') return fail('PORT_ERROR');
    fn = (candidate as (input: ConsentChangesInput) => Promise<unknown>).bind(port);
  } catch {
    return fail('PORT_ERROR');
  }
  const payload: ConsentChangesInput = { limit: parsed.limit };
  if (parsed.cursor) payload.cursor = { createdAt: parsed.cursor.createdAt.toISOString(), id: parsed.cursor.id };
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timedOut = Symbol('consent-changes-timeout');
  let got: unknown;
  try {
    const call = Promise.resolve().then(() => fn(payload));
    call.catch(() => undefined);
    const guard = new Promise<typeof timedOut>((resolve) => {
      timer = setTimeout(() => resolve(timedOut), timeoutMs);
      timer.unref?.();
    });
    got = await Promise.race([call, guard]);
    if (got === timedOut) return fail('TIMEOUT');
  } catch {
    return fail('PORT_ERROR');
  } finally {
    if (timer) clearTimeout(timer);
  }
  let answer: ConsentChangesAnswer;
  try {
    answer = parseConsentChangesAnswer(got);
  } catch {
    return fail('MALFORMED_ANSWER');
  }
  if (answer.items.length > parsed.limit) return fail('MALFORMED_ANSWER');
  if (answer.hasMore && answer.items.length !== parsed.limit) return fail('MALFORMED_ANSWER');
  if (parsed.cursor && answer.items.length > 0) {
    const first = answer.items[0]!;
    const cursorAt = parsed.cursor.createdAt.getTime();
    const firstAt = Date.parse(first.at);
    if (!Number.isFinite(firstAt) || !(firstAt > cursorAt || (firstAt === cursorAt && first.id > parsed.cursor.id))) return fail('MALFORMED_ANSWER');
  }
  return { ok: true, items: answer.items, nextCursor: answer.nextCursor, hasMore: answer.hasMore };
}

/**
 * `patient-identity.consentChanges` DI adapter: `PortClients` when `ServicePortsModule` is mounted, otherwise the SHARED owner
 * `PatientService.consentChangesRead`. The resolved method handle is cached (never an answer). `page()` is the fail-closed read.
 */
@Injectable()
export class ConsentChangesReader implements ConsentChangesPortLike {
  private method: ((input: ConsentChangesInput) => Promise<unknown>) | null | undefined;
  private portPresent = false;

  constructor(private readonly patients: PatientService, @Optional() private readonly ref?: ModuleRef) {}

  private portMethod(): ((input: ConsentChangesInput) => Promise<unknown>) | null {
    if (this.method !== undefined) return this.method;
    this.method = null;
    this.portPresent = false;
    try {
      const ports = this.ref?.get(PortClients, { strict: false }) ?? null;
      if (!ports) return null;
      this.portPresent = true;
      const handle = ports.get('patient-identity') as unknown as { consentChanges?: unknown };
      const fn = handle.consentChanges;
      if (typeof fn !== 'function') return null;
      const call = fn as (input: ConsentChangesInput) => Promise<unknown>;
      this.method = (input: ConsentChangesInput) => call.call(handle, input);
    } catch {
      this.method = null;
    }
    return this.method;
  }

  async consentChanges(input: ConsentChangesInput): Promise<unknown> {
    const fn = this.portMethod();
    if (fn) return fn(input);
    if (this.portPresent) throw new Error('CONSENT_CHANGES_PORT_UNAVAILABLE');
    return this.patients.consentChangesRead(input);
  }

  /** Fail-closed bounded page: never throws, never a partial page. */
  async page(input: unknown = {}, opts: { timeoutMs?: number } | null = {}): Promise<ConsentChangesPageResult> {
    return consumeConsentChangesPage(this, input, opts);
  }
}

/**
 * Global so a future wiring PR can inject the reader without per-module imports (same pattern as `ConsentReadsModule`). It is NOT
 * imported by the app module in this slice; no trigger behaviour changes here (the `CONSENT_CHANGED` `return []` pause lives on PR 731).
 */
@Global()
@Module({
  providers: [ConsentChangesReader, { provide: CONSENT_CHANGES_READ_PORT, useExisting: ConsentChangesReader }],
  exports: [ConsentChangesReader, CONSENT_CHANGES_READ_PORT],
})
export class ConsentChangesModule {}
