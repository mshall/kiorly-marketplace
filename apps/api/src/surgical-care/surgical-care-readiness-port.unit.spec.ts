import 'reflect-metadata';
import { createHash } from 'node:crypto';
import { Test } from '@nestjs/testing';
import { PROVIDER_REGISTRY } from '@kiorly/platform/common/ports/provider-registry.port';
import { PROVIDER_OWNED_READS } from '@kiorly/platform/common/ports/owner-reads.port';
import { ApiError } from '@kiorly/platform/common/errors';
import { surgicalJourney as journey } from '@kiorly/engines';
import { PrismaService } from '@kiorly/platform/prisma/prisma.service';
import { CredentialsService } from '@kiorly/platform/relationships/relationships-public';
import { PortError, PortUnavailableError } from '@kiorly/platform/service-ports/service-ports-public';
import { IdentityReadinessOps } from '../common/ports/identity-readiness-ops';
import { PatientProfileOps } from '../common/ports/patient-profile-ops';
import { SurgicalCareService } from './surgical-care.service';

/**
 * AH-C2 P12-28-E W3 S1 (V22.5 CP-14 slice 2): the surgical-care readiness gate reads the derived boolean from the REQUIRED `IdentityReadinessOps` adapter
 * (owner op `patient-identity.identityDowngraded`, subject-only), never from an optional `EmpiService` on the local tx. Synthetic fixtures only; no database, no network.
 * Behaviour pinned for BOTH entry points that call `assertReadinessEvidence` (`approveMedicalReadiness`, `advanceProcedurePhase`):
 *  - owner unreachable / timeout / 5xx = typed 503 OWNER_PORT_UNAVAILABLE, no approval or progress persisted, no audit row;
 *  - owner answers downgraded = refused READINESS_BLOCKED (PATIENT_IDENTITY_UNVERIFIED), no approval or progress persisted;
 *  - owner answers clear = approval / progress proceeds and audits;
 *  - constructing the service without the readiness adapter fails (required Nest provider).
 */
const CASE_ID = 'case_synth_cp14';
const CLINICIAN = 'sub_synth_clinician';
const PATIENT = 'sub_synth_patient';
const CLINICIAN_USER = { sub: CLINICIAN, roles: ['clinician'] };

const stable = (v: unknown): string => JSON.stringify(v, (_k, val) => (val && typeof val === 'object' && !Array.isArray(val) ? Object.fromEntries(Object.entries(val as object).sort(([a], [b]) => (a < b ? -1 : 1))) : val));
const sha256 = (v: unknown) => createHash('sha256').update(stable(v)).digest('hex');

/** The authoritative evidence body the readiness decision needs (same shape the real `POST /cases/:id/clinical-evidence` records). */
const EVIDENCE = {
  credentials: [{ credentialId: 'c1', orgRef: 'org_a', staffRef: CLINICIAN, kind: 'PROFESSIONAL_LICENCE', issuer: 'syndicate', number: 'X1', status: 'VERIFIED', expiresOn: '2999-01-01' }],
  privilegeRight: { right: 'PERFORM_SURGERY', requires: [{ anyOf: ['PROFESSIONAL_LICENCE'] }] },
  facilityPrivilege: { facilityRef: 'fac_a', procedureRef: 'proc_knee', staffRef: CLINICIAN, status: 'ACTIVE', validFrom: '2020-01-01', provenance: 'DOCUMENT_VERIFIED' },
  facilityEligibility: { facilityRef: 'fac_a', procedureCategory: 'ORTHOPAEDICS', status: 'APPROVED', provenance: 'DOCUMENT_VERIFIED' },
  checklist: [{ id: 'anaesthesia', kind: 'ANESTHESIA', required: true, completed: true, completedByRole: 'CLINICIAN' }],
  emergencyArrangementConfirmed: true,
};

const refusal = async (p: Promise<unknown>) => {
  try { await p; throw new Error('expected a refusal'); } catch (e) {
    const ae = e as ApiError;
    const status = typeof ae.getStatus === 'function' ? ae.getStatus() : undefined;
    const body = status !== undefined ? (ae.getResponse() as Record<string, unknown>) : undefined;
    return { status, code: (e as { code?: string }).code, message: body?.message, body };
  }
};

interface BuildOptions {
  /** What the owner answers on the port. Default: clear identity `{ downgraded: false }`. */
  readiness?: jest.Mock;
  identityVerified?: boolean;
  patientSub?: string | null;
  journeyStatus?: string;
  domain?: Record<string, unknown>;
}

