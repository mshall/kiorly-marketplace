import type { SurgicalHoldFact, SurgicalSchedulePort } from '@kiorly/platform/common/ports/surgical-schedule.port';
import { Inject, Injectable, OnModuleInit, Optional } from '@nestjs/common';
import { SVC } from '@kiorly/platform/common/ports/service-handles';
import { PROVIDER_OWNED_READS, type ProviderOwnedReads } from '@kiorly/platform/common/ports/owner-reads.port';
import { createHash, randomUUID } from 'node:crypto';
import {
  surgicalJourney as journey,
  surgicalPackage as pkg,
  surgicalCatalogue as catalogue,
  surgicalReadiness as readiness,
  surgicalTravel as travel,
  surgicalAiGuard as aiGuard,
  surgicalFinance as finance,
} from '@kiorly/engines';
import { Prisma } from '@kiorly/prisma-client';
import type { AuthUser } from '@kiorly/platform/common/auth';
import { badRequest, conflict, forbidden, notFound } from '@kiorly/platform/common/errors';
import { PROVIDER_REGISTRY, type ProviderRegistryPort } from '@kiorly/platform/common/ports/provider-registry.port';
import { CredentialsService } from '@kiorly/platform/relationships/relationships-public';
import { PrismaService } from '@kiorly/platform/prisma/prisma.service';
import { FlagsService } from '@kiorly/platform/control-plane/control-plane-public';
import { PayOrchestratorService } from '@kiorly/platform/pay/pay-public';
import { hasRole, isClinician, isOps } from './surgical-care.policy';
import { authoritativeEconomics } from './authoritative-economics';
import { allocationDelta } from './surgical-care.ledger';
import { WORKSPACE_LABELS, WORKSPACE_STATES } from './surgical-care.i18n';

export const SURGICAL_CARE_FLAG = 'kiorly.surgical_care';
export const SURGICAL_TRAVEL_FLAG = 'kiorly.surgical_travel';

type DomainStates = journey.DomainStates;
type Tx = Prisma.TransactionClient;
type CaseRow = Prisma.SurgicalCaseGetPayload<object>;
type J = Record<string, any>;
type Need = 'READ' | 'ASSIGNED_CLINICIAN' | 'ASSIGNED_COORDINATOR' | 'OWN_CASE';

const ASSESSED = new Set(['COMPLETED', 'PROPOSED']);
/** Keys a patient (or anyone through a public payload) may never supply as "intake": system, clinical, financial or ownership state. */
import { surgicalIntakeRequiredFields } from './surgical-intake-registration';
import { PatientProfileOps } from '../common/ports/patient-profile-ops';
import { IdentityReadinessOps } from '../common/ports/identity-readiness-ops';
const RESERVED_INTAKE = /^(readiness|clinical|facility(hold|resource)|fixture|quotation|payment|insurance|consent|patientsub|orgref|clinicianref|coordinatorref|domainstates|medical|role|legacy|verification|evidence)/i;
/** Clinical keys a travel partner must never carry (matched at any depth, case-insensitive). */
const CLINICAL_KEYS = /^(diagnos[a-z]*|clinical[a-z]*|soap|procedurenotes?|labresults?|imaging|phi|medication[a-z]*|allerg[a-z]*|condition[a-z]*|treatment[a-z]*|nationalid|passport[a-z]*|intake[a-z]*)$/i;
const MAX_HOLD_HOURS = 72;
const MAX_HOLD_TTL_TOTAL_MIN = 7 * 24 * 60;

const stable = (v: unknown): string => JSON.stringify(v, (_k, val) => (val && typeof val === 'object' && !Array.isArray(val) ? Object.fromEntries(Object.entries(val as object).sort(([a], [b]) => (a < b ? -1 : 1))) : val));
const sha256 = (v: unknown) => createHash('sha256').update(stable(v)).digest('hex');
const iso = (d: Date) => d.toISOString();

function scanKeys(v: unknown, bad: RegExp, depth = 0): string | null {
  if (depth > 8) return '(depth)';
  if (Array.isArray(v)) { for (const x of v) { const r = scanKeys(x, bad, depth + 1); if (r) return r; } return null; }
  if (v && typeof v === 'object') {
    for (const [k, x] of Object.entries(v as object)) { if (bad.test(k)) return k; const r = scanKeys(x, bad, depth + 1); if (r) return r; }
  }
  return null;
}
function stripKeys(v: unknown, bad: RegExp, depth = 0): unknown {
  if (depth > 8) return undefined;
  if (Array.isArray(v)) return v.map((x) => stripKeys(x, bad, depth + 1));
  if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v as object).filter(([k]) => !bad.test(k)).map(([k, x]) => [k, stripKeys(x, bad, depth + 1)]));
  return v;
}
/** Engine errors carry a `.code`; they are business refusals, not server faults. */
function engine<T>(fn: () => T, status: 400 | 409 = 400): T {
  try { return fn(); } catch (e) {
    const code = (e as { code?: unknown })?.code;
    if (typeof code === 'string' && (e as Error).name?.startsWith('Surgical')) throw status === 409 ? conflict(code, (e as Error).message) : badRequest(code, (e as Error).message);
    throw e;
  }
}
const parseTime = (s: string, field: string): Date => {
  const d = new Date(s);
  if (!/^\d{4}-\d{2}-\d{2}/.test(s) || Number.isNaN(d.getTime())) throw badRequest('INVALID_TIME', `${field} must be an ISO date or timestamp`);
  return d;
};

/**
 * Kiorly Surgical Care & Medical Travel orchestration (product-owned persistence).
 * Flag OFF → FlagGuard returns FEATURE_DISABLED before this service runs; the Kiorly Pay consumer re-checks the flag itself.
 * Phase D: every case read/write is object-scoped (`caseFor`), actors are derived from the authenticated principal, time is the server's, and settlement only arrives as a signed Kiorly Pay event.
 */
export type { SurgicalHoldFact, SurgicalSchedulePort };

@Injectable()
export class SurgicalCareService implements OnModuleInit {
  constructor(private readonly prisma: PrismaService, @Inject(PROVIDER_REGISTRY) private readonly registry: ProviderRegistryPort, private readonly credentials: CredentialsService, @Inject(PROVIDER_OWNED_READS) private readonly providerOwned: ProviderOwnedReads, @Inject(IdentityReadinessOps) private readonly readiness: IdentityReadinessOps, @Optional() private readonly flags?: FlagsService, @Optional() private readonly pay?: PayOrchestratorService) {}

  @Inject(PatientProfileOps) private readonly profiles!: PatientProfileOps;

  /** The provider-owned practitioner calendar (handle `surgicalSchedule`: reserve / extend / release, keyed, fail closed). Bound by the owner; an explicit registerSchedule() still wins. */
  @Optional() @Inject(SVC.surgicalSchedule) private readonly scheduleHandle?: SurgicalSchedulePort;

  onModuleInit() {
    if (this.scheduleHandle && !this.schedule) this.schedule = this.scheduleHandle;
    // D5: the ONLY settlement path. Kiorly Pay verifies the provider signature and delivers each state change once through its outbox.
    this.pay?.onSubjectEvent('SURGICAL_CASE', (e) => this.onPaySubjectEvent(e));
  }

  // ── helpers ───────────────────────────────────────────────────────────────

  private domain(row: { domainStates: unknown }): DomainStates {
    return { ...journey.emptyDomainStates(), ...(row.domainStates as object) };
  }

  private async audit(db: Tx | PrismaService, u: { sub: string }, action: string, resourceId: string, metadata: J = {}) {
    await db.auditLog.create({ data: { actor: u.sub, action, resource: 'SurgicalCase', resourceId, metadata: metadata as Prisma.InputJsonValue } });
  }

