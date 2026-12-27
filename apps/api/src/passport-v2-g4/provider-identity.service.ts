import { Injectable, Inject, Optional } from '@nestjs/common';
import { PROVIDER_OWNED_READS, type ProviderOwnedReads, PROVIDER_OWNED_ACCESS, type ProviderOwnedAccess } from '@kiorly/platform/common/ports/owner-reads.port';
import { OWNER_ACCESS_FLOW, runOwnerAccessTx, type OwnerAccessFlow } from '@kiorly/platform/service-ports/service-ports-public';
import { badRequest, conflict, forbidden, notFound } from '@kiorly/platform/common/errors';
import { PrismaService } from '@kiorly/platform/prisma/prisma.service';
import { ZoneReads } from '@kiorly/platform/prisma/zone-reads';
import { audit } from './g4-audit';
import {
  DUPLICATE_REVIEW_THRESHOLD, busyProjection, commitmentConflict, duplicateDecisionError, duplicateScore, evaluateSite,
  type AffiliationState, type CredentialFact, type DuplicateState, type SiteDecision, type SiteRole,
} from './provider-identity-core';

const MARKET = /^[A-Z]{2}$/;
const ROLE_BY_REL: Record<string, SiteRole> = { OWNS: 'OWNER', EMPLOYED_BY: 'EMPLOYEE', WORKS_AT: 'EMPLOYEE', CONTRACTS_WITH: 'CONTRACTOR' };

/**
 * PASSPORT V2 s10. Reads the existing Registry* identity and IdentityCredential rows and the professional calendar; writes only publication consent, affiliation disputes and duplicate review cases.
 * It grants no access to any record: evaluating a site never opens a patient file.
 */
@Injectable()
export class ProviderIdentityService {
  constructor(private readonly prisma: PrismaService, @Inject(PROVIDER_OWNED_READS) private readonly providerOwned: ProviderOwnedReads, @Inject(PROVIDER_OWNED_ACCESS) private readonly providerAccess: ProviderOwnedAccess, private readonly zoneReads: ZoneReads, @Optional() @Inject(OWNER_ACCESS_FLOW) private readonly ownerFlow?: OwnerAccessFlow) {}

  /** The decision for one practitioner at one site at one moment, with reasons. Each site is judged on its own market, credentials and affiliation. */
  async siteDecision(practitionerId: string, facilityId: string, at = new Date()): Promise<SiteDecision & { role: SiteRole | null }> {
    const [p, f] = await Promise.all([this.providerAccess.registryPractitioner().findUnique({ where: { id: practitionerId } }), this.providerOwned.registryFacility.findUnique({ where: { id: facilityId } })]);
    if (!p || !f) throw notFound('REGISTRY_RECORD_NOT_FOUND', 'Registry record not found');
    if (p.status === 'MERGED' || f.status === 'MERGED') throw conflict('REGISTRY_RECORD_MERGED', 'Use the surviving record');
    const [creds, aff, consent, rels] = await Promise.all([
      this.prisma.identityCredential.findMany({ where: { subjectKind: 'PRACTITIONER', subjectId: practitionerId } }),
      this.providerAccess.registryAffiliation().findFirst({ where: { practitionerId, facilityId }, orderBy: { createdAt: 'desc' } }),
      this.prisma.pv2PublicationConsent.findUnique({ where: { practitionerId_facilityId_market: { practitionerId, facilityId, market: f.market } } }),
      this.zoneReads.of('IdentityRelationship').findMany({ where: { sourceKind: 'PRACTITIONER', sourceId: practitionerId, status: 'ACTIVE', targetId: { in: [facilityId, f.organizationId ?? facilityId] } } }, { kind: 'ENTITY_SET', ids: [practitionerId] }),
    ]);
    const facts: CredentialFact[] = creds.map((c) => ({ type: c.type, market: c.market, status: c.status, effectiveFrom: c.effectiveFrom, expiresAt: c.expiresAt, scope: c.scope }));
    const d = evaluateSite(facts, {
      facilityId, facilityMarket: f.market, facilityStatus: f.status, role: 'EMPLOYEE',
      affiliation: aff ? { status: (aff.status === 'REVOKED' ? 'ENDED' : aff.status) as AffiliationState, validFrom: aff.validFrom, validTo: aff.validTo } : null,
      publication: consent ? { status: consent.status as 'GRANTED' | 'WITHDRAWN' | 'PENDING', market: consent.market, facilityId } : null,
    }, at);
    return { ...d, role: rels.map((r) => ROLE_BY_REL[r.type]).find(Boolean) ?? null };
  }

  /** Every site where this professional is affiliated, each with its own decision. */
  async sites(practitionerId: string, at = new Date()) {
    const affs = await this.providerAccess.registryAffiliation().findMany({ where: { practitionerId }, distinct: ['facilityId'], orderBy: { createdAt: 'desc' }, take: 100 });
    return Promise.all(affs.map(async (a) => ({ facilityId: a.facilityId, ...(await this.siteDecision(practitionerId, a.facilityId, at)) })));
  }

