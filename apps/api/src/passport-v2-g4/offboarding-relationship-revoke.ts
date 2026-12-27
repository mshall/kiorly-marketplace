import { Injectable, type Provider } from '@nestjs/common';
import { ModuleRef } from '@nestjs/core';
import { isPortRemote, type Env } from '@kiorly/platform/common/ports/port-config';
import { PortClients, PortError, PortUnavailableError, decodeWire, encodeWire, registerLocalPlatformScopedReaders, revokeOffboardingRelationships, validateOffboardingRevokeInput, type OffboardingRevokeInput } from '@kiorly/platform/service-ports/service-ports-public';
import { PrismaService } from '@kiorly/platform/prisma/prisma.service';
import { ZoneReads } from '@kiorly/platform/prisma/zone-reads';

/**
 * M4 caller adapter for `patient-identity.offboardingRevokeRelationships` (P12-13b).
 * - Remote port: signed `PortClients` call with deterministic business idempotency key (same invocation retries share key and body). Non-durable op:
 *   an unreachable peer rejects and NEVER falls back to a local write.
 * - Local default (monolith): BC owner store helper on the single local Prisma client (no PortRegistry needed on a non-serving service).
 */
const REVOKE_TARGET_CHUNK = 200; // matches owner `offboardingRevokeRelationships` targetIds maximum (1..200)

@Injectable()
export class OffboardingRelationshipRevoker {
  env: Env = process.env; // overridable in tests (same convention as PortClients.env)
  constructor(private readonly prisma: PrismaService, private readonly moduleRef: ModuleRef) {}

  async revoke(rawInput: OffboardingRevokeInput): Promise<{ count: number }> {
    // N2: owner contract caps `targetIds` at 200 per call while an org can have up to 500 facilities plus orgId. Chunk sequentially at <=200.
    const totalTargets = rawInput && typeof rawInput === 'object' && Array.isArray(rawInput.targetIds) ? rawInput.targetIds : null;
    if (!totalTargets || totalTargets.length === 0) throw new PortError(400, 'INVALID_INPUT', 'targetIds must be a non-empty array');
    const chunkCount = Math.ceil(totalTargets.length / REVOKE_TARGET_CHUNK);
    let total = 0;
    const remote = isPortRemote('patient-identity', this.env);
    const clients = remote ? this.moduleRef.get(PortClients, { strict: false }) : null;
    if (remote && !clients) throw new PortError(503, 'PORT_NOT_CONFIGURED', 'PortClients is unavailable for remote patient-identity');
    for (let i = 0; i < chunkCount; i++) {
      // Each chunk is independently validated by the owner closed contract; deterministic key per (transition, nowIso, chunk index).
      const input = validateOffboardingRevokeInput({ ...rawInput, targetIds: totalTargets.slice(i * REVOKE_TARGET_CHUNK, (i + 1) * REVOKE_TARGET_CHUNK) });
      try {
        const raw = remote
          ? decodeWire(await clients!.get('patient-identity').offboardingRevokeRelationships(encodeWire(input), { idempotencyKey: `relationship-revoke:${input.transitionId}:${input.nowIso}:chunk-${i}` }))
          : await revokeOffboardingRelationships(this.prisma, input);
        const count = (raw as { count?: unknown } | null)?.count;
        if (!raw || typeof raw !== 'object' || typeof count !== 'number' || !Number.isInteger(count) || count < 0) {
          throw new PortError(503, 'OWNER_PORT_BAD_RESPONSE', 'offboardingRevokeRelationships returned an invalid result');
        }
        total += count;
      } catch (e) {
        // Fail closed: any chunk refusal or failure aborts the whole revoke before takeEffect's local transaction; never continue to later chunks, never fall back locally.
        if (e instanceof PortUnavailableError) throw e;
        const st = (e as { status?: unknown } | null)?.status;
        if (typeof st === 'number' && st >= 500 && st < 600) throw e;
        throw new PortError(503, 'OWNER_PORT_UNAVAILABLE', 'offboarding revoke chunk failed');
      }
    }
    return { count: total };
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

