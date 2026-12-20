import { Injectable, Inject } from '@nestjs/common';
import { PROVIDER_OWNED_READS, type ProviderOwnedReads } from '@kiorly/platform/common/ports/owner-reads.port';
import { badRequest } from '@kiorly/platform/common/errors';
import { PrismaService } from '@kiorly/platform/prisma/prisma.service';
import { evaluateEligibility } from '@kiorly/platform/common/eligibility';

export interface Pair { practitionerId: string; facilityId: string }
export interface Combination extends Pair { eligible: boolean; reasons: string[] }

/**
 * Which surgeon / facility pairs are bookable. The facts come from the one provider registry (never copied) and the verdict from its evaluator;
 * the agency's contractual route is a second, separate question answered here.
 */
@Injectable()
export class RouteService {
  constructor(private readonly prisma: PrismaService, @Inject(PROVIDER_OWNED_READS) private readonly providerOwned: ProviderOwnedReads) {}

  /** Every affiliated pair for a procedure (optionally narrowed), judged now. One batch of reads, no per-pair query. */
  async combinations(procedureId: string, market: string, narrow: { practitionerId?: string; facilityIds?: string[] } = {}, at = new Date()): Promise<Combination[]> {
    const affiliations = await this.providerOwned.registryAffiliation.findMany({
      where: { status: 'ACTIVE', ...(narrow.practitionerId ? { practitionerId: narrow.practitionerId } : {}), ...(narrow.facilityIds ? { facilityId: { in: narrow.facilityIds } } : {}) },
      take: 2000,
    });
    const [practitioners, facilities, privileges] = await Promise.all([
      this.providerOwned.registryPractitioner.findMany({ where: { id: { in: affiliations.map((a) => a.practitionerId) } } }),
      this.providerOwned.registryFacility.findMany({ where: { id: { in: affiliations.map((a) => a.facilityId) } } }),
      this.providerOwned.registryPrivilege.findMany({ where: { affiliationId: { in: affiliations.map((a) => a.id) }, procedureId, status: 'ACTIVE' } }),
    ]);
    const p = new Map(practitioners.map((x) => [x.id, x]));
    const f = new Map(facilities.map((x) => [x.id, x]));
    const out = new Map<string, Combination>();
    for (const a of affiliations) {
      const mine = privileges.filter((x) => x.affiliationId === a.id);
      const privilege = mine.find((x) => !x.validTo || x.validTo > at) ?? mine[0] ?? null;
      const verdict = evaluateEligibility({ market, procedureId, practitioner: p.get(a.practitionerId) ?? null, facility: f.get(a.facilityId) ?? null, affiliation: a, privilege }, at);
      const key = `${a.practitionerId}|${a.facilityId}`;
      if (!out.get(key)?.eligible) out.set(key, { practitionerId: a.practitionerId, facilityId: a.facilityId, ...verdict });
    }
    return [...out.values()];
  }

  async eligiblePairs(procedureId: string, market: string, narrow: { practitionerId?: string; facilityIds?: string[] } = {}) {
    return (await this.combinations(procedureId, market, narrow)).filter((c) => c.eligible);
  }

  /** The agency's agreements that are active at `at` (accepted by the counterparty, inside their dates). */
  activeAgreements(agencyId: string, at = new Date()) {
    return this.prisma.travelAgreement.findMany({ where: { agencyId, status: 'ACTIVE', validFrom: { lte: at }, OR: [{ validTo: null }, { validTo: { gt: at } }] } });
  }

  /**
   * Why the agency may not sell this surgeon at this facility. A facility (or facility group) agreement is always needed; it covers the surgeon only
   * when it says so, otherwise the agency also needs its own agreement with the surgeon. A hospital agreement never grants other procedures.
   */
  async routeProblems(agencyId: string, pair: Pair, procedureId: string, at = new Date()): Promise<string[]> {
    const [agreements, facility] = await Promise.all([this.activeAgreements(agencyId, at), this.providerOwned.registryFacility.findUnique({ where: { id: pair.facilityId } })]);
    const covers = (a: { procedureIds: string[] }) => !a.procedureIds.length || a.procedureIds.includes(procedureId);
    const site = agreements.filter((a) => covers(a) && ((a.counterpartyKind === 'FACILITY' && a.counterpartyId === pair.facilityId) || (a.counterpartyKind === 'FACILITY_GROUP' && !!facility?.parentId && a.counterpartyId === facility.parentId)));
    if (!site.length) return ['NO_FACILITY_AGREEMENT'];
    if (site.some((a) => a.coversPractitionerServices)) return [];
    return agreements.some((a) => covers(a) && a.counterpartyKind === 'PRACTITIONER' && a.counterpartyId === pair.practitionerId) ? [] : ['NO_PRACTITIONER_AGREEMENT'];
  }

  /** Eligibility AND contractual route, with every reason. */
  async check(agencyId: string, pair: Pair, procedureId: string, market: string): Promise<string[]> {
    const combo = (await this.combinations(procedureId, market, { practitionerId: pair.practitionerId, facilityIds: [pair.facilityId] }))[0];
    const eligibility = combo ? combo.reasons : ['AFFILIATION_NOT_ACTIVE'];
    return [...eligibility, ...(await this.routeProblems(agencyId, pair, procedureId))];
  }

  async assertSellable(agencyId: string, pair: Pair, procedureId: string, market: string) {
    const reasons = await this.check(agencyId, pair, procedureId, market);
    if (reasons.length) throw badRequest('COMBINATION_NOT_ELIGIBLE', 'This surgeon and facility cannot be offered for this procedure', { reasons });
  }
}
