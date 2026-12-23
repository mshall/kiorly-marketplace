import { createHash } from 'node:crypto';
import { PortError } from '@kiorly/platform/service-ports/port-contract';
import { generateEnrolmentCode } from '@kiorly/contracts';
import { evaluateEligibility } from '@kiorly/platform/common/eligibility';
import type { PrismaService } from '@kiorly/platform/prisma/prisma.service';
import type { FakeProvider } from './fake-provider';

/**
 * Default behaviour of the FakeProvider for the provider registry (identity registry of practitioners, facilities, affiliations and privileges).
 *
 * Marketplace suites use the registry as FIXTURE state (register, verify, affiliate, grant) and read eligibility back; they do not test the registry itself.
 * The provider service owns the real implementation (kiorly-provider-services, provider-registry.service.ts) and its tests; this is the smallest test double with the
 * same relationship rules and the same error codes and statuses, writing the same rows (RegistryPractitioner / RegistryFacility / RegistryAffiliation / RegistryPrivilege
 * and the audit row) in the marketplace test database. Eligibility itself is the shared pure function from the platform package, not a copy.
 *
 * Anything a suite needs beyond this is provider behaviour: it belongs in the provider repo, or in the two-service job, not in a growing fake.
 */
type Actor = { sub: string; roles?: string[] };
const fail = (status: number, code: string, message: string) => new PortError(status, code, message);
const p2002 = (e: unknown) => (e as { code?: string })?.code === 'P2002';

