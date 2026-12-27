import { ApiError } from '@kiorly/platform/common/errors';
import { PortError, PortNotWiredError, PortUnavailableError } from '@kiorly/platform/service-ports/service-ports-public';
import { GuardianReads, guardianUnavailable } from './guardian-reads';

/**
 * AH-C2 P12-12b: the Marketplace client of the P12-12a guardian read ops. Synthetic ids only; no database, no network.
 * These are the fail-closed lines the P12-14 matrix pins: a port answer is passed through the shape check; an unavailable owner is the typed 503;
 * a definitive owner refusal keeps its status and code; a missing/malformed answer is never read as "allowed", "zero" or "empty".
 */
const refusal = async (p: Promise<unknown>) => {
  try { await p; throw new Error('expected a refusal'); } catch (e) {
    const ae = e as ApiError;
    return { status: typeof ae.getStatus === 'function' ? ae.getStatus() : undefined, code: (ae as { code?: string }).code };
  }
};

const viaPorts = (handlers: Record<string, jest.Mock>, patients: Record<string, unknown> = {}) => new GuardianReads(patients as never, { get: () => ({ get: (p: string) => { if (p !== 'patient-identity') throw new Error('wrong port'); return handlers; } }) } as never);

describe('GuardianReads: one client for the patient-identity guardian ops', () => {
  it('uses the patient-identity port when the process has PortClients and forwards the exact contract inputs', async () => {
    const handlers = {
      guardianCheck: jest.fn(async () => ({ allowed: true })),
      guardianFacts: jest.fn(async () => ({ linked: true, expired: false, code: 'OK' })),
      guardianSummary: jest.fn(async () => ({ count: 2, countSince: 1 })),
      dependantsLive: jest.fn(async ({ ids }: { ids: string[] }) => ({ items: ids.map((id) => ({ id, live: id === 'live' })) })),
      guardianDependantIds: jest.fn(async () => ({ items: [{ id: 'dep_a', expired: false }, { id: 'dep_b', expired: true }] })),
    };
    const patients = { guardianFacts: jest.fn(), guardianSummary: jest.fn(), dependantsLive: jest.fn(), guardianDependantIds: jest.fn() };
    const g = viaPorts(handlers, patients);
    await expect(g.guardianCheck(' sub_1 ', ' dep_1 ')).resolves.toEqual({ allowed: true });
    expect(handlers.guardianCheck).toHaveBeenCalledWith({ sub: ' sub_1 ', dependantId: ' dep_1 ' });
    await expect(g.guardianFacts('sub_1', 'dep_1')).resolves.toEqual({ linked: true, expired: false, code: 'OK' });
    expect(handlers.guardianFacts).toHaveBeenCalledWith({ sub: 'sub_1', dependantId: 'dep_1' });
    await expect(g.guardianSummary('sub_1')).resolves.toEqual({ count: 2, countSince: 1 });
    expect(handlers.guardianSummary).toHaveBeenCalledWith({ sub: 'sub_1' });
    const since = new Date('2026-12-26T22:00:00.123Z');
    await expect(g.guardianSummary('sub_1', since)).resolves.toEqual({ count: 2, countSince: 1 });
    expect(handlers.guardianSummary).toHaveBeenLastCalledWith({ sub: 'sub_1', since: since.toISOString() });
    await expect(g.dependantsLive(['live', 'gone'])).resolves.toEqual([{ id: 'live', live: true }, { id: 'gone', live: false }]);
    expect(handlers.dependantsLive).toHaveBeenCalledWith({ ids: ['live', 'gone'] });
    await expect(g.guardianDependantIds('sub_1')).resolves.toEqual([{ id: 'dep_a', expired: false }, { id: 'dep_b', expired: true }]);
    expect(handlers.guardianDependantIds).toHaveBeenCalledWith({ sub: 'sub_1' });
    for (const fn of Object.values(patients)) expect(fn).not.toHaveBeenCalled(); // the port answered: no second path
  });

  it('without PortClients (plain AppModule) calls the same SHARED owner code in the platform PatientService, never a local dependant read', async () => {
    const patients = {
      guardianFacts: jest.fn(async () => ({ linked: true, expired: true, code: 'GUARDIAN_ACCESS_EXPIRED' })),
      guardianSummary: jest.fn(async () => ({ count: 3 })),
      dependantsLive: jest.fn(async ({ ids }: { ids: string[] }) => ({ items: ids.map((id) => ({ id, live: true })) })),
      guardianDependantIds: jest.fn(async () => ({ items: [{ id: 'dep_a', expired: false }] })),
    };
    const g = new GuardianReads(patients as never); // no ModuleRef at all
    await expect(g.guardianCheck('sub_1', 'dep_1')).resolves.toEqual({ allowed: false }); // linked but expired = not allowed
    await expect(g.guardianFacts('sub_1', 'dep_1')).resolves.toEqual({ linked: true, expired: true, code: 'GUARDIAN_ACCESS_EXPIRED' });
    await expect(g.guardianSummary('sub_1')).resolves.toEqual({ count: 3 });
    await expect(g.dependantsLive(['dep_a'])).resolves.toEqual([{ id: 'dep_a', live: true }]);
    await expect(g.guardianDependantIds('sub_1')).resolves.toEqual([{ id: 'dep_a', expired: false }]);
    expect(patients.guardianFacts).toHaveBeenCalledWith({ sub: 'sub_1', dependantId: 'dep_1' });
    expect(patients.guardianSummary).toHaveBeenCalledWith({ sub: 'sub_1' });
    expect(patients.guardianSummary).toHaveBeenCalledTimes(1);
  });

  it('a process with neither PortClients nor a usable ModuleRef fails closed, never with { allowed: true } or an empty success', async () => {
    const g = new GuardianReads({} as never, { get: () => { throw new Error('no PortClients provider'); } } as never);
    await expect(g.guardianCheck('sub_1', 'dep_1')).rejects.toBeInstanceOf(TypeError); // no local read, no permissive default: the missing owner method throws
  });
});

