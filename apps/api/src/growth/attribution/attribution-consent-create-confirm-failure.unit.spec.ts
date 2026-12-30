/**
 * Q-743 (ORDER `20261230T0143Z` follow-up item 2 of PR 731 review, IR `0139Z`): a clinic booking whose consent tri-state read fails
 * at booking create (`BookingGrowthService.decide`) and again at booking confirm (`BookingGrowthService.forConfirm`) NEVER gets an
 * attribution decision — and no lazy read, repeat confirm, manual correction, or repair job writes one. Real `AttributionService`,
 * real `BookingGrowthService` and real `ConsentReads` adapter wired to a synthetic `PortClients` stub; no DB, network or real data.
 * The healthy-grant control proves the same harness DOES persist a decision when consent succeeds (non-vacuous assertions).
 */
import { describe, expect, it, jest } from '@jest/globals';
import { Logger } from '@nestjs/common';
import { ConsentReads } from '../../common/ports/consent-reads';
import { AttributionService } from './attribution.service';
import { BookingGrowthService } from '../booking/booking-growth.service';
import { ProductDecisionRepairJob } from '../products/product-decision.job';
import { GrowthProductBookingService } from '../products/product-decision.service';
import { toDecisionPolicy } from './policy';
import { GROWTH_DEFAULT_PAYLOADS } from '../config/growth-defaults';

const SUB = 'sub_q743_synth_1';
const T0 = new Date('2027-03-10T10:00:00.000Z');
const ASOF = new Date('2027-03-10T10:05:00.000Z').toISOString();
const CTX = { visitorKey: 'kv_synth_1', lt: undefined };
const POLICY = toDecisionPolicy('ver_q743_1', GROWTH_DEFAULT_PAYLOADS.ATTRIBUTION_POLICY as never);
const PAYLOAD = GROWTH_DEFAULT_PAYLOADS.ATTRIBUTION_POLICY;
const GRANT = { state: 'GRANTED', version: 'v1', asOf: ASOF, withdrawnAt: null };

type FailureMode = 'PORT_REJECT' | 'PORT_SYNC_THROW' | 'MALFORMED_TRI' | 'NO_GRANT_MISSING_CUTOFF' | 'MISSING_CONSENT_PORT' | 'INVALID_SUB';

