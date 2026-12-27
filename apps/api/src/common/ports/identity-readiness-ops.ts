import { Injectable, Optional } from '@nestjs/common';
import { ModuleRef } from '@nestjs/core';
import { ApiError } from '@kiorly/platform/common/errors';
import { identityDowngradedRead } from '@kiorly/platform/patient/patient-public';
import { PrismaService } from '@kiorly/platform/prisma/prisma.service';
import { PortClients, PortError } from '@kiorly/platform/service-ports/service-ports-public';

/**
 * AH-C2 P12-28-E W3 S1 (V22.5 CP-14 slice 2): the ONE client the Marketplace uses for the derived-boolean `identityDowngraded` readiness read of
 * backend-components 0.75.0 (BC PR 227, `03d31000cb`) on the `patient-identity` port. It is the sibling of `PatientProfileOps` and keeps its three rules:
 *  - a running Marketplace service has PortClients: every call goes through the `patient-identity` port (in process while the port remote flag is OFF, signed HTTP when ON);
 *  - a process without ServicePortsModule (the plain AppModule in tests) calls the same SHARED owner code (`identityDowngradedRead`), never a local EMPI read;
 *  - fail closed: an unavailable owner (timeout, network, 5xx, circuit open, port not wired, malformed answer) is the typed 503 `OWNER_PORT_UNAVAILABLE`, never `false`
 *    ("not downgraded"). A definitive owner refusal (4xx, for example `INVALID_INPUT`) keeps its status and code.
 * Nothing identifying crosses: input is ONLY the opaque subject `sub`; the answer is ONLY `{ downgraded: boolean }` — no tx, no EMPI row, no evidence, no identifier.
 */
export const identityReadinessUnavailable = (reason: string) => new ApiError(503, 'OWNER_PORT_UNAVAILABLE', 'The identity readiness source did not answer; try again later', { port: 'patient-identity', reason });

const RETRYABLE_4XX = new Set([408, 425, 429]);
type Op = (input?: unknown) => Promise<unknown>;

@Injectable()
export class IdentityReadinessOps {
  private ports: PortClients | null | undefined;

  constructor(private readonly prisma: PrismaService, @Optional() private readonly ref?: ModuleRef) {}

  /** The port client when this process has one (Marketplace service); null in a process built from the plain AppModule. */
  private client(): { [op: string]: Op } | null {
    if (this.ports === undefined) {
      try { this.ports = this.ref?.get(PortClients, { strict: false }) ?? null; } catch { this.ports = null; }
    }
    return this.ports ? (this.ports.get('patient-identity') as unknown as { [op: string]: Op }) : null;
  }

  /**
   * Keep the owner's definitive 4xx refusal (a PortError or an owner ApiError below 500, except 408, 425 and 429, which are "try again" and read as unavailable).
   * EVERYTHING else is the typed 503: a port failure, a 5xx, a database error in the in-process owner code, a missing binding (TypeError). Never a generic 500, never a default.
   */
  private async answered<T>(call: () => Promise<T>): Promise<T> {
    try {
      return await call();
    } catch (e) {
      const status = e instanceof PortError ? e.status : e instanceof ApiError ? e.getStatus() : undefined;
      if (status !== undefined && status >= 400 && status < 500 && !RETRYABLE_4XX.has(status)) {
        throw new ApiError(status, (e as { code?: string }).code ?? 'REFUSED', (e as Error).message || 'Identity readiness read refused');
      }
      throw identityReadinessUnavailable(e instanceof PortError ? e.code : 'OWNER_ERROR');
    }
  }

  /**
   * `identityDowngraded`: `true` when the subject's identity no longer meets surgical-coordination assurance on the owner (the owner's derived rule).
   * Subject-only input `{ sub }`; the answer must be exactly one boolean under `downgraded`. A missing, widened or malformed answer is the typed 503, never `false`.
   */
  async identityDowngraded(sub: string): Promise<boolean> {
    const c = this.client();
    const raw = (await this.answered(async () => (c ? c.identityDowngraded({ sub }) : identityDowngradedRead(this.prisma, { sub })))) as { downgraded?: unknown } | null;
    if (!raw || typeof raw !== 'object' || Array.isArray(raw) || typeof raw.downgraded !== 'boolean' || Object.keys(raw).some((k) => k !== 'downgraded')) throw identityReadinessUnavailable('BAD_RESPONSE');
    return raw.downgraded;
  }
}
