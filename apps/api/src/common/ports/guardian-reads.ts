import { Injectable, Optional } from '@nestjs/common';
import { ModuleRef } from '@nestjs/core';
import { ApiError } from '@kiorly/platform/common/errors';
import { PatientService } from '@kiorly/platform/patient/patient-public';
import { PortClients, PortError } from '@kiorly/platform/service-ports/service-ports-public';

/**
 * AH-C2 P12-12b (Marketplace): the ONE client the Marketplace uses for the patient-identity guardian read ops of P12-12a
 * (`guardianFacts` G1, `guardianSummary` G2, `dependantsLive` G3, `guardianDependantIds` G4) and for `guardianCheck`.
 *
 * Where the answer comes from:
 *  - a running Marketplace service (`runService` -> `serviceExtras` -> ServicePortsModule) has PortClients: every call goes through the
 *    `patient-identity` port (in process while `SEPARATION_PORT_PATIENT_IDENTITY_REMOTE` is OFF, signed HTTP when it is ON);
 *  - a process without ServicePortsModule (the monolith AppModule in tests) falls back to the same SHARED owner code (`PatientService`
 *    guardian methods, mounted in process, identity core stays SHARED) - never to a local `dependant` table read.
 * The fallback keeps the single rule at the owner (P12-12a `guardian-read-ops.ts`): nothing identifying crosses, booleans/counts/opaque ids only.
 *
 * Fail closed: an unavailable owner (timeout, network, 5xx, circuit open, port not wired, malformed answer) is a typed 503
 * OWNER_PORT_UNAVAILABLE - never `{ allowed: true }`, never `count: 0`, never an empty id list. A definitive owner refusal (4xx:
 * INVALID_INPUT, GUARDIAN_DEPENDANTS_CAP_EXCEEDED 413) keeps its status and code; callers must refuse, never decide on a partial answer.
 * P12-12b does NOT switch `SEPARATION_PORT_PATIENT_IDENTITY_SERVE` or `_REMOTE` on; both stay at their existing defaults.
 */
export type GuardianCode = 'OK' | 'NOT_GUARDIAN' | 'GUARDIAN_ACCESS_EXPIRED';
export interface GuardianFacts { linked: boolean; expired: boolean; code: GuardianCode }
export interface GuardianSummary { count: number; countSince?: number }
export interface DependantLiveness { id: string; live: boolean }
export interface GuardianDependantRef { id: string; expired: boolean }

/** The typed 503 every converted site throws (and the P12-14 matrix pins) when the guardian source cannot answer. */
export const guardianUnavailable = (reason: string) => new ApiError(503, 'OWNER_PORT_UNAVAILABLE', 'The guardian source did not answer; try again later', { port: 'patient-identity', reason });
const isCount = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v) && v >= 0;

@Injectable()
export class GuardianReads {
  private ports: PortClients | null | undefined;

  constructor(private readonly patients: PatientService, @Optional() private readonly ref?: ModuleRef) {}

  /** The port client when this process has one (Marketplace service); null in a process built from the plain AppModule. */
  private client(): { [op: string]: (input?: unknown) => Promise<unknown> } | null {
    if (this.ports === undefined) {
      try { this.ports = this.ref?.get(PortClients, { strict: false }) ?? null; } catch { this.ports = null; }
    }
    return this.ports ? (this.ports.get('patient-identity') as unknown as { [op: string]: (input?: unknown) => Promise<unknown> }) : null;
  }

  /** Keep the owner's definitive 4xx refusal; everything else is the typed 503 refusal (never a permissive default). */
  private async answered<T>(call: () => Promise<T>): Promise<T> {
    try {
      return await call();
    } catch (e) {
      if (e instanceof PortError) {
        if (e.status >= 400 && e.status < 500) throw new ApiError(e.status, e.code, e.message || 'Guardian read refused');
        throw guardianUnavailable(e.code);
      }
      throw e;
    }
  }

