import { PersonaService } from './persona.service';
import { ProviderIdentityService } from './provider-identity.service';
import { ProviderTransitionService } from './provider-transition.service';
import { OffboardingRelationshipRevoker } from './offboarding-relationship-revoke';
import { PortUnavailableError } from '@kiorly/platform/service-ports/service-ports-public';
import { decodeWire, createLocalScopedZoneReader } from '@kiorly/platform/service-ports/service-ports-public';
import { Test } from '@nestjs/testing';
import { PrismaService } from '@kiorly/platform/prisma/prisma.service';
import { ZoneReads } from '@kiorly/platform/prisma/zone-reads';
import { LOCAL_PLATFORM_SCOPED_READS_PROVIDER } from './offboarding-relationship-revoke';

const REL = (over: Record<string, unknown> = {}) => ({
  id: 'rel1', type: 'EMPLOYED_BY', sourceKind: 'ACCOUNT', sourceId: 'sub-1', targetKind: 'ORGANIZATION', targetId: 'org-1',
  branchId: null, allBranches: false, permissions: [], restrictions: null, status: 'ACTIVE',
  validFrom: new Date('2026-01-01T00:00:00.000Z'), validTo: new Date('2027-01-01T00:00:00.000Z'), evidenceRef: null, ...over,
});

/** Prisma stub that records and refuses any direct `identityRelationship` delegate access. */
function noDelegatePrisma(extra: Record<string, unknown> = {}) {
  const directCalls: string[] = [];
  const proxy = new Proxy({ ...extra } as Record<string, unknown>, {
    get(target, prop: string) {
      if (prop === 'identityRelationship') { directCalls.push(prop); throw new Error('DIRECT_DELEGATE_USED'); }
      return target[prop];
    },
  });
  return { proxy, directCalls };
}

describe('P12-13b MP wiring: M1/M2 persona.grants via ZoneReads (red first)', () => {
  it('M1 and M2 read through zoneReads with ENTITY_SET scope and never touch prisma.identityRelationship; field parity', async () => {
    const validTo = new Date('2027-05-01T00:00:00.000Z');
    const accountRows = [
      REL({ id: 'a1', type: 'MEMBER_OF', targetId: 'org-9', branchId: 'br-1' }),
      REL({ id: 'a2', type: 'DELEGATED_ACCESS', targetId: 'guardian-sub-1', restrictions: { familyScope: ['PAY'] }, validTo }),
    ];
    const pracRows = [REL({ id: 'p1', type: 'WORKS_AT', sourceKind: 'PRACTITIONER', sourceId: 'prac-1', targetId: 'org-10' })];
    const findMany = jest.fn(async (args: any) => (args.where.sourceKind === 'ACCOUNT' ? accountRows : pracRows));
    const zoneReads = { of: jest.fn((model: string) => { expect(model).toBe('IdentityRelationship'); return { findMany }; }) };
    const providerOwned = { registryPractitioner: { findFirst: jest.fn(async () => ({ id: 'prac-1' })) } };
    const { proxy: prisma, directCalls } = noDelegatePrisma();
    const svc: any = new PersonaService(prisma as never, providerOwned as never, zoneReads as never);
    const g = await svc.grants({ sub: 'sub-1', roles: [], clientId: 'c1' }, new Date('2026-12-27T00:00:00.000Z'));
    expect(directCalls).toEqual([]);
    expect(findMany).toHaveBeenCalledTimes(2);
    const [accArgs, accScope] = findMany.mock.calls[0] as any[];
    const [pracArgs, pracScope] = findMany.mock.calls[1] as any[];
    expect(accArgs.where).toMatchObject({ sourceKind: 'ACCOUNT', sourceId: 'sub-1', status: 'ACTIVE' });
    expect(accScope).toEqual({ kind: 'ENTITY_SET', ids: ['sub-1'] });
    expect(pracArgs.where).toMatchObject({ sourceKind: 'PRACTITIONER', sourceId: 'prac-1', status: 'ACTIVE' });
    expect(pracScope).toEqual({ kind: 'ENTITY_SET', ids: ['prac-1'] });
    expect(g.staff).toEqual([{ orgId: 'org-9', branchId: 'br-1' }, { orgId: 'org-10', branchId: null }]);
    expect(g.delegations).toEqual([{ principalSub: 'guardian-sub-1', scope: ['PAY'], validTo }]);
    expect(g.professional).toEqual({ practitionerId: 'prac-1' });
  });
});

