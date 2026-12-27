import { ApiError } from '@kiorly/platform/common/errors';
import { PortError, PortNotWiredError, PortUnavailableError } from '@kiorly/platform/service-ports/service-ports-public';
import { PatientProfileOps, SCAN_PROFILES_PAGE } from './patient-profile-ops';

/**
 * AH-C2 P12-11b-mp: the Marketplace client of the P12-11b-bc read ops (backend-components 0.61.0). Synthetic subjects only; no database, no network.
 * Fail closed: an unavailable owner is the typed 503, never `exists: true`, an empty page or "nothing missing"; a definitive owner refusal keeps its status and code;
 * a malformed answer is never read as a default.
 */
const refusal = async (p: Promise<unknown>) => {
  try { await p; throw new Error('expected a refusal'); } catch (e) {
    const ae = e as ApiError;
    return { status: typeof ae.getStatus === 'function' ? ae.getStatus() : undefined, code: (ae as { code?: string }).code };
  }
};
const viaPorts = (handlers: Record<string, jest.Mock>, patients: Record<string, unknown> = {}) =>
  new PatientProfileOps(patients as never, { get: () => ({ get: (p: string) => { if (p !== 'patient-identity') throw new Error('wrong port'); return handlers; } }) } as never);
const UNAVAILABLE = { status: 503, code: 'OWNER_PORT_UNAVAILABLE' };
const FACTS = { exists: true, live: true, hasPhone: true, hasEmail: false, market: 'EG', preferredLocale: 'ar' };

describe('PatientProfileOps: one client for the patient-identity profile read ops', () => {
  it('uses the patient-identity port when the process has PortClients and forwards the exact contract inputs', async () => {
    const handlers = {
      profileFacts: jest.fn(async () => FACTS),
      surgicalIntakeMissing: jest.fn(async () => ({ missing: ['dob'] })),
      scanProfiles: jest.fn(async () => ({ items: [{ sub: 'a' }, { sub: 'b' }], next: 'b' })),
    };
    const patients = { profileFacts: jest.fn(), surgicalIntakeMissing: jest.fn(), scanProfiles: jest.fn() };
    const o = viaPorts(handlers, patients);
    await expect(o.profileFacts('sub_1')).resolves.toEqual(FACTS);
    expect(handlers.profileFacts).toHaveBeenCalledWith({ sub: 'sub_1' });
    await expect(o.surgicalIntakeMissing('sub_1', ['name', 'dob', 'sex'])).resolves.toEqual(['dob']);
    expect(handlers.surgicalIntakeMissing).toHaveBeenCalledWith({ sub: 'sub_1', required: ['name', 'dob', 'sex'] });
    await expect(o.scanLiveSubs('sub_0', 2)).resolves.toEqual({ items: ['a', 'b'], next: 'b' });
    expect(handlers.scanProfiles).toHaveBeenCalledWith({ mode: 'list', liveOnly: true, limit: 2, afterSub: 'sub_0' });
    await o.scanLiveSubs(null, 2);
    expect(handlers.scanProfiles).toHaveBeenLastCalledWith({ mode: 'list', liveOnly: true, limit: 2 }); // no cursor key at all on the first page
    for (const fn of Object.values(patients)) expect(fn).not.toHaveBeenCalled(); // the port answered: no second path
  });

  it('without PortClients (plain AppModule) calls the same SHARED owner code in the platform PatientService, never a local patientProfile read', async () => {
    const patients = {
      profileFacts: jest.fn(async () => ({ exists: false, live: false, hasPhone: false, hasEmail: false })),
      surgicalIntakeMissing: jest.fn(async () => ({ missing: [] })),
      scanProfiles: jest.fn(async () => ({ items: [], next: null })),
    };
    const o = new PatientProfileOps(patients as never); // no ModuleRef at all
    await expect(o.profileFacts('nobody')).resolves.toEqual({ exists: false, live: false, hasPhone: false, hasEmail: false });
    await expect(o.surgicalIntakeMissing('sub_1', ['name'])).resolves.toEqual([]);
    await expect(o.scanLiveSubs(null, SCAN_PROFILES_PAGE)).resolves.toEqual({ items: [], next: null });
    expect(patients.profileFacts).toHaveBeenCalledWith({ sub: 'nobody' });
  });

  it('a process with neither PortClients nor a usable ModuleRef fails closed (no local read, no permissive default)', async () => {
    const o = new PatientProfileOps({} as never, { get: () => { throw new Error('no PortClients provider'); } } as never);
    expect(await refusal(o.profileFacts('sub_1'))).toEqual(UNAVAILABLE); // the missing owner method is a TypeError inside: typed 503, never a generic 500
    expect(await refusal(o.scanLiveSubs(null, 10))).toEqual(UNAVAILABLE);
  });
});

