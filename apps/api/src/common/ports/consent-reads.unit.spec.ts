/**
 * Q-309 C10 slice S3b + Q-742: `ConsentReads` DI adapter resolves `patient-identity.effectiveConsent` / `consentState` ONLY via `PortClients`
 * (never a `PatientService` local fallback; an unresolved port or op fails closed and is never cached so a later call retries resolution)
 * and consumer fail-closed decision parity with BC `decideConsentFailClosed` and `CONSENT_PORT`.
 * Synthetic data only; no DB, network, flag value, TEST or LIVE.
 */
import { Test } from '@nestjs/testing';
import { describe, expect, it, jest } from '@jest/globals';
import { PatientService } from '@kiorly/platform/patient/patient-public';
import { PortClients } from '@kiorly/platform/service-ports/service-ports-public';
import {
  CONSENT_ERROR_CODES,
  CONSENT_PORT,
  ConsentPortError,
  decideConsentFailClosed,
} from '@kiorly/platform/patient/consent/consent-port';
import { CONSENT_READ_PORT, CONSENT_READ_TIMEOUT_MS, ConsentReads, decideConsentReadFailClosed, readConsentAllowed, readConsentState } from './consent-reads';
import { CONSENT_TRISTATE_PORT } from '@kiorly/platform/patient/patient-public';

const INPUT = { sub: 'sub-q309-adapter', purpose: 'MARKETPLACE_PROCESSING' };
const ASOF = '2027-03-10T10:00:00.000Z';
const OK = { known: true, granted: true, version: 'v1', asOf: ASOF };

describe('ConsentReads fail-closed decision table: exact parity with BC decideConsentFailClosed', () => {
  const cases: Array<[string, unknown, { sub: string; purpose: string }]> = [
    ['granted', OK, INPUT],
    ['explicit no-grant', { known: true, granted: false, version: 'v2', asOf: ASOF }, INPUT],
    ['unknown subject', { known: false, granted: false, version: null, asOf: ASOF }, INPUT],
    ['invalid input purpose', OK, { sub: INPUT.sub, purpose: 'bad-purpose' }],
    ['empty sub', OK, { sub: '', purpose: INPUT.purpose }],
    ['null answer', null, INPUT],
    ['array answer', [OK], INPUT],
    ['missing fields', { granted: true }, INPUT],
    ['extra field', { ...OK, extra: 1 }, INPUT],
    ['unknown subject with granted true', { known: false, granted: true, version: null, asOf: ASOF }, INPUT],
    ['unknown subject with non-null version', { known: false, granted: false, version: 'v1', asOf: ASOF }, INPUT],
    ['bad asOf date', { ...OK, asOf: 'not-a-date' }, INPUT],
    ['long version', { ...OK, version: 'x'.repeat(65) }, INPUT],
    ['non-boolean granted', { ...OK, granted: 'true' }, INPUT],
  ];

  it.each(cases)('%s: same allowed, reason and version as BC decideConsentFailClosed', async (_name, answer, input) => {
    const make = () => ({ effectiveConsent: jest.fn(async () => answer) });
    const bc = await decideConsentFailClosed(make() as never, input, { timeoutMs: 25 });
    const ours = await decideConsentReadFailClosed(make(), input, { timeoutMs: 25 });
    expect({ allowed: ours.allowed, reason: ours.reason, version: ours.version }).toEqual({ allowed: bc.allowed, reason: bc.reason, version: bc.version });
  });

  it('throwing answer getters deny MALFORMED_ANSWER with zero consent granted', async () => {
    const evil = { known: true, get granted() { throw new Error('getter leak'); }, version: null, asOf: ASOF };
    const d = await readConsentAllowed({ effectiveConsent: async () => evil }, INPUT);
    expect(d).toMatchObject({ allowed: false, reason: 'MALFORMED_ANSWER' });
  });

  it('sync throw, untyped rejection and typed ConsentPortError all deny PORT_ERROR', async () => {
    const syncThrow = { effectiveConsent: () => { throw new Error('sync'); } };
    expect(await readConsentAllowed(syncThrow as never, INPUT)).toMatchObject({ allowed: false, reason: 'PORT_ERROR' });
    const throwingGetter = new Proxy({}, { get() { throw new Error('proxy get'); } });
    expect(await readConsentAllowed(throwingGetter as never, INPUT)).toMatchObject({ allowed: false, reason: 'PORT_ERROR' });
    const reject = await readConsentAllowed({ effectiveConsent: async () => { throw new ConsentPortError(CONSENT_ERROR_CODES.SOURCE_UNAVAILABLE); } }, INPUT);
    expect(reject).toMatchObject({ allowed: false, reason: 'PORT_ERROR' });
  });

  it('timeout at timeoutMs denies TIMEOUT and never rejects even if the port later resolves granted', async () => {
    let release: ((v: unknown) => void) | undefined;
    const port = { effectiveConsent: jest.fn(() => new Promise((res) => { release = res; })) };
    const ours = await decideConsentReadFailClosed(port, INPUT, { timeoutMs: 20 });
    const bc = await decideConsentFailClosed({ effectiveConsent: () => new Promise<never>(() => undefined) }, INPUT, { timeoutMs: 20 });
    expect({ allowed: ours.allowed, reason: ours.reason }).toEqual({ allowed: bc.allowed, reason: bc.reason });
    release?.(OK);
    await Promise.resolve();
    expect(ours.allowed).toBe(false);
  });

  it('default timeout constant equals BC CONSENT_PORT.timeoutMs; unwired port denies PORT_ERROR', async () => {
    expect(CONSENT_READ_TIMEOUT_MS).toBe(CONSENT_PORT.timeoutMs);
    expect(await readConsentAllowed(undefined, INPUT)).toMatchObject({ allowed: false, reason: 'PORT_ERROR' });
  });
});

