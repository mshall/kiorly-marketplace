import { Injectable } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { badRequest, conflict, notFound, unprocessable } from '@kiorly/platform/common/errors';
import { PrismaService } from '@kiorly/platform/prisma/prisma.service';
import { audit } from './g4-audit';
import {
  invertPlan, mappingDecisionError, mayActivate, planMerge, planSplit, priceComparability, publicConcept, suggestCandidates, validateConcept,
  type Concept, type ConceptAttributes, type LocalService, type MappingRow, type MappingSource, type MappingStatus, type Names, type Offer, type RestructurePlan,
} from './service-catalog-core';

type CRow = NonNullable<Awaited<ReturnType<PrismaService['pv2ServiceConcept']['findUnique']>>>;
const toConcept = (r: CRow): Concept => ({ id: r.id, version: r.version, status: r.status as Concept['status'], names: r.names as Names, synonyms: r.synonyms, attributes: r.attributes as unknown as ConceptAttributes, codes: r.codes as Concept['codes'], mergedIntoId: r.mergedIntoId });
const LOCAL_ID = /^[A-Za-z0-9_.:\-/ ]{1,120}$/;

/**
 * PASSPORT V2 s09. The master catalogue sits beside the reference catalogue (codes) and the PassportListingVersion service fields (provider wording): it adds stable concept ids and reviewed mappings,
 * and never edits either. Unmapped services keep working locally. Bookings are never rewritten by a restructure.
 */
@Injectable()
export class ServiceCatalogService {
  constructor(private readonly prisma: PrismaService) {}

  // ── concepts (ops) ──
  async createConcept(actor: string, b: { names: Names; synonyms?: string[]; attributes: ConceptAttributes; codes?: Concept['codes'] }) {
    const errs = validateConcept({ names: b.names ?? {}, attributes: b.attributes ?? ({} as ConceptAttributes), codes: b.codes ?? [] }).filter((e) => !e.startsWith('NAME_'));
    if (errs.length) throw unprocessable('CONCEPT_INVALID', 'The concept is incomplete', { errors: errs });
    const id = `kx_svc_${randomUUID()}`;
    return this.prisma.$transaction(async (tx) => {
      const row = await tx.pv2ServiceConcept.create({ data: { id, names: b.names as never, synonyms: b.synonyms ?? [], attributes: b.attributes as never, codes: (b.codes ?? []) as never, createdBy: actor } });
      await tx.pv2ServiceConceptVersion.create({ data: { conceptId: id, version: 1, snapshot: toConcept(row) as never, changedBy: actor } });
      await audit(tx, 'CATALOG', 'CONCEPT', id, 'CREATED', actor);
      return { ...toConcept(row), missingNames: validateConcept(toConcept(row)).filter((e) => e.startsWith('NAME_')) };
    });
  }
  /** Edits create a new version; the old snapshot stays. A second person (not the editor) must activate. */
  async editConcept(id: string, actor: string, patch: { names?: Names; synonyms?: string[]; attributes?: ConceptAttributes; codes?: Concept['codes']; note?: string }) {
    return this.prisma.$transaction(async (tx) => {
      const cur = await tx.pv2ServiceConcept.findUnique({ where: { id } });
      if (!cur) throw notFound('CONCEPT_NOT_FOUND', 'Concept not found');
      if (cur.status === 'MERGED') throw conflict('CONCEPT_MERGED', 'Edit the surviving concept', { mergedIntoId: cur.mergedIntoId });
      const next = { names: patch.names ?? (cur.names as Names), attributes: patch.attributes ?? (cur.attributes as unknown as ConceptAttributes), codes: patch.codes ?? (cur.codes as Concept['codes']) };
      const errs = validateConcept(next).filter((e) => !e.startsWith('NAME_'));
      if (errs.length) throw unprocessable('CONCEPT_INVALID', 'The concept is incomplete', { errors: errs });
      const row = await tx.pv2ServiceConcept.update({ where: { id }, data: { names: next.names as never, attributes: next.attributes as never, codes: next.codes as never, synonyms: patch.synonyms ?? cur.synonyms, version: { increment: 1 }, status: cur.status === 'ACTIVE' ? 'DRAFT' : cur.status, reviewedBy: null } });
      await tx.pv2ServiceConceptVersion.create({ data: { conceptId: id, version: row.version, snapshot: toConcept(row) as never, changedBy: actor, note: patch.note } });
      await audit(tx, 'CATALOG', 'CONCEPT', id, 'EDITED', actor, { version: row.version });
      return toConcept(row);
    });
  }
  async activate(id: string, reviewer: string) {
    const cur = await this.prisma.pv2ServiceConcept.findUnique({ where: { id } });
    if (!cur) throw notFound('CONCEPT_NOT_FOUND', 'Concept not found');
    const lastEditor = (await this.prisma.pv2ServiceConceptVersion.findFirst({ where: { conceptId: id }, orderBy: { version: 'desc' } }))?.changedBy;
    if (lastEditor === reviewer) throw conflict('SELF_REVIEW', 'A different reviewer must activate this version');
    if (!mayActivate(toConcept(cur))) throw unprocessable('CONCEPT_NOT_READY', 'English and Arabic names, category and pricing basis are required', { errors: validateConcept(toConcept(cur)) });
    const row = await this.prisma.pv2ServiceConcept.update({ where: { id }, data: { status: 'ACTIVE', reviewedBy: reviewer } });
    await audit(this.prisma, 'CATALOG', 'CONCEPT', id, 'ACTIVATED', reviewer, { version: row.version });
    return toConcept(row);
  }
  async approveTranslation(id: string, reviewer: string, locale: 'fr' | 'es' | 'ar' | 'en') {
    const cur = await this.prisma.pv2ServiceConcept.findUnique({ where: { id } });
    if (!cur) throw notFound('CONCEPT_NOT_FOUND', 'Concept not found');
    const names = { ...(cur.names as Names) };
    if (!names[locale]) throw badRequest('NAME_MISSING', 'No name to approve for this language');
    names[locale] = { ...names[locale]!, review: 'APPROVED' };
    await this.prisma.pv2ServiceConcept.update({ where: { id }, data: { names: names as never } });
    await audit(this.prisma, 'CATALOG', 'CONCEPT', id, 'TRANSLATION_APPROVED', reviewer, { locale });
    return { id, locale, review: 'APPROVED' };
  }
  async versions(id: string) { return this.prisma.pv2ServiceConceptVersion.findMany({ where: { conceptId: id }, orderBy: { version: 'desc' } }); }