const build = (opts: BuildOptions = {}) => {
  const dataJson = JSON.parse(JSON.stringify(EVIDENCE));
  const evidence = { caseId: CASE_ID, version: 1, recordedBy: CLINICIAN, contentHash: sha256(dataJson), dataJson };
  const row: Record<string, any> = {
    id: CASE_ID, market: 'EG', patientSub: 'patientSub' in opts ? opts.patientSub : PATIENT,
    clinicianRef: CLINICIAN, coordinatorRef: 'sub_synth_coordinator', facilityRef: 'fac_a', orgRef: 'org_a', procedureId: 'proc_knee',
    journeyStatus: opts.journeyStatus ?? 'MEDICAL_READINESS_PENDING', medicalReadiness: 'PENDING',
    domainStates: {
      ...journey.emptyDomainStates(), clinicalAssessment: 'COMPLETED', medicalReadiness: 'PENDING', quotation: 'ACCEPTED', payment: 'SETTLED',
      facilityReservation: 'CONFIRMED', ...(opts.domain ?? {}),
    },
    clinicalConsentRecorded: true, clinicalEvidenceJson: {}, clinicalConsentJson: {}, intakeJson: {}, dischargeCarePlanJson: {}, legacyUnverifiedJson: {},
  };
  const persisted: Array<{ data: Record<string, any> }> = [];
  const created: Array<{ data: Record<string, any> }> = [];
  const tx: Record<string, any> = {
    $queryRaw: jest.fn(async () => [{ id: CASE_ID }]),
    surgicalCase: {
      findUnique: jest.fn(async () => row),
      update: jest.fn(async (args: { data: Record<string, any> }) => { persisted.push(args); return { ...row, ...args.data }; }),
    },
    auditLog: { create: jest.fn(async (args: { data: Record<string, any> }) => { created.push(args); return args; }) },
    surgicalEvidenceVersion: { findFirst: jest.fn(async () => evidence) },
    surgicalEvidenceEvent: {
      count: jest.fn(async () => 0),
      findFirst: jest.fn(async () => ({ caseId: CASE_ID, version: 1, kind: 'VERIFIED', actorSub: 'sub_synth_verifier', identityVerified: opts.identityVerified ?? true, at: new Date() })),
    },
  };
  const prisma: Record<string, any> = {
    surgicalCase: { findUnique: jest.fn(async () => row) },
    $transaction: jest.fn(async (fn: (t: unknown) => Promise<unknown>) => fn(tx)),
  };
  const registry = { assertEligible: jest.fn(async () => undefined) };
  const credentials = { assertCredentialsAllow: jest.fn(async () => undefined) };
  // The REAL adapter over a stubbed patient-identity port: the 503 mapping exercised here is the production one.
  const handlers = { identityDowngraded: opts.readiness ?? jest.fn(async () => ({ downgraded: false })) };
  const adapter = new IdentityReadinessOps({} as never, { get: () => ({ get: (p: string) => { if (p !== 'patient-identity') throw new Error('wrong port'); return handlers; } }) } as never);
  const svc = new SurgicalCareService(prisma as never, registry as never, credentials as never, {} as never, adapter);
  return { svc, row, tx, prisma, registry, credentials, handlers, adapter, persisted, created };
};

const advanceToPreOp = (opts: BuildOptions = {}) => build({ journeyStatus: 'PROCEDURE_CONFIRMED', domain: { medicalReadiness: 'APPROVED' }, ...opts });

describe('SurgicalCareService requires IdentityReadinessOps (P12-28-E W3 S1)', () => {
  it('Nest cannot construct SurgicalCareService without the readiness adapter', async () => {
    await expect(Test.createTestingModule({
      providers: [
        SurgicalCareService,
        { provide: PrismaService, useValue: {} },
        { provide: PROVIDER_REGISTRY, useValue: {} },
        { provide: CredentialsService, useValue: {} },
        { provide: PROVIDER_OWNED_READS, useValue: {} },
      ],
    }).compile()).rejects.toThrow(/IdentityReadinessOps/);
  });

  it('Nest constructs it when the adapter is provided (the adapter is a required provider, never optional)', async () => {
    const mod = await Test.createTestingModule({
      providers: [
        SurgicalCareService,
        { provide: PrismaService, useValue: {} },
        { provide: PROVIDER_REGISTRY, useValue: {} },
        { provide: CredentialsService, useValue: {} },
        { provide: PROVIDER_OWNED_READS, useValue: {} },
        { provide: PatientProfileOps, useValue: {} },
        { provide: IdentityReadinessOps, useValue: { identityDowngraded: jest.fn(async () => false) } },
      ],
    }).compile();
    expect(mod.get(SurgicalCareService)).toBeInstanceOf(SurgicalCareService);
    await mod.close();
  });
});