  /** Row-locked read-modify-write of one case: concurrent domain updates cannot lose each other's changes. */
  private async withCase<T>(id: string, fn: (tx: Tx, row: CaseRow) => Promise<T>): Promise<T> {
    return this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM "SurgicalCase" WHERE id = ${id} FOR UPDATE`;
      const row = await tx.surgicalCase.findUnique({ where: { id } });
      if (!row) throw notFound('SURGICAL_CASE_NOT_FOUND', 'Case not found');
      return fn(tx, row);
    });
  }

  /** Object authorization is decided on the ROW-LOCKED case, inside the writing transaction: a relationship removed after the request began is honoured (no TOCTOU). */
  private async locked<T>(u: AuthUser, id: string, need: Need, fn: (tx: Tx, row: CaseRow) => Promise<T>): Promise<T> {
    await this.caseFor(u, id, need); // cheap early refusal; the authoritative check is the one below
    return this.withCase(id, async (tx, row) => {
      await this.authorize(tx, u, row, need);
      return fn(tx, row);
    });
  }

  private async persist(tx: Tx, id: string, data: J, d: DomainStates) {
    return tx.surgicalCase.update({ where: { id }, data: { ...data, domainStates: d as object, journeyStatus: journey.deriveJourneyStatus(d) } as any });
  }

  /** Re-evaluate prerequisites after clinical state changes: approved readiness is withdrawn when its basis is gone. */
  private reevaluate(d: DomainStates, consent: boolean) {
    const data: J = {};
    if (d.medicalReadiness === 'APPROVED' && (!ASSESSED.has(d.clinicalAssessment) || !consent)) {
      d.medicalReadiness = 'PENDING';
      data.medicalReadiness = 'PENDING';
    }
    return data;
  }

  // ── object-level access ───────────────────────────────────────────────────

  private async scopesOf(sub: string, kind: 'FACILITY' | 'TRAVEL_PARTNER'): Promise<string[]> {
    const rows = await this.prisma.surgicalActorScope.findMany({ where: { sub, kind, active: true } });
    return rows.map((r) => r.ref);
  }

  private async repGrant(caseId: string, sub: string, scope?: string, db: Tx | PrismaService = this.prisma) {
    const r = await db.surgicalCaseRepresentative.findUnique({ where: { caseId_sub: { caseId, sub } } });
    if (!r || !r.active || (r.validUntil && r.validUntil <= new Date())) return null;
    if (scope && !r.scopes.includes(scope)) return null;
    return r;
  }

  /** Cases the principal participates in. Ops see all; everyone else only their own relationships. Never driven by query strings. */
  private visibleWhere(u: AuthUser): Prisma.SurgicalCaseWhereInput {
    if (isOps(u)) return {};
    const or: Prisma.SurgicalCaseWhereInput[] = [];
    if (hasRole(u, ['patient'])) or.push({ patientSub: u.sub });
    if (isClinician(u)) or.push({ clinicianRef: u.sub });
    if (hasRole(u, ['coordinator'])) or.push({ coordinatorRef: u.sub });
    return or.length ? { OR: or } : { id: '__none__' };
  }

  /** Load a case the principal may SEE (404 otherwise, never revealing existence), then check the operation's relationship. */
  async caseFor(u: AuthUser, id: string, need: Need = 'READ'): Promise<CaseRow> {
    const row = await this.prisma.surgicalCase.findUnique({ where: { id } });
    if (!row) throw notFound('SURGICAL_CASE_NOT_FOUND', 'Case not found');
    await this.authorize(this.prisma, u, row, need);
    return row;
  }

  private async authorize(db: Tx | PrismaService, u: AuthUser, row: CaseRow, need: Need) {
    const ops = isOps(u);
    const owner = hasRole(u, ['patient']) && row.patientSub === u.sub;
    const rep = !owner && hasRole(u, ['patient']) ? (await this.repGrant(row.id, u.sub, 'READ', db)) ?? (await this.repGrant(row.id, u.sub, 'QUOTE_ACCEPT', db)) : null;
    const clin = isClinician(u) && row.clinicianRef === u.sub;
    const coord = hasRole(u, ['coordinator']) && row.coordinatorRef === u.sub;
    if (!(ops || owner || rep || clin || coord)) throw notFound('SURGICAL_CASE_NOT_FOUND', 'Case not found');
    if (need === 'ASSIGNED_CLINICIAN' && !clin) throw forbidden('SURGICAL_NOT_ASSIGNED_CLINICIAN', 'Only the assigned clinician may do this');
    if (need === 'ASSIGNED_COORDINATOR' && !(ops || coord)) throw forbidden('SURGICAL_NOT_ASSIGNED_COORDINATOR', 'Only the assigned coordinator may do this');
    if (need === 'OWN_CASE' && !(owner || rep)) throw forbidden('SURGICAL_NOT_CASE_OWNER', 'Only the case patient or a verified representative may do this');
  }

  /** Role-specific projection: raw intake and clinical evidence never reach partners; coordinators get logistics, not intake. */
  private project(row: CaseRow, u: AuthUser) {
    const { legacyUnverifiedJson, clinicalEvidenceJson, clinicalConsentJson, intakeJson, dischargeCarePlanJson, ...base } = row;
    void legacyUnverifiedJson;
    if (isOps(u)) return { ...base, intakeJson, clinicalEvidenceJson, clinicalConsentJson, dischargeCarePlanJson };
    if (isClinician(u) && row.clinicianRef === u.sub) return { ...base, intakeJson, clinicalEvidenceJson, clinicalConsentJson, dischargeCarePlanJson };
    if (hasRole(u, ['patient'])) return { ...base, intakeJson, dischargeCarePlanJson };
    return base;
  }

  // ── Catalogue / marketplace ───────────────────────────────────────────────

  listPublishedProcedures(market: string, specialty?: string) {
    if (!/^[A-Z]{2}$/.test(market)) throw badRequest('INVALID_MARKET', 'market must be an ISO 3166 alpha-2 code');
    return this.prisma.surgicalProcedure.findMany({
      where: { publicationStatus: 'PUBLISHED', marketsEnabled: { has: market }, ...(specialty ? { specialty } : {}) },
      orderBy: [{ specialty: 'asc' }, { nameEn: 'asc' }],
    });
  }

  async upsertProcedureDraft(u: AuthUser, input: { procedureId: string; specialty: string; nameEn: string; nameAr: string; descriptionEn?: string; descriptionAr?: string; complexity?: string; facilityRequirements?: string[]; privilegeRequirements?: string[] }) {
    const data = {
      specialty: input.specialty, nameEn: input.nameEn, nameAr: input.nameAr,
      descriptionEn: input.descriptionEn ?? '', descriptionAr: input.descriptionAr ?? '', complexity: input.complexity ?? 'MODERATE',
      facilityRequirements: input.facilityRequirements ?? [], privilegeRequirements: input.privilegeRequirements ?? [],
    };
    const r = await this.prisma.surgicalProcedure.upsert({ where: { procedureId: input.procedureId }, create: { procedureId: input.procedureId, ...data, publicationStatus: 'DRAFT', draftedBy: u.sub }, update: { ...data, draftedBy: u.sub } });
    await this.prisma.auditLog.create({ data: { actor: u.sub, action: 'surgical.procedure_drafted', resource: 'SurgicalProcedure', resourceId: r.procedureId } });
    return r;
  }

  /** Checker step: the clinical reviewer is the authenticated clinician, never a body field, and never the maker. */
  async publishProcedure(u: AuthUser, procedureId: string, market: string) {
    const proc = await this.prisma.surgicalProcedure.findUnique({ where: { procedureId } });
    if (!proc) throw notFound('PROCEDURE_NOT_FOUND', 'Procedure not found');
    if (proc.draftedBy && proc.draftedBy === u.sub) throw forbidden('MAKER_CHECKER_SAME_PRINCIPAL', 'The drafter cannot publish their own procedure');
    const approved = { ...((proc.categoryApprovedByMarket as Record<string, boolean>) ?? {}), [market]: true };
    const record = {
      procedureId: proc.procedureId, specialty: proc.specialty as catalogue.ProcedureSpecialty, name: { en: proc.nameEn, ar: proc.nameAr },
      patientFriendlyDescription: { en: proc.descriptionEn || proc.nameEn, ar: proc.descriptionAr || proc.nameAr },
      facilityRequirements: proc.facilityRequirements, privilegeRequirements: proc.privilegeRequirements, assessmentPrerequisites: [] as string[], requiredDocuments: [] as string[],
      indicativePriceAvailable: true, insuranceConfigurable: true, complexity: proc.complexity as catalogue.ComplexityTier, marketsEnabled: proc.marketsEnabled,
      publicationStatus: 'APPROVED' as catalogue.PublicationStatus, clinicalReviewBy: u.sub, clinicalReviewedAt: new Date().toISOString(), categoryApprovedByMarket: approved,
    };
    const published = engine(() => catalogue.publishForMarket(record, market));
    const r = await this.prisma.surgicalProcedure.update({
      where: { procedureId },
      data: { publicationStatus: 'PUBLISHED', marketsEnabled: published.marketsEnabled, categoryApprovedByMarket: approved, clinicalReviewBy: u.sub, clinicalReviewedAt: new Date(), descriptionEn: published.patientFriendlyDescription.en, descriptionAr: published.patientFriendlyDescription.ar },
    });
    await this.prisma.auditLog.create({ data: { actor: u.sub, action: 'surgical.procedure_published', resource: 'SurgicalProcedure', resourceId: procedureId, metadata: { market } } });
    return r;
  }

  comparePackages(templateIds: string[]) {
    return this.prisma.surgicalPackageTemplate.findMany({ where: { templateId: { in: templateIds.slice(0, 20) }, status: 'PUBLISHED' }, orderBy: [{ templateId: 'asc' }, { version: 'desc' }] });
  }

  // ── Cases ─────────────────────────────────────────────────────────────────

  async createInquiry(u: AuthUser, input: { market?: string; procedureId?: string; operatingModel?: string; preferredLanguage?: string; intakeJson?: Record<string, unknown> }) {
    const market = input.market ?? 'EG';
    const intake = input.intakeJson ?? {};
    const bad = scanKeys(intake, RESERVED_INTAKE);
    if (bad) throw badRequest('RESERVED_INTAKE_FIELD', `intake may not carry system, clinical, financial or ownership field "${bad}"`);
    if (JSON.stringify(intake).length > 16_000) throw badRequest('INTAKE_TOO_LARGE', 'intake exceeds 16 KB');
    if (input.procedureId) {
      const proc = await this.prisma.surgicalProcedure.findUnique({ where: { procedureId: input.procedureId } });
      if (!proc) throw badRequest('PROCEDURE_NOT_PUBLISHED', 'Procedure is not discoverable in this market');
      const record = {
        procedureId: proc.procedureId, specialty: proc.specialty as catalogue.ProcedureSpecialty, name: { en: proc.nameEn, ar: proc.nameAr },
        patientFriendlyDescription: { en: proc.descriptionEn, ar: proc.descriptionAr }, facilityRequirements: proc.facilityRequirements, privilegeRequirements: proc.privilegeRequirements,
        assessmentPrerequisites: [] as string[], requiredDocuments: [] as string[], indicativePriceAvailable: true, insuranceConfigurable: true, complexity: proc.complexity as catalogue.ComplexityTier,
        marketsEnabled: proc.marketsEnabled, publicationStatus: proc.publicationStatus as catalogue.PublicationStatus, clinicalReviewBy: proc.clinicalReviewBy ?? undefined,
        clinicalReviewedAt: proc.clinicalReviewedAt?.toISOString(), categoryApprovedByMarket: (proc.categoryApprovedByMarket ?? {}) as Record<string, boolean>,
      };
      if (!catalogue.isDiscoverable(record, market)) throw badRequest('PROCEDURE_NOT_PUBLISHED', 'Procedure is not discoverable in this market');
    }
    // R28 (P12-11b-mp): the owner op `surgicalIntakeMissing` runs the shared `hasField` rule on the owner; this service keeps resolving the required list from its own env. No profile row crosses; an owner that cannot answer rejects (never "nothing missing").
    await this.assertIntakeComplete(u.sub);
    const d = journey.emptyDomainStates();
    d.clinicalAssessment = 'NOT_STARTED';
    const row = await this.prisma.surgicalCase.create({
      data: {
        market, patientSub: u.sub, procedureId: input.procedureId, operatingModel: input.operatingModel ?? 'MEDICAL_ONLY', preferredLanguage: input.preferredLanguage ?? 'ar',
        intakeJson: intake as Prisma.InputJsonValue, domainStates: d as unknown as Prisma.InputJsonValue, journeyStatus: journey.deriveJourneyStatus(d),
      },
    });
    await this.audit(this.prisma, u, 'surgical.case_created', row.id, { market });
    return this.project(row, u);
  }

  /** R28: refuses with REGISTRATION_INCOMPLETE while a required field is missing; an owner that cannot answer rejects with the typed 503 (never "complete"). */
  private async assertIntakeComplete(sub: string): Promise<void> {
    const missing = await this.profiles.surgicalIntakeMissing(sub, surgicalIntakeRequiredFields());
    if (missing.length) throw badRequest('REGISTRATION_INCOMPLETE', `Complete your profile first: ${missing.join(', ')}`, { details: missing });
  }

  async getCase(u: AuthUser, id: string) { return this.project(await this.caseFor(u, id), u); }

  async listCases(u: AuthUser, filter: { market?: string; journeyStatus?: string }) {
    // Coordinator / org / facility filters from a query string are never trusted: visibility comes only from the principal's relationships.
    const rows = await this.prisma.surgicalCase.findMany({
      where: { AND: [this.visibleWhere(u), { ...(filter.market ? { market: filter.market } : {}), ...(filter.journeyStatus ? { journeyStatus: filter.journeyStatus } : {}) }] },
      orderBy: { updatedAt: 'desc' }, take: 100,
    });
    return rows.map((r) => this.project(r, u));
  }

  /** One payload per role: each section is present only for the roles that need it. Finance sees money without clinical content. */
  async caseWorkspace(u: AuthUser, caseId: string) {
    const viewerRole = isOps(u) ? 'ops' : null;
    let c = await this.prisma.surgicalCase.findUnique({ where: { id: caseId } });
    const financeOnly = !isOps(u) && hasRole(u, ['finance']);
    if (!c) throw notFound('SURGICAL_CASE_NOT_FOUND', 'Case not found');
    if (!financeOnly) c = await this.caseFor(u, caseId);
    const role = viewerRole ?? (isClinician(u) && c.clinicianRef === u.sub ? 'clinician' : hasRole(u, ['coordinator']) && c.coordinatorRef === u.sub ? 'coordinator' : financeOnly ? 'finance' : 'patient');
    const labels = WORKSPACE_LABELS;
    const common = { viewerRole: role, labels, states: WORKSPACE_STATES };
    const money = ['patient', 'ops', 'finance', 'coordinator'].includes(role);
    const payments = money ? await this.ledgerOf(caseId) : undefined;
    if (role === 'finance') return { ...common, case: { id: c.id, market: c.market, journeyStatus: c.journeyStatus }, payments };
    const [quotations, travelRows, hold, version] = await Promise.all([
      this.prisma.surgicalQuotation.findMany({ where: { caseId }, orderBy: { revision: 'desc' } }),
      this.prisma.surgicalTravelReservation.findMany({ where: { caseId }, orderBy: { createdAt: 'desc' } }),
      this.prisma.surgicalFacilityHold.findFirst({ where: { caseId }, orderBy: { createdAt: 'desc' } }),
      this.prisma.surgicalEvidenceVersion.findFirst({ where: { caseId }, orderBy: { version: 'desc' } }),
    ]);
    const evidence = role === 'clinician' || role === 'ops'
      ? { version: version?.version ?? null, recordedBy: version?.recordedBy ?? null, events: version ? await this.prisma.surgicalEvidenceEvent.findMany({ where: { caseId }, orderBy: { at: 'asc' }, select: { version: true, kind: true, at: true, reason: true } }) : [] }
      : undefined;
    return {
      ...common,
      case: this.project(c, u), quotations, travel: travelRows,
      facility: role === 'coordinator' || role === 'ops' ? { facilityRef: c.facilityRef, hold } : undefined,
      evidence, payments,
      milestones: { journeyStatus: c.journeyStatus, clinicalConsentRecorded: c.clinicalConsentRecorded, medicalReadiness: c.medicalReadiness, domainStates: this.domain(c) },
      emergencyNote: 'Kiorly is not an emergency response service. Call local emergency services when needed.',
    };
  }

  private async ledgerOf(caseId: string) {
    const [entries, states, quote] = await Promise.all([
      this.prisma.surgicalPaymentEntry.findMany({ where: { caseId }, orderBy: { at: 'asc' } }),
      this.prisma.surgicalPaymentState.findMany({ where: { caseId } }),
      this.prisma.surgicalQuotation.findFirst({ where: { caseId, status: 'ACCEPTED' } }),
    ]);
    const netPaidMinor = entries.reduce((a, e) => a + e.amountMinor, 0);
    return {
      currency: quote?.currency ?? null, // unknown stays unknown
      payableMinor: quote?.patientPayableMinor ?? null, netPaidMinor,
      payments: states.map((s) => ({ paymentId: s.paymentId, state: s.state, refundedMinor: s.refundedMinor, amountMinor: s.amountMinor })),
      entries: entries.map((e) => ({ kind: e.kind, amountMinor: e.amountMinor, paymentId: e.paymentId, allocation: e.allocationJson, at: e.at })),
    };
  }

  async caseLedger(u: AuthUser, caseId: string) {
    if (!(isOps(u) || hasRole(u, ['finance']))) throw forbidden('SURGICAL_ROLE_DENIED', 'finance or operations only');
    if (!(await this.prisma.surgicalCase.count({ where: { id: caseId } }))) throw notFound('SURGICAL_CASE_NOT_FOUND', 'Case not found');
    return this.ledgerOf(caseId);
  }

  async registerFacilityResource(u: AuthUser, input: { facilityRef: string; resourceKey: string; kind: string; active?: boolean }) {
    const active = input.active ?? true;
    const r = await this.prisma.surgicalFacilityResource.upsert({
      where: { facilityRef_resourceKey: { facilityRef: input.facilityRef, resourceKey: input.resourceKey } },
      create: { facilityRef: input.facilityRef, resourceKey: input.resourceKey, kind: input.kind, active, registeredBy: u.sub }, update: { kind: input.kind, active, registeredBy: u.sub },
    });
    await this.prisma.auditLog.create({ data: { actor: u.sub, action: 'surgical.facility_resource_registered', resource: 'SurgicalFacilityResource', resourceId: r.id, metadata: { facilityRef: r.facilityRef, resourceKey: r.resourceKey, active } } });
    return r;
  }

  // ── Assignment / scope (ops) ──────────────────────────────────────────────

  async assignCoordinator(u: AuthUser, caseId: string, coordinatorRef: string) {
    await this.caseFor(u, caseId);
    const r = await this.prisma.surgicalCase.update({ where: { id: caseId }, data: { coordinatorRef } });
    await this.audit(this.prisma, u, 'surgical.coordinator_assigned', caseId, { coordinatorRef });
    return this.project(r, u);
  }

  /** Explicit reassignment with a reason; consent, evidence verification and readiness are withdrawn so the new clinician re-reviews. A clinician never obtains a case by acting on it. */
  async assignClinician(u: AuthUser, caseId: string, clinicianRef: string, reason: string) {
    return this.withCase(caseId, async (tx, row) => {
      if (row.clinicianRef === clinicianRef) return this.project(row, u);
      await this.assertCombination(tx, { ...row, clinicianRef }, await this.combinationDate(tx, caseId));
      const d = this.domain(row);
      const data: J = { clinicianRef };
      if (row.clinicianRef) {
        data.clinicalConsentRecorded = false;
        data.clinicalConsentJson = { ...(row.clinicalConsentJson as J), revoked: true, revokedAt: iso(new Date()), revokedBy: u.sub, revokedReason: 'clinician reassigned: re-review required' };
        const prior = await this.latestEvidence(tx, caseId);
        if (prior) await tx.surgicalEvidenceEvent.create({ data: { caseId, version: prior.version, kind: 'INVALIDATED', actorSub: u.sub, reason: 'clinician reassigned' } });
        const { evidence: _drop, ...restEvidence } = row.clinicalEvidenceJson as J;
        void _drop;
        data.clinicalEvidenceJson = restEvidence;
        Object.assign(data, this.reevaluate(d, false));
        if (row.medicalReadiness === 'APPROVED') data.medicalReadiness = 'PENDING';
        if (d.medicalReadiness === 'APPROVED') d.medicalReadiness = 'PENDING';
      }
      const r = await this.persist(tx, caseId, data, d);
      await this.audit(tx, u, row.clinicianRef ? 'surgical.clinician_reassigned' : 'surgical.clinician_assigned', caseId, { from: row.clinicianRef, to: clinicianRef, reason });
      return this.project(r, u);
    });
  }

  async assignFacility(u: AuthUser, caseId: string, facilityRef: string, orgRef: string) {
    return this.withCase(caseId, async (tx, row) => {
      if (row.facilityRef && row.facilityRef !== facilityRef) {
        const live = await tx.surgicalFacilityHold.count({ where: { caseId, status: { in: ['HOLD', 'CONFIRMED'] } } });
        if (live) throw conflict('FACILITY_HOLD_ACTIVE', 'Cancel the facility hold before changing the facility');
      }
      await this.assertCombination(tx, { ...row, facilityRef }, await this.combinationDate(tx, caseId));
      const r = await tx.surgicalCase.update({ where: { id: caseId }, data: { facilityRef, orgRef } });
      await this.audit(tx, u, 'surgical.facility_assigned', caseId, { facilityRef, orgRef });
      return this.project(r, u);
    });
  }

  /** A facility partner acts only for a facility ops has bound them to. */
  /** Undo a case that another module opened a moment ago and could not finish. Only the owner's, still untouched. */
  async discardUnusedCase(caseId: string, patientSub: string) {
    await this.prisma.surgicalCase.deleteMany({ where: { id: caseId, patientSub, journeyStatus: journey.deriveJourneyStatus({ ...journey.emptyDomainStates(), clinicalAssessment: 'NOT_STARTED' }), facilityRef: null } });
  }

  /** The facilities a hospital partner has been granted. */
  facilityScopes(sub: string) {
    return this.scopesOf(sub, 'FACILITY');
  }

  async assertFacilityPartner(sub: string, facilityRef: string) {
    if (!(await this.scopesOf(sub, 'FACILITY')).includes(facilityRef)) throw forbidden('SURGICAL_SCOPE_FORBIDDEN', 'Not a partner of this facility');
  }

  /** Where a clinician and a facility are both bound to the case, the registry must still allow the combination on that date. */
  private async assertCombination(tx: Tx, row: Pick<CaseRow, 'clinicianRef' | 'facilityRef' | 'procedureId' | 'market'>, at: Date) {
    // A revoked or suspended credential blocks whichever side is already bound.
    // credential rows are PLATFORM-zone, written only by this (marketplace) process: the decision is read locally (DEFECT-22)
    await this.credentials.assertCredentialsAllow(tx, { accountSub: row.clinicianRef ?? undefined, facilityId: row.facilityRef ?? undefined }, at);
    if (!row.clinicianRef || !row.facilityRef) return;
    await this.registry.assertEligible(tx, { accountSub: row.clinicianRef, facilityId: row.facilityRef, procedureId: row.procedureId, market: row.market }, at);
  }

  /** The date a (re)assignment has to be valid on: the booked date when one is held, otherwise today. */
  private async combinationDate(tx: Tx, caseId: string): Promise<Date> {
    const h = await tx.surgicalFacilityHold.findFirst({ where: { caseId, status: { in: ['HOLD', 'CONFIRMED'] } }, orderBy: { startsAt: 'desc' } });
    const now = new Date();
    return h && h.startsAt > now ? h.startsAt : now;
  }

  async grantScope(u: AuthUser, input: { sub: string; kind: string; ref: string; active?: boolean }) {
    const r = await this.prisma.surgicalActorScope.upsert({
      where: { sub_kind_ref: { sub: input.sub, kind: input.kind, ref: input.ref } },
      create: { sub: input.sub, kind: input.kind, ref: input.ref, active: input.active ?? true, grantedBy: u.sub }, update: { active: input.active ?? true, grantedBy: u.sub },
    });
    await this.prisma.auditLog.create({ data: { actor: u.sub, action: 'surgical.scope_granted', resource: 'SurgicalActorScope', resourceId: r.id, metadata: { sub: input.sub, kind: input.kind, ref: input.ref, active: r.active } } });
    return r;
  }

  async grantRepresentative(u: AuthUser, caseId: string, input: { sub: string; role: string; scopes?: string[]; validUntil?: string }) {
    await this.caseFor(u, caseId);
    const validUntil = input.validUntil ? parseTime(input.validUntil, 'validUntil') : null;
    const data = { role: input.role, scopes: input.scopes?.length ? input.scopes : ['QUOTE_ACCEPT', 'READ'], validUntil, active: true, verifiedBy: u.sub };
    return this.withCase(caseId, async (tx) => {
      const r = await tx.surgicalCaseRepresentative.upsert({ where: { caseId_sub: { caseId, sub: input.sub } }, create: { caseId, sub: input.sub, ...data }, update: data });
      await this.audit(tx, u, 'surgical.representative_granted', caseId, { sub: input.sub, role: input.role, scopes: r.scopes });
      return r;
    });
  }

  // ── Clinical decisions (assigned clinician only; evidence separate from intake) ──

  private assertAssigned(row: CaseRow, u: AuthUser) {
    if (row.clinicianRef !== u.sub || !isClinician(u)) throw forbidden('SURGICAL_NOT_ASSIGNED_CLINICIAN', 'Only the assigned clinician may do this');
  }

  async setClinicalAssessment(u: AuthUser, caseId: string, state: journey.ClinicalAssessmentState) {
    return this.locked(u, caseId, 'ASSIGNED_CLINICIAN', async (tx, row) => {
      this.assertAssigned(row, u);
      const d = this.domain(row);
      if ((d.clinicalAssessment === 'UNSUITABLE' || d.clinicalAssessment === 'REFERRED') && d.clinicalAssessment !== state) throw conflict('ASSESSMENT_TERMINAL', 'Assessment outcome is final; reassign for re-review');
      d.clinicalAssessment = state;
      if (state === 'UNSUITABLE') d.onHold = false; // clinical unsuitability is not a sales failure
      const ev = { ...(row.clinicalEvidenceJson as J), assessment: { state, by: u.sub, at: iso(new Date()) } };
      const data: J = { clinicalEvidenceJson: ev, ...this.reevaluate(d, row.clinicalConsentRecorded) };
      const r = await this.persist(tx, caseId, data, d);
      await this.audit(tx, u, 'surgical.assessment_recorded', caseId, { state });
      return this.project(r, u);
    });
  }

  /** Authoritative evidence, recorded by the assigned clinician with provenance and a version. Cross-checked against the case; verification is a separate principal. */
  async recordClinicalEvidence(u: AuthUser, caseId: string, input: { credentials: J[]; privilegeRight: J; facilityPrivilege: J; facilityEligibility: J; checklist: J[]; emergencyArrangementConfirmed: boolean }) {
    return this.locked(u, caseId, 'ASSIGNED_CLINICIAN', async (tx, row) => {
      this.assertAssigned(row, u);
      if (!row.facilityRef || !row.orgRef) throw badRequest('FACILITY_REQUIRED', 'Ops must assign the facility before clinical evidence is recorded');
      const mismatch =
        input.facilityPrivilege.staffRef !== u.sub || input.facilityPrivilege.facilityRef !== row.facilityRef || (row.procedureId && input.facilityPrivilege.procedureRef !== row.procedureId) ||
        input.facilityEligibility.facilityRef !== row.facilityRef ||
        input.credentials.some((c) => c.staffRef !== u.sub || c.orgRef !== row.orgRef);
      if (mismatch) throw badRequest('EVIDENCE_SCOPE_MISMATCH', 'Evidence must concern the assigned clinician, the case facility, organisation and procedure');
      const prev = await this.latestEvidence(tx, caseId);
      const content = JSON.parse(JSON.stringify(input)) as J;
      const version = (prev?.version ?? 0) + 1;
      await tx.surgicalEvidenceVersion.create({ data: { caseId, version, recordedBy: u.sub, contentHash: sha256(content), dataJson: content as Prisma.InputJsonValue } });
      const evidence = { version, recordedBy: u.sub, recordedAt: iso(new Date()), data: input, verification: null };
      const d = this.domain(row);
      const data: J = { clinicalEvidenceJson: { ...(row.clinicalEvidenceJson as J), evidence } };
      if (d.medicalReadiness === 'APPROVED') { d.medicalReadiness = 'PENDING'; data.medicalReadiness = 'PENDING'; }
      const r = await this.persist(tx, caseId, data, d);
      await this.audit(tx, u, 'surgical.evidence_recorded', caseId, { version: evidence.version });
      return this.project(r, u);
    });
  }

  /** Checker: a different (ops) principal confirms identity and credential/privilege evidence of THIS version. Re-recording evidence clears it. */
  async verifyClinicalEvidence(u: AuthUser, caseId: string, identityVerified: boolean) {
    return this.withCase(caseId, async (tx, row) => {
      const ev = (row.clinicalEvidenceJson as J).evidence as J | undefined;
      if (!ev) throw badRequest('READINESS_EVIDENCE_MISSING', 'No clinical evidence has been recorded');
      if (ev.recordedBy === u.sub) throw forbidden('MAKER_CHECKER_SAME_PRINCIPAL', 'The recorder cannot verify their own evidence');
      const latest = await this.latestEvidence(tx, caseId);
      if (!latest || latest.version !== ev.version) throw conflict('EVIDENCE_VERSION_CHANGED', 'the evidence changed; reload and verify again');
      if (await this.withdrawn(tx, caseId, latest.version)) throw conflict('READINESS_EVIDENCE_REVOKED', 'this evidence version was withdrawn; the clinician must record a new one');
      await tx.surgicalEvidenceEvent.create({ data: { caseId, version: latest.version, kind: 'VERIFIED', actorSub: u.sub, identityVerified } });
      const evidence = { ...ev, verification: { by: u.sub, at: iso(new Date()), version: ev.version, identityVerified } };
      const r = await tx.surgicalCase.update({ where: { id: caseId }, data: { clinicalEvidenceJson: { ...(row.clinicalEvidenceJson as J), evidence } } });
      await this.audit(tx, u, 'surgical.evidence_verified', caseId, { version: ev.version, identityVerified });
      return this.project(r, u);
    });
  }

  /** Consent is clinician-attested, document-version specific and distinct from identity, quote acceptance and data sharing. It never changes the assigned clinician. */
  async recordClinicalConsent(u: AuthUser, caseId: string, docVersion: string) {
    return this.locked(u, caseId, 'ASSIGNED_CLINICIAN', async (tx, row) => {
      this.assertAssigned(row, u);
      const d = this.domain(row);
      if (!ASSESSED.has(d.clinicalAssessment)) throw conflict('CONSENT_NEEDS_ASSESSMENT', 'Clinical consent follows a completed clinical assessment');
      const r = await tx.surgicalCase.update({ where: { id: caseId }, data: { clinicalConsentRecorded: true, clinicalConsentJson: { docVersion, attestedBy: u.sub, at: iso(new Date()), revoked: false } } });
      await this.audit(tx, u, 'surgical.clinical_consent_recorded', caseId, { docVersion });
      return this.project(r, u);
    });
  }

  async revokeClinicalConsent(u: AuthUser, caseId: string, reason: string) {
    return this.locked(u, caseId, 'READ', async (tx, row) => {
      const isOwner = row.patientSub === u.sub && hasRole(u, ['patient']);
      const isAssigned = row.clinicianRef === u.sub && isClinician(u);
      if (!isOwner && !isAssigned) throw forbidden('SURGICAL_CONSENT_REVOKE_DENIED', 'Only the patient or the assigned clinician may revoke clinical consent');
      const d = this.domain(row);
      const data: J = { clinicalConsentRecorded: false, clinicalConsentJson: { ...(row.clinicalConsentJson as J), revoked: true, revokedAt: iso(new Date()), revokedBy: u.sub, revokedReason: reason } };
      Object.assign(data, this.reevaluate(d, false));
      const r = await this.persist(tx, caseId, data, d);
      await this.audit(tx, u, 'surgical.clinical_consent_revoked', caseId, { reason });
      return this.project(r, u);
    });
  }

  async approveMedicalReadiness(u: AuthUser, caseId: string) {
    return this.locked(u, caseId, 'ASSIGNED_CLINICIAN', async (tx, row) => {
      if (row.clinicianRef !== u.sub || !isClinician(u)) throw forbidden('SURGICAL_CLINICIAN_MISMATCH', 'Only the assigned clinician may approve medical readiness');
      const d = this.domain(row);
      const version = await this.assertReadinessEvidence(tx, row, d);
      d.medicalReadiness = 'APPROVED';
      engine(() => journey.assertJourneyTransition({ from: 'MEDICAL_READINESS_PENDING', to: 'PROCEDURE_CONFIRMED', actor: 'CLINICIAN', medicalReadiness: 'APPROVED', clinicalConsentRecorded: row.clinicalConsentRecorded }));
      const r = await this.persist(tx, caseId, { medicalReadiness: 'APPROVED' }, d);
      await this.audit(tx, u, 'surgical.readiness_approved', caseId, { evidenceVersion: version });
      return this.project(r, u);
    });
  }

  // ── Evidence registry ─────────────────────────────────────────────────────

  private latestEvidence(db: Tx, caseId: string) {
    return db.surgicalEvidenceVersion.findFirst({ where: { caseId }, orderBy: { version: 'desc' } });
  }

  private async withdrawn(db: Tx, caseId: string, version: number) {
    return (await db.surgicalEvidenceEvent.count({ where: { caseId, version, kind: { in: ['REVOKED', 'DOWNGRADED', 'INVALIDATED'] } } })) > 0;
  }

  /** The readiness decision, from the immutable latest version and its events only; re-run before the procedure starts so a later expiry or revocation is honoured. */
  private async assertReadinessEvidence(tx: Tx, row: CaseRow, d: DomainStates): Promise<number> {
    const ev = await this.latestEvidence(tx, row.id);
    if (!ev) throw badRequest('READINESS_EVIDENCE_MISSING', 'Authoritative clinical evidence has not been recorded');
    if (await this.withdrawn(tx, row.id, ev.version)) throw badRequest('READINESS_EVIDENCE_REVOKED', 'The recorded evidence was revoked, downgraded or invalidated');
    const ver = await tx.surgicalEvidenceEvent.findFirst({ where: { caseId: row.id, version: ev.version, kind: 'VERIFIED' }, orderBy: { at: 'desc' } });
    if (!ver || ver.actorSub === ev.recordedBy) throw badRequest('READINESS_EVIDENCE_UNVERIFIED', 'Clinical evidence has not been verified by a second principal');
    if (sha256(ev.dataJson) !== ev.contentHash || ev.recordedBy !== row.clinicianRef) throw badRequest('READINESS_EVIDENCE_INVALID', 'evidence does not match the registry or the assigned clinician');
    const data = ev.dataJson as J;
    // CP-14 W3 S1 (P12-28-E): the derived readiness boolean comes from the owner-only subject read through the REQUIRED adapter; there is no EMPI handle and no tx here.
    // An owner that cannot answer is the typed 503 OWNER_PORT_UNAVAILABLE and the approval / phase advance is refused, never silently treated as "not downgraded".
    const identityDowngraded = ver.identityVerified === true && row.patientSub ? await this.readiness.identityDowngraded(row.patientSub) : false;
    let decision: readiness.ReadinessDecision;
    try {
      decision = readiness.decideMedicalReadiness({
        on: iso(new Date()).slice(0, 10), // the engine compares credential validity by calendar day (UTC, server clock)
        // The verifier's confirmation at the time, unless the patient's identity has since been suspended or its evidence withdrawn or expired.
        patientIdentityVerified: ver.identityVerified === true && !identityDowngraded,
        clinicalAssessmentComplete: ASSESSED.has(d.clinicalAssessment),
        clinicalConsentRecorded: row.clinicalConsentRecorded,
        quotationAccepted: d.quotation === 'ACCEPTED',
        paymentSettled: d.payment === 'SETTLED' || d.payment === 'NOT_REQUIRED',
        credentials: data.credentials as any, privilegeRight: data.privilegeRight as any,
        orgRef: row.orgRef ?? '', staffRef: row.clinicianRef ?? '',
        facilityPrivilege: data.facilityPrivilege as any, facilityEligibility: data.facilityEligibility as any,
        checklist: data.checklist as any, emergencyArrangementConfirmed: data.emergencyArrangementConfirmed === true,
      });
    } catch (e) {
      if ((e as { code?: unknown })?.code) throw engine(() => { throw e; });
      throw badRequest('READINESS_EVIDENCE_INVALID', `recorded evidence is malformed: ${String((e as Error).message).slice(0, 120)}`);
    }
    engine(() => readiness.assertApproveReadiness(decision, 'CLINICIAN'));
    return ev.version;
  }

  /** Licence revoked / privilege downgraded: withdraw that clinician's evidence on EVERY case and re-open readiness. */
  async invalidateClinicianEvidence(u: AuthUser, clinicianRef: string, kind: 'REVOKED' | 'DOWNGRADED', reason: string) {
    const rows = await this.prisma.surgicalCase.findMany({ where: { clinicianRef }, select: { id: true }, orderBy: { id: 'asc' } });
    let casesReevaluated = 0;
    for (const { id } of rows) {
      await this.withCase(id, async (tx, row) => {
        const ev = await this.latestEvidence(tx, id);
        if (!ev || ev.recordedBy !== clinicianRef || (await this.withdrawn(tx, id, ev.version))) return;
        await tx.surgicalEvidenceEvent.create({ data: { caseId: id, version: ev.version, kind, actorSub: u.sub, reason } });
        const d = this.domain(row);
        const data: J = {};
        if (d.medicalReadiness === 'APPROVED') { d.medicalReadiness = 'PENDING'; data.medicalReadiness = 'PENDING'; }
        await this.persist(tx, id, data, d);
        await this.audit(tx, u, 'surgical.evidence_invalidated', id, { clinicianRef, kind, reason, version: ev.version });
        casesReevaluated += 1;
      });
    }
    return { clinicianRef, kind, casesReevaluated };
  }

  // ── Payment: fixture (synthetic only) and Kiorly Pay settlement ───────────

  /** True only in an explicitly synthetic environment: unknown or unset environment labels fail closed. */
  static fixturePaymentAllowed(env: NodeJS.ProcessEnv = process.env): boolean {
    if (env.SURGICAL_FIXTURE_PAYMENT !== 'synthetic') return false;
    if (env.KX_PAY_ENVIRONMENT === 'LIVE') return false;
    const labels = [env.KIORLY_ENV, env.SECRET_ENVIRONMENT, env.DEPLOY_ENV, env.NODE_ENV].filter((x): x is string => !!x).map((x) => x.toLowerCase());
    if (!labels.length) return false;
    return labels.every((l) => ['test', 'kx-test', 'ci', 'local', 'development', 'dev'].includes(l));
  }

  async recordPaymentFixture(u: AuthUser, caseId: string, paymentRef: string) {
    if (!SurgicalCareService.fixturePaymentAllowed()) throw forbidden('PAYMENT_FIXTURE_FORBIDDEN', 'Fixture payment is only available in an explicitly synthetic environment');
    return this.withCase(caseId, async (tx, row) => {
      const q = await tx.surgicalQuotation.findFirst({ where: { caseId, status: 'ACCEPTED' } });
      if (!q) throw conflict('NO_ACCEPTED_QUOTATION', 'A fixture payment needs an accepted quotation');
      const paymentId = `fixture:${paymentRef}`;
      const existing = await tx.surgicalPaymentReceipt.findUnique({ where: { paymentId } });
      if (existing) return { case: this.project(row, u), duplicate: true };
      await tx.surgicalPaymentReceipt.create({ data: { paymentId, caseId, quotationId: q.quotationId, amountMinor: q.patientPayableMinor, currency: q.currency, source: 'FIXTURE' } });
      await this.post(tx, q, paymentId, 'PAYMENT', q.patientPayableMinor, `payment:${paymentId}`);
      const d = this.domain(row);
      d.payment = 'SETTLED';
      const r = await this.persist(tx, caseId, {}, d);
      await this.audit(tx, u, 'surgical.fixture_payment_recorded', caseId, { paymentRef });
      return { case: this.project(r, u), duplicate: false };
    });
  }

  /**
   * Kiorly Pay → case. Money moves only as signed ledger entries derived from CUMULATIVE Pay facts, so duplicates and out-of-order deliveries post nothing twice.
   * Every correlation must hold, otherwise the event is refused (and dead-lettered by the Pay outbox); a mismatching settlement is also recorded as DISCREPANCY.
   */
  async onPaySubjectEvent(e: { paymentId: string; subjectId: string; state: string; amountMinor: number; refundedMinor?: number; currency: string; disputeState?: string }) {
    const row = await this.prisma.surgicalCase.findUnique({ where: { id: e.subjectId } });
    const enabled = this.flags ? await this.flags.isEnabled(SURGICAL_CARE_FLAG, { market: row?.market ?? 'EG' }) : false;
    if (!enabled) {
      await this.prisma.auditLog.create({ data: { actor: 'system', action: 'surgical.pay_event_ignored_flag_off', resource: 'SurgicalCase', resourceId: e.subjectId, metadata: { paymentId: e.paymentId, state: e.state } } });
      return;
    }
    if (!row) throw notFound('SURGICAL_CASE_NOT_FOUND', 'Pay event references an unknown case');
    const settledStates = ['SUCCEEDED', 'PARTIALLY_REFUNDED', 'REFUNDED'];
    let discrepancy: string | null = null;
    try {
      await this.withCase(row.id, async (tx, c) => {
        const seen = await tx.surgicalPaymentState.findUnique({ where: { paymentId: e.paymentId } });
        if (seen && seen.caseId !== c.id) throw conflict('PAYMENT_ALREADY_BOUND', 'payment id is bound to another case');
        const bound = await tx.surgicalPaymentReceipt.findUnique({ where: { paymentId: e.paymentId } });
        if (bound && bound.caseId !== c.id) throw conflict('PAYMENT_ALREADY_BOUND', 'payment id is bound to another case');
        const save = (state: string, refundedMinor: number) => tx.surgicalPaymentState.upsert({
          where: { paymentId: e.paymentId },
          create: { paymentId: e.paymentId, caseId: c.id, state, refundedMinor, amountMinor: e.amountMinor, currency: e.currency },
          update: { state, refundedMinor, amountMinor: e.amountMinor, note: null },
        });
        if (!settledStates.includes(e.state) && !e.disputeState) {
          if (bound) return; // a late pending / failed notice never regresses settled money
          await save(['FAILED', 'CANCELED'].includes(e.state) ? 'FAILED' : 'PENDING', 0);
          await this.audit(tx, { sub: 'system' }, 'surgical.pay_event_not_settlement', c.id, { paymentId: e.paymentId, state: e.state });
          return;
        }
        const q = await tx.surgicalQuotation.findFirst({ where: { caseId: c.id, status: 'ACCEPTED' } });
        if (!q) throw conflict('NO_ACCEPTED_QUOTATION', 'No accepted quotation to settle');
        if (q.currency !== e.currency) { discrepancy = 'currency'; throw badRequest('PAYMENT_CURRENCY_MISMATCH', 'currency does not match the accepted quotation'); }
        if (!bound) {
          const paid = await this.netPaid(tx, c.id);
          const ok = e.amountMinor > 0 && (e.amountMinor === q.patientPayableMinor - paid || (paid === 0 && e.amountMinor === q.depositRequiredMinor));
          if (!ok) { discrepancy = 'amount'; throw badRequest('PAYMENT_AMOUNT_MISMATCH', 'amount is neither the deposit nor the remaining balance'); }
          await tx.surgicalPaymentReceipt.create({ data: { paymentId: e.paymentId, caseId: c.id, quotationId: q.quotationId, amountMinor: e.amountMinor, currency: e.currency, source: 'KIORLY_PAY' } });
          await this.post(tx, q, e.paymentId, 'PAYMENT', e.amountMinor, `payment:${e.paymentId}`);
        }
        const settled = bound?.amountMinor ?? e.amountMinor;
        const returned = -((await tx.surgicalPaymentEntry.aggregate({ where: { paymentId: e.paymentId, amountMinor: { lt: 0 } }, _sum: { amountMinor: true } }))._sum.amountMinor ?? 0);
        const reported = Math.min(e.refundedMinor ?? 0, settled);
        const lost = e.disputeState === 'LOST';
        if (reported > returned) await this.post(tx, q, e.paymentId, lost ? 'CHARGEBACK' : 'REFUND', -(reported - returned), `${lost ? 'chargeback' : 'refund'}:${e.paymentId}:${reported}`);
        const refunded = Math.max(reported, returned);
        const previous = seen?.state;
        const open = e.disputeState === 'OPEN' || (previous === 'DISPUTED' && !e.disputeState);
        const state = lost || previous === 'CHARGEBACK' ? 'CHARGEBACK' : open ? 'DISPUTED' : refunded >= settled ? 'REFUNDED' : refunded > 0 ? 'PARTIALLY_REFUNDED' : 'SUCCEEDED';
        await save(state, refunded);
        const net = await this.netPaid(tx, c.id);
        const disputed = await tx.surgicalPaymentState.count({ where: { caseId: c.id, state: 'DISPUTED' } });
        const reversed = await tx.surgicalPaymentEntry.count({ where: { caseId: c.id, amountMinor: { lt: 0 } } });
        const d = this.domain(c);
        d.payment = disputed ? 'PENDING' : net >= q.patientPayableMinor ? 'SETTLED' : net > 0 ? 'PARTIAL' : reversed ? 'REFUNDED' : 'PENDING';
        await this.persist(tx, c.id, {}, d);
        await this.audit(tx, { sub: 'system' }, 'surgical.payment_event_applied', c.id, { paymentId: e.paymentId, state, netPaidMinor: net, payment: d.payment });
      });
    } catch (err) {
      if (discrepancy) {
        const note = `${discrepancy} mismatch: ${e.amountMinor} ${e.currency}`;
        await this.prisma.surgicalPaymentState.upsert({ where: { paymentId: e.paymentId }, create: { paymentId: e.paymentId, caseId: row.id, state: 'DISCREPANCY', amountMinor: e.amountMinor, currency: e.currency, note }, update: { state: 'DISCREPANCY', note } });
      }
      throw err;
    }
  }

  private async netPaid(tx: Tx, caseId: string) {
    return (await tx.surgicalPaymentEntry.aggregate({ where: { caseId }, _sum: { amountMinor: true } }))._sum.amountMinor ?? 0;
  }

  /** One signed ledger entry, allocated to providers pro rata to the accepted quotation (Pay reports no component-level refund). */
  private async post(tx: Tx, q: Prisma.SurgicalQuotationGetPayload<object>, paymentId: string, kind: string, amountMinor: number, entryKey: string) {
    const allocation = allocationDelta(pkg.allocateByProvider(this.toEngine(q)), await this.netPaid(tx, q.caseId), amountMinor);
    await tx.surgicalPaymentEntry.create({ data: { entryKey, caseId: q.caseId, quotationId: q.quotationId, paymentId, kind, amountMinor, currency: q.currency, allocationJson: allocation } });
  }

  async setInsuranceState(u: AuthUser, caseId: string, state: journey.InsuranceState, evidenceRef?: string) {
    if ((state === 'AUTHORIZED' || state === 'DENIED') && !evidenceRef) throw badRequest('INSURANCE_EVIDENCE_REQUIRED', 'AUTHORIZED / DENIED need an evidence reference from the insurer');
    return this.withCase(caseId, async (tx, row) => {
      engine(() => finance.assertInsuranceHonesty(state === 'AUTHORIZED' ? 'AUTHORIZED' : state === 'DENIED' ? 'DENIED' : state === 'NOT_APPLICABLE' ? 'NOT_APPLICABLE' : state === 'PENDING_VERIFICATION' ? 'PENDING_VERIFICATION' : 'UNKNOWN', state === 'AUTHORIZED' && !!evidenceRef));
      const d = this.domain(row);
      d.insurance = state;
      const ev = { ...(row.clinicalEvidenceJson as J), insurance: { state, evidenceRef: evidenceRef ?? null, by: u.sub, at: iso(new Date()) } };
      const r = await this.persist(tx, caseId, { clinicalEvidenceJson: ev }, d);
      await this.audit(tx, u, 'surgical.insurance_set', caseId, { state, evidenceRef: evidenceRef ?? null });
      return this.project(r, u);
    });
  }

  // ── Packages / quotations ─────────────────────────────────────────────────

  async createPackageTemplate(u: AuthUser, input: { templateId: string; operatingModel: pkg.OperatingModel; market: string; procedureId: string; currency: string; components: pkg.PackageComponent[] }) {
    engine(() => pkg.validateComponents(input.components, input.currency));
    const r = await this.prisma.surgicalPackageTemplate.create({
      data: { templateId: input.templateId, version: 1, operatingModel: input.operatingModel, market: input.market, procedureId: input.procedureId, status: 'DRAFT', currency: input.currency, componentsJson: input.components as unknown as Prisma.InputJsonValue, immutable: false, createdBy: u.sub },
    });
    await this.prisma.auditLog.create({ data: { actor: u.sub, action: 'surgical.package_created', resource: 'SurgicalPackageTemplate', resourceId: r.id } });
    return r;
  }

  async publishPackageTemplate(u: AuthUser, id: string) {
    const row = await this.prisma.surgicalPackageTemplate.findUnique({ where: { id } });
    if (!row) throw notFound('PACKAGE_NOT_FOUND', 'Package template not found');
    if (row.status === 'PUBLISHED') throw conflict('PACKAGE_ALREADY_PUBLISHED', 'Published package versions are immutable');
    if (row.createdBy && row.createdBy === u.sub) throw forbidden('MAKER_CHECKER_SAME_PRINCIPAL', 'The creator cannot publish their own package');
    const components = row.componentsJson as unknown as pkg.PackageComponent[];
    await this.assertPackagePublishable(row);
    const published = engine(() => pkg.publishTemplate({ templateId: row.templateId, version: row.version, operatingModel: row.operatingModel as pkg.OperatingModel, market: row.market, procedureRef: row.procedureId, status: 'COMMERCIAL_APPROVED', components, currency: row.currency, validFrom: row.validFrom.toISOString().slice(0, 10), immutable: false }));
    const r = await this.prisma.surgicalPackageTemplate.update({ where: { id }, data: { status: 'PUBLISHED', immutable: true, publishedBy: u.sub, componentsJson: published.components as unknown as Prisma.InputJsonValue } });
    await this.prisma.auditLog.create({ data: { actor: u.sub, action: 'surgical.package_published', resource: 'SurgicalPackageTemplate', resourceId: id } });
    return r;
  }

  /** A package may only be sold if the procedure is published in its market and somebody can lawfully perform it today. */
  private async assertPackagePublishable(row: { market: string; procedureId: string }) {
    const proc = await this.prisma.surgicalProcedure.findUnique({ where: { procedureId: row.procedureId } });
    if (!proc || proc.publicationStatus !== 'PUBLISHED' || !proc.marketsEnabled.includes(row.market)) throw conflict('PACKAGE_PROCEDURE_NOT_PUBLISHED', 'The procedure is not published in this market');
    const now = new Date();
    const privileges = await this.providerOwned.registryPrivilege.findMany({ where: { procedureId: row.procedureId, status: 'ACTIVE' } });
    const affiliations = await this.providerOwned.registryAffiliation.findMany({ where: { id: { in: privileges.map((x) => x.affiliationId) }, status: 'ACTIVE' } });
    for (const a of affiliations) {
      const q = { practitionerId: a.practitionerId, facilityId: a.facilityId, procedureId: row.procedureId, market: row.market };
      if (!(await this.registry.check(q, now)).eligible) continue;
      const blocked = await this.credentials.blockingReasonsFor(this.prisma, [{ kind: 'PRACTITIONER', id: a.practitionerId }, { kind: 'FACILITY', id: a.facilityId }], now);
      if (!blocked.length) return;
    }
    throw conflict('PACKAGE_NO_ELIGIBLE_PROVIDER', 'No verified facility and practitioner can currently perform this procedure');
  }

  /** Quote content that acceptance binds to. */
  private quoteHashOf(q: { caseId: string; templateId: string; templateVersion: number; currency: string; linesJson: unknown; patientPayableMinor: number; depositRequiredMinor: number; validUntil: Date | null; medicalApprovalBy: string | null }) {
    return sha256({ caseId: q.caseId, templateId: q.templateId, templateVersion: q.templateVersion, currency: q.currency, lines: q.linesJson, patientPayableMinor: q.patientPayableMinor, depositRequiredMinor: q.depositRequiredMinor, validUntil: q.validUntil ? iso(q.validUntil) : null, medicalApprovalBy: q.medicalApprovalBy });
  }

  async issueQuotation(u: AuthUser, caseId: string, input: { templateDbId: string; depositRequiredMinor: number; validUntil: string; amendmentReason?: string }) {
    await this.caseFor(u, caseId, 'ASSIGNED_COORDINATOR');
    const now = new Date();
    const validUntil = parseTime(input.validUntil, 'validUntil');
    if (validUntil <= now) throw badRequest('QUOTATION_VALIDITY_PAST', 'validUntil must be in the future');
    return this.locked(u, caseId, 'ASSIGNED_COORDINATOR', async (tx, c) => {
      const d = this.domain(c);
      const assessment = (c.clinicalEvidenceJson as J).assessment as J | undefined;
      if (!ASSESSED.has(d.clinicalAssessment) || !assessment?.by) throw conflict('QUOTATION_NEEDS_CLINICAL_ASSESSMENT', 'A quotation needs a completed clinician assessment to bind its medical approval');
      // An accepted quotation never changes. An amendment is a NEW revision with a reason; the accepted one stays in force until the patient accepts the new one.
      const inForce = await tx.surgicalQuotation.findFirst({ where: { caseId, status: 'ACCEPTED' } });
      if (inForce && !input.amendmentReason) throw conflict('QUOTATION_ALREADY_ACCEPTED', 'An accepted quotation is immutable; amend through a new, consented version');
      const row = await tx.surgicalPackageTemplate.findUnique({ where: { id: input.templateDbId } });
      if (!row || row.status !== 'PUBLISHED') throw badRequest('QUOTATION_TEMPLATE_NOT_PUBLISHED', 'template must be PUBLISHED');
      if (row.market !== c.market || (c.procedureId && row.procedureId !== c.procedureId)) throw badRequest('QUOTATION_TEMPLATE_MISMATCH', 'template does not match the case market and procedure');
      await this.assertCombination(tx, c, now);
      const template: pkg.PackageTemplate = { templateId: row.templateId, version: row.version, operatingModel: row.operatingModel as pkg.OperatingModel, market: row.market, procedureRef: row.procedureId, status: 'PUBLISHED', components: row.componentsJson as unknown as pkg.PackageComponent[], currency: row.currency, validFrom: row.validFrom.toISOString().slice(0, 10), immutable: true };
      const medicalApprovalBy = String(assessment.by);
      const issued = engine(() => pkg.issueQuotation({ quotationId: `q_${randomUUID()}`, caseRef: c.id, template, depositRequiredMinor: input.depositRequiredMinor, validUntil: iso(validUntil), issuedAt: iso(now), medicalApprovalBy }));
      if (issued.depositRequiredMinor > issued.patientPayableMinor) throw badRequest('QUOTATION_DEPOSIT_EXCEEDS_TOTAL', 'deposit cannot exceed the payable total');
      if (inForce && issued.patientPayableMinor < (await this.netPaid(tx, c.id))) throw conflict('QUOTATION_BELOW_PAID', 'the amended total is below what was already paid; refund first');
      // replace atomically: earlier open quotations are withdrawn, never silently edited
      const previous = await tx.surgicalQuotation.findFirst({ where: { caseId }, orderBy: { revision: 'desc' } });
      await tx.surgicalQuotation.updateMany({ where: { caseId, status: 'ISSUED' }, data: { status: 'WITHDRAWN' } });
      const base = { caseId: c.id, templateId: issued.templateId, templateVersion: issued.templateVersion, currency: issued.currency, linesJson: issued.lines as unknown as Prisma.InputJsonValue, patientPayableMinor: issued.patientPayableMinor, depositRequiredMinor: issued.depositRequiredMinor, validUntil, medicalApprovalBy };
      const q = await tx.surgicalQuotation.create({ data: { ...base, quotationId: issued.quotationId, status: 'ISSUED', frozen: true, issuedAt: now, revision: (previous?.revision ?? 0) + 1, supersedesQuotationId: previous?.quotationId ?? null, issuedBySub: u.sub, quoteHash: this.quoteHashOf(base) } });
      if (!inForce) d.quotation = 'ISSUED';
      await this.persist(tx, c.id, {}, d);
      await this.audit(tx, u, inForce ? 'surgical.quotation_amendment_issued' : 'surgical.quotation_issued', c.id, { quotationId: q.quotationId, ...(inForce ? { amends: inForce.quotationId, reason: input.amendmentReason } : {}) });
      return q;
    });
  }

  /** Expire a due quotation (server clock). Conditional update: idempotent, safe against a racing accept. */
  async expireQuotation(u: AuthUser, quotationId: string) {
    const q = await this.prisma.surgicalQuotation.findUnique({ where: { quotationId } });
    if (!q) throw notFound('QUOTATION_NOT_FOUND', 'Quotation not found');
    await this.locked(u, q.caseId, 'ASSIGNED_COORDINATOR', async () => undefined);
    return this.expireDue(quotationId, u.sub);
  }

  private async expireDue(quotationId: string, by: string) {
    const now = new Date();
    const res = await this.prisma.surgicalQuotation.updateMany({ where: { quotationId, status: 'ISSUED', validUntil: { lte: now } }, data: { status: 'EXPIRED', expiredAt: now } });
    const q = await this.prisma.surgicalQuotation.findUniqueOrThrow({ where: { quotationId } });
    if (res.count) {
      await this.withCase(q.caseId, async (tx, c) => {
        const d = this.domain(c);
        if (d.quotation === 'ISSUED') { d.quotation = 'EXPIRED'; await this.persist(tx, c.id, {}, d); }
        await this.audit(tx, { sub: by }, 'surgical.quotation_expired', c.id, { quotationId });
      });
    }
    return q;
  }

  /** Acceptance authority is DERIVED: the case patient, or an ops-verified representative with QUOTE_ACCEPT. Nothing the caller claims about their role is read. */
  async acceptQuotation(u: AuthUser, quotationId: string) {
    const q0 = await this.prisma.surgicalQuotation.findUnique({ where: { quotationId } });
    const c0 = q0 ? await this.prisma.surgicalCase.findUnique({ where: { id: q0.caseId } }) : null;
    const hide = () => notFound('QUOTATION_NOT_FOUND', 'Quotation not found');
    if (!q0 || !c0) throw hide();
    let actor: 'PATIENT' | 'GUARDIAN' | 'REPRESENTATIVE';
    if (c0.patientSub && c0.patientSub === u.sub) actor = 'PATIENT';
    else {
      const g = await this.repGrant(c0.id, u.sub, 'QUOTE_ACCEPT');
      if (!g) throw hide();
      actor = g.role === 'GUARDIAN' ? 'GUARDIAN' : 'REPRESENTATIVE';
    }
    const now = new Date();
    if (q0.status === 'ISSUED' && q0.validUntil && q0.validUntil <= now) {
      await this.expireDue(quotationId, 'system');
      throw conflict('QUOTATION_EXPIRED', 'Quotation validity ended');
    }
    return this.withCase(c0.id, async (tx, c) => {
      if (actor === 'PATIENT' ? c.patientSub !== u.sub : !(await this.repGrant(c.id, u.sub, 'QUOTE_ACCEPT', tx))) throw hide();
      const q = await tx.surgicalQuotation.findUniqueOrThrow({ where: { quotationId } });
      if (q.status === 'ACCEPTED') {
        if (q.acceptedBySub === u.sub) return { quotation: q, acceptedAs: q.acceptedAs, idempotent: true, allocation: pkg.allocateByProvider(this.toEngine(q)) };
        throw conflict('QUOTATION_ALREADY_ACCEPTED', 'Quotation already accepted');
      }
      if (q.status !== 'ISSUED') throw conflict('QUOTATION_NOT_ISSUED', `Quotation is ${q.status}`);
      if (!q.quoteHash || this.quoteHashOf(q) !== q.quoteHash) throw conflict('QUOTATION_INTEGRITY_FAILED', 'Quotation content does not match the issued hash');
      const accepted = engine(() => pkg.acceptQuotation(this.toEngine(q), iso(now), actor), 409);
      const res = await tx.surgicalQuotation.updateMany({ where: { quotationId, status: 'ISSUED', frozen: true, validUntil: { gt: now } }, data: { status: 'ACCEPTED', acceptedAt: now, acceptedBySub: u.sub, acceptedAs: actor, acceptedHash: q.quoteHash } });
      if (!res.count) throw conflict('QUOTATION_STATE_CHANGED', 'Quotation changed concurrently; retry');
      const d = this.domain(c);
      const replaced = await tx.surgicalQuotation.updateMany({ where: { caseId: c.id, status: 'ACCEPTED', quotationId: { not: quotationId } }, data: { status: 'SUPERSEDED' } });
      d.quotation = 'ACCEPTED';
      if (replaced.count) { // settlement is re-measured against the amended total
        const paid = await this.netPaid(tx, c.id);
        if (paid > 0) d.payment = paid >= q.patientPayableMinor ? 'SETTLED' : 'PARTIAL';
      }
      await this.persist(tx, c.id, {}, d);
      await this.audit(tx, u, 'surgical.quotation_accepted', quotationId, { caseId: c.id, acceptedAs: actor, hash: q.quoteHash });
      return { quotation: accepted, acceptedAs: actor, acceptedAt: now, idempotent: false, allocation: pkg.allocateByProvider(accepted) };
    });
  }

  /** Same authority as acceptance. A declined quotation is final; the coordinator issues a new revision. */
  async declineQuotation(u: AuthUser, quotationId: string) {
    const q0 = await this.prisma.surgicalQuotation.findUnique({ where: { quotationId } });
    const c0 = q0 ? await this.prisma.surgicalCase.findUnique({ where: { id: q0.caseId } }) : null;
    const hide = () => notFound('QUOTATION_NOT_FOUND', 'Quotation not found');
    if (!q0 || !c0) throw hide();
    if (c0.patientSub !== u.sub && !(await this.repGrant(c0.id, u.sub, 'QUOTE_ACCEPT'))) throw hide();
    return this.withCase(c0.id, async (tx, c) => {
      const q = await tx.surgicalQuotation.findUniqueOrThrow({ where: { quotationId } });
      if (q.status === 'DECLINED') return { quotationId, status: 'DECLINED' };
      const res = await tx.surgicalQuotation.updateMany({ where: { quotationId, status: 'ISSUED' }, data: { status: 'DECLINED' } });
      if (!res.count) throw conflict('QUOTATION_NOT_ISSUED', `Quotation is ${q.status}`);
      await this.audit(tx, u, 'surgical.quotation_declined', quotationId, { caseId: c.id });
      return { quotationId, status: 'DECLINED' };
    });
  }

  private toEngine(q: Prisma.SurgicalQuotationGetPayload<object>): pkg.PersonalizedQuotation {
    return { quotationId: q.quotationId, caseRef: q.caseId, templateId: q.templateId, templateVersion: q.templateVersion, status: q.status as pkg.QuotationStatus, lines: q.linesJson as unknown as pkg.QuotationLine[], currency: q.currency, patientPayableMinor: q.patientPayableMinor, depositRequiredMinor: q.depositRequiredMinor, validUntil: (q.validUntil ?? new Date()).toISOString(), issuedAt: q.issuedAt?.toISOString(), medicalApprovalBy: q.medicalApprovalBy ?? undefined, frozen: q.frozen } as pkg.PersonalizedQuotation;
  }

  /** E3: the quotation is read from the database (accepted + frozen); no client figure is trusted. Contract fee and ledger facts are not yet sourced for surgical cases, so they surface as UNKNOWN. */
  async authoritativeCaseEconomics(u: AuthUser, caseId: string) {
    await this.caseFor(u, caseId);
    const q = await this.prisma.surgicalQuotation.findFirst({ where: { caseId, status: 'ACCEPTED', frozen: true }, orderBy: { acceptedAt: 'desc' } });
    if (!q) throw conflict('NO_ACCEPTED_QUOTATION', 'The case has no accepted quotation; economics are not available');
    return authoritativeEconomics(q);
  }

  caseEconomics(input: finance.CaseFinancialSnapshot, costs: Parameters<typeof finance.buildUnitEconomics>[1]) { return engine(() => finance.buildUnitEconomics(input, costs)); }
  commercialScenario(input: Parameters<typeof finance.planCommercialScenario>[0]) { return engine(() => finance.planCommercialScenario(input)); }
  refundPreview(lines: finance.RefundLine[], reason: finance.RefundReason) { return engine(() => finance.calculateComponentRefunds(lines, reason)); }

  // ── Facility holds (real intervals, server clock, advisory-locked) ────────

  /** Set by the module that owns practitioner time. Without it facility holds behave exactly as before. */
  private schedule?: SurgicalSchedulePort;
  registerSchedule(port: SurgicalSchedulePort) { this.schedule = port; }

  private async lockKey(tx: Tx, key: string) { await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${key}, 0))`; }

