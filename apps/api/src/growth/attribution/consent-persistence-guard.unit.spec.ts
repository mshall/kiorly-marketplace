import { describe, expect, it, jest } from '@jest/globals';
import { Logger } from '@nestjs/common';
import { AttributionService } from './attribution.service';
import { GrowthProductBookingService } from '../products/product-decision.service';
import { toDecisionPolicy } from './policy';
import { GROWTH_DEFAULT_PAYLOADS } from '../config/growth-defaults';

const SUB = 'sub-q309-persist-synth';
const TIE_AT = new Date('2027-03-10T12:00:00.000Z');
const NOW_ISO = new Date('2027-03-10T13:00:00.000Z').toISOString();
const POLICY = toDecisionPolicy('ver_q309_1', GROWTH_DEFAULT_PAYLOADS.ATTRIBUTION_POLICY as never);
const PAYLOAD = GROWTH_DEFAULT_PAYLOADS.ATTRIBUTION_POLICY;

type PortStub = { effectiveConsent: jest.Mock; consentState: jest.Mock };
const triFromEffective = (v: unknown): unknown => {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return v;
  const o = v as Record<string, unknown>;
  const keys = Object.keys(o);
  if (keys.length === 4 && typeof o.known === 'boolean' && typeof o.granted === 'boolean' && (o.version === null || typeof o.version === 'string') && typeof o.asOf === 'string') {
    if (!o.known) return { state: 'NO_GRANT', version: null, asOf: o.asOf, rowCreatedAt: TIE_AT.toISOString() };
    if (o.granted) return { state: 'GRANTED', version: o.version, asOf: o.asOf, rowCreatedAt: '2027-03-10T09:00:00.000Z' };
    return { state: 'NO_GRANT', version: o.version, asOf: o.asOf, rowCreatedAt: TIE_AT.toISOString() };
  }
  return v;
};
const portOf = (fn: () => Promise<unknown>): PortStub => ({ effectiveConsent: jest.fn(fn), consentState: jest.fn(async () => triFromEffective(await fn())) });

function bookingHarness(port: PortStub) {
  const persisted: Array<Record<string, unknown>> = [];
  const txCreate = jest.fn(async ({ data }: { data: Record<string, unknown> }) => {
    const r = { ...data, id: `gd_${persisted.length + 1}`, createdAt: TIE_AT };
    persisted.push(r);
    return r;
  });
  const tx = {
    growthAttributionDecision: { create: txCreate },
    $executeRaw: jest.fn(async () => 1),
  };
  const prisma = {
    growthAttributionDecision: {
      findFirst: jest.fn(async ({ where }: { where: { bookingId: string; policyVersionId: string } }) =>
        persisted.find((r) => r.bookingId === where.bookingId && r.policyVersionId === where.policyVersionId) ?? null),
    },
    growthTouchpoint: {
      findMany: jest.fn(async () => [
        { id: 'pt_1', kind: 'PROVIDER_LINK', providerOrgRef: 'org_A', occurredAt: new Date(TIE_AT.getTime() - 3_600_000), dwellMs: 1800, linkCode: 'code_q309' },
      ]),
    },
    growthAcquisitionSource: { findMany: jest.fn(async () => []) },
    $transaction: jest.fn(async (cb: (t: unknown) => unknown) => cb(tx)),
    consentRecord: { findFirst: jest.fn(), findMany: jest.fn(), create: jest.fn(), update: jest.fn() },
  };
  const bookingReads = {
    findUnique: jest.fn(async () => ({
      id: 'bk_q309_1', sub: SUB, providerId: 'prov_1', clinicId: 'cl_1', clinicianId: 'doc_1', tenantId: 'org_A', channel: 'MARKETPLACE', createdAt: TIE_AT,
    })),
  };
  const bookingTx = { updateMany: jest.fn(async () => ({ count: 1 })) };
  const outbox = { enqueue: jest.fn(async () => undefined), register: jest.fn() };
  const policies = { decisionPolicy: jest.fn(async () => ({ policy: POLICY, payload: PAYLOAD })) };
  const flags = { isEnabled: jest.fn(async () => true) };
  const fraud = { onDecision: jest.fn(async () => undefined) };
  const links = { confirm: jest.fn(async () => 'KNOWN') };
  const providerReads = { findUnique: jest.fn(async () => ({ tenantId: 'org_A' })) };
  const svc = new (AttributionService as any)(
    prisma, policies, flags, outbox, {}, fraud, links, providerReads, bookingReads, bookingTx, {}, port,
  );
  return { svc, prisma, tx, txCreate, persisted, bookingTx, outbox, port };
}