export function installRegistryDefaults(fake: FakeProvider, db: () => PrismaService) {
  const audit = (u: Actor, action: string, resource: string, resourceId: string, detail: Record<string, unknown> = {}) =>
    db().auditLog.create({ data: { actor: u.sub, action, resource, resourceId, metadata: detail as never } });
  const unique = async <T>(code: string, fn: () => Promise<T>): Promise<T> => {
    try { return await fn(); } catch (e) { if (p2002(e)) throw fail(409, code, 'A matching record already exists; review it instead of creating another'); throw e; }
  };
  const merged = () => fail(409, 'REGISTRY_RECORD_MERGED', 'This record was merged into another; use the surviving record');
  const d = (v?: string | Date | null) => (v ? new Date(v) : null);

  fake.on('providerRegistry', 'registerPractitioner', async (u: Actor, input: Record<string, any>) => {
    const row = await unique('PRACTITIONER_ALREADY_REGISTERED', () => db().registryPractitioner.create({ data: { ...input, licenceValidTo: d(input.licenceValidTo), createdBy: u.sub } as never }));
    await audit(u, 'registry.practitioner_registered', 'RegistryPractitioner', row.id);
    return row;
  });
  fake.on('providerRegistry', 'registerFacility', async (u: Actor, input: Record<string, any>) => {
    if (input.parentId && !(await db().registryFacility.findUnique({ where: { id: input.parentId } }))) throw fail(404, 'FACILITY_NOT_FOUND', 'Parent facility not found');
    const row = await unique('FACILITY_ALREADY_REGISTERED', () => db().registryFacility.create({ data: { ...input, licenceValidTo: d(input.licenceValidTo), createdBy: u.sub } as never }));
    await audit(u, 'registry.facility_registered', 'RegistryFacility', row.id);
    return row;
  });
  fake.on('providerRegistry', 'setStatus', async (u: Actor, kind: 'practitioner' | 'facility', id: string, status: 'VERIFIED' | 'SUSPENDED', reason: string) => {
    const row = kind === 'practitioner' ? await db().registryPractitioner.findUnique({ where: { id } }) : await db().registryFacility.findUnique({ where: { id } });
    if (!row) throw fail(404, 'REGISTRY_RECORD_NOT_FOUND', 'Registry record not found');
    if (row.status === 'MERGED') throw merged();
    if (status === 'VERIFIED' && row.createdBy === u.sub) throw fail(403, 'MAKER_CHECKER_SAME_PRINCIPAL', 'The person who registered a record cannot verify it');
    const data = { status, ...(status === 'VERIFIED' ? { verifiedBy: u.sub } : {}) };
    const next = kind === 'practitioner' ? await db().registryPractitioner.update({ where: { id }, data }) : await db().registryFacility.update({ where: { id }, data });
    await audit(u, `registry.${kind}_${status.toLowerCase()}`, kind === 'practitioner' ? 'RegistryPractitioner' : 'RegistryFacility', id, { from: row.status, reason });
    return next;
  });
  fake.on('providerRegistry', 'linkAccount', async (practitionerId: string, accountSub: string) => {
    if (await db().registryPractitioner.findUnique({ where: { accountSub } })) return false;
    return (await db().registryPractitioner.updateMany({ where: { id: practitionerId, accountSub: null, status: { not: 'MERGED' } }, data: { accountSub } })).count === 1;
  });
  fake.on('providerRegistry', 'requestAffiliation', async (u: Actor, practitionerId: string, facilityId: string, validTo?: string) => {
    const [p, f] = await Promise.all([db().registryPractitioner.findUnique({ where: { id: practitionerId } }), db().registryFacility.findUnique({ where: { id: facilityId } })]);
    if (!p || !f) throw fail(404, 'REGISTRY_RECORD_NOT_FOUND', 'Practitioner or facility not found');
    if (p.status === 'MERGED' || f.status === 'MERGED') throw merged();
    const row = await unique('AFFILIATION_ALREADY_OPEN', () => db().registryAffiliation.create({ data: { practitionerId, facilityId, validTo: d(validTo), requestedBy: u.sub } }));
    await audit(u, 'registry.affiliation_requested', 'RegistryAffiliation', row.id);
    return row;
  });
  fake.on('providerRegistry', 'affiliationsFor', async (facilityId: string) => {
    const rows = await db().registryAffiliation.findMany({ where: { facilityId }, orderBy: { createdAt: 'desc' }, take: 200 });
    const people = await db().registryPractitioner.findMany({ where: { id: { in: rows.map((r) => r.practitionerId) } }, select: { id: true, nameEn: true, nameAr: true, specialty: true } });
    return rows.map((r) => ({ id: r.id, status: r.status, validTo: r.validTo, practitioner: people.find((x) => x.id === r.practitionerId) ?? null }));
  });
  const affiliationAt = async (facilityId: string, affiliationId: string) => {
    const a = await db().registryAffiliation.findUnique({ where: { id: affiliationId } });
    if (!a || a.facilityId !== facilityId) throw fail(404, 'AFFILIATION_NOT_FOUND', 'Affiliation not found');
    const p = await db().registryPractitioner.findUniqueOrThrow({ where: { id: a.practitionerId } });
    if (p.status === 'MERGED') throw merged();
    return { a, p };
  };
  fake.on('providerRegistry', 'decideAffiliation', async (u: Actor, facilityId: string, affiliationId: string, decision: 'ACTIVE' | 'REJECTED') => {
    const { a, p } = await affiliationAt(facilityId, affiliationId);
    if (p.accountSub === u.sub || a.requestedBy === u.sub) throw fail(403, 'AFFILIATION_SELF_APPROVAL', 'The facility must confirm through someone other than the practitioner or the requester');
    const changed = await db().registryAffiliation.updateMany({ where: { id: affiliationId, status: 'REQUESTED' }, data: { status: decision, decidedBy: u.sub } });
    if (!changed.count) throw fail(409, 'AFFILIATION_NOT_PENDING', 'The affiliation is no longer waiting for a decision');
    await audit(u, `registry.affiliation_${decision.toLowerCase()}`, 'RegistryAffiliation', affiliationId);
    return db().registryAffiliation.findUniqueOrThrow({ where: { id: affiliationId } });
  });
  fake.on('providerRegistry', 'grantPrivilege', async (u: Actor, facilityId: string, affiliationId: string, input: { procedureId: string; evidenceRef: string; validTo?: string }) => {
    const { a, p } = await affiliationAt(facilityId, affiliationId);
    if (a.status !== 'ACTIVE') throw fail(409, 'AFFILIATION_NOT_ACTIVE', 'Privileges need an active affiliation');
    if (p.accountSub === u.sub) throw fail(403, 'PRIVILEGE_SELF_GRANT', 'A practitioner cannot grant their own privileges');
    const facility = await db().registryFacility.findUniqueOrThrow({ where: { id: facilityId } });
    if (!facility.procedureCapabilities.includes(input.procedureId)) throw fail(400, 'FACILITY_PROCEDURE_NOT_SUPPORTED', 'The facility does not offer this procedure');
    const row = await unique('PRIVILEGE_ALREADY_OPEN', () => db().registryPrivilege.create({ data: { affiliationId, procedureId: input.procedureId, evidenceRef: input.evidenceRef, validTo: d(input.validTo), grantedBy: u.sub } as never }));
    await audit(u, 'registry.privilege_granted', 'RegistryPrivilege', row.id, { procedureId: input.procedureId });
    return row;
  });
  fake.on('providerRegistry', 'endAffiliation', async (u: Actor, affiliationId: string, status: 'SUSPENDED' | 'REVOKED', reason: string) => {
    const changed = await db().registryAffiliation.updateMany({ where: { id: affiliationId, status: { in: ['REQUESTED', 'ACTIVE', 'SUSPENDED'] } }, data: { status, reason } });
    if (!changed.count) throw fail(404, 'AFFILIATION_NOT_FOUND', 'No open affiliation with this id');
    const a = await db().registryAffiliation.findUniqueOrThrow({ where: { id: affiliationId } });
    const p = await db().registryPractitioner.findUniqueOrThrow({ where: { id: a.practitionerId } });
    const affected = p.accountSub ? (await db().surgicalCase.findMany({ where: { clinicianRef: p.accountSub, facilityRef: a.facilityId }, select: { id: true } })).map((c) => c.id) : [];
    await audit(u, `registry.affiliation_${status.toLowerCase()}`, 'RegistryAffiliation', affiliationId, { reason, casesToReview: affected });
    return { affiliation: a, casesToReview: affected };
  });

  const eligibility = async (q: { practitionerId?: string; accountSub?: string; facilityId: string; procedureId: string | null; market: string }, at: Date | string) => {
    const practitioner = q.practitionerId ? await db().registryPractitioner.findUnique({ where: { id: q.practitionerId } })
      : q.accountSub ? await db().registryPractitioner.findUnique({ where: { accountSub: q.accountSub } }) : null;
    const facility = await db().registryFacility.findUnique({ where: { id: q.facilityId } });
    const affiliation = practitioner && facility ? await db().registryAffiliation.findFirst({ where: { practitionerId: practitioner.id, facilityId: facility.id }, orderBy: { createdAt: 'desc' } }) : null;
    const privilege = affiliation && q.procedureId ? await db().registryPrivilege.findFirst({ where: { affiliationId: affiliation.id, procedureId: q.procedureId }, orderBy: { createdAt: 'desc' } }) : null;
    return evaluateEligibility({ market: q.market, procedureId: q.procedureId, practitioner, facility, affiliation, privilege }, new Date(at));
  };
  fake.on('providerRegistry', 'check', (q: never, at: Date | string) => eligibility(q, at));
  fake.on('providerRegistry', 'assertEligible', async (q: never, at: Date | string) => {
    const v = await eligibility(q, at);
    if (!v.eligible) throw fail(409, 'SURGICAL_NOT_ELIGIBLE', `This practitioner, facility and procedure combination is not eligible: ${v.reasons.join(', ')}`);
  });
}