  async placeFacilityHold(u: AuthUser, caseId: string, input: { resourceKey: string; startsAt: string; endsAt: string; ttlMinutes: number }) {
    const now = new Date();
    const startsAt = parseTime(input.startsAt, 'startsAt');
    const endsAt = parseTime(input.endsAt, 'endsAt');
    if (startsAt <= now) throw badRequest('HOLD_INTERVAL_IN_PAST', 'the slot must start in the future (server clock)');
    if (endsAt <= startsAt) throw badRequest('HOLD_INTERVAL_INVALID', 'endsAt must be after startsAt');
    if (endsAt.getTime() - startsAt.getTime() > MAX_HOLD_HOURS * 3_600_000) throw badRequest('HOLD_INTERVAL_TOO_LONG', `a slot may not exceed ${MAX_HOLD_HOURS} hours`);
    const expiresAt = new Date(now.getTime() + input.ttlMinutes * 60_000);
    return this.locked(u, caseId, 'ASSIGNED_COORDINATOR', async (tx, row) => {
      const facilityRef = row.facilityRef;
      if (!facilityRef) throw badRequest('FACILITY_REQUIRED', 'Assign a facility before placing a hold');
      await this.assertCombination(tx, row, startsAt);
      // One advisory lock per facility resource serialises all replicas; after it is granted every read sees the winner's commit.
      await this.lockKey(tx, `facility:${facilityRef}:${input.resourceKey}`);
      const registered = await tx.$queryRaw<{ id: string }[]>`SELECT id FROM "SurgicalFacilityResource" WHERE "facilityRef" = ${facilityRef} AND "resourceKey" = ${input.resourceKey} AND active FOR SHARE`;
      if (!registered.length) throw badRequest('RESOURCE_NOT_REGISTERED', 'the resource is not an active, registered resource of this facility');
      await tx.surgicalFacilityHold.updateMany({ where: { status: 'HOLD', expiresAt: { lte: now }, OR: [{ facilityRef, resourceKey: input.resourceKey }, { caseId }] }, data: { status: 'EXPIRED', version: { increment: 1 } } });
      const own = await tx.surgicalFacilityHold.findFirst({ where: { caseId, status: { in: ['HOLD', 'CONFIRMED'] } } });
      if (own) {
        if (own.facilityRef === facilityRef && own.resourceKey === input.resourceKey && own.startsAt.getTime() === startsAt.getTime() && own.endsAt.getTime() === endsAt.getTime()) return own; // retry
        throw conflict('HOLD_ALREADY_EXISTS', 'This case already holds a slot; cancel it first');
      }
      const clash = await tx.surgicalFacilityHold.count({ where: { facilityRef, resourceKey: input.resourceKey, caseId: { not: caseId }, startsAt: { lt: endsAt }, endsAt: { gt: startsAt }, OR: [{ status: 'CONFIRMED' }, { status: 'HOLD', expiresAt: { gt: now } }] } });
      if (clash) throw conflict('HOLD_CONFLICT', 'the facility resource is not available for that interval');
      const h = await tx.surgicalFacilityHold.create({ data: { caseId, facilityRef, resourceKey: input.resourceKey, startsAt, endsAt, expiresAt, createdBy: u.sub } });
      await this.schedule?.reserve({ caseId, holdId: h.id, market: row.market, clinicianRef: row.clinicianRef, facilityRef, resourceKey: input.resourceKey, startsAt, endsAt, expiresAt, confirmed: false });
      const d = this.domain(row);
      d.facilityReservation = 'HOLD';
      await this.persist(tx, caseId, {}, d);
      await this.audit(tx, u, 'surgical.facility_hold_placed', caseId, { holdId: h.id, resourceKey: input.resourceKey });
      return h;
    });
  }