describe('approveMedicalReadiness through the required readiness adapter', () => {
  it('owner timeout => typed 503 OWNER_PORT_UNAVAILABLE, no approval persisted, no audit row', async () => {
    const h = build({ readiness: jest.fn(async () => { throw new PortUnavailableError('PORT_TIMEOUT'); }) });
    const got = await refusal(h.svc.approveMedicalReadiness(CLINICIAN_USER as never, CASE_ID));
    expect(got).toMatchObject({ status: 503, code: 'OWNER_PORT_UNAVAILABLE' });
    expect(got.body).toMatchObject({ port: 'patient-identity', reason: 'PORT_TIMEOUT' });
    expect(h.handlers.identityDowngraded).toHaveBeenCalledWith({ sub: PATIENT });
    expect(h.tx.surgicalCase.update).not.toHaveBeenCalled();
    expect(h.tx.auditLog.create).not.toHaveBeenCalled();
    expect(h.persisted).toHaveLength(0);
    expect(h.created).toHaveLength(0);
  });

  it('owner 5xx => the same typed 503, no approval persisted', async () => {
    const h = build({ readiness: jest.fn(async () => { throw new PortError(503, 'OWNER_DOWN', 'owner down'); }) });
    const got = await refusal(h.svc.approveMedicalReadiness(CLINICIAN_USER as never, CASE_ID));
    expect(got).toMatchObject({ status: 503, code: 'OWNER_PORT_UNAVAILABLE' });
    expect(got.body).toMatchObject({ port: 'patient-identity', reason: 'OWNER_DOWN' });
    expect(h.tx.surgicalCase.update).not.toHaveBeenCalled();
    expect(h.tx.auditLog.create).not.toHaveBeenCalled();
  });

  it('downgraded identity => refused READINESS_BLOCKED (PATIENT_IDENTITY_UNVERIFIED), no approval persisted, no audit row', async () => {
    const h = build({ readiness: jest.fn(async () => ({ downgraded: true })) });
    const got = await refusal(h.svc.approveMedicalReadiness(CLINICIAN_USER as never, CASE_ID));
    expect(got).toMatchObject({ status: 400, code: 'READINESS_BLOCKED' });
    expect(String(got.message)).toContain('PATIENT_IDENTITY_UNVERIFIED');
    expect(h.tx.surgicalCase.update).not.toHaveBeenCalled();
    expect(h.tx.auditLog.create).not.toHaveBeenCalled();
    expect(h.persisted).toHaveLength(0);
  });

  it('clear identity => approval proceeds; the owner was asked with { sub } ONLY (no tx, no EMPI row) and the approval is persisted + audited', async () => {
    const h = build();
    const res = await h.svc.approveMedicalReadiness(CLINICIAN_USER as never, CASE_ID);
    expect(res.medicalReadiness).toBe('APPROVED');
    expect(res.journeyStatus).toBe('PROCEDURE_CONFIRMED');
    expect(h.handlers.identityDowngraded).toHaveBeenCalledTimes(1);
    expect(h.handlers.identityDowngraded).toHaveBeenCalledWith({ sub: PATIENT });
    expect(h.handlers.identityDowngraded.mock.calls[0]).toHaveLength(1);
    expect(Object.keys(h.handlers.identityDowngraded.mock.calls[0]![0] as object)).toEqual(['sub']);
    expect(h.persisted).toHaveLength(1);
    expect(h.persisted[0]!.data).toMatchObject({ medicalReadiness: 'APPROVED' });
    expect(h.created.map((c) => c.data.action)).toEqual(['surgical.readiness_approved']);
    expect(h.created[0]!.data.metadata).toEqual({ evidenceVersion: 1 });
    expect(h.created[0]!.data.resourceId).toBe(CASE_ID);
  });

  it('identity not verified => the owner is not needed; refused on the verification blocker, never silently approved', async () => {
    const owner = jest.fn(async () => ({ downgraded: false }));
    const h = build({ readiness: owner, identityVerified: false });
    const got = await refusal(h.svc.approveMedicalReadiness(CLINICIAN_USER as never, CASE_ID));
    expect(got).toMatchObject({ status: 400, code: 'READINESS_BLOCKED' });
    expect(String(got.message)).toContain('PATIENT_IDENTITY_UNVERIFIED');
    expect(owner).not.toHaveBeenCalled();
    expect(h.tx.surgicalCase.update).not.toHaveBeenCalled();
  });
});