describe('P12-13b MP wiring: M3 siteDecision via ZoneReads (red first)', () => {
  it('M3 siteDecision reads relationships through zoneReads with ENTITY_SET scope and maps role identically', async () => {
    const findMany = jest.fn(async () => [REL({ type: 'WORKS_AT', sourceKind: 'PRACTITIONER', sourceId: 'prac-1', targetId: 'fac-1' }), REL({ type: 'OWNS', sourceKind: 'PRACTITIONER', sourceId: 'prac-1', targetId: 'org-1' })]);
    const zoneReads = { of: jest.fn(() => ({ findMany })) };
    const { proxy: prisma, directCalls } = noDelegatePrisma({
      identityCredential: { findMany: async () => [] },
      pv2PublicationConsent: { findUnique: async () => null },
    });
    const providerOwned = { registryFacility: { findUnique: async () => ({ id: 'fac-1', market: 'EG', status: 'ACTIVE', organizationId: 'org-1' }) } };
    const providerAccess = {
      registryPractitioner: () => ({ findUnique: async () => ({ id: 'prac-1', status: 'ACTIVE' }) }),
      registryAffiliation: () => ({ findFirst: async () => null }),
    };
    const svc: any = new ProviderIdentityService(prisma as never, providerOwned as never, providerAccess as never, zoneReads as never, undefined);
    const d = await svc.siteDecision('prac-1', 'fac-1', new Date('2026-12-27T00:00:00.000Z'));
    expect(d.role).toBe('EMPLOYEE');
    expect(directCalls).toEqual([]);
    const [args, scope] = findMany.mock.calls[0] as unknown as [Record<string, any>, Record<string, any>];
    expect(args.where).toEqual({ sourceKind: 'PRACTITIONER', sourceId: 'prac-1', status: 'ACTIVE', targetId: { in: ['fac-1', 'org-1'] } });
    expect(scope).toEqual({ kind: 'ENTITY_SET', ids: ['prac-1'] });
  });
});