  private liveHold(tx: Tx, caseId: string) {
    return tx.surgicalFacilityHold.findFirst({ where: { caseId, status: { in: ['HOLD', 'CONFIRMED'] } }, orderBy: { createdAt: 'desc' } });
  }

  async confirmFacilityHold(u: AuthUser, caseId: string) {
    return this.locked(u, caseId, 'ASSIGNED_COORDINATOR', async (tx, row) => {
      const now = new Date();
      const h = await this.liveHold(tx, caseId);
      if (!h) throw notFound('HOLD_NOT_FOUND', 'No active facility hold');
      if (h.status === 'CONFIRMED') return h; // idempotent
      // A confirmed surgical booking needs a clinician who is eligible at this facility on the booked date.
      if (!row.clinicianRef) throw badRequest('CLINICIAN_REQUIRED', 'Assign a clinician before confirming the booking');
      await this.assertCombination(tx, row, h.startsAt);
      await this.lockKey(tx, `facility:${h.facilityRef}:${h.resourceKey}`);
      const res = await tx.surgicalFacilityHold.updateMany({ where: { id: h.id, status: 'HOLD', version: h.version, expiresAt: { gt: now } }, data: { status: 'CONFIRMED', version: { increment: 1 } } });
      if (!res.count) {
        const expired = await tx.surgicalFacilityHold.updateMany({ where: { id: h.id, status: 'HOLD', expiresAt: { lte: now } }, data: { status: 'EXPIRED', version: { increment: 1 } } });
        if (expired.count) { const d = this.domain(row); d.facilityReservation = 'EXPIRED'; await this.persist(tx, caseId, {}, d); }
        // the expiry above must survive the 409 → commit it by returning a marker instead of throwing inside the transaction
        return { __conflict: 'HOLD_EXPIRED' } as const;
      }
      // Fails closed: a surgeon who is no longer free refuses the confirmation and the transaction rolls back.
      await this.schedule?.reserve({ caseId, holdId: h.id, market: row.market, clinicianRef: row.clinicianRef, facilityRef: h.facilityRef, resourceKey: h.resourceKey, startsAt: h.startsAt, endsAt: h.endsAt, expiresAt: h.expiresAt, confirmed: true });
      const d = this.domain(row); d.facilityReservation = 'CONFIRMED'; await this.persist(tx, caseId, {}, d);
      await this.audit(tx, u, 'surgical.facility_hold_confirmed', caseId, { holdId: h.id });
      return tx.surgicalFacilityHold.findUniqueOrThrow({ where: { id: h.id } });
    }).then((r) => {
      if ('__conflict' in r) throw conflict('HOLD_EXPIRED', 'the hold lapsed or changed; place a new hold');
      return r;
    });
  }

