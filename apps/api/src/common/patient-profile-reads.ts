import { Global, Injectable, Module, type OnModuleInit } from '@nestjs/common';
import { PrismaService } from '@kiorly/platform/prisma/prisma.service';
import { ZoneReads } from '@kiorly/platform/prisma/zone-reads';
import { isPortRemote, type Env } from '@kiorly/platform/service-ports/service-ports-public';

/**
 * AH-C2 P12-11a: the Marketplace reads `PatientProfile` through `ZoneReads.of('PatientProfile')` (the P12-10 owner allow-list: select `sub`, `market`, `preferredLocale`; where `sub` only; `in` and `take` at most 100).
 * In the monolith the reader is the owner's own delegate (the same adapter shape as every other owner in this repository); the helper below always passes a narrow `select` and a `sub` filter, and its spec checks every
 * call it makes against the owner's own `sanitizePlatformZoneRead`, so what works here is what the separated owner accepts over the wire.
 * Fail closed: no reader registered gives the typed 503 of `ZoneReads.of`, an owner refusal or error propagates. Nothing here swallows an error or invents a default; each caller decides its own default
 * exactly where it did before (the `?? 'EG'` stays at the call site, only for a profile that is really absent).
 */
const MAX_IN = 100; // PLATFORM_ZONE_READ_POLICY.PatientProfile.maxIn

/** Registers the owner's delegate as the in-process reader ONLY when `owner-read-platform` is not remote (when remote, OwnerClientsModule supplies the signed reader; a local reader would always win over it). */
export function registerLocalPatientProfileReader(reads: ZoneReads, prisma: PrismaService, env: Env = process.env): void {
  if (isPortRemote('owner-read-platform', env)) return;
  reads.provide('PatientProfile', prisma.patientProfile);
}

@Injectable()
export class PatientProfileZoneReads implements OnModuleInit {
  constructor(private readonly prisma: PrismaService, private readonly reads: ZoneReads) {}
  onModuleInit(): void { registerLocalPatientProfileReader(this.reads, this.prisma); }
}

type Row = { sub: string; market: string | null; preferredLocale: string | null };

/** The three narrow reads of the Marketplace (R2, R4 to R11, R14, R25, R27 and the market reads of send-gate and records). Anything wider is a P12-11b op (bc PR 210) or class F. */
@Injectable()
export class PatientProfileReads {
  constructor(private readonly zoneReads: ZoneReads) {}

  /** The profile's market, or null when there is no profile (or no market): the caller keeps its own default. A refusal or an owner error rejects. */
  async marketOf(sub: string): Promise<string | null> {
    const row = (await this.zoneReads.of('PatientProfile').findUnique({ where: { sub }, select: { market: true } })) as Pick<Row, 'market'> | null;
    return row?.market ?? null;
  }

  /** Whether a profile exists for the subject (select `sub` only). */
  async exists(sub: string): Promise<boolean> {
    return (await this.zoneReads.of('PatientProfile').findUnique({ where: { sub }, select: { sub: true } })) !== null;
  }

  /** `market` and `preferredLocale` of each subject that has a profile, in chunks of 100 (the owner cap). A subject without a profile is absent from the map (the caller's LEFT JOIN meaning). */
  async factsOf(subs: readonly string[]): Promise<Map<string, { market: string | null; preferredLocale: string | null }>> {
    const out = new Map<string, { market: string | null; preferredLocale: string | null }>();
    const reader = this.zoneReads.of('PatientProfile');
    for (let i = 0; i < subs.length; i += MAX_IN) {
      const rows = (await reader.findMany({ where: { sub: { in: subs.slice(i, i + MAX_IN) } }, select: { sub: true, market: true, preferredLocale: true } })) as Row[];
      for (const r of rows) out.set(r.sub, { market: r.market, preferredLocale: r.preferredLocale });
    }
    return out;
  }

  /** `preferredLocale` of each subject whose profile is in `market`. The market filter runs here because `market` is not a `where` key of the allow-list. */
  async localesOf(market: string, subs: readonly string[]): Promise<Map<string, string | null>> {
    const out = new Map<string, string | null>();
    for (const [sub, f] of await this.factsOf(subs)) if (f.market === market) out.set(sub, f.preferredLocale);
    return out;
  }
}

/** Global so the converted services need no module import; the adapter registers the in-process reader on start-up. */
@Global()
@Module({ providers: [PatientProfileZoneReads, PatientProfileReads], exports: [PatientProfileReads] })
export class PatientProfileReadsModule {}
