import { SVC, type ServiceHandles } from '@kiorly/platform/common/ports/service-handles';
import { PatientProfileReads } from '../common/patient-profile-reads';
import { Injectable, Inject } from '@nestjs/common';
import { PROVIDER_OWNED_READS, type ProviderOwnedReads, PROVIDER_OWNED_ACCESS, type ProviderOwnedAccess } from '@kiorly/platform/common/ports/owner-reads.port';
import { badRequest, notFound } from '@kiorly/platform/common/errors';
import { FlagsService } from '@kiorly/platform/control-plane/control-plane-public';
import { PrismaService } from '@kiorly/platform/prisma/prisma.service';
import { accreditationOf, distanceKm, openNow } from './facility-facts';
import { rankLabs, type LabCandidate } from './ranking';

export const FLAG_COMPARE = 'kiorly.lab_compare';
const MAX_QUOTES = 8;
/** Verified-review rating: the existing Review model is bound to a clinic appointment (bookingId, kiorlyAppointmentId), so it cannot carry lab reviews. Until a lab review bound to a RESULT_RELEASED booking exists, the honest answer is "none". */
export const RATING_STUB = { status: 'NOT_AVAILABLE' as const, average: null, count: 0, reason: 'VERIFIED_LAB_REVIEWS_NOT_LIVE' };

type LabTestDto = Awaited<ReturnType<ServiceHandles['lab']['searchTests']>>['items'][number];

/**
 * Multi-lab search and comparison (L-32..L-35, ADR-077). Facts come from the lab (prices, quote) and from verified facility records (accreditation).
 * The ranking function never sees a commission rate (see ranking.ts and its invariance test).
 */
@Injectable()
export class DiagnosticsService {
  constructor(private readonly prisma: PrismaService, @Inject(SVC.lab) private readonly lab: ServiceHandles['lab'], private readonly flags: FlagsService, @Inject(PROVIDER_OWNED_READS) private readonly providerOwned: ProviderOwnedReads, @Inject(PROVIDER_OWNED_ACCESS) private readonly providerAccess: ProviderOwnedAccess, private readonly profiles: PatientProfileReads) {}

  private async market(sub: string) { return (await this.profiles.marketOf(sub)) ?? 'EG'; }

  async compare(sub: string, q: { tests?: string; orderId?: string; home?: boolean; lat?: number; lng?: number; maxKm?: number; preferredLabId?: string }) {
    await this.flags.assertEnabled(FLAG_COMPARE, { market: await this.market(sub) });
    let codes = (q.tests ?? '').split(',').map((x) => x.trim()).filter(Boolean);
    if (q.orderId) {
      const o = await this.providerOwned.labOrder.findUnique({ where: { id: q.orderId } });
      if (!o || o.sub !== sub) throw notFound('LAB_ORDER_NOT_FOUND', 'Lab order not found');
      codes = (o.tests as { code?: string }[]).map((t) => t.code).filter((c): c is string => !!c);
    }
    codes = [...new Set(codes)];
    if (!codes.length || codes.length > 20) throw badRequest('INVALID_TESTS', '1-20 distinct test codes');
    const cat = (await this.lab.searchTests({})).items as (LabTestDto & { partnerId: string | null })[];
    const byLab = new Map<string, { partnerId: string | null; name: string; tests: Map<string, LabTestDto> }>();
    for (const t of cat) {
      const g = byLab.get(t.labId) ?? { partnerId: t.partnerId, name: t.labName, tests: new Map() };
      g.tests.set(t.code, t); byLab.set(t.labId, g);
    }
    const facilities = new Map((await this.providerAccess.labFacilityRecord().findMany({ where: { labId: { in: [...byLab.keys()] } } })).map((f) => [f.labId, f]));
    const here = typeof q.lat === 'number' && typeof q.lng === 'number' ? { lat: q.lat, lng: q.lng } : null;
    const cands: LabCandidate[] = [];
    for (const [labId, g] of byLab) {
      const f = facilities.get(labId);
      const prices: Record<string, number> = {}; const tat: Record<string, number> = {}; const coord: Record<string, string[]> = {};
      for (const c of codes) { const t = g.tests.get(c); if (t) { prices[c] = t.priceMinor; if (typeof t.turnaroundHours === 'number') tat[c] = t.turnaroundHours; if (t.coordinatedWith?.length) coord[c] = t.coordinatedWith; } }
      const covers = codes.every((c) => g.tests.has(c));
      const home = covers && codes.every((c) => g.tests.get(c)!.homeCollection) && (f ? f.homeCollection : true);
      cands.push({ labId, name: g.name, prices, turnaroundHours: tat, coordinatedWith: coord, homeCollection: home, distanceKm: here && f ? distanceKm(here, f) : null, visits: 1 });
    }
    // The lab's own quote is the price authority for the home-collection fee: ask it only for labs that can win (complete coverage), capped.
    if (q.home) {
      for (const c of cands.filter((x) => codes.every((t) => Number.isFinite(x.prices[t])) && x.homeCollection).slice(0, MAX_QUOTES)) {
        try { const quote = await this.lab.quoteFor(c.labId, codes, 'HOME', byLab.get(c.labId)!.partnerId); c.collectionFeeMinor = quote.collectionFeeMinor ?? 0; for (const t of quote.tests) c.prices[t.code] = t.priceMinor; } catch { c.homeCollection = false; /* a lab that cannot quote now is not offered for home collection */ }
      }
    }
    const m = rankLabs({ testCodes: codes, wantsHome: !!q.home, maxDistanceKm: q.maxKm, preferredLabId: q.preferredLabId }, cands);
    const detail = (labId: string) => {
      const f = facilities.get(labId); const g = byLab.get(labId)!;
      return {
        partnerId: g.partnerId, accreditation: accreditationOf(f), hours: f?.hours ? { declared: f.hours, openNow: openNow(f.hours), verified: false } : { declared: null, openNow: null, verified: false },
        homeCollection: cands.find((c) => c.labId === labId)?.homeCollection ?? false, branches: Array.isArray(f?.branches) ? (f!.branches as unknown[]) : [], facilityVerification: f?.verification ?? 'NOT_VERIFIED', rating: RATING_STUB,
        tests: codes.filter((c) => g.tests.has(c)).map((c) => ({ code: c, name: g.tests.get(c)!.name, nameAr: g.tests.get(c)!.nameAr, priceMinor: cands.find((x) => x.labId === labId)!.prices[c], sampleType: g.tests.get(c)!.sampleType, preparation: g.tests.get(c)!.preparation })),
      };
    };
    return {
      testCodes: codes, rule: ['COMPLETE_COVERAGE', 'CLINICAL_SUITABILITY', 'PATIENT_CHOICE', 'LOWEST_TOTAL_COST', 'FASTEST_TURNAROUND', 'FEWEST_VISITS', 'SAMPLE_INTEGRITY'], rankedByCommission: false,
      ranked: m.ranked.map((r) => ({ ...r, ...detail(r.labId) })), partial: m.partial.map((p) => ({ ...p, ...detail(p.labId) })), split: m.split,
    };
  }