describe('ConsentReads DI adapter: patient-identity.effectiveConsent via PortClients only (Q-742 fail closed, never local fallback, never cache failure)', () => {
  it('uses PortClients.get(patient-identity).effectiveConsent when PortClients is in the container', async () => {
    const effectiveConsent = jest.fn(async () => OK);
    const ports = { get: jest.fn(() => ({ effectiveConsent })) };
    const ref = { get: jest.fn(() => ports) };
    const patients = { effectiveConsentRead: jest.fn(async () => OK) };
    const reads = new ConsentReads(patients as never, ref as never);
    expect(await reads.effectiveConsent(INPUT)).toEqual(OK);
    expect(ref.get as jest.Mock).toHaveBeenCalledWith(PortClients, { strict: false });
    expect(ports.get as jest.Mock).toHaveBeenCalledWith('patient-identity');
    expect(effectiveConsent as jest.Mock).toHaveBeenCalledWith(INPUT);
    expect(patients.effectiveConsentRead).not.toHaveBeenCalled();
    // Second decision reuses the resolved port method handle (ports.get once) but calls effectiveConsent again (no answer caching):
    await reads.effectiveConsent(INPUT);
    expect(ports.get as jest.Mock).toHaveBeenCalledTimes(1);
    expect(effectiveConsent as jest.Mock).toHaveBeenCalledTimes(2);
  });

  it('Q-742: NEVER falls back to PatientService.effectiveConsentRead when PortClients cannot be resolved (absent ref, missing provider, lookup throw, missing op, ports.get throw)', async () => {
    const refs: Array<unknown> = [
      undefined,
      { get: jest.fn(() => undefined) },
      { get: jest.fn(() => { throw new Error('not registered'); }) },
      { get: jest.fn(() => ({ get: jest.fn(() => ({})) })) },
      { get: jest.fn(() => ({ get: jest.fn(() => { throw new Error('handle lookup failed'); }) })) },
    ];
    for (const ref of refs) {
      const localGranted = { known: true, granted: true, version: 'local-grant', asOf: ASOF };
      const patients = { effectiveConsentRead: jest.fn(async () => localGranted) };
      const reads = new ConsentReads(patients as never, ref as never);
      await expect(reads.effectiveConsent(INPUT)).rejects.toThrow();
      const d = await readConsentAllowed(reads, INPUT);
      expect(d).toEqual({ allowed: false, reason: 'PORT_ERROR', version: null, asOfMs: null });
      expect(patients.effectiveConsentRead as jest.Mock).not.toHaveBeenCalled();
    }
  });

  it('Q-742: an unresolved PortClients failure is never cached — retries resolution and uses the port once available, caching only the method handle', async () => {
    let currentPorts: unknown;
    const ref = { get: jest.fn(() => currentPorts) };
    const patients = { effectiveConsentRead: jest.fn(async () => OK) };
    const reads = new ConsentReads(patients as never, ref as never);

    expect(await readConsentAllowed(reads, INPUT)).toMatchObject({ allowed: false, reason: 'PORT_ERROR' });
    expect(await readConsentAllowed(reads, INPUT)).toMatchObject({ allowed: false, reason: 'PORT_ERROR' });
    expect(patients.effectiveConsentRead as jest.Mock).not.toHaveBeenCalled();

    const effectiveConsent = jest.fn(async (_input: unknown): Promise<unknown> => OK)
      .mockResolvedValueOnce(OK)
      .mockResolvedValueOnce({ known: true, granted: false, version: 'v2', asOf: ASOF });
    const portsGet = jest.fn(() => ({ effectiveConsent }));
    currentPorts = { get: portsGet };

    expect(await readConsentAllowed(reads, INPUT)).toMatchObject({ allowed: true, reason: 'GRANTED' });
    expect(await readConsentAllowed(reads, INPUT)).toMatchObject({ allowed: false, reason: 'NO_GRANT' });
    expect(portsGet).toHaveBeenCalledTimes(1);
    expect(effectiveConsent).toHaveBeenCalledTimes(2);
    expect(patients.effectiveConsentRead as jest.Mock).not.toHaveBeenCalled();
  });

  it('Nest container resolves CONSENT_READ_PORT; fails closed PORT_ERROR without PortClients and uses port effectiveConsent when PortClients is registered', async () => {
    const patients = { effectiveConsentRead: jest.fn(async () => OK) };
    const monolith = await Test.createTestingModule({
      providers: [ConsentReads, { provide: CONSENT_READ_PORT, useExisting: ConsentReads }, { provide: PatientService, useValue: patients }],
    }).compile();
    const viaToken = monolith.get<ConsentReads>(CONSENT_READ_PORT);
    expect(viaToken).toBe(monolith.get(ConsentReads));
    await expect(viaToken.effectiveConsent(INPUT)).rejects.toThrow();
    expect(await readConsentAllowed(viaToken, INPUT)).toEqual({ allowed: false, reason: 'PORT_ERROR', version: null, asOfMs: null });
    expect(patients.effectiveConsentRead as jest.Mock).not.toHaveBeenCalled();
    await monolith.close();

    const effectiveConsent = jest.fn(async (_input: unknown): Promise<unknown> => OK);
    const ports = { get: jest.fn(() => ({ effectiveConsent })) };
    const wired = await Test.createTestingModule({
      providers: [ConsentReads, { provide: CONSENT_READ_PORT, useExisting: ConsentReads }, { provide: PatientService, useValue: patients }, { provide: PortClients, useValue: ports }],
    }).compile();
    const viaWired = wired.get<ConsentReads>(CONSENT_READ_PORT);
    expect(await readConsentAllowed(viaWired, INPUT)).toMatchObject({ allowed: true, reason: 'GRANTED' });
    expect(effectiveConsent).toHaveBeenCalledWith(INPUT);
    expect(patients.effectiveConsentRead as jest.Mock).not.toHaveBeenCalled();
    await wired.close();
  });
});