function harness(mode: FailureMode | 'GRANTED') {
  const rows: Array<Record<string, unknown>> = [];
  const prodRows: Array<Record<string, unknown>> = [];
  const stateImpl = jest.fn(async () => {
    if (mode === 'PORT_REJECT') throw new Error('synthetic owner consent read down');
    if (mode === 'PORT_SYNC_THROW') throw new Error('synthetic sync handle failure');
    if (mode === 'MALFORMED_TRI') return { state: 'UNKNOWN_STATE', asOf: ASOF };
    if (mode === 'NO_GRANT_MISSING_CUTOFF') return { state: 'NO_GRANT', version: null, asOf: ASOF };
    return GRANT;
  });
  const consentState = mode === 'PORT_SYNC_THROW'
    ? Object.defineProperty({}, 'consentState', { get() { throw new Error('synthetic getter failure'); } }) as Record<string, unknown>
    : { consentState: stateImpl };
  const effectiveConsent = jest.fn(async () => ({ known: true, granted: true, version: 'v1', asOf: ASOF }));
  const handle = Object.assign(consentState, { effectiveConsent });
  const ports = { get: jest.fn((_name: string) => handle) };
  const ref = { get: jest.fn(() => ports) };
  const consentReads = new ConsentReads({} as never, ref as never);
  const portArg = mode === 'MISSING_CONSENT_PORT' ? undefined : consentReads;

  const txCreate = jest.fn(async ({ data }: { data: Record<string, unknown> }) => {
    const r = { ...data, id: `gd_q743_${rows.length + 1}`, createdAt: T0 };
    rows.push(r);
    return r;
  });
  const txFindMany = jest.fn(async ({ where }: { where?: { bookingId?: string } } = {}) =>
    rows.filter((r) => where?.bookingId === undefined || r.bookingId === where.bookingId));
  const tx = { growthAttributionDecision: { create: txCreate, findMany: txFindMany }, $executeRaw: jest.fn(async () => 1) };

  const touchRow = { id: 'pt_q743_1', kind: 'PROVIDER_LINK', providerOrgRef: 'org_A', occurredAt: new Date(T0.getTime() - 1_800_000), dwellMs: 1200, linkCode: 'link_q743' };
  const prisma = {
    growthAttributionDecision: {
      create: jest.fn(async () => { throw new Error('unexpected top-level growthAttributionDecision.create outside transaction'); }),
      findFirst: jest.fn(async ({ where }: { where: { bookingId?: string; policyVersionId?: string } }) =>
        rows.find((r) => (where.bookingId === undefined || r.bookingId === where.bookingId) && (where.policyVersionId === undefined || r.policyVersionId === where.policyVersionId)) ?? null),
      findMany: jest.fn(async ({ where }: { where?: { bookingId?: string } } = {}) => rows.filter((r) => where?.bookingId === undefined || r.bookingId === where.bookingId)),
      findUnique: jest.fn(async () => null),
    },
    growthTouchpoint: {
      findMany: jest.fn(async () => [touchRow]),
      findUnique: jest.fn(async () => touchRow),
    },
    growthAcquisitionSource: { findMany: jest.fn(async () => []) },
    growthProductDecision: {
      findFirst: jest.fn(async () => null),
      create: jest.fn(async ({ data }: { data: Record<string, unknown> }) => { prodRows.push(data); return data; }),
    },
    growthContinuityHint: { findUnique: jest.fn(async () => null), upsert: jest.fn(async () => ({})), deleteMany: jest.fn(async () => ({ count: 0 })) },
    auditLog: { create: jest.fn(async () => ({})) },
    $executeRaw: jest.fn(async () => 1),
    $transaction: jest.fn(async (cb: (t: unknown) => unknown) => cb(tx)),
    consentRecord: { findFirst: jest.fn(), findMany: jest.fn(), create: jest.fn(), update: jest.fn() },
  };

  const bookingReads = {
    findUnique: jest.fn(async () => ({
      id: 'bk_q743_1', sub: mode === 'INVALID_SUB' ? '' : SUB, providerId: 'prov_1', clinicId: 'cl_1', clinicianId: 'doc_1',
      tenantId: 'org_A', channel: 'MARKETPLACE', createdAt: T0,
    })),
  };
  const bookingTx = { updateMany: jest.fn(async () => ({ count: 1 })) };
  const outbox = { enqueue: jest.fn(async () => undefined), register: jest.fn() };
  const policies = { decisionPolicy: jest.fn(async () => ({ policy: POLICY, payload: PAYLOAD })) };
  const flags = { isEnabled: jest.fn(async () => true) };
  const fraud = { onDecision: jest.fn(async () => undefined) };
  const links = { confirm: jest.fn(async () => 'KNOWN') };
  const providerReads = { findUnique: jest.fn(async () => ({ tenantId: 'org_A' })) };

  const attribution = new (AttributionService as any)(
    prisma, policies, flags, outbox, {}, fraud, links, providerReads, bookingReads, bookingTx, {}, portArg,
  ) as AttributionService;

  const events = { recordFact: jest.fn(async () => ({})) };
  const revenue = { onBookingCompleted: jest.fn(async () => undefined) };
  const bg = new (BookingGrowthService as any)(attribution, events, prisma, revenue) as BookingGrowthService;

  const providerOwned = {
    pharmacyOrder: { findMany: jest.fn(async () => [{ id: 'po_q743_1', sub: SUB, registrationId: 'reg_1', createdAt: T0 }]) },
    labBooking: { findMany: jest.fn(async () => []) },
    partnerConnection: { findFirst: jest.fn(async () => ({ orgRef: 'org_A' })) },
  };
  const prodSvc = new (GrowthProductBookingService as any)(prisma, flags, policies, attribution, bookingReads, providerOwned) as GrowthProductBookingService;
  const repairJob = new ProductDecisionRepairJob(prodSvc);

  return {
    bg, attribution, repairJob, prisma, tx, txCreate, rows, prodRows, bookingTx, outbox, events,
    effectiveConsent, stateImpl, ports,
    assertZeroDecisionWrites() {
      expect(rows).toHaveLength(0);
      expect(prisma.growthAttributionDecision.create).not.toHaveBeenCalled();
      expect(txCreate).not.toHaveBeenCalled();
      expect(prisma.$transaction).not.toHaveBeenCalled();
      expect(bookingTx.updateMany).not.toHaveBeenCalled();
      expect(outbox.enqueue).not.toHaveBeenCalled();
      expect(prisma.consentRecord.create).not.toHaveBeenCalled();
      expect(prisma.consentRecord.findFirst).not.toHaveBeenCalled();
    },
  };
}

const bookingArg = { id: 'bk_q743_1', dependantId: null, careType: 'CONSULTATION' };