  /** Server clock only; a client-supplied "now" does not exist. Idempotent. */
  async expireFacilityHoldIfDue(u: AuthUser, caseId: string) {
    return this.locked(u, caseId, 'ASSIGNED_COORDINATOR', async (tx, row) => {
      const now = new Date();
      const res = await tx.surgicalFacilityHold.updateMany({ where: { caseId, status: 'HOLD', expiresAt: { lte: now } }, data: { status: 'EXPIRED', version: { increment: 1 } } });
      if (res.count) { const d = this.domain(row); d.facilityReservation = 'EXPIRED'; await this.persist(tx, caseId, {}, d); await this.audit(tx, u, 'surgical.facility_hold_expired', caseId); }
      return (await tx.surgicalFacilityHold.findFirst({ where: { caseId }, orderBy: { createdAt: 'desc' } })) ?? { status: 'NONE' };
    });
  }

  async cancelFacilityHold(u: AuthUser, caseId: string) {
    return this.locked(u, caseId, 'ASSIGNED_COORDINATOR', async (tx, row) => {
      const res = await tx.surgicalFacilityHold.updateMany({ where: { caseId, status: { in: ['HOLD', 'CONFIRMED'] } }, data: { status: 'CANCELLED', version: { increment: 1 } } });
      if (res.count) { const d = this.domain(row); d.facilityReservation = 'CANCELLED'; await this.persist(tx, caseId, {}, d); await this.audit(tx, u, 'surgical.facility_hold_cancelled', caseId); }
      return { cancelled: res.count > 0 };
    }).then(async (r) => { if (r.cancelled) await this.schedule?.release(caseId); return r; });
  }