function productHarness(attribution: AttributionService, port: PortStub) {
  const prodRows: Array<Record<string, unknown>> = [];
  const create = jest.fn(async ({ data }: { data: Record<string, unknown> }) => {
    const r = { ...data, id: `pd_${prodRows.length + 1}`, createdAt: TIE_AT };
    prodRows.push(r);
    return r;
  });
  const prisma = {
    growthProductDecision: {
      findFirst: jest.fn(async ({ where }: { where?: { factKind?: string; factId?: string; policyVersionId?: string } } = {}) =>
        prodRows.find((r) => r.factKind === where?.factKind && r.factId === where?.factId && r.policyVersionId === where?.policyVersionId) ?? null),
      create,
    },
    growthAcquisitionSource: { findMany: jest.fn(async () => []) },
    growthContinuityHint: { upsert: jest.fn(async () => ({})) },
    outboxEvent: { create: jest.fn(async () => ({})) },
    $executeRaw: jest.fn(async () => 1),
    $transaction: jest.fn(async (cb: (t: unknown) => unknown) => cb(prisma)),
  };
  const flags = { isEnabled: jest.fn(async () => true) };
  const policies = { decisionPolicy: jest.fn(async () => ({ policy: POLICY, payload: PAYLOAD })) };
  const bookingReads = { findUnique: jest.fn(async () => null) };
  const providerOwned = {};
  const psvc = new (GrowthProductBookingService as any)(prisma, flags, policies, attribution, bookingReads, providerOwned, undefined);
  const fact = { product: 'PHARMACY' as const, factKind: 'ORDER' as const, factId: 'fact_q309_1', sub: SUB, orgRef: 'org_A', createdAt: TIE_AT };
  return { psvc, prisma, create, prodRows, fact, port };
}