/** One-time partner enrolment codes (provider-owned; the code is returned once, only its derived signing key is stored). Same validation codes as the provider's service. */
export function installEnrolmentDefaults(fake: FakeProvider, db: () => PrismaService) {
  const KINDS = ['CLINIC', 'NURSE', 'PHARMACY', 'LAB', 'RADIOLOGY', 'DENTAL'];
  fake.on('partnerEnrolment', 'create', async (actor: string, i: { kind: string; label: string; orgRef?: string; ttlHours?: number }) => {
    if (!KINDS.includes(i.kind)) throw fail(400, 'INVALID_KIND', 'kind must be CLINIC, NURSE, PHARMACY, LAB, RADIOLOGY or DENTAL');
    const label = (i.label ?? '').trim();
    if (label.length < 2 || label.length > 120) throw fail(400, 'LABEL_REQUIRED', 'Say who this code is for (2 to 120 characters)');
    if (i.orgRef !== undefined && !/^[A-Za-z0-9_.:-]{1,80}$/.test(i.orgRef)) throw fail(400, 'INVALID_ORG_REF', 'orgRef is not valid');
    const ttl = i.ttlHours ?? 24 * 7;
    if (!Number.isFinite(ttl) || ttl < 1 || ttl > 24 * 14) throw fail(400, 'INVALID_TTL', `ttlHours must be 1 to ${24 * 14}`);
    const g = generateEnrolmentCode();
    const e = await db().partnerEnrolment.create({ data: { id: g.id, kind: i.kind, orgRef: i.orgRef || null, label, signingKey: g.signingKey, expiresAt: new Date(Date.now() + ttl * 3_600_000), createdBy: actor } });
    await db().auditLog.create({ data: { actor, action: 'partner_enrolment.created', resource: 'PartnerEnrolment', resourceId: e.id, metadata: { kind: e.kind, orgRef: e.orgRef, ttlHours: ttl } as never } });
    return { id: e.id, kind: e.kind, orgRef: e.orgRef, label: e.label, status: e.status, expiresAt: e.expiresAt, createdBy: e.createdBy, revokedBy: e.revokedBy, revokedAt: e.revokedAt, usedAt: e.usedAt, connectionId: e.connectionId, createdAt: e.createdAt, code: g.code, shownOnce: true };
  });
}