  /** Public projection of ACTIVE concepts only. */
  async publicList(category?: string) {
    const rows = await this.prisma.pv2ServiceConcept.findMany({ where: { status: 'ACTIVE' }, orderBy: { id: 'asc' }, take: 500 });
    return rows.map(toConcept).filter((c) => !category || c.attributes.category === category).map(publicConcept);
  }

  // ── provider-side mapping ──
  /** The provider declares its local service; candidates are suggested from text and codes. Nothing is approved here, and an unmatched service stays UNMAPPED and fully usable. */
  async registerLocal(orgId: string, actor: string, b: { localId: string; localName: string; code?: LocalService['code']; attributes?: LocalService['attributes']; wording?: Record<string, unknown> }) {
    if (!LOCAL_ID.test(b.localId ?? '')) throw badRequest('INVALID_LOCAL_ID', 'localId is required (letters, digits, - _ . : /)');
    if (!b.localName?.trim()) throw badRequest('LOCAL_NAME_REQUIRED', 'localName is required');
    const concepts = (await this.prisma.pv2ServiceConcept.findMany({ where: { status: 'ACTIVE' }, take: 2000 })).map(toConcept);
    const candidates = suggestCandidates({ name: b.localName, code: b.code, attributes: b.attributes }, concepts);
    const top = candidates[0];
    const data = { localName: b.localName.trim(), localWording: (b.wording ?? {}) as never, localAttributes: (b.attributes ?? {}) as never };
    const existing = await this.prisma.pv2ServiceMapping.findUnique({ where: { orgId_localId: { orgId, localId: b.localId } } });
    if (existing && existing.status === 'APPROVED') {
      // Wording may change; the approved mapping stays until a reviewer supersedes it.
      await this.prisma.pv2ServiceMapping.update({ where: { id: existing.id }, data });
      return { mapping: existing.id, status: 'APPROVED', candidates: [] };
    }
    const row = await this.prisma.pv2ServiceMapping.upsert({
      where: { orgId_localId: { orgId, localId: b.localId } },
      create: { orgId, localId: b.localId, ...data, proposedBy: actor, conceptId: top?.conceptId ?? null, status: top ? 'CANDIDATE' : 'UNMAPPED', source: top ? (top.reason === 'CODE_STANDARD' ? 'CODE_STANDARD' : 'TEXT_CANDIDATE') : 'PROVIDER_ASSERTED', confidence: top?.confidence ?? 0, warnings: top?.warnings ?? [] },
      update: { ...data, conceptId: top?.conceptId ?? null, status: top ? 'CANDIDATE' : 'UNMAPPED', confidence: top?.confidence ?? 0, warnings: top?.warnings ?? [], version: { increment: 1 } },
    });
    await audit(this.prisma, 'CATALOG', 'MAPPING', row.id, 'REGISTERED', actor, { orgId, status: row.status });
    return { mapping: row.id, status: row.status, candidates };
  }
  async listLocal(orgId: string) { return this.prisma.pv2ServiceMapping.findMany({ where: { orgId }, orderBy: { updatedAt: 'desc' }, take: 500 }); }