describe('GuardianReads: the owner answer is checked; a missing or malformed answer is the typed 503', () => {
  it('guardianCheck allows only a literal { allowed: true }; every other answer is false, and an unexpected error is rethrown (never an allow)', async () => {
    for (const raw of [{ allowed: false }, {}, null, { allowed: 'true' }, { allowed: 1 }]) {
      const g = viaPorts({ guardianCheck: jest.fn(async () => raw) });
      await expect(g.guardianCheck('sub_1', 'dep_1')).resolves.toEqual({ allowed: false });
    }
    const boom = viaPorts({ guardianCheck: jest.fn(async () => { throw new Error('identity store down'); }) });
    await expect(boom.guardianCheck('sub_1', 'dep_1')).rejects.toThrow('identity store down');
  });

  it('guardianFacts normalizes linked/expired/code and refuses a malformed answer', async () => {
    const g = viaPorts({ guardianFacts: jest.fn(async () => ({ linked: true, expired: true, code: 'GUARDIAN_ACCESS_EXPIRED' })) });
    await expect(g.guardianFacts('sub_1', 'dep_1')).resolves.toEqual({ linked: true, expired: true, code: 'GUARDIAN_ACCESS_EXPIRED' });
    const odd = viaPorts({ guardianFacts: jest.fn(async () => ({ linked: false, expired: true })) });
    await expect(odd.guardianFacts('sub_1', 'dep_1')).resolves.toEqual({ linked: false, expired: false, code: 'NOT_GUARDIAN' }); // expired is only meaningful when linked
    for (const raw of [null, {}, { linked: 'yes', expired: false }, { linked: true }]) {
      const bad = viaPorts({ guardianFacts: jest.fn(async () => raw) });
      expect(await refusal(bad.guardianFacts('sub_1', 'dep_1'))).toEqual({ status: 503, code: 'OWNER_PORT_UNAVAILABLE' });
    }
  });

  it('guardianSummary accepts only non-negative integer counts and keeps the optional countSince exact', async () => {
    const g = viaPorts({ guardianSummary: jest.fn(async () => ({ count: 0 })) });
    await expect(g.guardianSummary('sub_1')).resolves.toEqual({ count: 0 });
    for (const raw of [null, {}, { count: -1 }, { count: 1.5 }, { count: '2' }, { count: 1, countSince: -1 }, { count: 1, countSince: 'x' }]) {
      const bad = viaPorts({ guardianSummary: jest.fn(async () => raw) });
      expect(await refusal(bad.guardianSummary('sub_1'))).toEqual({ status: 503, code: 'OWNER_PORT_UNAVAILABLE' });
    }
  });

  it('dependantsLive needs one valid item per requested id: a missing, extra or malformed answer is refused, never read as "not live"', async () => {
    const ok = viaPorts({ dependantsLive: jest.fn(async () => ({ items: [{ id: 'a', live: false }, { id: 'a', live: false }] })) });
    await expect(ok.dependantsLive(['a', 'a'])).resolves.toEqual([{ id: 'a', live: false }, { id: 'a', live: false }]); // one answer per position, duplicates included
    for (const raw of [null, {}, { items: 'no' }, { items: [] }, { items: [{ id: 'a', live: true }] }, { items: [{ id: 'a', live: 'yes' }] }, { items: [{ id: 'b', live: true }] }, { items: [{ id: 'a', live: true }, { id: 'b', live: false }] }]) {
      const bad = viaPorts({ dependantsLive: jest.fn(async () => raw) });
      expect(await refusal(bad.dependantsLive(['a', 'a']))).toEqual({ status: 503, code: 'OWNER_PORT_UNAVAILABLE' });
    }
  });

  it('guardianDependantIds refuses anything that is not a list of { id, expired }', async () => {
    for (const raw of [null, {}, { items: [{ id: 'a' }] }, { items: [{ id: 1, expired: false }] }, { items: 'no' }]) {
      const bad = viaPorts({ guardianDependantIds: jest.fn(async () => raw) });
      expect(await refusal(bad.guardianDependantIds('sub_1'))).toEqual({ status: 503, code: 'OWNER_PORT_UNAVAILABLE' });
    }
  });
});

