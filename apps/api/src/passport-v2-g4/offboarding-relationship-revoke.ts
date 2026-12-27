import { Injectable, type Provider } from '@nestjs/common';
import { ModuleRef } from '@nestjs/core';
import { isPortRemote, type Env } from '@kiorly/platform/common/ports/port-config';
import { PortClients, PortError, decodeWire, encodeWire, registerLocalPlatformScopedReaders, revokeOffboardingRelationships, validateOffboardingRevokeInput, type OffboardingRevokeInput } from '@kiorly/platform/service-ports/service-ports-public';
import { PrismaService } from '@kiorly/platform/prisma/prisma.service';
import { ZoneReads } from '@kiorly/platform/prisma/zone-reads';

/**
 * M4 caller adapter for `patient-identity.offboardingRevokeRelationships` (P12-13b).
 * - Remote port: signed `PortClients` call with deterministic business idempotency key (same invocation retries share key and body). Non-durable op:
 *   an unreachable peer rejects and NEVER falls back to a local write.
 * - Local default (monolith): BC owner store helper on the single local Prisma client (no PortRegistry needed on a non-serving service).
 */
@Injectable()
export class OffboardingRelationshipRevoker {
  env: Env = process.env; // overridable in tests (same convention as PortClients.env)
  constructor(private readonly prisma: PrismaService, private readonly moduleRef: ModuleRef) {}

  async revoke(rawInput: OffboardingRevokeInput): Promise<{ count: number }> {
    const input = validateOffboardingRevokeInput(rawInput);
    let raw: unknown;
    if (isPortRemote('patient-identity', this.env)) {
      const clients = this.moduleRef.get(PortClients, { strict: false });
      if (!clients) throw new PortError(503, 'PORT_NOT_CONFIGURED', 'PortClients is unavailable for remote patient-identity');
      const idempotencyKey = `relationship-revoke:${input.transitionId}:${input.nowIso}`;
      raw = decodeWire(await clients.get('patient-identity').offboardingRevokeRelationships(encodeWire(input), { idempotencyKey }));
    } else {
      raw = await revokeOffboardingRelationships(this.prisma, input);
    }
    const count = (raw as { count?: unknown } | null)?.count;
    if (!raw || typeof raw !== 'object' || typeof count !== 'number' || !Number.isInteger(count) || count < 0) {
      throw new PortError(503, 'OWNER_PORT_BAD_RESPONSE', 'offboardingRevokeRelationships returned an invalid result');
    }
    return { count };
  }
}

export const LOCAL_PLATFORM_SCOPED_READS = Symbol('LOCAL_PLATFORM_SCOPED_READS');
/**
 * Binds the policy-wrapped local `IdentityRelationship` reader on bootstrap only when `owner-read-platform` is not remote.
 * Factory with explicit `inject` tokens (never `import type` constructor metadata, which Nest cannot resolve for PrismaService).
 */
export const LOCAL_PLATFORM_SCOPED_READS_PROVIDER: Provider = {
  provide: LOCAL_PLATFORM_SCOPED_READS,
  useFactory: (reads: ZoneReads, prisma: PrismaService) => { registerLocalPlatformScopedReaders(reads, prisma); return true; },
  inject: [ZoneReads, PrismaService],
};