  async extendFacilityHold(u: AuthUser, caseId: string, ttlMinutes: number) {
    return this.locked(u, caseId, 'ASSIGNED_COORDINATOR', async (tx) => {
      const now = new Date();
      const h = await this.liveHold(tx, caseId);
      if (!h || h.status !== 'HOLD' || h.expiresAt <= now) throw conflict('HOLD_NOT_EXTENDABLE', 'only an active, unexpired hold can be extended');
      const next = new Date(now.getTime() + ttlMinutes * 60_000);
      if (next.getTime() - h.createdAt.getTime() > MAX_HOLD_TTL_TOTAL_MIN * 60_000) throw badRequest('HOLD_TTL_LIMIT', 'a hold cannot be held longer than 7 days in total');
      const res = await tx.surgicalFacilityHold.updateMany({ where: { id: h.id, version: h.version, status: 'HOLD' }, data: { expiresAt: next, version: { increment: 1 } } });
      if (!res.count) throw conflict('HOLD_STATE_CHANGED', 'hold changed concurrently; retry');
      await this.audit(tx, u, 'surgical.facility_hold_extended', caseId, { holdId: h.id });
      await this.schedule?.extend(caseId, h.id, next);
      return tx.surgicalFacilityHold.findUniqueOrThrow({ where: { id: h.id } });
    });
  }