  /** The organisation signed in as a partner may only act on its own facilities; any other id is the same 404 as an unknown one. */
  async assertFacilityOf(orgId: string, facilityId: string) {
    const f = await this.providerOwned.registryFacility.findUnique({ where: { id: facilityId }, select: { organizationId: true } });
    if (!f || f.organizationId !== orgId) throw notFound('REGISTRY_RECORD_NOT_FOUND', 'Registry record not found');
  }
  async assertAffiliationOf(orgId: string, affiliationId: string) {
    const a = await this.providerAccess.registryAffiliation().findUnique({ where: { id: affiliationId }, select: { facilityId: true } });
    if (!a) throw notFound('AFFILIATION_NOT_FOUND', 'Affiliation not found');
    await this.assertFacilityOf(orgId, a.facilityId);
  }

  // ── publication consent (only the practitioner) ──
  async assertOwnProfile(sub: string, practitionerId: string) { await this.ownPractitioner(sub, practitionerId); }
  private async ownPractitioner(sub: string, practitionerId: string) {
    const p = await this.providerAccess.registryPractitioner().findUnique({ where: { id: practitionerId } });
    if (!p || p.accountSub !== sub) throw forbidden('NOT_YOUR_PROFILE', 'Only the professional can decide where they are published');
    return p;
  }
  async setConsent(sub: string, practitionerId: string, facilityId: string, grant: boolean) {
    await this.ownPractitioner(sub, practitionerId);
    const f = await this.providerOwned.registryFacility.findUnique({ where: { id: facilityId } });
    if (!f || !MARKET.test(f.market)) throw notFound('REGISTRY_RECORD_NOT_FOUND', 'Facility not found');
    const row = await this.prisma.pv2PublicationConsent.upsert({
      where: { practitionerId_facilityId_market: { practitionerId, facilityId, market: f.market } },
      create: { practitionerId, facilityId, market: f.market, status: grant ? 'GRANTED' : 'WITHDRAWN', decidedBy: sub, decidedAt: new Date() },
      update: { status: grant ? 'GRANTED' : 'WITHDRAWN', decidedBy: sub, decidedAt: new Date() },
    });
    await audit(this.prisma, 'PROVIDER', 'CONSENT', row.id, grant ? 'PUBLICATION_GRANTED' : 'PUBLICATION_WITHDRAWN', sub, { practitionerId, facilityId, market: f.market });
    return row;
  }

  // ── affiliation disputes ──
  async openDispute(actor: string, affiliationId: string, reason: string) {
    if (!reason?.trim()) throw badRequest('REASON_REQUIRED', 'A reason is required');
    return runOwnerAccessTx(this.ownerFlow, this.prisma, async (tx) => {
      const a = await this.providerAccess.registryAffiliation(tx).findUnique({ where: { id: affiliationId } });
      if (!a) throw notFound('AFFILIATION_NOT_FOUND', 'Affiliation not found');
      if (!['ACTIVE', 'REQUESTED', 'SUSPENDED'].includes(a.status)) throw conflict('AFFILIATION_NOT_DISPUTABLE', 'Only an open affiliation can be disputed');
      const d = await tx.pv2AffiliationDispute.create({ data: { affiliationId, raisedBy: actor, reason: reason.slice(0, 500), priorStatus: a.status } });
      await this.providerAccess.registryAffiliation(tx).update({ where: { id: affiliationId }, data: { status: 'DISPUTED', reason: 'DISPUTED' } });
      await audit(tx, 'PROVIDER', 'AFFILIATION', affiliationId, 'DISPUTE_OPENED', actor, { disputeId: d.id });
      return d;
    });
  }
  /** A person other than the one who raised it decides. UPHELD ends the affiliation; DISMISSED restores the earlier status. Only this site is affected throughout. */
  async decideDispute(id: string, actor: string, decision: 'UPHELD' | 'DISMISSED') {
    return runOwnerAccessTx(this.ownerFlow, this.prisma, async (tx) => {
      const d = await tx.pv2AffiliationDispute.findUnique({ where: { id } });
      if (!d) throw notFound('DISPUTE_NOT_FOUND', 'Dispute not found');
      if (d.status !== 'OPEN') throw conflict('DISPUTE_CLOSED', 'Already decided');
      if (d.raisedBy === actor) throw conflict('SELF_REVIEW', 'A different person must decide');
      await tx.pv2AffiliationDispute.update({ where: { id }, data: { status: decision, decidedBy: actor, decidedAt: new Date() } });
      await this.providerAccess.registryAffiliation(tx).update({ where: { id: d.affiliationId }, data: decision === 'UPHELD' ? { status: 'REVOKED', validTo: new Date(), reason: 'DISPUTE_UPHELD' } : { status: d.priorStatus, reason: null } });
      await audit(tx, 'PROVIDER', 'AFFILIATION', d.affiliationId, `DISPUTE_${decision}`, actor, { disputeId: id });
      return { id, status: decision };
    });
  }