describe('P12-13b MP wiring: M4 takeEffect offboardingRevokeRelationships before local tx (red first)', () => {
  const setup = (revokeImpl: () => Promise<unknown>) => {
    const order: string[] = [];
    const auditCreate = jest.fn(async (_arg?: Record<string, unknown>) => ({}));
    const transitionUpdate = jest.fn(async () => ({ id: 'tr-1', state: 'EFFECTIVE' }));
    const txTarget: Record<string, unknown> = {
      pv2G4Audit: { create: auditCreate },
      pv2ProviderTransition: { update: transitionUpdate },
      pv2ActingSession: { updateMany: async () => ({ count: 1 }) },
      pv2PublicationConsent: { updateMany: async () => ({ count: 1 }) },
    };
    const tx = new Proxy(txTarget, {
      get(t, prop: string) {
        if (prop === 'identityRelationship') throw new Error('TX_DIRECT_DELEGATE_USED');
        return t[prop];
      },
    });
    const prisma = {
      pv2ProviderTransition: { findUnique: async () => ({ id: 'tr-1', kind: 'PRACTITIONER_DEPARTURE', state: 'SCHEDULED', subjectRef: 'prac-1', orgId: 'org-1', market: 'EG' }) },
      pv2CustodyPlan: { findUnique: async () => null },
      pv2TransitionTask: { findMany: async () => [] },
      $transaction: jest.fn(async (cb: (t: unknown) => Promise<unknown>) => { order.push('tx'); return cb(tx); }),
    };
    const providerAccess = {
      registryPractitioner: () => ({ findUnique: async () => ({ id: 'prac-1', accountSub: 'sub-1' }) }),
      registryAffiliation: () => ({ updateMany: async () => ({ count: 3 }) }),
      registryFacility: () => ({ findMany: async () => [{ id: 'fac-1' }, { id: 'fac-2' }] }),
    };
    const offboardingRevoker = { revoke: jest.fn(async (_input: unknown) => { order.push('revoke'); return revokeImpl(); }) };
    const svc: any = new ProviderTransitionService(prisma as never, {} as never, providerAccess as never, offboardingRevoker as never, undefined);
    return { svc, prisma, offboardingRevoker, order, auditCreate, transitionUpdate };
  };

  it('calls owner revoke BEFORE runOwnerAccessTx with transitionId, subjectPairs, targetIds, nowIso and writes returned count into audit', async () => {
    const { svc, offboardingRevoker, order, auditCreate, transitionUpdate } = setup(async () => ({ count: 7 }));
    await svc.takeEffect('tr-1', 'actor-1', new Date('2026-12-27T10:00:00.000Z'));
    expect(order).toEqual(['revoke', 'tx']);
    expect(offboardingRevoker.revoke).toHaveBeenCalledTimes(1);
    expect(offboardingRevoker.revoke.mock.calls[0]?.[0]).toEqual({
      transitionId: 'tr-1',
      subjectPairs: [{ sourceKind: 'PRACTITIONER', sourceId: 'prac-1' }, { sourceKind: 'ACCOUNT', sourceId: 'sub-1' }],
      targetIds: ['org-1', 'fac-1', 'fac-2'],
      nowIso: '2026-12-27T10:00:00.000Z',
    });
    expect(transitionUpdate).toHaveBeenCalledTimes(1);
    expect((auditCreate.mock.calls[0]?.[0] as any).data.detail).toMatchObject({ affiliationsEnded: 3, relationshipsRevoked: 7, contextsRevoked: 1 });
  });

  it('fail-closed: owner revoke unavailable rejects BEFORE any local transaction and never falls back to local writes', async () => {
    const { svc, prisma, offboardingRevoker, transitionUpdate } = setup(async () => { throw new PortUnavailableError('PORT_NETWORK', 'down'); });
    await expect(svc.takeEffect('tr-1', 'actor-1', new Date('2026-12-27T10:00:00.000Z'))).rejects.toBeInstanceOf(PortUnavailableError);
    expect(offboardingRevoker.revoke).toHaveBeenCalledTimes(1);
    expect(prisma.$transaction).not.toHaveBeenCalled();
    expect(transitionUpdate).not.toHaveBeenCalled();
  });
});

describe('P12-13b OffboardingRelationshipRevoker: local monolith vs remote signed port, non-durable', () => {
  const input = { transitionId: 'tr-1', subjectPairs: [{ sourceKind: 'PRACTITIONER' as const, sourceId: 'prac-1' }], targetIds: ['org-1'], nowIso: new Date(Date.now() + 60_000).toISOString() };

  it('local default runs owner store helper on injected Prisma without touching PortClients', async () => {
    const updateMany = jest.fn(async () => ({ count: 4 }));
    const moduleRef = { get: jest.fn() };
    const r = new OffboardingRelationshipRevoker({ identityRelationship: { updateMany } } as never, moduleRef as never);
    r.env = {};
    await expect(r.revoke(input)).resolves.toEqual({ count: 4 });
    expect(updateMany).toHaveBeenCalledTimes(1);
    expect(moduleRef.get).not.toHaveBeenCalled();
  });

  it('remote mode calls PortClients.get(patient-identity).offboardingRevokeRelationships with wire payload and business idempotency key; no local fallback; bad answer refused', async () => {
    const updateMany = jest.fn();
    const fn = jest.fn(async () => ({ count: 6 }));
    const portClients = { get: jest.fn(() => ({ offboardingRevokeRelationships: fn })) };
    const moduleRef = { get: jest.fn(() => portClients) };
    const r = new OffboardingRelationshipRevoker({ identityRelationship: { updateMany } } as never, moduleRef as never);
    r.env = { SEPARATION_PORT_PATIENT_IDENTITY_REMOTE: 'true' };
    await expect(r.revoke(input)).resolves.toEqual({ count: 6 });
    expect(portClients.get).toHaveBeenCalledWith('patient-identity');
    const [payload, opts] = fn.mock.calls[0] as unknown as [Record<string, unknown>, { idempotencyKey: string }];
    expect(decodeWire(payload)).toEqual(input);
    expect(opts.idempotencyKey).toMatch(/^relationship-revoke:tr-1:/);
    expect(updateMany).not.toHaveBeenCalled();

    fn.mockRejectedValueOnce(new PortUnavailableError('PORT_TIMEOUT', 't'));
    await expect(r.revoke(input)).rejects.toBeInstanceOf(PortUnavailableError);
    expect(updateMany).not.toHaveBeenCalled();

    fn.mockResolvedValueOnce({ queued: true } as never);
    await expect(r.revoke(input)).rejects.toMatchObject({ status: 503 });
    expect(updateMany).not.toHaveBeenCalled();
  });
});