  // ── Travel (MANUAL mode only; never fabricates confirmations) ─────────────

  private async travelRow(id: string) {
    const row = await this.prisma.surgicalTravelReservation.findUnique({ where: { id } });
    if (!row) throw notFound('TRAVEL_RESERVATION_NOT_FOUND', 'Reservation not found');
    return row;
  }
  /** Coordinator of the case / ops, or a travel partner holding an ops-granted scope for this reservation's partner. */
  private async travelAccess(u: AuthUser, row: { caseId: string; partnerId: string }) {
    if (isOps(u)) return;
    if (hasRole(u, ['travel_partner']) && !hasRole(u, ['coordinator'])) {
      if ((await this.scopesOf(u.sub, 'TRAVEL_PARTNER')).includes(row.partnerId)) return;
      throw forbidden('SURGICAL_PARTNER_SCOPE', 'This reservation belongs to another partner');
    }
    await this.caseFor(u, row.caseId, 'ASSIGNED_COORDINATOR');
  }

  async createManualTravelReservation(u: AuthUser, input: { caseId: string; kind: 'ACCOMMODATION' | 'TRANSPORT'; partnerId: string; payload: Record<string, unknown>; resourceKey?: string; status?: 'REQUESTED' | 'HOLD'; holdTtlMinutes?: number }) {
    const c = await this.caseFor(u, input.caseId, 'ASSIGNED_COORDINATOR');
    const bad = scanKeys(input.payload, CLINICAL_KEYS);
    if (bad) throw badRequest('TRAVEL_PAYLOAD_CLINICAL_DATA', `travel payload may not carry clinical or identity data ("${bad}")`);
    if (JSON.stringify(input.payload).length > 8_000) throw badRequest('TRAVEL_PAYLOAD_TOO_LARGE', 'travel payload exceeds 8 KB');
    const p = input.payload;
    const now = new Date();
    let startsAt: Date | undefined; let endsAt: Date | undefined;
    engine(() => {
      if (input.kind === 'TRANSPORT') {
        travel.assertTransportBooking({ reservationId: 'pending', partnerId: input.partnerId, transportClass: (p.transportClass as travel.TransportClass) ?? 'ORDINARY_PASSENGER', pickup: String(p.pickup ?? ''), destination: String(p.destination ?? ''), scheduledAt: String(p.scheduledAt ?? ''), status: 'REQUESTED', clinicallyRequiredMedicalTransport: Boolean(p.clinicallyRequiredMedicalTransport) });
      } else {
        travel.assertAccommodationListing({ reservationId: 'pending', partnerId: input.partnerId, accommodationClass: (p.accommodationClass as travel.AccommodationClass) ?? 'HOTEL', roomType: String(p.roomType ?? 'standard'), occupancy: Number(p.occupancy ?? 1), accessibilityFeatures: (p.accessibilityFeatures as string[]) ?? [], checkIn: String(p.checkIn ?? ''), checkOut: String(p.checkOut ?? ''), status: 'REQUESTED', medicallySupportedQualified: Boolean(p.medicallySupportedQualified) });
      }
    });
    if (input.kind === 'ACCOMMODATION') {
      startsAt = parseTime(String(p.checkIn ?? ''), 'checkIn'); endsAt = parseTime(String(p.checkOut ?? ''), 'checkOut');
      if (endsAt <= startsAt) throw badRequest('TRAVEL_INTERVAL_INVALID', 'checkOut must be after checkIn');
    } else if (p.scheduledAt) startsAt = parseTime(String(p.scheduledAt), 'scheduledAt');
    // Prerequisites come from authoritative case state, never from the payload.
    const d = this.domain(c);
    engine(() => travel.assertNonMedicalReservationTiming({ clinicalAssessmentComplete: ASSESSED.has(d.clinicalAssessment), procedureScheduleConfirmed: d.facilityReservation === 'CONFIRMED', reservationKind: input.kind, irreversible: p.irreversible === true }));
    const status = input.status ?? 'REQUESTED';
    if (status === 'HOLD' && !input.holdTtlMinutes) throw badRequest('HOLD_TTL_REQUIRED', 'HOLD requires holdTtlMinutes');
    const holdExpiresAt = status === 'HOLD' ? new Date(now.getTime() + (input.holdTtlMinutes as number) * 60_000) : undefined;
    return this.locked(u, c.id, 'ASSIGNED_COORDINATOR', async (tx) => {
      if (input.resourceKey && startsAt && endsAt) {
        await this.lockKey(tx, `travel:${input.partnerId}:${input.resourceKey}`);
        const clash = await tx.surgicalTravelReservation.count({ where: { partnerId: input.partnerId, resourceKey: input.resourceKey, startsAt: { lt: endsAt }, endsAt: { gt: startsAt }, OR: [{ status: 'CONFIRMED' }, { status: 'HOLD', holdExpiresAt: { gt: now } }] } });
        if (clash) throw conflict('TRAVEL_RESOURCE_CONFLICT', 'the partner resource is not available for that interval');
      }
      const r = await tx.surgicalTravelReservation.create({ data: { caseId: c.id, kind: input.kind, partnerId: input.partnerId, mode: 'MANUAL', status, payloadJson: p as Prisma.InputJsonValue, resourceKey: input.resourceKey, holdExpiresAt, startsAt, endsAt, createdBy: u.sub } });
      await this.audit(tx, u, 'surgical.travel_reserved', c.id, { reservationId: r.id, kind: input.kind, partnerId: input.partnerId });
      return r;
    });
  }

  async expireTravelReservationIfDue(u: AuthUser, reservationId: string) {
    const row = await this.travelRow(reservationId);
    await this.travelAccess(u, row);
    await this.prisma.surgicalTravelReservation.updateMany({ where: { id: reservationId, status: 'HOLD', holdExpiresAt: { lte: new Date() } }, data: { status: 'EXPIRED' } });
    return this.prisma.surgicalTravelReservation.findUniqueOrThrow({ where: { id: reservationId } });
  }

  async confirmTravelReservation(u: AuthUser, reservationId: string, confirmationRef: string) {
    const row = await this.travelRow(reservationId);
    await this.travelAccess(u, row);
    const now = new Date();
    const res = await this.prisma.$transaction(async (tx) => {
      // relationship re-checked and locked with the write: a scope or coordinator removed after the pre-check is honoured
      if (!isOps(u)) {
        const held = hasRole(u, ['travel_partner'])
          ? await tx.$queryRaw<unknown[]>`SELECT id FROM "SurgicalActorScope" WHERE sub = ${u.sub} AND kind = 'TRAVEL_PARTNER' AND ref = ${row.partnerId} AND active FOR SHARE`
          : await tx.$queryRaw<unknown[]>`SELECT id FROM "SurgicalCase" WHERE id = ${row.caseId} AND "coordinatorRef" = ${u.sub} FOR SHARE`;
        if (!held.length) throw forbidden('SURGICAL_PARTNER_SCOPE', 'This reservation belongs to another partner');
      }
      return tx.surgicalTravelReservation.updateMany({ where: { id: reservationId, status: { in: ['HOLD', 'REQUESTED'] }, OR: [{ holdExpiresAt: null }, { holdExpiresAt: { gt: now } }] }, data: { status: 'CONFIRMED', confirmationRef } });
    });
    if (!res.count) {
      const cur = await this.travelRow(reservationId);
      if (cur.status === 'CONFIRMED' && cur.confirmationRef === confirmationRef) return cur; // idempotent retry
      await this.prisma.surgicalTravelReservation.updateMany({ where: { id: reservationId, status: 'HOLD', holdExpiresAt: { lte: now } }, data: { status: 'EXPIRED' } });
      throw conflict(cur.status === 'CONFIRMED' ? 'TRAVEL_ALREADY_CONFIRMED' : 'HOLD_EXPIRED', 'reservation cannot be confirmed in its current state');
    }
    await this.withCase(row.caseId, async (tx, c) => {
      const d = this.domain(c);
      if (row.kind === 'ACCOMMODATION') d.accommodation = 'CONFIRMED';
      if (row.kind === 'TRANSPORT') d.transport = 'SCHEDULED';
      await this.persist(tx, c.id, {}, d);
      await this.audit(tx, u, 'surgical.travel_confirmed', c.id, { reservationId });
    });
    return this.travelRow(reservationId);
  }

  async extendAccommodation(u: AuthUser, reservationId: string, newCheckOut: string) {
    const row = await this.travelRow(reservationId);
    await this.travelAccess(u, row);
    if (row.kind !== 'ACCOMMODATION') throw badRequest('NOT_ACCOMMODATION', 'only accommodation can be extended');
    const out = parseTime(newCheckOut, 'newCheckOut');
    if (!row.endsAt || out <= row.endsAt) throw badRequest('TRAVEL_INTERVAL_INVALID', 'newCheckOut must be after the current check-out');
    return this.locked(u, row.caseId, 'ASSIGNED_COORDINATOR', async (tx) => {
      if (row.resourceKey && row.startsAt) {
        await this.lockKey(tx, `travel:${row.partnerId}:${row.resourceKey}`);
        const clash = await tx.surgicalTravelReservation.count({ where: { id: { not: row.id }, partnerId: row.partnerId, resourceKey: row.resourceKey, startsAt: { lt: out }, endsAt: { gt: row.startsAt }, OR: [{ status: 'CONFIRMED' }, { status: 'HOLD', holdExpiresAt: { gt: new Date() } }] } });
        if (clash) throw conflict('TRAVEL_RESOURCE_CONFLICT', 'the partner resource is not available for the extension');
      }
      const payload = { ...((row.payloadJson as object) ?? {}), checkOut: newCheckOut, extended: true };
      const r = await tx.surgicalTravelReservation.update({ where: { id: reservationId }, data: { payloadJson: payload as Prisma.InputJsonValue, endsAt: out } });
      await tx.$queryRaw`SELECT id FROM "SurgicalCase" WHERE id = ${row.caseId} FOR UPDATE`;
      const c = await tx.surgicalCase.findUniqueOrThrow({ where: { id: row.caseId } });
      const d = this.domain(c); d.accommodation = 'EXTENDED'; await this.persist(tx, c.id, {}, d);
      await this.audit(tx, u, 'surgical.travel_extended', c.id, { reservationId });
      return r;
    });
  }