describe('Q-693 Option A readConsentState tri-state consumer read (0.100.0 withdrawnAt): NO_ROW distinct from failures; NO_GRANT carries withdrawnAtMs cutoff', () => {
  const CUT_ISO = '2027-03-10T11:00:00.000Z';
  const tri = (state: string, version: string | null = null, withdrawnAt: string | null = null) => ({ state, version, asOf: ASOF, withdrawnAt });

  it('returns state/reason and withdrawnAtMs from validated BC answers (NO_ROW null; NO_GRANT non-null epoch ms; GRANTED always null)', async () => {
    expect(CONSENT_TRISTATE_PORT).toMatchObject({ port: 'patient-identity', op: 'consentState', timeoutMs: CONSENT_READ_TIMEOUT_MS });
    expect(await readConsentState({ consentState: async () => tri('GRANTED', 'v3', null) }, INPUT)).toEqual({ state: 'GRANTED', reason: 'GRANTED', version: 'v3', asOfMs: Date.parse(ASOF), withdrawnAtMs: null });
    expect(await readConsentState({ consentState: async () => tri('GRANTED', 'v3', null) }, INPUT)).toEqual({ state: 'GRANTED', reason: 'GRANTED', version: 'v3', asOfMs: Date.parse(ASOF), withdrawnAtMs: null });
    expect(await readConsentState({ consentState: async () => ({ state: 'GRANTED', version: 'v3', asOf: ASOF }) }, INPUT)).toEqual({ state: 'GRANTED', reason: 'GRANTED', version: 'v3', asOfMs: Date.parse(ASOF), withdrawnAtMs: null });
    expect(await readConsentState({ consentState: async () => tri('NO_GRANT', 'v4', CUT_ISO) }, INPUT)).toEqual({ state: 'NO_GRANT', reason: 'NO_GRANT', version: 'v4', asOfMs: Date.parse(ASOF), withdrawnAtMs: Date.parse(CUT_ISO) });
    expect(await readConsentState({ consentState: async () => tri('NO_GRANT', null, CUT_ISO) }, INPUT)).toEqual({ state: 'NO_GRANT', reason: 'NO_GRANT', version: null, asOfMs: Date.parse(ASOF), withdrawnAtMs: Date.parse(CUT_ISO) });
    expect(await readConsentState({ consentState: async () => tri('NO_ROW', null) }, INPUT)).toEqual({ state: 'NO_ROW', reason: 'NO_ROW', version: null, asOfMs: Date.parse(ASOF), withdrawnAtMs: null });
    const ng = await readConsentState({ consentState: async () => tri('NO_GRANT', 'v4', CUT_ISO) }, INPUT);
    expect(ng.withdrawnAtMs).not.toBe(ng.asOfMs);
    expect(ng.withdrawnAtMs).toBe(Date.parse(CUT_ISO));
  });

  it('timestamp-less NO_GRANT or non-null withdrawnAt on GRANTED is MALFORMED_ANSWER with state null (never a cutoff and never NO_ROW)', async () => {
    for (const ans of [
      { state: 'NO_GRANT', version: 'v4', asOf: ASOF },
      tri('NO_GRANT', 'v4', null),
      tri('NO_GRANT', 'v4', '2027-03-10T11:00:00Z'),
      tri('NO_GRANT', 'v4', 'not-a-date'),
      tri('GRANTED', 'v3', CUT_ISO), // GRANTED must carry withdrawnAt: null — non-null cutoff on GRANTED is malformed
    ]) {
      const d = await readConsentState({ consentState: async () => ans }, INPUT);
      expect(d).toEqual({ state: null, reason: 'MALFORMED_ANSWER', version: null, asOfMs: null, withdrawnAtMs: null });
    }
  });

  it('a port failure is NEVER conflated with NO_ROW keep: timeout, throw, malformed answer, invalid input and missing port return failure reason and state null with withdrawnAtMs null', async () => {
    const failures: Array<[string, unknown, typeof INPUT]> = [
      ['timeout', { consentState: () => new Promise(() => undefined) }, INPUT],
      ['throw', { consentState: async () => { throw new Error('owner down'); } }, INPUT],
      ['malformed shape', { consentState: async () => ({ granted: true }) }, INPUT],
      ['NO_ROW with non-null version', { consentState: async () => tri('NO_ROW', 'v1') }, INPUT],
      ['NO_ROW with non-null withdrawnAt', { consentState: async () => tri('NO_ROW', null, CUT_ISO) }, INPUT],
      ['extra field', { consentState: async () => ({ ...tri('NO_ROW'), extra: 1 }) }, INPUT],
      ['unknown state', { consentState: async () => tri('SOMETHING_ELSE') }, INPUT],
      ['invalid input empty sub', { consentState: async () => tri('NO_ROW') }, { sub: '', purpose: INPUT.purpose }],
    ];
    const timeoutOne = await readConsentState(failures[0]![1] as never, INPUT, { timeoutMs: 20 });
    expect(timeoutOne).toMatchObject({ state: null, reason: 'TIMEOUT', withdrawnAtMs: null });
    const expected: Record<string, string> = { throw: 'PORT_ERROR', 'malformed shape': 'MALFORMED_ANSWER', 'NO_ROW with non-null version': 'MALFORMED_ANSWER', 'NO_ROW with non-null withdrawnAt': 'MALFORMED_ANSWER', 'extra field': 'MALFORMED_ANSWER', 'unknown state': 'MALFORMED_ANSWER', 'invalid input empty sub': 'INVALID_INPUT' };
    for (const [name, port, input] of failures.slice(1)) {
      const d = await readConsentState(port as never, input, { timeoutMs: 20 });
      expect(d).toEqual({ state: null, reason: expected[name], version: null, asOfMs: null, withdrawnAtMs: null });
    }
    expect(await readConsentState(undefined, INPUT)).toEqual({ state: null, reason: 'PORT_ERROR', version: null, asOfMs: null, withdrawnAtMs: null });
  });

  it('does NOT fall back to effectiveConsent to invent a tri-state when a port lacks consentState', async () => {
    const eff = jest.fn(async () => ({ known: true, granted: true, version: 'v1', asOf: ASOF }));
    const d = await readConsentState({ effectiveConsent: eff } as never, INPUT);
    expect(eff).not.toHaveBeenCalled();
    expect(d).toEqual({ state: null, reason: 'PORT_ERROR', version: null, asOfMs: null, withdrawnAtMs: null });
  });
});

