import { Injectable, Optional } from '@nestjs/common';
import { ModuleRef } from '@nestjs/core';
import { ApiError } from '@kiorly/platform/common/errors';
import { newId } from '@kiorly/platform/common/ids';
import { isPortRemote, type Env } from '@kiorly/platform/common/ports/port-config';
import { PatientService } from '@kiorly/platform/patient/patient-public';
import { PortClients, PortError } from '@kiorly/platform/service-ports/service-ports-public';

/**
 * Q-308 C10 slice S3a (Marketplace): the ONE client of the two `CareFamilyGrant` owner commands of the `patient-identity` port (backend-components 0.87.0, BC PR 246):
 * `updateCareFamilyGrantScopes` and `revokeCareFamilyGrant`. The Marketplace no longer writes the kernel table itself. Sibling of `PatientProfileOps` and keeps its rules:
 *  - `patient-identity` REMOTE (`SEPARATION_PORT_PATIENT_IDENTITY_REMOTE` ON): the command goes through the port (signed HTTP), no PortClients or any failure is the 503, never a local fallback,
 *    with a mutating idempotency key `care-grant-scopes:<sub>:<grantId>:<callId>` / `care-grant-revoke:<sub>:<grantId>:<callId>` (the owner's key recipe);
 *  - REMOTE OFF (default): calls the SAME shared owner code (`PatientService.*Command`), never a local `careFamilyGrant` write. The in-process registry holds write commands only on the
 *    serving owner, so it is not used here (same pattern as `OffboardingRelationshipRevoker`, P12-13b);
 *  - fail closed: an unavailable owner (timeout past `deadlineMs`, network, 5xx, 408/425/429, circuit open, port not wired, malformed answer) is the typed 503 `OWNER_PORT_UNAVAILABLE`
 *    and nothing is reported as written; a definitive owner refusal (404 `GRANT_NOT_FOUND`, 400) keeps its status and code. The caller keeps its own audit event and writes it only after the owner answered.
 *  - a command is safe to repeat: the scope update writes absolute scopes, a revoke of an already revoked grant answers `revoked: false`. A fresh `callId` is made per call, so two
 *    separate commands never share a key; a transport retry reuses the key it was given.
 * Answers carry only the grant id, the scope names and the boolean result (never owner or member subjects, status or timestamps).
 */
export const CARE_GRANT_WRITE_DEADLINE_MS = 5000; // the PORT_DEFS timeout of both ops
const RETRYABLE_4XX = new Set([408, 425, 429]);
type Op = (input: unknown, opts?: { idempotencyKey: string }) => Promise<unknown>;

export const careGrantUnavailable = (reason: string) => new ApiError(503, 'OWNER_PORT_UNAVAILABLE', 'The grant owner did not answer; try again later', { port: 'patient-identity', reason });

@Injectable()
export class CareGrantWrites {
  deadlineMs = CARE_GRANT_WRITE_DEADLINE_MS;
  private ports: PortClients | null | undefined;

  constructor(private readonly patients: PatientService, @Optional() private readonly ref?: ModuleRef) {}

  env: Env = process.env; // overridable in tests (same convention as PortClients.env)

  /** The port client when `patient-identity` is remote; null when it is local. Remote without PortClients fails closed. */
  private client(): { [op: string]: Op } | null {
    if (!isPortRemote('patient-identity', this.env)) return null;
    if (this.ports === undefined) {
      try { this.ports = this.ref?.get(PortClients, { strict: false }) ?? null; } catch { this.ports = null; }
    }
    if (!this.ports) throw careGrantUnavailable('PORT_NOT_CONFIGURED');
    return this.ports.get('patient-identity') as unknown as { [op: string]: Op };
  }

  /** Keep the owner's definitive 4xx refusal; EVERYTHING else (port failure, 5xx, 408/425/429, deadline, missing owner method) is the typed 503, never a generic 500 and never a success. */
  private async answered(call: () => Promise<unknown>): Promise<unknown> {
    let timer: NodeJS.Timeout | undefined;
    const deadline = new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error('CARE_GRANT_DEADLINE')), this.deadlineMs); timer.unref?.(); });
    try {
      return await Promise.race([call(), deadline]);
    } catch (e) {
      const status = e instanceof PortError ? e.status : e instanceof ApiError ? e.getStatus() : undefined;
      if (status !== undefined && status >= 400 && status < 500 && !RETRYABLE_4XX.has(status)) throw new ApiError(status, (e as { code?: string }).code ?? 'REFUSED', (e as Error).message || 'Grant change refused');
      throw careGrantUnavailable(e instanceof PortError ? e.code : (e as Error)?.message === 'CARE_GRANT_DEADLINE' ? 'DEADLINE' : 'OWNER_ERROR');
    } finally {
      clearTimeout(timer);
    }
  }

  /** The owner sets the absolute scopes of one grant (`sub` is the grant owner). `callId` is the idempotency nonce of this command (a fresh id when omitted). */
  async setScopes(sub: string, grantId: string, scopes: string[], callId: string = newId('kx_cg')): Promise<{ id: string; scopes: string[] }> {
    const c = this.client();
    const input = { sub, grantId, scopes: [...scopes] };
    const raw = (await this.answered(async () => (c ? c.updateCareFamilyGrantScopes(input, { idempotencyKey: `care-grant-scopes:${sub}:${grantId}:${callId}` }) : this.patients.updateCareFamilyGrantScopesCommand(input)))) as { updated?: unknown; grantId?: unknown; scopes?: unknown } | null;
    if (!raw || raw.updated !== true || raw.grantId !== grantId || !Array.isArray(raw.scopes) || raw.scopes.some((s) => typeof s !== 'string')) throw careGrantUnavailable('BAD_RESPONSE');
    return { id: grantId, scopes: raw.scopes as string[] };
  }

  /** The owner or the member (`sub`) revokes one grant. `revoked: false` = it was already revoked (a repeat), which is not an error. */
  async revoke(sub: string, grantId: string, callId: string = newId('kx_cg')): Promise<{ id: string; revoked: boolean }> {
    const c = this.client();
    const input = { sub, grantId };
    const raw = (await this.answered(async () => (c ? c.revokeCareFamilyGrant(input, { idempotencyKey: `care-grant-revoke:${sub}:${grantId}:${callId}` }) : this.patients.revokeCareFamilyGrantCommand(input)))) as { revoked?: unknown; grantId?: unknown } | null;
    if (!raw || typeof raw.revoked !== 'boolean' || raw.grantId !== grantId) throw careGrantUnavailable('BAD_RESPONSE');
    return { id: grantId, revoked: raw.revoked };
  }
}