  // ───────────── facility records (fed by the Lab verification state; ops can read, nobody edits accreditation here) ─────────────

  /** HMAC product-key feed from Kiorly Lab: the Lab's own verification state (maker-checker happens THERE). Idempotent on labId; a downgrade (REVOKED/EXPIRED) always applies. */
  async upsertFacility(i: { labId: string; name?: string; verification: string; licenceNo?: string; accreditationBody?: string; accreditationScope?: string[]; accreditationValidUntil?: string; verifiedAt?: string; lat?: number; lng?: number; hours?: unknown; homeCollection?: boolean; branches?: unknown[]; eventId?: string }) {
    if (!/^[A-Za-z0-9_-]{1,80}$/.test(i.labId ?? '')) throw badRequest('INVALID_LAB', 'labId required');
    if (!['NOT_VERIFIED', 'VERIFIED', 'EXPIRED', 'REVOKED'].includes(i.verification)) throw badRequest('INVALID_VERIFICATION', 'verification must be NOT_VERIFIED | VERIFIED | EXPIRED | REVOKED');
    const until = i.accreditationValidUntil ? new Date(i.accreditationValidUntil) : null;
    if (until && Number.isNaN(until.getTime())) throw badRequest('INVALID_DATE', 'accreditationValidUntil');
    const data = { name: i.name?.slice(0, 200), verification: i.verification, licenceNo: i.licenceNo?.slice(0, 80), accreditationBody: i.accreditationBody?.slice(0, 120), accreditationScope: i.accreditationScope?.slice(0, 500) as never, accreditationValidUntil: until, verifiedAt: i.verifiedAt ? new Date(i.verifiedAt) : null, lat: i.lat, lng: i.lng, hours: i.hours as never, homeCollection: !!i.homeCollection, branches: i.branches?.slice(0, 50) as never, sourceEventId: i.eventId };
    const row = await this.providerAccess.labFacilityRecord().upsert({ where: { labId: i.labId }, create: { id: `kx_lf_${i.labId}`.slice(0, 100), labId: i.labId, ...data }, update: data });
    await this.prisma.auditLog.create({ data: { actor: 'lab', action: 'lab.facility_record_updated', resource: 'LabFacilityRecord', resourceId: row.id, metadata: { verification: row.verification } } });
    return { labId: row.labId, verification: row.verification };
  }
  /** Ops review queue (read only): facilities that are not VERIFIED or whose accreditation ends within 60 days. Decisions are taken in the Lab, never here. */
  async reviewQueue() {
    const soon = new Date(Date.now() + 60 * 86_400_000);
    const rows = await this.providerAccess.labFacilityRecord().findMany({ where: { OR: [{ verification: { not: 'VERIFIED' } }, { accreditationValidUntil: { lte: soon } }] }, orderBy: { updatedAt: 'desc' }, take: 200 });
    return rows.map((r) => ({ labId: r.labId, name: r.name, verification: r.verification, accreditationBody: r.accreditationBody, accreditationValidUntil: r.accreditationValidUntil?.toISOString() ?? null, shownAs: accreditationOf(r).status, updatedAt: r.updatedAt.toISOString() }));
  }
}