describe('ConsentReads DI adapter: consentState via PortClients patient-identity.consentState only (Q-742 fail closed, never local fallback)', () => {
  const TRI_GRANT = { state: 'GRANTED', version: 'v1', asOf: ASOF };
  const TRI_NOROW = { state: 'NO_ROW', version: null, asOf: ASOF };

  it('resolves and caches consentState method handle (never the answer) and calls patient-identity.consentState', async () => {
    const consentState = jest.fn(async () => TRI_NOROW);
    const effectiveConsent = jest.fn(async () => OK);
    const ports = { get: jest.fn(() => ({ effectiveConsent, consentState })) };
    const ref = { get: jest.fn(() => ports) };
    const patients = { consentStateRead: jest.fn(async () => TRI_GRANT), effectiveConsentRead: jest.fn(async () => OK) };
    const reads = new ConsentReads(patients as never, ref as never);
    expect(await reads.consentState(INPUT)).toEqual(TRI_NOROW);
    await reads.consentState(INPUT);
    expect(ports.get as jest.Mock).toHaveBeenCalledWith('patient-identity');
    expect(ports.get).toHaveBeenCalledTimes(1);
    expect(consentState).toHaveBeenCalledTimes(2);
    expect(patients.consentStateRead).not.toHaveBeenCalled();
    expect(patients.effectiveConsentRead).not.toHaveBeenCalled();
  });

  it('Q-742: NEVER falls back to PatientService.consentStateRead (and never maps failure to NO_ROW) when PortClients cannot be resolved', async () => {
    const refs: Array<unknown> = [
      undefined,
      { get: jest.fn(() => undefined) },
      { get: jest.fn(() => { throw new Error('not registered'); }) },
      { get: jest.fn(() => ({ get: jest.fn(() => ({ effectiveConsent: jest.fn(async () => OK) })) })) },
      { get: jest.fn(() => ({ get: jest.fn(() => { throw new Error('handle lookup failed'); }) })) },
    ];
    for (const ref of refs) {
      const patients = { consentStateRead: jest.fn(async () => TRI_NOROW), effectiveConsentRead: jest.fn(async () => OK) };
      const reads = new ConsentReads(patients as never, ref as never);
      await expect(reads.consentState(INPUT)).rejects.toThrow();
      expect(await readConsentState(reads, INPUT)).toEqual({ state: null, reason: 'PORT_ERROR', version: null, asOfMs: null, withdrawnAtMs: null });
      expect(patients.consentStateRead as jest.Mock).not.toHaveBeenCalled();
      expect(patients.effectiveConsentRead as jest.Mock).not.toHaveBeenCalled();
    }

    const patients = { consentStateRead: jest.fn(async () => TRI_NOROW), effectiveConsentRead: jest.fn(async () => OK) };
    const monolith = await Test.createTestingModule({
      providers: [ConsentReads, { provide: CONSENT_READ_PORT, useExisting: ConsentReads }, { provide: PatientService, useValue: patients }],
    }).compile();
    const viaToken = monolith.get<ConsentReads>(CONSENT_READ_PORT);
    expect(await readConsentState(viaToken, INPUT)).toEqual({ state: null, reason: 'PORT_ERROR', version: null, asOfMs: null, withdrawnAtMs: null });
    expect(patients.consentStateRead as jest.Mock).not.toHaveBeenCalled();
    await monolith.close();

    const consentState = jest.fn(async (_input: unknown): Promise<unknown> => TRI_NOROW);
    const testing = await Test.createTestingModule({
      providers: [ConsentReads, { provide: CONSENT_READ_PORT, useExisting: ConsentReads }, { provide: PatientService, useValue: patients }, { provide: PortClients, useValue: { get: jest.fn(() => ({ consentState })) } }],
    }).compile();
    const viaWired = testing.get<ConsentReads>(CONSENT_READ_PORT);
    expect(await readConsentState(viaWired, INPUT)).toEqual({ state: 'NO_ROW', reason: 'NO_ROW', version: null, asOfMs: Date.parse(ASOF), withdrawnAtMs: null });
    expect(consentState).toHaveBeenCalledWith(INPUT);
    expect(patients.consentStateRead as jest.Mock).not.toHaveBeenCalled();
    await testing.close();
  });

  it('Q-742: consentState unresolved failure is never cached — retries resolution later and caches only the resolved method handle', async () => {
    let currentPorts: unknown;
    const ref = { get: jest.fn(() => currentPorts) };
    const patients = { consentStateRead: jest.fn(async () => TRI_GRANT) };
    const reads = new ConsentReads(patients as never, ref as never);

    expect(await readConsentState(reads, INPUT)).toMatchObject({ state: null, reason: 'PORT_ERROR' });
    expect(patients.consentStateRead as jest.Mock).not.toHaveBeenCalled();

    const consentState = jest.fn(async (_input: unknown): Promise<unknown> => TRI_NOROW)
      .mockResolvedValueOnce(TRI_NOROW)
      .mockResolvedValueOnce({ state: 'GRANTED', version: 'v2', asOf: ASOF });
    const portsGet = jest.fn(() => ({ consentState }));
    currentPorts = { get: portsGet };

    expect(await readConsentState(reads, INPUT)).toMatchObject({ state: 'NO_ROW', reason: 'NO_ROW' });
    expect(await readConsentState(reads, INPUT)).toMatchObject({ state: 'GRANTED', reason: 'GRANTED' });
    expect(portsGet).toHaveBeenCalledTimes(1);
    expect(consentState).toHaveBeenCalledTimes(2);
    expect(patients.consentStateRead as jest.Mock).not.toHaveBeenCalled();
  });
});