describe('GuardianReads: fail-closed mapping of port failures', () => {
  const ops: Array<[string, (g: GuardianReads) => Promise<unknown>]> = [
    ['guardianCheck', (g) => g.guardianCheck('sub_1', 'dep_1')],
    ['guardianFacts', (g) => g.guardianFacts('sub_1', 'dep_1')],
    ['guardianSummary', (g) => g.guardianSummary('sub_1')],
    ['dependantsLive', (g) => g.dependantsLive(['dep_1'])],
    ['guardianDependantIds', (g) => g.guardianDependantIds('sub_1')],
  ];
  for (const op of ['PORT_TIMEOUT', 'PORT_NETWORK', 'PORT_5XX', 'PORT_CIRCUIT_OPEN', 'PORT_NOT_CONFIGURED'] as const) {
    it(`every op maps ${op} (owner down / slow / circuit open) to 503 OWNER_PORT_UNAVAILABLE, never a permissive value`, async () => {
      for (const [, call] of ops) {
        const g = viaPorts(Object.fromEntries(ops.map(([name]) => [name, jest.fn(async () => { throw new PortUnavailableError(op); })])));
        expect(await refusal(call(g))).toEqual({ status: 503, code: 'OWNER_PORT_UNAVAILABLE' });
      }
    });
  }
  it('an unwired port op is the same typed 503 (never an empty success)', async () => {
    const g = viaPorts({ guardianFacts: jest.fn(async () => { throw new PortNotWiredError('patient-identity', 'guardianFacts'); }) });
    expect(await refusal(g.guardianFacts('sub_1', 'dep_1'))).toEqual({ status: 503, code: 'OWNER_PORT_UNAVAILABLE' });
  });
  it('a definitive 4xx refusal keeps its owner status and code (413 cap, 400 bad input) and is never shortened into a partial answer', async () => {
    const capped = viaPorts({ guardianDependantIds: jest.fn(async () => { throw new PortError(413, 'GUARDIAN_DEPENDANTS_CAP_EXCEEDED', 'more than 100 dependants'); }) });
    expect(await refusal(capped.guardianDependantIds('sub_1'))).toEqual({ status: 413, code: 'GUARDIAN_DEPENDANTS_CAP_EXCEEDED' });
    const bad = viaPorts({ dependantsLive: jest.fn(async () => { throw new PortError(400, 'INVALID_INPUT', 'ids must hold 1 to 100 ids'); }) });
    expect(await refusal(bad.dependantsLive(['a']))).toEqual({ status: 400, code: 'INVALID_INPUT' });
  });
  it('guardianUnavailable is the one typed 503 the converted sites throw and the P12-14 matrix pins', () => {
    const e = guardianUnavailable('PORT_TIMEOUT');
    expect(e.getStatus()).toBe(503);
    expect(e.code).toBe('OWNER_PORT_UNAVAILABLE');
    expect(e.getResponse()).toMatchObject({ code: 'OWNER_PORT_UNAVAILABLE', port: 'patient-identity', reason: 'PORT_TIMEOUT' });
  });
});