describe('PatientProfileOps: the owner answer is checked; a missing or malformed answer is the typed 503', () => {
  it('profileFacts: only a complete boolean answer counts; `live` can never be true for a profile that does not exist', async () => {
    await expect(viaPorts({ profileFacts: jest.fn(async () => ({ exists: false, live: true, hasPhone: false, hasEmail: false })) }).profileFacts('x')).resolves.toMatchObject({ exists: false, live: false });
    for (const raw of [null, {}, { exists: true }, { exists: 'yes', live: true, hasPhone: false, hasEmail: false }, { ...FACTS, live: 1 }, { ...FACTS, hasPhone: undefined }, { ...FACTS, market: 5 }, { ...FACTS, preferredLocale: '' }]) {
      expect(await refusal(viaPorts({ profileFacts: jest.fn(async () => raw) }).profileFacts('sub_1'))).toEqual(UNAVAILABLE);
    }
  });

  it('surgicalIntakeMissing: a name the caller did not ask for, or a non-list, is refused; never "nothing missing"', async () => {
    for (const raw of [null, {}, { missing: 'dob' }, { missing: ['mobile'] }, { missing: [1] }]) {
      expect(await refusal(viaPorts({ surgicalIntakeMissing: jest.fn(async () => raw) }).surgicalIntakeMissing('sub_1', ['name', 'dob']))).toEqual(UNAVAILABLE);
    }
    await expect(viaPorts({ surgicalIntakeMissing: jest.fn(async () => ({ missing: ['name', 'dob'] })) }).surgicalIntakeMissing('sub_1', ['name', 'dob'])).resolves.toEqual(['name', 'dob']);
  });

  it('scanLiveSubs: `next` is decided from the page (full page = cursor), so a lying `next` cannot end the sweep early or loop it; an oversized or malformed page is refused', async () => {
    const full = viaPorts({ scanProfiles: jest.fn(async () => ({ items: [{ sub: 'a' }, { sub: 'b' }], next: null })) });
    await expect(full.scanLiveSubs(null, 2)).resolves.toEqual({ items: ['a', 'b'], next: 'b' }); // size boundary: exactly `limit` rows
    const part = viaPorts({ scanProfiles: jest.fn(async () => ({ items: [{ sub: 'a' }], next: 'a' })) });
    await expect(part.scanLiveSubs(null, 2)).resolves.toEqual({ items: ['a'], next: null }); // size - 1 rows
    const none = viaPorts({ scanProfiles: jest.fn(async () => ({ items: [], next: 'zzz' })) });
    await expect(none.scanLiveSubs(null, 2)).resolves.toEqual({ items: [], next: null }); // 0 rows
    for (const raw of [null, {}, { items: 'a' }, { items: [{ sub: 'a' }, { sub: 'b' }, { sub: 'c' }] }, { items: [{ sub: 1 }] }, { items: [null] }]) {
      expect(await refusal(viaPorts({ scanProfiles: jest.fn(async () => raw) }).scanLiveSubs(null, 2))).toEqual(UNAVAILABLE);
    }
  });

  it('scanLiveSubs refuses a page size outside 1 to 100 before any call', async () => {
    const h = { scanProfiles: jest.fn(async () => ({ items: [], next: null })) };
    for (const n of [0, -1, 101, 200, 1.5, Number.NaN]) expect(await refusal(viaPorts(h).scanLiveSubs(null, n))).toEqual({ status: 400, code: 'INVALID_INPUT' });
    expect(h.scanProfiles).not.toHaveBeenCalled();
  });
});