describe('Q-743: booking with failed consent read at create and at confirm never gets an attribution decision (no repair job)', () => {
  it('healthy GRANTED control: create decide persists once and forConfirm returns an acquisition block (non-vacuous harness proof)', async () => {
    const h = harness('GRANTED');
    const created = await h.bg.decide('bk_q743_1', CTX);
    expect(created).toMatchObject({ bookingId: 'bk_q743_1', created: true });
    expect(h.rows).toHaveLength(1);
    const confirm = await h.bg.forConfirm('bk_q743_1', CTX);
    expect(confirm.acquisition).toBeDefined();
    expect(confirm.acquisition?.origin).toBe(created!.origin);
    expect(h.txCreate).toHaveBeenCalledTimes(1);
    expect(h.prisma.consentRecord.findFirst).not.toHaveBeenCalled();
  });

  const failureModes: FailureMode[] = ['PORT_REJECT', 'PORT_SYNC_THROW', 'MALFORMED_TRI', 'NO_GRANT_MISSING_CUTOFF', 'MISSING_CONSENT_PORT', 'INVALID_SUB'];
  it.each(failureModes)('failure mode %s at BOTH create and confirm: soft port returns null and {}, zero decision rows, outbox, link or local consent writes', async (mode) => {
    const spy = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    try {
      const h = harness(mode);
      const atCreate = await h.bg.decide('bk_q743_1', CTX);
      expect(atCreate).toBeNull();
      expect(spy).toHaveBeenCalled(); // loud ERROR log on failed attribution, never silent

      const atConfirm = await h.bg.forConfirm('bk_q743_1', CTX);
      expect(atConfirm).toEqual({});
      expect('acquisition' in atConfirm).toBe(false);
      expect(await h.bg.decide('bk_q743_1', CTX)).toBeNull();
      expect(await h.bg.forConfirm('bk_q743_1', CTX)).toEqual({});

      h.assertZeroDecisionWrites();
      expect(h.effectiveConsent).not.toHaveBeenCalled(); // tri-state read never substitutes effectiveConsent

      // Confirmed fact and lazy acquisition block reads still write no attribution decision.
      await h.bg.fact('BookingConfirmed', bookingArg, 'EG');
      expect(await h.attribution.acquisitionBlock('bk_q743_1')).toBeNull();
      expect(await h.attribution.latest('bk_q743_1')).toBeNull();
      expect(h.rows).toHaveLength(0);
    } finally {
      spy.mockRestore();
    }
  });

  it('no repair job or manual correction creates a booking decision after create+confirm consent failures (or during continuing failure)', async () => {
    const spy = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    try {
      const h = harness('PORT_REJECT');
      await h.bg.decide('bk_q743_1', CTX);
      await h.bg.forConfirm('bk_q743_1', CTX);
      h.assertZeroDecisionWrites();

      // Run the real repair job over a synthetic pending pharmacy order for the same person while consent still fails:
      const res = await h.repairJob.runOnce(24);
      expect(res).toEqual({ scanned: 1, decided: 0, failed: 1 });
      expect(h.prisma.growthProductDecision.create).not.toHaveBeenCalled();
      expect(h.prodRows).toHaveLength(0);
      h.assertZeroDecisionWrites();

      // A super_admin manual correction cannot invent a first decision for an undecided booking.
      const assertNoDecisionPersisted = () => {
        expect(h.rows).toHaveLength(0);
        expect(h.txCreate).not.toHaveBeenCalled();
        expect(h.prisma.growthAttributionDecision.create).not.toHaveBeenCalled();
        expect(h.outbox.enqueue).not.toHaveBeenCalled();
        expect(h.bookingTx.updateMany).not.toHaveBeenCalled();
      };
      await expect(h.attribution.correct({ sub: 'admin_synth', roles: ['super_admin'] }, 'bk_q743_1', { origin: 'UNATTRIBUTED', note: 'q743 synthetic manual attempt' }))
        .rejects.toMatchObject({ code: 'GROWTH_EVIDENCE_NOT_FOUND' });
      assertNoDecisionPersisted();

      // Even with non-super_admin caller it refuses before touching persistence.
      await expect(h.attribution.correct({ sub: 'staff_synth', roles: ['ops_admin'] }, 'bk_q743_1', { origin: 'UNATTRIBUTED', note: 'q743 synthetic forbidden attempt' }))
        .rejects.toMatchObject({ code: 'FORBIDDEN_ROLE' });
      assertNoDecisionPersisted();
    } finally {
      spy.mockRestore();
    }
  });

  it('failure is never converted into NO_ROW or local consentRecord fallback on real ConsentReads (zero consentRecord delegate reads)', async () => {
    const h = harness('PORT_REJECT');
    await h.bg.decide('bk_q743_1', CTX);
    await h.bg.forConfirm('bk_q743_1', CTX);
    // Port resolution happened through PortClients.get('patient-identity'), never local consentRecord reads.
    expect(h.ports.get).toHaveBeenCalledWith('patient-identity');
    expect(h.prisma.consentRecord.findMany).not.toHaveBeenCalled();
    expect(h.prisma.consentRecord.findFirst).not.toHaveBeenCalled();
    expect(h.rows).toHaveLength(0);
  });
});