describe('GuardianReads: P12-14 wrong-subject / stale / replayed request bindings', () => {
  const ops: Array<[string, (g: GuardianReads) => Promise<unknown>]> = [
    ['guardianCheck', (g) => g.guardianCheck('sub_1', 'dep_1')],
    ['guardianFacts', (g) => g.guardianFacts('sub_1', 'dep_1')],
    ['guardianSummary', (g) => g.guardianSummary('sub_1')],
    ['dependantsLive', (g) => g.dependantsLive(['dep_1'])],
    ['guardianDependantIds', (g) => g.guardianDependantIds('sub_1')],
  ];

  it('a replayed signed request (409 REPLAYED) or a stale signed request (401 STALE_TIMESTAMP) keeps the owner status and code on every op; never retried into a permissive value', async () => {
    for (const [status, code] of [[409, 'REPLAYED'], [401, 'STALE_TIMESTAMP'], [409, 'IDEMPOTENCY_KEY_REUSED'], [403, 'TENANT_SCOPE_MISMATCH']] as const) {
      for (const [name, call] of ops) {
        const g = viaPorts({ [name]: jest.fn(async () => { throw new PortError(status, code, 'owner protocol refusal'); }) });
        expect(await refusal(call(g))).toEqual({ status, code });
      }
    }
  });

  it('each call is bound to its own subject and dependant: an answer for one guardian is never reused for another (no cache can serve a stale answer)', async () => {
    const calls: Array<[string, string]> = [];
    const guardianFacts = jest.fn(async ({ sub, dependantId }: { sub: string; dependantId: string }) => {
      calls.push([sub, dependantId]);
      return sub === 'sub_a'
        ? { linked: true, expired: false, code: 'OK' }
        : { linked: false, expired: false, code: 'NOT_GUARDIAN' }; // another guardian's dependant is never linked
    });
    const g = viaPorts({ guardianFacts });
    await expect(g.guardianFacts('sub_a', 'dep_1')).resolves.toEqual({ linked: true, expired: false, code: 'OK' });
    await expect(g.guardianFacts('sub_b', 'dep_1')).resolves.toEqual({ linked: false, expired: false, code: 'NOT_GUARDIAN' });
    expect(calls).toEqual([['sub_a', 'dep_1'], ['sub_b', 'dep_1']]); // two owner calls, exact inputs, nothing memoised across subjects
  });

  it('wrong subject on dependantsLive: member ids of another guardian are refused as 503, never read as "not live" and never silently ended', async () => {
    const g = viaPorts({ dependantsLive: jest.fn(async () => ({ items: [{ id: 'dep_of_another_guardian', live: false }] })) });
    expect(await refusal(g.dependantsLive(['dep_1']))).toEqual({ status: 503, code: 'OWNER_PORT_UNAVAILABLE' });
  });

  it('guardianCheck rejects a stale protocol answer (truthy string/number) and a wrong-subject answer as { allowed: false }, never allowed', async () => {
    for (const raw of [{ allowed: false }, {}, null, { allowed: 'true' }, { allowed: 1 }, { allowed: 'yes' }]) {
      const g = viaPorts({ guardianCheck: jest.fn(async () => raw) });
      await expect(g.guardianCheck('sub_mum', 'dep_1')).resolves.toEqual({ allowed: false });
    }
    // only the literal true from the owner is an allow, and it is asked for the exact subject/dependant pair
    const handlers = { guardianCheck: jest.fn(async () => ({ allowed: true })) };
    await expect(viaPorts(handlers).guardianCheck('sub_mum', 'dep_9')).resolves.toEqual({ allowed: true });
    expect(handlers.guardianCheck).toHaveBeenCalledWith({ sub: 'sub_mum', dependantId: 'dep_9' });
  });

  it('unexpected non-port failures are rethrown, never converted into an allow, a zero, or an empty list', async () => {
    for (const [name, call] of ops) {
      const g = viaPorts({ [name]: jest.fn(async () => { throw new TypeError('owner client bug'); }) });
      await expect(call(g)).rejects.toBeInstanceOf(TypeError);
    }
  });
});

describe('PortClients resolution', () => {
  it('asks ModuleRef for PortClients with strict: false and caches the answer (one lookup per client instance)', async () => {
    const get = jest.fn(() => ({ get: () => ({ guardianCheck: jest.fn(async () => ({ allowed: true })) }) }));
    const g = new GuardianReads({} as never, { get } as never);
    await expect(g.guardianCheck('sub_1', 'dep_1')).resolves.toEqual({ allowed: true });
    await expect(g.guardianCheck('sub_1', 'dep_1')).resolves.toEqual({ allowed: true });
    expect(get).toHaveBeenCalledTimes(1);
    expect(get).toHaveBeenCalledWith(expect.anything(), { strict: false });
  });
});