  // ── calendar across facilities ──
  /** What facility X may see of the professional's time: own entries as busy blocks it can open elsewhere, every other facility's as opaque BUSY. */
  async busyFor(practitionerId: string, viewerFacilityId: string, from: Date, to: Date) {
    if (!(to > from) || to.getTime() - from.getTime() > 62 * 86_400_000) throw badRequest('INVALID_WINDOW', 'Ask for at most 62 days');
    const entries = await this.providerAccess.professionalCalendarEntry().findMany({ where: { practitionerId, state: { in: ['HELD', 'CONFIRMED'] }, blockedFrom: { lt: to }, blockedTo: { gt: from } }, orderBy: { blockedFrom: 'asc' }, take: 1000 });
    return busyProjection(entries.map((e) => ({ facilityId: e.facilityId, blockedFrom: e.blockedFrom, blockedTo: e.blockedTo, state: e.state })), viewerFacilityId);
  }
  /** Pre-check only; the authoritative guard remains the exclusion constraint inside ProfessionalCalendarService. */
  async wouldConflict(practitionerId: string, from: Date, to: Date) {
    const entries = await this.providerAccess.professionalCalendarEntry().findMany({ where: { practitionerId, state: { in: ['HELD', 'CONFIRMED'] }, blockedFrom: { lt: to }, blockedTo: { gt: from } }, take: 50 });
    return commitmentConflict(entries.map((e) => ({ facilityId: e.facilityId, blockedFrom: e.blockedFrom, blockedTo: e.blockedTo, state: e.state })), from, to);
  }

  // ── duplicate profiles ──
  /** Scans one market's professionals for a given record and opens review cases above the threshold. Never merges. */
  async scan(actor: string, practitionerId: string) {
    const p = await this.providerAccess.registryPractitioner().findUnique({ where: { id: practitionerId } });
    if (!p) throw notFound('REGISTRY_RECORD_NOT_FOUND', 'Practitioner not found');
    const others = await this.providerAccess.registryPractitioner().findMany({ where: { market: p.market, status: { not: 'MERGED' }, id: { not: p.id } }, take: 2000 });
    const facts = (x: typeof p) => ({ id: x.id, market: x.market, nameEn: x.nameEn, nameAr: x.nameAr, specialty: x.specialty, licenceAuthority: x.licenceAuthority, licenceNumber: x.licenceNumber, accountSub: x.accountSub });
    const opened = [];
    for (const o of others) {
      const s = duplicateScore(facts(p), facts(o));
      if (s.score < DUPLICATE_REVIEW_THRESHOLD) continue;
      const [a, b] = [p.id, o.id].sort();
      opened.push(await this.prisma.pv2DuplicateCase.upsert({ where: { primaryId_duplicateId: { primaryId: a, duplicateId: b } }, create: { primaryId: a, duplicateId: b, score: s.score, signals: s.signals, openedBy: actor }, update: {} }));
    }
    return opened;
  }
  queue(status: DuplicateState = 'OPEN') { return this.prisma.pv2DuplicateCase.findMany({ where: { status }, orderBy: { score: 'desc' }, take: 200 }); }
  /** Merge keeps `survivorId`; the other record becomes MERGED with mergedIntoId. The prior status is stored so an unmerge restores it exactly. */
  async decideDuplicate(id: string, actor: string, to: DuplicateState, survivorId?: string) {
    return runOwnerAccessTx(this.ownerFlow, this.prisma, async (tx) => {
      const c = await tx.pv2DuplicateCase.findUnique({ where: { id } });
      if (!c) throw notFound('CASE_NOT_FOUND', 'Case not found');
      const [a, b] = await Promise.all([this.providerAccess.registryPractitioner(tx).findUnique({ where: { id: c.primaryId } }), this.providerAccess.registryPractitioner(tx).findUnique({ where: { id: c.duplicateId } })]);
      if (!a || !b) throw notFound('REGISTRY_RECORD_NOT_FOUND', 'Practitioner not found');
      const err = duplicateDecisionError({ from: c.status as DuplicateState, to, actor, openedBy: c.openedBy, sameMarket: a.market === b.market });
      if (err) throw conflict(err, 'The review decision is not allowed');
      let note = c.note;
      if (to === 'MERGED') {
        if (survivorId !== a.id && survivorId !== b.id) throw badRequest('SURVIVOR_REQUIRED', 'Name which of the two records survives');
        const loser = survivorId === a.id ? b : a;
        await this.providerAccess.registryPractitioner(tx).update({ where: { id: loser.id }, data: { status: 'MERGED', mergedIntoId: survivorId } });
        note = JSON.stringify({ loserId: loser.id, priorStatus: loser.status });
      } else if (to === 'UNMERGED') {
        const m = c.note ? (JSON.parse(c.note) as { loserId: string; priorStatus: string }) : null;
        if (!m) throw conflict('NOTHING_TO_UNMERGE', 'No merge record');
        await this.providerAccess.registryPractitioner(tx).update({ where: { id: m.loserId }, data: { status: m.priorStatus, mergedIntoId: null } });
      }
      const row = await tx.pv2DuplicateCase.update({ where: { id }, data: { status: to, decidedBy: actor, note } });
      await audit(tx, 'PROVIDER', 'DUPLICATE_CASE', id, to, actor);
      return row;
    });
  }
}