describe('advanceProcedurePhase through the required readiness adapter', () => {
  it('owner timeout => typed 503 OWNER_PORT_UNAVAILABLE, no phase progress persisted, no audit row', async () => {
    const h = advanceToPreOp({ readiness: jest.fn(async () => { throw new PortUnavailableError('PORT_TIMEOUT'); }) });
    const got = await refusal(h.svc.advanceProcedurePhase(CLINICIAN_USER as never, CASE_ID, 'PRE_OPERATIVE'));
    expect(got).toMatchObject({ status: 503, code: 'OWNER_PORT_UNAVAILABLE' });
    expect(got.body).toMatchObject({ port: 'patient-identity', reason: 'PORT_TIMEOUT' });
    expect(h.handlers.identityDowngraded).toHaveBeenCalledWith({ sub: PATIENT });
    expect(h.tx.surgicalCase.update).not.toHaveBeenCalled();
    expect(h.tx.auditLog.create).not.toHaveBeenCalled();
    expect(h.persisted).toHaveLength(0);
    expect(h.created).toHaveLength(0);
    // the eligibility checks ran, but no procedurePhase was written to the domain state
    expect(h.credentials.assertCredentialsAllow).toHaveBeenCalledTimes(1);
    expect(h.registry.assertEligible).toHaveBeenCalledTimes(1);
  });

  it('downgraded identity => refused READINESS_BLOCKED (PATIENT_IDENTITY_UNVERIFIED), no phase progress persisted', async () => {
    const h = advanceToPreOp({ readiness: jest.fn(async () => ({ downgraded: true })) });
    const got = await refusal(h.svc.advanceProcedurePhase(CLINICIAN_USER as never, CASE_ID, 'PRE_OPERATIVE'));
    expect(got).toMatchObject({ status: 400, code: 'READINESS_BLOCKED' });
    expect(String(got.message)).toContain('PATIENT_IDENTITY_UNVERIFIED');
    expect(h.tx.surgicalCase.update).not.toHaveBeenCalled();
    expect(h.tx.auditLog.create).not.toHaveBeenCalled();
    expect(h.persisted).toHaveLength(0);
  });

  it('clear identity => the phase advances to PRE_OPERATIVE, persists and audits; the owner was asked with { sub } ONLY', async () => {
    const h = advanceToPreOp();
    const res = await h.svc.advanceProcedurePhase(CLINICIAN_USER as never, CASE_ID, 'PRE_OPERATIVE');
    expect((res.domainStates as Record<string, unknown>).procedurePhase).toBe('PRE_OPERATIVE');
    expect(res.journeyStatus).toBe('PRE_OPERATIVE_PHASE');
    expect(h.handlers.identityDowngraded).toHaveBeenCalledTimes(1);
    expect(h.handlers.identityDowngraded).toHaveBeenCalledWith({ sub: PATIENT });
    expect(h.handlers.identityDowngraded.mock.calls[0]).toHaveLength(1);
    expect(Object.keys(h.handlers.identityDowngraded.mock.calls[0]![0] as object)).toEqual(['sub']);
    expect(h.persisted).toHaveLength(1);
    expect(h.persisted[0]!.data.domainStates).toMatchObject({ procedurePhase: 'PRE_OPERATIVE' });
    expect(h.persisted[0]!.data.journeyStatus).toBe('PRE_OPERATIVE_PHASE');
    expect(h.created.map((c) => c.data.action)).toEqual(['surgical.procedure_phase']);
    expect(h.created[0]!.data.metadata).toEqual({ phase: 'PRE_OPERATIVE' });
  });

  it('a later credential expiry or revoked evidence still refuses progress before the phase is written', async () => {
    const h = advanceToPreOp();
    h.tx.surgicalEvidenceEvent.count.mockResolvedValueOnce(1); // latest evidence revoked/downgraded/invalidated
    const got = await refusal(h.svc.advanceProcedurePhase(CLINICIAN_USER as never, CASE_ID, 'PRE_OPERATIVE'));
    expect(got).toMatchObject({ status: 400, code: 'READINESS_EVIDENCE_REVOKED' });
    expect(h.handlers.identityDowngraded).not.toHaveBeenCalled();
    expect(h.tx.surgicalCase.update).not.toHaveBeenCalled();
  });
});