describe('PatientProfileOps: owner failures', () => {
  const ops: Array<[string, (o: PatientProfileOps) => Promise<unknown>]> = [
    ['profileFacts', (o) => o.profileFacts('sub_1')],
    ['surgicalIntakeMissing', (o) => o.surgicalIntakeMissing('sub_1', ['name'])],
    ['scanProfiles', (o) => o.scanLiveSubs(null, 5)],
  ];
  it('an unavailable owner (timeout, circuit open, 5xx, port not wired) is the typed 503 on every op: owner down, owner slow', async () => {
    for (const [op, call] of ops) {
      for (const err of [new PortUnavailableError('PORT_TIMEOUT'), new PortNotWiredError('patient-identity', op), new PortError(502, 'BAD_GATEWAY', 'upstream'), new PortError(504, 'TIMEOUT', 'slow')]) {
        expect(await refusal(call(viaPorts({ [op]: jest.fn(async () => { throw err; }) })))).toEqual(UNAVAILABLE);
      }
    }
  });
  it('a definitive owner refusal (4xx) keeps its status and code: wrong subject or bad input is never turned into an empty success', async () => {
    for (const [op, call] of ops) {
      expect(await refusal(call(viaPorts({ [op]: jest.fn(async () => { throw new PortError(400, 'INVALID_INPUT', 'bad'); }) })))).toEqual({ status: 400, code: 'INVALID_INPUT' });
      expect(await refusal(call(viaPorts({ [op]: jest.fn(async () => { throw new PortError(403, 'PORT_FORBIDDEN', 'no'); }) })))).toEqual({ status: 403, code: 'PORT_FORBIDDEN' });
    }
  });
  it('any other error (database failure in the owner code, port or in-process) is the typed 503, never a generic 500 and never a default', async () => {
    for (const [op, call] of ops) {
      expect(await refusal(call(viaPorts({ [op]: jest.fn(async () => { throw new Error('identity store down'); }) })))).toEqual(UNAVAILABLE);
      expect(await refusal(call(new PatientProfileOps({ [op]: async () => { throw new Error('db down'); } } as never)))).toEqual(UNAVAILABLE); // in-process fallback
    }
  });
  it('retryable 4xx (408, 425, 429) read as unavailable; an owner ApiError below 500 keeps its code, a 5xx ApiError is the typed 503', async () => {
    for (const [op, call] of ops) {
      for (const st of [408, 425, 429]) expect(await refusal(call(viaPorts({ [op]: jest.fn(async () => { throw new PortError(st, 'SLOW_DOWN', 'x'); }) })))).toEqual(UNAVAILABLE);
      expect(await refusal(call(new PatientProfileOps({ [op]: async () => { throw new ApiError(400, 'INVALID_INPUT', 'bad'); } } as never)))).toEqual({ status: 400, code: 'INVALID_INPUT' });
      expect(await refusal(call(new PatientProfileOps({ [op]: async () => { throw new ApiError(500, 'BOOM', 'x'); } } as never)))).toEqual(UNAVAILABLE);
    }
  });
  it('a replayed or stale answer cannot change the result of the next call (no caching in the client)', async () => {
    const h = { profileFacts: jest.fn().mockResolvedValueOnce(FACTS).mockResolvedValueOnce({ exists: false, live: false, hasPhone: false, hasEmail: false }) };
    const o = viaPorts(h);
    expect((await o.profileFacts('sub_1')).exists).toBe(true);
    expect((await o.profileFacts('sub_1')).exists).toBe(false);
    expect(h.profileFacts).toHaveBeenCalledTimes(2);
  });
});