  /** `guardianCheck` (the existing P12-12a port op): `{ allowed }` = linked and not expired, owner clock; fail closed on blank input. */
  async guardianCheck(sub: string, dependantId: string): Promise<{ allowed: boolean }> {
    const c = this.client();
    if (!c) {
      const f = await this.patients.guardianFacts({ sub, dependantId });
      return { allowed: f.linked === true && f.expired === false };
    }
    const raw = (await this.answered(() => c.guardianCheck({ sub, dependantId }))) as { allowed?: unknown } | null;
    return { allowed: raw?.allowed === true };
  }

  /** G1 `guardianFacts`: linked = row exists for this guardian and id, not soft-deleted (expiry ignored); expired = linked and expiresAt <= owner now. */
  async guardianFacts(sub: string, dependantId: string): Promise<GuardianFacts> {
    const c = this.client();
    const raw = (c ? await this.answered(() => c.guardianFacts({ sub, dependantId })) : await this.patients.guardianFacts({ sub, dependantId })) as { linked?: unknown; expired?: unknown; code?: unknown } | null;
    if (!raw || typeof raw.linked !== 'boolean' || typeof raw.expired !== 'boolean') throw guardianUnavailable('BAD_RESPONSE');
    const linked = raw.linked;
    const expired = linked && raw.expired === true;
    const code: GuardianCode = !linked ? 'NOT_GUARDIAN' : expired ? 'GUARDIAN_ACCESS_EXPIRED' : 'OK';
    return { linked, expired, code };
  }

  /** G2 `guardianSummary`: `count` = every row of the guardian (soft-deleted included, parity with D4); `countSince` = rows created strictly after `since` (D3 `gt`). */
  async guardianSummary(sub: string, since?: Date): Promise<GuardianSummary> {
    const c = this.client();
    const input = since === undefined ? { sub } : { sub, since: since.toISOString() };
    const raw = (c ? await this.answered(() => c.guardianSummary(input)) : await this.patients.guardianSummary(input)) as { count?: unknown; countSince?: unknown } | null;
    if (!raw || !isCount(raw.count)) throw guardianUnavailable('BAD_RESPONSE');
    if (raw.countSince === undefined) return { count: raw.count };
    if (!isCount(raw.countSince)) throw guardianUnavailable('BAD_RESPONSE');
    return { count: raw.count, countSince: raw.countSince };
  }

  /** G3 `dependantsLive`: one liveness answer per id (1 to 100 per call), live = exists, not deleted, not expired (owner clock). */
  async dependantsLive(ids: string[]): Promise<DependantLiveness[]> {
    const c = this.client();
    const raw = (c ? await this.answered(() => c.dependantsLive({ ids })) : await this.patients.dependantsLive({ ids })) as { items?: unknown } | null;
    const items = raw?.items;
    if (!Array.isArray(items) || items.length !== ids.length) throw guardianUnavailable('BAD_RESPONSE');
    const out: DependantLiveness[] = [];
    for (const it of items as Array<{ id?: unknown; live?: unknown }>) {
      if (!it || typeof it.id !== 'string' || typeof it.live !== 'boolean') throw guardianUnavailable('BAD_RESPONSE');
      out.push({ id: it.id, live: it.live });
    }
    // The answer must name exactly the requested ids (multiset): never let a missing or substituted answer read as "not live".
    const want = [...ids].sort(); const got = out.map((x) => x.id).sort();
    if (want.some((id, i) => id !== got[i])) throw guardianUnavailable('BAD_RESPONSE');
    return out;
  }

  /** G4 `guardianDependantIds`: the guardian's non-deleted links (expired included, flagged), oldest first; more than 100 is the owner's 413 refusal. */
  async guardianDependantIds(sub: string): Promise<GuardianDependantRef[]> {
    const c = this.client();
    const raw = (c ? await this.answered(() => c.guardianDependantIds({ sub })) : await this.patients.guardianDependantIds({ sub })) as { items?: unknown } | null;
    const items = raw?.items;
    if (!Array.isArray(items)) throw guardianUnavailable('BAD_RESPONSE');
    const out: GuardianDependantRef[] = [];
    for (const it of items as Array<{ id?: unknown; expired?: unknown }>) {
      if (!it || typeof it.id !== 'string' || typeof it.expired !== 'boolean') throw guardianUnavailable('BAD_RESPONSE');
      out.push({ id: it.id, expired: it.expired });
    }
    return out;
  }
}