describe('P12-13b local scoped reader provider through a REAL Nest DI container (catches metadata erasure)', () => {
  const fakePrisma = { identityRelationship: { findMany: async () => [{ type: 'OWNS', sourceKind: 'ACCOUNT', sourceId: 'sub-1', targetId: 'org-1', restrictions: null, branchId: null, validTo: null, reason: 'hidden' }] } } as unknown as PrismaService;
  const prev = process.env.SEPARATION_PORT_OWNER_READ_PLATFORM_REMOTE;
  afterEach(() => { if (prev === undefined) delete process.env.SEPARATION_PORT_OWNER_READ_PLATFORM_REMOTE; else process.env.SEPARATION_PORT_OWNER_READ_PLATFORM_REMOTE = prev; });

  it('local mode: Nest compiles and initialises provider, ZoneReads singleton resolves scoped reader', async () => {
    delete process.env.SEPARATION_PORT_OWNER_READ_PLATFORM_REMOTE;
    const ref = await Test.createTestingModule({
      providers: [LOCAL_PLATFORM_SCOPED_READS_PROVIDER, { provide: ZoneReads, useFactory: () => new ZoneReads() }, { provide: PrismaService, useValue: fakePrisma }],
    }).compile();
    await ref.init();
    try {
      const zr = ref.get(ZoneReads);
      expect(zr.has('IdentityRelationship')).toBe(true);
      const out = await zr.of('IdentityRelationship').findMany({ where: { sourceId: 'sub-1' } }, { kind: 'ENTITY_SET', ids: ['sub-1'] });
      expect(out[0]).not.toHaveProperty('reason');
      expect(out[0].type).toBe('OWNS');
    } finally { await ref.close(); }
  });

  it('remote mode: no local reader is bound on the container ZoneReads (wire resolver supplies the reader, never a local DB fallback)', async () => {
    process.env.SEPARATION_PORT_OWNER_READ_PLATFORM_REMOTE = 'true';
    const ref = await Test.createTestingModule({
      providers: [LOCAL_PLATFORM_SCOPED_READS_PROVIDER, { provide: ZoneReads, useFactory: () => new ZoneReads() }, { provide: PrismaService, useValue: fakePrisma }],
    }).compile();
    await ref.init();
    try {
      const zr = ref.get(ZoneReads);
      expect(zr.has('IdentityRelationship')).toBe(false);
      const wireReader = { findMany: jest.fn(async () => []) };
      zr.useRemote(() => wireReader);
      expect(zr.of('IdentityRelationship')).toBe(wireReader);
    } finally { await ref.close(); }
  });
});

