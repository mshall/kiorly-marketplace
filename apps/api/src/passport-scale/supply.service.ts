import { Injectable, Inject } from '@nestjs/common';
import { PROVIDER_DIRECTORY_READS, type ProviderDirectoryReads } from '@kiorly/platform/common/ports/owner-reads.port';
import type { AuthUser } from '@kiorly/platform/common/auth';
import { badRequest, forbidden } from '@kiorly/platform/common/errors';
import { normalizeDistrict } from '@kiorly/platform/common/district';
import { resolveResourceMarkets } from '@kiorly/platform/ops/ops-public';
import { PrismaService } from '@kiorly/platform/prisma/prisma.service';
import { auditPs } from './passport-scale-support';
import { authorizeReportQuery, buildSupplyReport, DIMENSIONS, protectForExport, reportToCsv, type DemandFact, type Dimension, type GeoRef, type SupplyFact, type SupplyReport } from './supply-core';

const INTEREST_OF_CARE: Record<string, string> = { DOCTORS: 'DOCTOR_VISIT', PHYSIOTHERAPY: 'PHYSIOTHERAPY', HOME_NURSING: 'HOME_NURSING' };
export interface ReportRequest { markets?: string; groupBy?: string; from?: string; to?: string; specialty?: string; service?: string; providerType?: string; city?: string; district?: string }
const SUPER = ['super_admin', 'platform_owner', 'marketplace_super_admin', 'business_super_admin'];

/**
 * s22 reports (Control Center). Supply facts are built from the provider projection (LIVE and PAUSED listings: the provider chose to list) and, when present, the observed
 * availability snapshots. Demand is only the voluntary waitlist aggregate. Nothing here reads a diagnosis, an appointment, a result or a provider list of a patient.
 */
@Injectable()
export class PassportSupplyService {
  constructor(private readonly prisma: PrismaService, @Inject(PROVIDER_DIRECTORY_READS) private readonly providerReads: ProviderDirectoryReads) {}

  authorizedMarkets(u: AuthUser): string[] { return resolveResourceMarkets({ roles: u.roles, assignments: u.assignments }).map((m) => m.toUpperCase()); }
  policy(u: AuthUser) { return { markets: this.authorizedMarkets(u), maxDimensions: 2, canDrillToDistrict: u.roles.some((r) => SUPER.includes(r) || r === 'ops_admin') }; }

  private parse(u: AuthUser, r: ReportRequest) {
    const groupBy = (r.groupBy ?? 'market').split(',').map((s) => s.trim()).filter(Boolean) as Dimension[];
    for (const g of groupBy) if (!(DIMENSIONS as readonly string[]).includes(g)) throw badRequest('GROUP_BY_INVALID', `groupBy must be some of ${DIMENSIONS.join(', ')}`);
    const markets = (r.markets ?? '').split(',').map((s) => s.trim().toUpperCase()).filter(Boolean);
    const to = r.to ? new Date(r.to) : new Date(); const from = r.from ? new Date(r.from) : new Date(to.getTime() - 28 * 86_400_000);
    if (Number.isNaN(to.getTime()) || Number.isNaN(from.getTime()) || from >= to) throw badRequest('PERIOD_INVALID', 'from must be before to');
    if ((to.getTime() - from.getTime()) / 86_400_000 > 366) throw badRequest('PERIOD_TOO_LONG', 'Observation period is limited to 366 days');
    const filters: Partial<Record<Dimension, string>> = {};
    for (const d of ['specialty', 'city', 'district'] as const) if (r[d]) filters[d] = r[d]!.trim().toLowerCase();
    for (const d of ['service', 'providerType'] as const) if (r[d]) filters[d] = r[d]!.trim().toUpperCase();
    const auth = authorizeReportQuery(this.policy(u), { markets, groupBy, filters });
    if (!auth.ok) throw forbidden(auth.code, auth.message);
    return { markets, groupBy, from, to, filters };
  }

  async facts(markets: string[], now: Date): Promise<SupplyFact[]> {
    const providers = await this.providerReads.findMany({ where: { market: { in: markets }, status: { in: ['LIVE', 'PAUSED'] } }, take: 20000 });
    const snaps = await this.prisma.passportSupplySnapshot.findMany({ where: { providerId: { in: providers.map((p) => p.id) } }, orderBy: { observedAt: 'desc' } });
    const latest = new Map<string, (typeof snaps)[number]>();
    for (const s of snaps) if (!latest.has(s.providerId)) latest.set(s.providerId, s);
    return providers.map((p): SupplyFact => {
      const s = latest.get(p.id);
      const indexedFresh = !!p.nextSlotAt && !!p.slotIndexedAt && now.getTime() - p.slotIndexedAt.getTime() <= 48 * 3_600_000 && p.nextSlotAt.getTime() >= now.getTime();
      const verified = p.verificationRegister != null || ((p.raw as { provider?: { verified?: boolean } } | null)?.provider?.verified === true);
      const slotBookable = s ? s.uniqueSlots > 0 && s.availabilityConfirmed !== false : indexedFresh;
      return {
        providerId: p.id, resourceKey: s?.resourceKey ?? `${p.clinicId}:${p.clinicianId}`, market: p.market,
        city: (p.governorate ?? '').toLowerCase() || null, district: normalizeDistrict(p.area), specialty: p.specialty ? p.specialty.toLowerCase() : null,
        service: s?.service || (p.profession === 'DENTIST' || p.specialty?.toLowerCase() === 'dentistry' ? 'DENTAL' : INTEREST_OF_CARE[p.careType] ?? 'DOCTOR_VISIT'),
        providerType: p.profession ?? 'PHYSICIAN', verified, optedIn: true, bookable: p.status === 'LIVE' && verified && slotBookable,
        availabilityConfirmed: s ? s.availabilityConfirmed : null, slotCount: s ? s.uniqueSlots : null,
        priceMinMinor: s?.priceMinMinor ?? p.minFeeMinor ?? null, priceMaxMinor: s?.priceMaxMinor ?? p.maxFeeMinor ?? null, waitHours: s?.waitHours ?? (p.nextSlotAt ? Math.max(0, (p.nextSlotAt.getTime() - now.getTime()) / 3_600_000) : null),
        observedAt: s?.observedAt ?? p.slotIndexedAt ?? null, integration: s?.integration ?? null,
      };
    });
  }