describe('Q-309 S3b transient consent-read failure: never persisted as a final attribution decision (IR 1226Z / coordinator 1227Z)', () => {
  it('port timeout writes NO decision row, outbox event or booking link; later healthy port call decides and persists once', async () => {
    const port = portOf(() => new Promise<never>(() => undefined));
    const h = bookingHarness(port);
    await expect(h.svc.decideForBooking({ bookingId: 'bk_q309_1' })).rejects.toMatchObject({ code: 'CONSENT_READ_UNAVAILABLE', message: expect.stringContaining('TIMEOUT') });
    expect(h.persisted).toHaveLength(0);
    expect(h.prisma.$transaction).not.toHaveBeenCalled();
    expect(h.txCreate).not.toHaveBeenCalled();
    expect(h.bookingTx.updateMany).not.toHaveBeenCalled();
    expect(h.outbox.enqueue).not.toHaveBeenCalled();

    port.effectiveConsent.mockImplementation(async () => ({ known: true, granted: true, version: 'v1', asOf: NOW_ISO }));
    port.consentState.mockImplementation(async () => ({ state: 'GRANTED', version: 'v1', asOf: NOW_ISO }));
    const d1 = await h.svc.decideForBooking({ bookingId: 'bk_q309_1' });
    expect(d1).toMatchObject({ created: true });
    expect(h.persisted).toHaveLength(1);
    expect(h.bookingTx.updateMany).toHaveBeenCalledTimes(1);
    expect(h.txCreate).toHaveBeenCalledTimes(1);

    const again = await h.svc.decideForBooking({ bookingId: 'bk_q309_1' });
    expect(again).toMatchObject({ id: d1!.id, created: false });
    expect(h.persisted).toHaveLength(1);
    expect(port.effectiveConsent.mock.calls.length + port.consentState.mock.calls.length).toBe(2); // no port read once the decision is already persisted
  }, 10000);

  it('port throw (PORT_ERROR) and malformed answer write nothing and propagate; NO_GRANT and UNKNOWN_SUBJECT may persist without touches', async () => {
    for (const answer of [
      async () => { throw new Error('synthetic consent store unavailable'); },
      async () => ({ granted: true }),
    ]) {
      const h = bookingHarness(portOf(answer));
      await expect(h.svc.decideForBooking({ bookingId: 'bk_q309_1' })).rejects.toMatchObject({ code: 'CONSENT_READ_UNAVAILABLE' });
      expect(h.persisted).toHaveLength(0);
      expect(h.prisma.$transaction).not.toHaveBeenCalled();
    }

    for (const nonGrant of [
      { known: true, granted: false, version: 'v1', asOf: NOW_ISO }, // NO_GRANT
      { known: false, granted: false, version: null, asOf: NOW_ISO }, // UNKNOWN_SUBJECT
    ]) {
      const h = bookingHarness(portOf(async () => nonGrant));
      const d = await h.svc.decideForBooking({ bookingId: 'bk_q309_1' });
      expect(d).toMatchObject({ created: true });
      expect(h.persisted).toHaveLength(1);
      expect(h.persisted[0]!.evidenceTouchIds).toEqual([]);
      expect(h.prisma.consentRecord.findFirst).not.toHaveBeenCalled();
    }
  });

  it('product decision path (touchesOfProduct -> GrowthProductDecision) never persists on port failure and decides on healthy retry', async () => {
    const spy = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    try {
      const port = portOf(async () => { throw new Error('synthetic consent timeout path'); });
      const h = bookingHarness(port);
      const p = productHarness(h.svc, port);

      const r1 = await p.psvc.decide(p.fact);
      expect(r1).toBeNull(); // decide() logs and returns null; throws to repair/lazy retry instead of writing a row
      expect(p.create).not.toHaveBeenCalled();
      expect(p.prodRows).toHaveLength(0);

      port.effectiveConsent.mockImplementation(async () => ({ known: true, granted: true, version: 'v1', asOf: NOW_ISO }));
      port.consentState.mockImplementation(async () => ({ state: 'GRANTED', version: 'v1', asOf: NOW_ISO, rowCreatedAt: '2027-03-10T10:00:00.000Z' }));
      const r2 = await p.psvc.decide(p.fact);
      expect(r2).toMatchObject({ created: true });
      expect(p.prodRows).toHaveLength(1);

      await expect(p.psvc.decideOrThrow(p.fact)).resolves.toMatchObject({ created: false }); // idempotent once persisted
      expect(p.create).toHaveBeenCalledTimes(1);
    } finally {
      spy.mockRestore();
    }
  });


  it('decideForBooking on NO_GRANT applies the withdrawal cutoff: persists without pre-cutoff touches but WITH post-cutoff touch evidence', async () => {
    const cutMs = new Date('2027-03-10T10:30:00.000Z').getTime();
    const cutPort = portOf(async () => ({ state: 'NO_GRANT', version: 'v1', asOf: NOW_ISO, rowCreatedAt: new Date(cutMs).toISOString() }));
    const after = bookingHarness(cutPort);
    const dAfter = await after.svc.decideForBooking({ bookingId: 'bk_q309_1' });
    expect(dAfter).toMatchObject({ created: true });
    expect(after.persisted[0]!.evidenceTouchIds).toEqual(['pt_1']);

    const cutAfterTouchMs = new Date('2027-03-10T11:30:00.000Z').getTime();
    const beforePort = portOf(async () => ({ state: 'NO_GRANT', version: 'v1', asOf: NOW_ISO, rowCreatedAt: new Date(cutAfterTouchMs).toISOString() }));
    const before = bookingHarness(beforePort);
    const dBefore = await before.svc.decideForBooking({ bookingId: 'bk_q309_1' });
    expect(dBefore).toMatchObject({ created: true });
    expect(before.persisted[0]!.evidenceTouchIds).toEqual([]);
  });
});