describe('N2: chunked revoke for large orgs (cap 200 per BC targetIds batch), summed counts, fail-closed chunks (red first)', () => {
  const bigTransition = (facilities: number) => ({
    id: 'tr-big', kind: 'PRACTITIONER_DEPARTURE', state: 'SCHEDULED', subjectRef: 'prac-1', orgId: 'org-1', market: 'EG',
  });
  const buildTakeEffect = (facilities: number, fn: jest.Mock, env: Record<string, string> = { SEPARATION_PORT_PATIENT_IDENTITY_REMOTE: 'true' }) => {
    const order: string[] = [];
    const auditCreate = jest.fn(async (_arg?: Record<string, unknown>) => ({}));
    const transitionUpdate = jest.fn(async () => ({ id: 'tr-big', state: 'EFFECTIVE' }));
    const tx = new Proxy({ pv2G4Audit: { create: auditCreate }, pv2ProviderTransition: { update: transitionUpdate }, pv2ActingSession: { updateMany: async () => ({ count: 1 }) }, pv2PublicationConsent: { updateMany: async () => ({ count: 1 }) } } as Record<string, unknown>, {
      get(target, prop: string) { if (prop === 'identityRelationship') throw new Error('TX_DIRECT_DELEGATE_USED'); return target[prop]; },
    });
    const prisma = {
      pv2ProviderTransition: { findUnique: async () => bigTransition(facilities) },
      pv2CustodyPlan: { findUnique: async () => null },
      pv2TransitionTask: { findMany: async () => [] },
      $transaction: jest.fn(async (cb: (t: unknown) => Promise<unknown>) => { order.push('tx'); return cb(tx); }),
    };
    const facilityRows = Array.from({ length: facilities }, (_, i) => ({ id: `fac-${i}` }));
    const providerAccess = {
      registryPractitioner: () => ({ findUnique: async () => ({ id: 'prac-1', accountSub: 'sub-1' }) }),
      registryAffiliation: () => ({ updateMany: async () => ({ count: 3 }) }),
      registryFacility: () => ({ findMany: async () => facilityRows }),
    };
    const moduleRef = { get: jest.fn(() => ({ get: () => ({ offboardingRevokeRelationships: fn }) })) };
    const revoker = new OffboardingRelationshipRevoker(prisma as never, moduleRef as never);
    revoker.env = env;
    const svc: any = new ProviderTransitionService(prisma as never, {} as never, providerAccess as never, revoker as never, undefined);
    return { svc, prisma, order, auditCreate, transitionUpdate };
  };

  it('takeEffect on org of 450 facilities (451 targetIds) runs 3 chunks before local tx and sums chunk counts into audit', async () => {
    const sizes: number[] = [];
    const keys: string[] = [];
    const counts = [10, 20, 30];
    let callIdx = 0;
    const fn = jest.fn(async (payload: unknown, opts: { idempotencyKey: string }) => {
      sizes.push((decodeWire(payload) as { targetIds: string[] }).targetIds.length);
      keys.push(opts.idempotencyKey);
      return { count: counts[callIdx++] };
    });
    const { svc, prisma, order, auditCreate, transitionUpdate } = buildTakeEffect(450, fn);
    await svc.takeEffect('tr-big', 'actor-1', new Date('2026-12-27T12:00:00.000Z'));
    expect(sizes).toEqual([200, 200, 51]);
    expect(keys).toHaveLength(3);
    expect(new Set(keys).size).toBe(3);
    for (let i = 0; i < 3; i++) expect(keys[i]).toBe(`relationship-revoke:tr-big:2026-12-27T12:00:00.000Z:chunk-${i}`);
    // all 3 chunks completed before any local transaction
    const txCalls = (prisma.$transaction as jest.Mock).mock.invocationCallOrder;
    const fnCalls = fn.mock.invocationCallOrder;
    for (const fc of fnCalls) for (const tc of txCalls) expect(fc).toBeLessThan(tc);
    expect(transitionUpdate).toHaveBeenCalledTimes(1);
    expect((auditCreate.mock.calls[0]?.[0] as any).data.detail).toMatchObject({ relationshipsRevoked: 60 });
    void order;
  });

  it('takeEffect on org of 450 facilities with failing SECOND chunk fails closed (503) before any local tx and never runs chunk 3', async () => {
    const fn = jest.fn()
      .mockResolvedValueOnce({ count: 10 })
      .mockRejectedValueOnce(new PortUnavailableError('PORT_NETWORK', 'peer down'));
    const { svc, prisma, transitionUpdate } = buildTakeEffect(450, fn);
    await expect(svc.takeEffect('tr-big', 'actor-1', new Date('2026-12-27T12:00:00.000Z'))).rejects.toMatchObject({ status: 503 });
    expect(fn).toHaveBeenCalledTimes(2); // chunk 2 (index 1) failed; chunk 3 never called
    expect(prisma.$transaction).not.toHaveBeenCalled();
    expect(transitionUpdate).not.toHaveBeenCalled();
  });

  it('revoker wraps a 4xx chunk refusal as 503 and stops later chunks; refuses placeholder or non-integer chunk count with 503', async () => {
    const { PortError } = require('@kiorly/platform/service-ports/service-ports-public');
    const targetIds = Array.from({ length: 450 }, (_, i) => `t-${i}`);
    const input = { transitionId: 'tr-big', subjectPairs: [{ sourceKind: 'PRACTITIONER' as const, sourceId: 'prac-1' }], targetIds, nowIso: '2026-12-27T12:00:00.000Z' };
    const runWith = async (mock: any) => {
      const moduleRef = { get: jest.fn(() => ({ get: () => ({ offboardingRevokeRelationships: mock }) })) };
      const r = new OffboardingRelationshipRevoker({} as never, moduleRef as never);
      r.env = { SEPARATION_PORT_PATIENT_IDENTITY_REMOTE: 'true' };
      return r.revoke(input);
    };
    const fn400 = jest.fn().mockResolvedValueOnce({ count: 4 }).mockRejectedValueOnce(new PortError(400, 'INVALID_INPUT', 'refused'));
    await expect(runWith(fn400)).rejects.toMatchObject({ status: 503 });
    expect(fn400).toHaveBeenCalledTimes(2);

    const fnPlaceholder = jest.fn().mockResolvedValueOnce({ count: 4 }).mockResolvedValueOnce({ queued: true });
    await expect(runWith(fnPlaceholder)).rejects.toMatchObject({ status: 503 });
    expect(fnPlaceholder).toHaveBeenCalledTimes(2);

    const fnFloat = jest.fn().mockResolvedValueOnce({ count: 1.5 });
    await expect(runWith(fnFloat)).rejects.toMatchObject({ status: 503 });
  });

  it('local monolith mode also chunks <=200 and sums store counts across chunks', async () => {
    const updateMany = jest.fn().mockResolvedValueOnce({ count: 5 }).mockResolvedValueOnce({ count: 7 }).mockResolvedValueOnce({ count: 2 });
    const r = new OffboardingRelationshipRevoker({ identityRelationship: { updateMany } } as never, { get: jest.fn() } as never);
    r.env = {};
    const targetIds = Array.from({ length: 450 }, (_, i) => `t-${i}`);
    await expect(r.revoke({ transitionId: 'tr-loc', subjectPairs: [{ sourceKind: 'PRACTITIONER', sourceId: 'prac-1' }], targetIds, nowIso: '2026-12-27T12:00:00.000Z' })).resolves.toEqual({ count: 14 });
    expect(updateMany).toHaveBeenCalledTimes(3);
    const lens = updateMany.mock.calls.map((c) => ((c[0] as any).where.targetId.in as string[]).length);
    expect(lens).toEqual([200, 200, 50]);
  });
});