  /** Ops review queue. */
  queue(status: MappingStatus = 'CANDIDATE') { return this.prisma.pv2ServiceMapping.findMany({ where: { status }, orderBy: { createdAt: 'asc' }, take: 200 }); }
  async decide(id: string, reviewer: string, b: { decision: 'APPROVE' | 'REJECT'; conceptId?: string; acknowledgedWarnings?: string[]; source?: MappingSource }) {
    return this.prisma.$transaction(async (tx) => {
      const m = await tx.pv2ServiceMapping.findUnique({ where: { id } });
      if (!m) throw notFound('MAPPING_NOT_FOUND', 'Mapping not found');
      const conceptId = b.conceptId ?? m.conceptId;
      const to: MappingStatus = b.decision === 'APPROVE' ? 'APPROVED' : 'REJECTED';
      if (to === 'APPROVED') {
        const c = conceptId ? await tx.pv2ServiceConcept.findUnique({ where: { id: conceptId } }) : null;
        if (!c || c.status !== 'ACTIVE') throw unprocessable('CONCEPT_NOT_ACTIVE', 'Approve only against an ACTIVE concept');
      }
      const err = mappingDecisionError({ from: m.status as MappingStatus, to, actor: reviewer, proposedBy: m.proposedBy, warnings: m.warnings, acknowledgedWarnings: b.acknowledgedWarnings, source: (b.source ?? m.source) as MappingSource });
      if (err) throw conflict(err, 'The mapping decision is not allowed');
      const row = await tx.pv2ServiceMapping.update({ where: { id }, data: { status: to, conceptId: conceptId ?? null, reviewedBy: reviewer, reviewedAt: new Date(), source: b.conceptId && b.conceptId !== m.conceptId ? 'REVIEWER' : m.source, version: { increment: 1 } } });
      await audit(tx, 'CATALOG', 'MAPPING', id, to, reviewer, { conceptId, orgId: m.orgId });
      return row;
    });
  }

  // ── equivalence and price comparison ──
  async validateEquivalence(actor: string, b: { conceptA: string; conceptB: string; basis: string }) {
    if (b.conceptA === b.conceptB) throw badRequest('SAME_CONCEPT', 'Equivalence links two different concepts');
    if (!b.basis?.trim()) throw badRequest('BASIS_REQUIRED', 'A written basis (reviewed by a qualified person) is required');
    const [x, y] = [b.conceptA, b.conceptB].sort();
    const row = await this.prisma.pv2ServiceEquivalence.upsert({ where: { conceptA_conceptB: { conceptA: x, conceptB: y } }, create: { conceptA: x, conceptB: y, basis: b.basis, validatedBy: actor }, update: { basis: b.basis, status: 'VALIDATED', validatedBy: actor, withdrawnBy: null, withdrawnAt: null } });
    await audit(this.prisma, 'CATALOG', 'EQUIVALENCE', row.id, 'VALIDATED', actor);
    return row;
  }
  async withdrawEquivalence(id: string, actor: string) {
    const row = await this.prisma.pv2ServiceEquivalence.update({ where: { id }, data: { status: 'WITHDRAWN', withdrawnBy: actor, withdrawnAt: new Date() } });
    await audit(this.prisma, 'CATALOG', 'EQUIVALENCE', id, 'WITHDRAWN', actor);
    return row;
  }
  async compare(a: Offer, b: Offer) {
    const eq = await this.prisma.pv2ServiceEquivalence.findMany({ where: { OR: [{ conceptA: { in: [a.conceptId, b.conceptId] } }, { conceptB: { in: [a.conceptId, b.conceptId] } }] } });
    return priceComparability(a, b, eq.map((e) => ({ a: e.conceptA, b: e.conceptB, status: e.status as 'VALIDATED' | 'WITHDRAWN' })));
  }