/** Care types are enabled by default (the provider answers from its own flags; suites that test a disabled care type say so with `fake.on('catalog', 'careTypeEnabled', ...)`). */
/** DSAR and attribution handles, the provider's own behaviour over the bookings table (provider booking.service: registerExport/registerAnonymizer 'bookings', applyAttributionCorrection). */
export function installProviderDataDefaults(fake: FakeProvider, db: () => PrismaService) {
  fake.on('patientData', 'exportFor', async (sub: string) => ({ bookings: (await db().bookingIntent.findMany({ where: { sub } })).map((b) => ({ id: b.id, status: b.status, startsAt: b.startsAt, providerId: b.providerId, depositStatus: b.depositStatus })) }));
  fake.on('patientData', 'anonymizeFor', async (sub: string) => {
    const h = createHash('sha256').update(sub).digest('hex').slice(0, 10);
    await db().bookingIntent.updateMany({ where: { sub }, data: { patientSnapshot: undefined as never, sub: `deleted:${h}`, dependantId: null } });
    return null; // a command answers with a value on the wire (void is not a result)
  });
  // the admin liquidity read (provider booking.liquidity): the same figures over the tables the harness shares (home districts are the catalog's and are not faked: empty)
  fake.on('booking', 'liquidity', async (days = 30, markets?: string[]) => {
    const since = new Date(Date.now() - days * 86400_000);
    const mf = markets ? { market: { in: markets.length ? markets : ['__none__'] } } : {};
    const evc = (name: string) => db().analyticsEvent.count({ where: { name, createdAt: { gte: since }, ...mf } });
    const [listed, live, byStatus, searches, booked, attended, noShow] = await Promise.all([
      db().provider.count({ where: mf }), db().provider.count({ where: { status: 'LIVE', ...mf } }), db().bookingIntent.groupBy({ by: ['status'], _count: true, where: { createdAt: { gte: since } } }),
      evc('results_viewed'), evc('booking_confirmed'), evc('visit_attended'), evc('no_show'),
    ]);
    return { byCareType: [], homeEnabledByDistrict: [], safetyAlerts: { total: 0, byKind: {}, unsafeAborts: 0 }, windowDays: days, listedDoctors: listed, liveDoctors: live, bookingsByStatus: (byStatus as { status: string; _count: number }[]).map((x) => ({ status: x.status, count: x._count })), searchToBook: searches ? booked / searches : null, searches, confirmedBookings: booked, attended, noShow, noShowRate: attended + noShow ? noShow / (attended + noShow) : null, slotsPerDay: 'TODO: needs Kiorly slot count API (not in marketplace contract)' };
  });
  fake.on('booking', 'applyAttributionCorrection', async (bookingId: string, origin: string, decisionId: string) => {
    const r = await db().bookingIntent.updateMany({ where: { id: bookingId }, data: { acquisitionOrigin: origin, attributionDecisionId: decisionId } });
    return { updated: r.count > 0 };
  });
}