describe('P12-13b P12-14 fail-closed additions: wrong-subject scope rows and local revoke failures', () => {
  const outOfScope = REL({ id: 'other', type: 'MEMBER_OF', sourceKind: 'ACCOUNT', sourceId: 'sub-2', targetId: 'org-2' });
  const zoneWithPolicy = (rows: unknown[]) => {
    const zr = new ZoneReads();
    zr.provide('IdentityRelationship', createLocalScopedZoneReader({ identityRelationship: { findMany: async () => rows } } as never) as never);
    return zr;
  };

  it('M1/M2 grants: a row that names another subject (outside the caller ENTITY_SET) refuses the WHOLE answer 403 TENANT_SCOPE_MISMATCH, never silently filtered or turned into an empty grant set', async () => {
    const zr = zoneWithPolicy([outOfScope]);
    const { proxy: prisma, directCalls } = noDelegatePrisma();
    const svc: any = new PersonaService(prisma as never, { registryPractitioner: { findFirst: async () => null } } as never, zr as never);
    await expect(svc.grants({ sub: 'sub-1', roles: [], clientId: 'c1' }, new Date('2026-12-27T00:00:00.000Z'))).rejects.toMatchObject({ status: 403, code: 'TENANT_SCOPE_MISMATCH' });
    expect(directCalls).toEqual([]);
  });

  it('M3 siteDecision: a relationship row of another practitioner (outside the caller ENTITY_SET) refuses the answer 403 TENANT_SCOPE_MISMATCH instead of deriving a role from it', async () => {
    const zr = zoneWithPolicy([REL({ id: 'other', type: 'OWNS', sourceKind: 'PRACTITIONER', sourceId: 'prac-other', targetId: 'fac-1' })]);
    const { proxy: prisma, directCalls } = noDelegatePrisma({ identityCredential: { findMany: async () => [] }, pv2PublicationConsent: { findUnique: async () => null } });
    const providerOwned = { registryFacility: { findUnique: async () => ({ id: 'fac-1', market: 'EG', status: 'ACTIVE', organizationId: 'org-1' }) } };
    const providerAccess = { registryPractitioner: () => ({ findUnique: async () => ({ id: 'prac-1', status: 'ACTIVE' }) }), registryAffiliation: () => ({ findFirst: async () => null }) };
    const svc: any = new ProviderIdentityService(prisma as never, providerOwned as never, providerAccess as never, zr as never, undefined);
    await expect(svc.siteDecision('prac-1', 'fac-1', new Date('2026-12-27T00:00:00.000Z'))).rejects.toMatchObject({ status: 403, code: 'TENANT_SCOPE_MISMATCH' });
    expect(directCalls).toEqual([]);
  });

  it('OffboardingRelationshipRevoker local default: a failing second chunk aborts with typed 503 OWNER_PORT_UNAVAILABLE and never runs chunk 3', async () => {
    const updateMany = jest.fn().mockResolvedValueOnce({ count: 5 }).mockRejectedValueOnce(new Error('identity store down'));
    const r = new OffboardingRelationshipRevoker({ identityRelationship: { updateMany } } as never, { get: jest.fn() } as never);
    r.env = {};
    const targetIds = Array.from({ length: 450 }, (_, i) => `t-${i}`);
    await expect(r.revoke({ transitionId: 'tr-loc', subjectPairs: [{ sourceKind: 'PRACTITIONER', sourceId: 'prac-1' }], targetIds, nowIso: '2026-12-27T12:00:00.000Z' })).rejects.toMatchObject({ status: 503, code: 'OWNER_PORT_UNAVAILABLE' });
    expect(updateMany).toHaveBeenCalledTimes(2);
  });

  it('OffboardingRelationshipRevoker local default: a non-integer or negative store count is refused 503 OWNER_PORT_BAD_RESPONSE (never summed into a false success)', async () => {
    for (const count of [1.5, -1, '3', undefined]) {
      const updateMany = jest.fn().mockResolvedValue({ count });
      const r = new OffboardingRelationshipRevoker({ identityRelationship: { updateMany } } as never, { get: jest.fn() } as never);
      r.env = {};
      await expect(r.revoke({ transitionId: 'tr-loc', subjectPairs: [{ sourceKind: 'PRACTITIONER', sourceId: 'prac-1' }], targetIds: ['org-1'], nowIso: '2026-12-27T12:00:00.000Z' })).rejects.toMatchObject({ status: 503, code: 'OWNER_PORT_BAD_RESPONSE' });
      expect(updateMany).toHaveBeenCalledTimes(1);
    }
  });
});