  async demand(markets: string[]): Promise<DemandFact[]> {
    const rows = await this.prisma.passportMarketWaitlist.groupBy({ by: ['market', 'city', 'area', 'interests'], where: { market: { in: markets }, status: 'ACTIVE' }, _count: { _all: true } });
    const out: DemandFact[] = [];
    for (const r of rows) for (const i of r.interests) out.push({ market: r.market, city: r.city, district: r.area, service: i, count: r._count._all });
    return out;
  }

  async geography(markets: string[]): Promise<GeoRef[]> {
    const rows = await this.prisma.marketGeography.findMany({ where: { market: { in: markets }, active: true } });
    const cities = new Set(rows.filter((r) => r.level === 'CITY').map((r) => `${r.market}|${r.key}`));
    return rows.filter((r) => r.level === 'DISTRICT' && cities.has(`${r.market}|${r.parentKey}`)).map((r) => ({ market: r.market, city: r.parentKey.toLowerCase(), district: normalizeDistrict(r.key) }));
  }

  async report(u: AuthUser, r: ReportRequest, now = new Date()): Promise<SupplyReport> {
    const q = this.parse(u, r);
    const rep = buildSupplyReport({ facts: await this.facts(q.markets, now), demand: await this.demand(q.markets), geography: await this.geography(q.markets), query: q, now });
    await auditPs(this.prisma, u.sub, 'supply.report', 'supply-report', null, { markets: q.markets, groupBy: q.groupBy, filters: q.filters, cells: rep.cells.length });
    return rep;
  }

  async exportCsv(u: AuthUser, r: ReportRequest, now = new Date()): Promise<{ filename: string; csv: string; report: SupplyReport }> {
    if (!u.roles.some((x) => SUPER.includes(x))) throw forbidden('EXPORT_NOT_ALLOWED', 'Exporting aggregates needs a super admin seat');
    const q = this.parse(u, r);
    const rep = protectForExport(buildSupplyReport({ facts: await this.facts(q.markets, now), demand: await this.demand(q.markets), geography: await this.geography(q.markets), query: { ...q, k: 10 }, now }));
    await auditPs(this.prisma, u.sub, 'supply.export', 'supply-report', null, { markets: q.markets, groupBy: q.groupBy, cells: rep.cells.length, suppressed: rep.cells.filter((c) => c.suppressed).length });
    return { filename: `supply-${q.markets.join('-')}-${now.toISOString().slice(0, 10)}.csv`, csv: reportToCsv(rep), report: rep };
  }

  async recordSnapshot(u: AuthUser, b: { providerId: string; resourceKey?: string; uniqueSlots: number; waitHours?: number; availabilityConfirmed?: boolean; integration?: string; service?: string; priceMinMinor?: number; priceMaxMinor?: number; observedAt?: string; windowDays?: number }) {
    const p = await this.providerReads.findUnique({ where: { id: b.providerId } });
    if (!p) throw badRequest('PROVIDER_NOT_FOUND', 'Unknown provider');
    if (!this.authorizedMarkets(u).includes(p.market.toUpperCase())) throw forbidden('MARKET_NOT_AUTHORIZED', 'The provider belongs to a market outside your seats');
    const observedAt = b.observedAt ? new Date(b.observedAt) : new Date(); const end = observedAt; const start = new Date(end.getTime() - (b.windowDays ?? 7) * 86_400_000);
    const row = await this.prisma.passportSupplySnapshot.upsert({
      where: { providerId_windowStart_service: { providerId: p.id, windowStart: start, service: b.service ?? '' } },
      create: { providerId: p.id, resourceKey: b.resourceKey ?? `${p.clinicId}:${p.clinicianId}`, windowStart: start, windowEnd: end, uniqueSlots: b.uniqueSlots, waitHours: b.waitHours ?? null, availabilityConfirmed: b.availabilityConfirmed ?? null, integration: b.integration ?? null, service: b.service ?? '', priceMinMinor: b.priceMinMinor ?? null, priceMaxMinor: b.priceMaxMinor ?? null, observedAt, recordedBy: u.sub },
      update: { uniqueSlots: b.uniqueSlots, waitHours: b.waitHours ?? null, availabilityConfirmed: b.availabilityConfirmed ?? null, integration: b.integration ?? null, priceMinMinor: b.priceMinMinor ?? null, priceMaxMinor: b.priceMaxMinor ?? null, observedAt, recordedBy: u.sub },
    });
    await auditPs(this.prisma, u.sub, 'supply.snapshot', 'supply-snapshot', row.id, { providerId: p.id, uniqueSlots: b.uniqueSlots });
    return { id: row.id };
  }
}