  // ── merge, split, undo ──
  private async apply(tx: Pick<PrismaService, 'pv2ServiceConcept' | 'pv2ServiceMapping'>, plan: RestructurePlan) {
    for (const u of plan.conceptUpdates) await tx.pv2ServiceConcept.update({ where: { id: u.id }, data: u.after as never });
    for (const m of plan.mappingUpdates) await tx.pv2ServiceMapping.update({ where: { id: m.id }, data: { conceptId: m.toConceptId, status: m.toStatus } });
  }
  private rows(conceptId: string): Promise<MappingRow[]> { return this.prisma.pv2ServiceMapping.findMany({ where: { conceptId }, select: { id: true, orgId: true, localId: true, conceptId: true, status: true } }) as Promise<MappingRow[]>; }
  async merge(actor: string, survivorId: string, absorbedId: string) {
    const [s, a] = await Promise.all([this.prisma.pv2ServiceConcept.findUnique({ where: { id: survivorId } }), this.prisma.pv2ServiceConcept.findUnique({ where: { id: absorbedId } })]);
    if (!s || !a) throw notFound('CONCEPT_NOT_FOUND', 'Concept not found');
    let plan: RestructurePlan;
    try { plan = planMerge(toConcept(s), toConcept(a), await this.rows(absorbedId)); } catch (e) { throw conflict((e as Error).message, 'Merge refused'); }
    return this.prisma.$transaction(async (tx) => {
      await this.apply(tx, plan);
      const r = await tx.pv2ServiceRestructure.create({ data: { kind: 'MERGE', plan: plan as never, actor } });
      await audit(tx, 'CATALOG', 'RESTRUCTURE', r.id, 'MERGE', actor, { survivorId, absorbedId });
      return { id: r.id, plan };
    });
  }
  async split(actor: string, sourceId: string, children: Array<{ id: string }>, assign: Record<string, string>) {
    const s = await this.prisma.pv2ServiceConcept.findUnique({ where: { id: sourceId } });
    if (!s) throw notFound('CONCEPT_NOT_FOUND', 'Concept not found');
    const kids = await this.prisma.pv2ServiceConcept.findMany({ where: { id: { in: children.map((c) => c.id) }, status: 'ACTIVE' } });
    if (kids.length !== children.length) throw unprocessable('CHILD_NOT_ACTIVE', 'Every child must be an existing ACTIVE concept');
    let plan: RestructurePlan;
    try { plan = planSplit(toConcept(s), children, assign, await this.rows(sourceId)); } catch (e) { throw conflict((e as Error).message, 'Split refused'); }
    return this.prisma.$transaction(async (tx) => {
      await this.apply(tx, plan);
      const r = await tx.pv2ServiceRestructure.create({ data: { kind: 'SPLIT', plan: plan as never, actor } });
      await audit(tx, 'CATALOG', 'RESTRUCTURE', r.id, 'SPLIT', actor, { sourceId });
      return { id: r.id, plan };
    });
  }
  async undo(id: string, actor: string) {
    return this.prisma.$transaction(async (tx) => {
      const r = await tx.pv2ServiceRestructure.findUnique({ where: { id } });
      if (!r) throw notFound('RESTRUCTURE_NOT_FOUND', 'Not found');
      if (r.undoneAt) throw conflict('ALREADY_UNDONE', 'This restructure was already undone');
      await this.apply(tx, invertPlan(r.plan as unknown as RestructurePlan));
      await tx.pv2ServiceRestructure.update({ where: { id }, data: { undoneAt: new Date(), undoneBy: actor } });
      await audit(tx, 'CATALOG', 'RESTRUCTURE', id, 'UNDONE', actor);
      return { id, undone: true };
    });
  }
}
