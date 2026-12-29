/**
 * Q-309 C10 slice S3b: `ConsentReads` DI adapter (PortClients `patient-identity.effectiveConsent` when `ServicePortsModule` is mounted, SHARED owner
 * `PatientService.effectiveConsentRead` otherwise) and consumer fail-closed decision parity with BC `decideConsentFailClosed` and `CONSENT_PORT`.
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
import { CONSENT_READ_PORT, CONSENT_READ_TIMEOUT_MS, ConsentReads, decideConsentReadFailClosed, readConsentAllowed } from './consent-reads';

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

describe('ConsentReads DI adapter: patient-identity.effectiveConsent via PortClients or monolith owner fallback, never local Prisma', () => {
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

  it('falls back to owner PatientService.effectiveConsentRead (not a Prisma delegate) when PortClients is absent or lookup throws', async () => {
    for (const ref of [{ get: jest.fn(() => undefined) }, { get: jest.fn(() => { throw new Error('not registered'); }) }]) {
      const patients = { effectiveConsentRead: jest.fn(async () => ({ known: true, granted: false, version: null, asOf: ASOF })) };
      const reads = new ConsentReads(patients as never, ref as never);
      const d = await readConsentAllowed(reads, INPUT);
      expect(d).toMatchObject({ allowed: false, reason: 'NO_GRANT' });
      expect(patients.effectiveConsentRead as jest.Mock).toHaveBeenCalledWith(INPUT);
    }
  });

  it('Nest container resolves ConsentReads and CONSENT_READ_PORT binding from module providers', async () => {
    const patients = { effectiveConsentRead: jest.fn(async () => OK) };
    const testing = await Test.createTestingModule({
      providers: [ConsentReads, { provide: CONSENT_READ_PORT, useExisting: ConsentReads }, { provide: PatientService, useValue: patients }],
    }).compile();
    const viaToken = testing.get<ConsentReads>(CONSENT_READ_PORT);
    expect(viaToken).toBe(testing.get(ConsentReads));
    expect(await viaToken.effectiveConsent(INPUT)).toEqual(OK);
    await testing.close();
  });
});