  async planDisruptionFor(u: AuthUser, kind: travel.DisruptionEvent['kind'], caseRef: string) {
    await this.caseFor(u, caseRef, 'ASSIGNED_COORDINATOR');
    return engine(() => travel.planDisruption({ kind, caseRef }));
  }

  registerCompanion(input: { caseId: string; companionRef: string; accessToClinical: boolean }) {
    if (input.accessToClinical) throw badRequest('COMPANION_NO_AUTO_CLINICAL', 'companions do not automatically receive clinical access');
    return { caseId: input.caseId, companionRef: input.companionRef, clinicalAccess: false };
  }

  // ── Partner portals ───────────────────────────────────────────────────────

  /** Hospital partner queue: facility scope granted by ops (or ops itself). No intake, no evidence, no patient identity. */
  async hospitalPartnerCases(u: AuthUser, facilityRef: string, limit = 50) {
    if (!isOps(u) && !(await this.scopesOf(u.sub, 'FACILITY')).includes(facilityRef)) throw forbidden('SURGICAL_PARTNER_SCOPE', 'No scope for this facility');
    const cases = await this.prisma.surgicalCase.findMany({ where: { facilityRef }, orderBy: { updatedAt: 'desc' }, take: Math.min(limit, 200) });
    return {
      facilityRef,
      cases: cases.map((c) => ({ id: c.id, market: c.market, journeyStatus: c.journeyStatus, procedureId: c.procedureId, medicalReadiness: c.medicalReadiness, clinicalConsentRecorded: c.clinicalConsentRecorded, interpreterStatus: c.interpreterStatus, interpreterLanguage: c.interpreterLanguage, clinicOperationExternalRef: c.clinicOperationExternalRef, updatedAt: c.updatedAt })),
      note: 'Hospital portal scaffold — clinical SoR remains Clinic Operation / facility EHR.',
    };
  }

  /** Travel partner queue: logistics only. The case id and patient identity are not exposed; nested clinical keys are stripped (defence in depth over write-time refusal). */
  async travelPartnerReservations(u: AuthUser, partnerId: string, limit = 50) {
    if (!isOps(u) && !(await this.scopesOf(u.sub, 'TRAVEL_PARTNER')).includes(partnerId)) throw forbidden('SURGICAL_PARTNER_SCOPE', 'No scope for this partner');
    const rows = await this.prisma.surgicalTravelReservation.findMany({ where: { partnerId }, orderBy: { updatedAt: 'desc' }, take: Math.min(limit, 200) });
    return {
      partnerId,
      reservations: rows.map((r) => ({ id: r.id, kind: r.kind, status: r.status, mode: r.mode, resourceKey: r.resourceKey, holdExpiresAt: r.holdExpiresAt, startsAt: r.startsAt, endsAt: r.endsAt, confirmationRef: r.confirmationRef, logistics: stripKeys(r.payloadJson, CLINICAL_KEYS), updatedAt: r.updatedAt })),
      note: 'Travel partners must not receive diagnosis or clinical documents.',
    };
  }

  // ── Remaining case operations (actors always derived) ─────────────────────

  async requestSecondOpinion(u: AuthUser, sourceCaseId: string) {
    const source = await this.caseFor(u, sourceCaseId);
    const clin = isClinician(u) && source.clinicianRef === u.sub;
    const coord = hasRole(u, ['coordinator']) && source.coordinatorRef === u.sub;
    if (!clin && !coord) throw forbidden('SECOND_OPINION_UNAUTHORIZED', 'only the assigned clinician or coordinator may request a second opinion');
    return this.withCase(sourceCaseId, async (tx, row) => {
      if (!(isClinician(u) && row.clinicianRef === u.sub) && !(hasRole(u, ['coordinator']) && row.coordinatorRef === u.sub)) throw forbidden('SECOND_OPINION_UNAUTHORIZED', 'only the assigned clinician or coordinator may request a second opinion');
      const d = this.domain(row);
      d.clinicalAssessment = 'SECOND_OPINION_PENDING';
      await this.persist(tx, sourceCaseId, {}, d);
      const nd = { ...journey.emptyDomainStates(), clinicalAssessment: 'PENDING' } as DomainStates;
      const linked = await tx.surgicalCase.create({
        data: { market: row.market, orgRef: row.orgRef, patientSub: row.patientSub, procedureId: row.procedureId, operatingModel: row.operatingModel, preferredLanguage: row.preferredLanguage, facilityRef: row.facilityRef, secondOpinionOfCaseId: sourceCaseId, domainStates: nd as unknown as Prisma.InputJsonValue, journeyStatus: 'UNDER_MEDICAL_REVIEW' },
      });
      await this.audit(tx, u, 'surgical.second_opinion_requested', sourceCaseId, { linkedCaseId: linked.id });
      return this.project(linked, u);
    });
  }

  async setInterpreter(u: AuthUser, caseId: string, input: { language: string; status: journey.InterpreterStatus }) {
    return this.locked(u, caseId, 'READ', async (tx) => {
      const r = await tx.surgicalCase.update({ where: { id: caseId }, data: { interpreterLanguage: input.language, interpreterStatus: input.status } });
      await this.audit(tx, u, 'surgical.interpreter_set', caseId, { status: input.status });
      return this.project(r, u);
    });
  }

  async linkClinicOperation(u: AuthUser, caseId: string, ref: string) {
    return this.locked(u, caseId, 'ASSIGNED_COORDINATOR', async (tx) => {
      const r = await tx.surgicalCase.update({ where: { id: caseId }, data: { clinicOperationExternalRef: ref } });
      await this.audit(tx, u, 'surgical.operation_linked', caseId, { ref });
      return this.project(r, u);
    });
  }

  async advanceProcedurePhase(u: AuthUser, caseId: string, phase: journey.ProcedurePhase) {
    return this.locked(u, caseId, 'ASSIGNED_CLINICIAN', async (tx, row) => {
      this.assertAssigned(row, u);
      const d = this.domain(row);
      const toMap: Record<Exclude<journey.ProcedurePhase, 'NONE'>, journey.JourneyStatus> = { PRE_OPERATIVE: 'PRE_OPERATIVE_PHASE', IN_PROGRESS: 'PROCEDURE_IN_PROGRESS', COMPLETED: 'PROCEDURE_COMPLETED' };
      if (phase === 'NONE') throw badRequest('PROCEDURE_PHASE_INVALID', 'phase cannot be NONE');
      engine(() => journey.assertJourneyTransition({ from: row.journeyStatus as journey.JourneyStatus, to: toMap[phase], actor: 'CLINICIAN', medicalReadiness: d.medicalReadiness, clinicalConsentRecorded: row.clinicalConsentRecorded }), 409);
      if (phase !== 'COMPLETED') await this.assertCombination(tx, row, new Date());
      if (phase !== 'COMPLETED') await this.assertReadinessEvidence(tx, row, d); // credentials may have expired or been withdrawn since approval
      d.procedurePhase = phase;
      if (phase === 'COMPLETED') d.recovery = 'IN_PROGRESS';
      const r = await this.persist(tx, caseId, {}, d);
      await this.audit(tx, u, 'surgical.procedure_phase', caseId, { phase });
      return this.project(r, u);
    });
  }

  async setDischargeCarePlan(u: AuthUser, caseId: string, plan: Record<string, unknown>) {
    return this.locked(u, caseId, 'ASSIGNED_CLINICIAN', async (tx, row) => {
      this.assertAssigned(row, u);
      const d = this.domain(row);
      d.recovery = d.recovery === 'NOT_STARTED' ? 'IN_PROGRESS' : d.recovery;
      const r = await this.persist(tx, caseId, { dischargeCarePlanJson: plan as Prisma.InputJsonValue }, d);
      await this.audit(tx, u, 'surgical.discharge_plan_set', caseId);
      return this.project(r, u);
    });
  }

  /** The boolean is the decision of the authenticated assigned clinician (approve / decline), not a claim about someone else. No day-count rule. */
  async markReturnHomeClearance(u: AuthUser, caseId: string, approve: boolean) {
    return this.locked(u, caseId, 'ASSIGNED_CLINICIAN', async (tx, row) => {
      this.assertAssigned(row, u);
      const clearance = engine(() => journey.assertTravelClearance({ clinicianApproved: approve, actor: 'CLINICIAN' }));
      const d = this.domain(row);
      d.travelClearance = clearance;
      d.recovery = clearance === 'APPROVED' ? 'CLEARED' : 'TRAVEL_CLEARANCE_PENDING';
      const r = await this.persist(tx, caseId, {}, d);
      await this.audit(tx, u, 'surgical.travel_clearance', caseId, { clearance });
      return this.project(r, u);
    });
  }

  async travelClearance(u: AuthUser, caseId: string, approve: boolean) {
    const r = await this.markReturnHomeClearance(u, caseId, approve);
    return { caseId, clearance: (r.domainStates as J).travelClearance };
  }

  startFollowUp(u: AuthUser, caseId: string) { return this.followUp(u, caseId, 'FOLLOW_UP_IN_PROGRESS'); }
  markFollowUpComplete(u: AuthUser, caseId: string) { return this.followUp(u, caseId, 'FOLLOW_UP_COMPLETE'); }
  private async followUp(u: AuthUser, caseId: string, to: journey.RecoveryState) {
    return this.locked(u, caseId, 'READ', async (tx, row) => {
      const clin = isClinician(u) && row.clinicianRef === u.sub;
      const coord = hasRole(u, ['coordinator']) && row.coordinatorRef === u.sub;
      if (!clin && !coord) throw forbidden('FOLLOW_UP_UNAUTHORIZED', 'only the assigned clinician or coordinator may manage follow-up');
      const d = this.domain(row);
      d.recovery = to;
      if (to === 'FOLLOW_UP_COMPLETE' && d.travelClearance === 'NOT_REQUIRED') d.travelClearance = 'APPROVED';
      const r = await this.persist(tx, caseId, {}, d);
      await this.audit(tx, u, `surgical.follow_up_${to === 'FOLLOW_UP_COMPLETE' ? 'completed' : 'started'}`, caseId);
      return this.project(r, u);
    });
  }

  /** Clinical escalation is never blocked by a payment, insurance or quotation state. */
  async reportComplication(u: AuthUser, caseId: string) {
    return this.locked(u, caseId, 'READ', async (tx, row) => {
      const d = this.domain(row);
      d.complicationEscalated = true;
      d.recovery = 'ESCALATED';
      const r = await this.persist(tx, caseId, {}, d);
      await this.audit(tx, u, 'surgical.complication_escalated', caseId, { reporterRoles: u.roles });
      return this.project(r, u);
    });
  }

  // ── Ops / AI ──────────────────────────────────────────────────────────────

  async opsControlCenter(market?: string) {
    if (market && !/^[A-Z]{2}$/.test(market)) throw badRequest('INVALID_MARKET', 'market must be an ISO 3166 alpha-2 code');
    const cases = await this.prisma.surgicalCase.findMany({ where: market ? { market } : {}, orderBy: { updatedAt: 'desc' }, take: 100 });
    const byStatus: Record<string, number> = {};
    for (const c of cases) byStatus[c.journeyStatus] = (byStatus[c.journeyStatus] ?? 0) + 1;
    return {
      market: market ?? 'ALL', totals: { cases: cases.length }, byStatus,
      queues: {
        documentsPending: cases.filter((c) => c.journeyStatus === 'DOCUMENTS_PENDING').map((c) => c.id),
        assessmentPending: cases.filter((c) => c.journeyStatus.includes('ASSESSMENT') || c.journeyStatus === 'UNDER_MEDICAL_REVIEW').map((c) => c.id),
        readinessPending: cases.filter((c) => c.medicalReadiness === 'PENDING' || c.journeyStatus === 'MEDICAL_READINESS_PENDING').map((c) => c.id),
        complicationEscalated: cases.filter((c) => c.journeyStatus === 'COMPLICATION_ESCALATED').map((c) => c.id),
      },
      note: 'Clinical escalation is distinct from ordinary business alerts.',
    };
  }

  evaluateAiAssist(u: AuthUser, body: { intent: string; untrustedText?: string; toolName?: string }) {
    const role = isClinician(u) ? 'CLINICIAN' : hasRole(u, ['coordinator']) || isOps(u) ? 'COORDINATOR' : hasRole(u, ['patient']) ? 'PATIENT' : 'TRAVEL_OPS';
    return aiGuard.decideAiAssist({ intent: body.intent, role, untrustedText: body.untrustedText, toolName: body.toolName });
  }

  assertPartnerDocumentAccess(partner: readiness.PartnerDataClass, docClass: string) {
    try { readiness.assertPartnerMayAccessDocument(partner, docClass); } catch (e: any) {
      if (e?.code === 'PARTNER_DOCUMENT_DENIED') throw conflict(e.code, e.message);
      throw e;
    }
  }
}