export function installCatalogDefaults(fake: FakeProvider, db: () => PrismaService) {
  // no home-enabled clusters exist in the shared tables: the provider's answer for an empty catalogue
  fake.on('catalog', 'homeGateMetric', async (min = 3) => ({ threshold: min, clusterBasis: 'governorate', clusters: [], anyMet: false, allMet: false }));
  fake.on('catalog', 'careTypeEnabled', async () => ({ enabled: true }));
  // The admin provider directory: a scoped read of the Provider projection table (the caller's market x tenant tuples arrive as a Prisma `where` and only narrow the result), as the provider's
  // catalog.opsList does. Search and ranking (catalog.search) are NOT faked.
  fake.on('catalog', 'opsList', async (q: { status?: string; q?: string; take?: number; page?: number; markets?: string[]; scopeWhere?: Record<string, unknown> }) => {
    const take = Math.min(Math.max(1, Number.isFinite(q.take) ? Math.floor(q.take!) : 50), 200);
    const page = Math.min(100_000, Math.max(1, Number.isFinite(q.page) ? Math.floor(q.page!) : 1));
    const markets = q.markets ?? [];
    if (!markets.length) return { total: 0, items: [] };
    const where = { market: { in: markets }, ...(q.status ? { status: q.status } : {}), ...(q.q ? { searchText: { contains: q.q.trim().toLowerCase() } } : {}), ...(q.scopeWhere ? { AND: [q.scopeWhere] } : {}) } as never;
    const [total, rows] = await Promise.all([db().provider.count({ where }), db().provider.findMany({ where, orderBy: { syncedAt: 'desc' }, take, skip: (page - 1) * take, select: { id: true, profession: true, careType: true, serviceLocations: true, coverageDistricts: true, clinicId: true, clinicianId: true, status: true, nameEn: true, nameAr: true, specialty: true, governorate: true, market: true, ratingAvg: true, ratingCount: true, sourceVersion: true, syncedAt: true } })]);
    return { total, items: rows };
  });
  // The admin booking list: BookingIntent rows of the providers in the caller's scope (a scoped read; creating or changing bookings is provider behaviour and is not faked).
  fake.on('booking', 'opsList', async (q: { status?: string; clinicId?: string; sub?: string; take?: number; markets?: string[]; providerScopeWhere?: Record<string, unknown> }) => {
    const markets = q.markets ?? [];
    if (!markets.length) return [];
    const providers = await db().provider.findMany({ where: { market: { in: markets }, ...(q.providerScopeWhere ? { AND: [q.providerScopeWhere] } : {}) } as never, select: { id: true }, take: 50_000 });
    if (!providers.length) return [];
    return db().bookingIntent.findMany({ where: { providerId: { in: providers.map((p) => p.id) }, ...(q.status ? { status: q.status } : {}), ...(q.clinicId ? { clinicId: q.clinicId } : {}), ...(q.sub ? { sub: q.sub } : {}) }, orderBy: { createdAt: 'desc' }, take: Math.min(q.take ?? 50, 200) });
  });
}
