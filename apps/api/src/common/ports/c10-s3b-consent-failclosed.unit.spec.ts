/**
 * Q-309 C10 slice S3b: the 4 Marketplace `ConsentRecord` effective-consent delegate reads move to the `patient-identity` owner read op
 * `effectiveConsent` (backend-components 0.91.0, `CONSENT_PORT`, BC `(createdAt desc, id desc)` order helper family). Port decisions must agree
 * with the owner's `hasConsent` on equal-`createdAt` ties (finding C10-1) and every port failure mode must grant zero consent with no local
 * consent-delegate fallback read. FIXTURE_TESTED, synthetic subjects and rows only; no flag value, DB, network, TEST or LIVE.
 */
import { describe, expect, it, jest } from '@jest/globals';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { ConsentService, createConsentTriStateReadPort } from '@kiorly/platform/patient/patient-public';
import {
  CONSENT_ERROR_CODES,
  CONSENT_PORT,
  ConsentPortError,
  compareConsentRows,
  createConsentReadPort,
  decideConsentFailClosed,
  latestConsentRow,
  type ConsentReadInput,
} from '@kiorly/platform/patient/consent/consent-port';
import { LabOrdersService, claimCodeFor } from '../../diagnostics/lab-orders.service';
import { AttributionService } from '../../growth/attribution/attribution.service';
import { ModelDataService } from '../../growth/attribution-models/model-data.service';
import { AutomationTriggersService } from '../../growth/automation/automation-triggers.service';

const SUB = 'sub-q309-synth';
const PURPOSE_MP = 'MARKETPLACE_PROCESSING';
const PURPOSE_ANALYTICS = 'ANALYTICS_MEASUREMENT';
const TIE_AT = new Date('2027-03-10T12:00:00.000Z');
const NOW_ISO = new Date('2027-03-10T13:00:00.000Z').toISOString();

interface Row { id: string; sub: string; purpose: string; granted: boolean; createdAt: Date; version: string | null }

/** Emulates Prisma `orderBy` including PostgreSQL stable tie behaviour: rows tied on all sort keys keep their input order. */
function sortRows(rows: readonly Row[], orderBy: unknown): Row[] {
  const keys: Array<[string, string]> = Array.isArray(orderBy)
    ? orderBy.flatMap((o) => Object.entries(o as Record<string, string>))
    : orderBy ? Object.entries(orderBy as Record<string, string>) : [];
  return [...rows].sort((a, b) => {
    for (const [k, dir] of keys) {
      const av = k === 'createdAt' ? a.createdAt.getTime() : String((a as unknown as Record<string, unknown>)[k] ?? '');
      const bv = k === 'createdAt' ? b.createdAt.getTime() : String((b as unknown as Record<string, unknown>)[k] ?? '');
      if (av === bv) continue;
      return (av > bv ? 1 : -1) * (dir === 'desc' ? -1 : 1);
    }
    return 0;
  });
}

function consentPrisma(rows: Row[]) {
  const findFirst = jest.fn(async (q: { where?: { sub?: string; purpose?: string }; orderBy?: unknown }) => {
    const m = rows.filter((r) => (q?.where?.sub === undefined || r.sub === q.where.sub) && (q?.where?.purpose === undefined || r.purpose === q.where.purpose));
    return sortRows(m, q?.orderBy)[0] ?? null;
  });
  const findMany = jest.fn(async (q: { where?: { sub?: { in: string[] } | string; purpose?: string }; orderBy?: unknown } = {}) => {
    const sub = q?.where?.sub;
    const m = rows.filter((r) => (sub === undefined || (typeof sub === 'string' ? r.sub === sub : sub.in.includes(r.sub))) && (q?.where?.purpose === undefined || r.purpose === q.where.purpose));
    return sortRows(m, q?.orderBy ?? [{ createdAt: 'asc' }, { id: 'asc' }]);
  });
  return { consentRecord: { findFirst, findMany, create: jest.fn(), update: jest.fn() } };
}

const row = (id: string, granted: boolean, sub = SUB, purpose = PURPOSE_MP, createdAt = TIE_AT): Row => ({ id, sub, purpose, granted, createdAt, version: 'v1' });
const grantAnswer = () => ({ known: true, granted: true, version: 'v1', asOf: NOW_ISO });

type PortStub = { effectiveConsent: jest.Mock };
const portOf = (fn: () => Promise<unknown>): PortStub => ({ effectiveConsent: jest.fn(fn) });
type StatePortStub = { effectiveConsent: jest.Mock; consentState: jest.MockedFunction<(input: { sub: string; purpose: string }) => Promise<unknown>> };
/** Maps a tri-state answer to its pre-PR effectiveConsent equivalent so old consumers still run in red while new consumers use consentState. */
const triToLegacy = (t: unknown): unknown => {
  if (!t || typeof t !== 'object' || Array.isArray(t)) return t;
  const o = t as Record<string, unknown>;
  if (o.state === 'GRANTED') return { known: true, granted: true, version: o.version ?? 'v1', asOf: o.asOf };
  if (o.state === 'NO_GRANT') return { known: true, granted: false, version: o.version ?? null, asOf: o.asOf };
  if (o.state === 'NO_ROW') return { known: true, granted: false, version: null, asOf: o.asOf }; // old effectiveConsent had no NO_ROW and denied
  return t;
};
const triPortOf = (fn: (input: { sub: string; purpose: string }) => Promise<unknown>): StatePortStub => ({ effectiveConsent: jest.fn(async (input: unknown) => triToLegacy(await fn(input as { sub: string; purpose: string }))), consentState: jest.fn(fn) });

const FAIL_CLOSED_CASES: Array<[string, () => Promise<unknown>]> = [
  ['unknown subject', async () => ({ known: false, granted: false, version: null, asOf: NOW_ISO })],
  ['timeout', () => new Promise<never>(() => undefined)],
  ['throw', async () => { throw new Error('synthetic untyped rejection'); }],
  ['malformed answer', async () => ({ granted: true })],
  ['error', async () => { throw new ConsentPortError(CONSENT_ERROR_CODES.SOURCE_UNAVAILABLE); }],
];

const touchRows = () => [
  { id: 't1', kind: 'DIRECT', providerOrgRef: null, occurredAt: new Date(TIE_AT.getTime() - 3_600_000), dwellMs: 1000, linkCode: null },
  { id: 't2', kind: 'DIRECT', providerOrgRef: null, occurredAt: new Date(TIE_AT.getTime() - 1_800_000), dwellMs: 2000, linkCode: null },
];

function labFor(port: PortStub | undefined) {
  const rows = [row('consent-seed', true, SUB, PURPOSE_MP, new Date(TIE_AT.getTime() - 60_000))];
  const prisma = consentPrisma(rows);
  const create = jest.fn(async () => ({ order: { id: 'ord_q309' }, created: true }));
  const svc = new (LabOrdersService as any)(
    prisma, { assertEnabled: jest.fn(async () => undefined) }, {}, {}, {}, {}, {}, { marketOf: async () => 'EG', exists: async () => true }, undefined, port,
  );
  svc.create = create;
  svc.present = (o: unknown) => o;
  return { svc, prisma, create };
}

function attributionFor(port: StatePortStub | undefined) {
  const prisma = {
    ...consentPrisma([row('consent-an', true, SUB, PURPOSE_ANALYTICS, new Date(TIE_AT.getTime() - 60_000))]),
    growthTouchpoint: { findMany: jest.fn(async () => touchRows()) },
    growthAcquisitionSource: { findMany: jest.fn(async () => []) },
  };
  const svc = new (AttributionService as any)(
    prisma, {}, {}, {}, {}, {}, {}, {}, {}, {}, {}, port,
  );
  const policy = { providerTouchWindowDays: 30, patientReferralWindowDays: 30, campaignClickWindowDays: 30 };
  return { svc, prisma, b: { sub: SUB, createdAt: TIE_AT }, policy };
}

function modelDataFor(port: StatePortStub | undefined, touches?: Array<{ id: string; sub: string | null; visitorKey: string | null; occurredAt: Date; kind: string; linkCode: string | null; utmCampaign: string | null }>) {
  const touch = touches ?? [{ id: 't-md-1', sub: SUB, visitorKey: null, occurredAt: new Date(TIE_AT.getTime() - 600_000), kind: 'DIRECT', linkCode: null, utmCampaign: null }];
  const prisma = {
    ...consentPrisma([row('consent-md', true, SUB, PURPOSE_ANALYTICS, new Date(TIE_AT.getTime() - 60_000))]),
    growthCampaign: { findMany: jest.fn(async () => []) },
    growthTouchpoint: { findMany: jest.fn(async () => touch) },
    growthTouchQuarantine: { findMany: jest.fn(async () => []) },
  };
  const svc = new (ModelDataService as any)(prisma, {}, port);
  return { svc, prisma };
}

function automationFor(port: PortStub | undefined) {
  const prisma = {
    ...consentPrisma([row('consent-at', true, SUB, PURPOSE_ANALYTICS, TIE_AT)]),
    lifecycleJourneyDefinition: { findMany: jest.fn(async () => [{ market: 'EG', key: 'consent_j', graph: { nodes: [{ type: 'TRIGGER', event: 'CONSENT_CHANGED' }] } }]) },
  };
  const runner = { enrol: jest.fn(async () => ({ enrolled: true })) };
  const svc = new (AutomationTriggersService as any)(prisma, runner, {}, port);
  return { svc, prisma, runner };
}

describe('Q-309 S3b C10-1 equal-createdAt tie-break: BC port order helper, port decision and hasConsent agree', () => {
  it('C10-1 missing id tie-break: revoke with the larger id wins over an earlier-inserted grant at equal createdAt', async () => {
    const rows = [row('consent-a', true), row('consent-b', false)];
    const prisma = consentPrisma(rows);
    const hasConsent = await new ConsentService(prisma as never, {} as never).hasConsent(SUB, PURPOSE_MP);
    const source = { subjectExists: async () => true, listRows: async () => rows };
    const bcPort = createConsentReadPort(source, { now: () => new Date(NOW_ISO) });
    const bcDecision = await decideConsentFailClosed(bcPort, { sub: SUB, purpose: PURPOSE_MP });

    expect(compareConsentRows(rows[1]!, rows[0]!)).toBeLessThan(0);
    expect(latestConsentRow(rows)?.id).toBe('consent-b');
    expect(hasConsent).toBe(false);
    expect(bcDecision).toMatchObject({ allowed: false, reason: 'NO_GRANT' });

    const port = portOf(() => bcPort.effectiveConsent({ sub: SUB, purpose: PURPOSE_MP }));
    const { svc, prisma: p, create } = labFor(port);
    await expect(svc.intakeExternal('partner_1', { patientRef: claimCodeFor(SUB) })).rejects.toMatchObject({ code: 'PATIENT_CONSENT_REQUIRED' });
    expect(port.effectiveConsent).toHaveBeenCalledWith({ sub: SUB, purpose: PURPOSE_MP });
    expect(p.consentRecord.findFirst).not.toHaveBeenCalled();
    expect(p.consentRecord.findMany).not.toHaveBeenCalled();
    expect(create).not.toHaveBeenCalled();
  });

  it('C10-1 reverse direction: grant with the larger id wins at equal createdAt regardless of row order (port and hasConsent agree)', async () => {
    for (const rows of [[row('consent-a', false), row('consent-b', true)], [row('consent-b', true), row('consent-a', false)]]) {
      const prisma = consentPrisma(rows);
      const hasConsent = await new ConsentService(prisma as never, {} as never).hasConsent(SUB, PURPOSE_MP);
      const bcPort = createConsentReadPort({ subjectExists: async () => true, listRows: async () => rows }, { now: () => new Date(NOW_ISO) });
      const bcDecision = await decideConsentFailClosed(bcPort, { sub: SUB, purpose: PURPOSE_MP });
      expect(latestConsentRow(rows)?.id).toBe('consent-b');
      expect(hasConsent).toBe(true);
      expect(bcDecision).toMatchObject({ allowed: true, reason: 'GRANTED' });

      const port = portOf(() => bcPort.effectiveConsent({ sub: SUB, purpose: PURPOSE_MP }));
      const { svc, prisma: p, create } = labFor(port);
      await svc.intakeExternal('partner_1', { patientRef: claimCodeFor(SUB) });
      expect(port.effectiveConsent).toHaveBeenCalledWith({ sub: SUB, purpose: PURPOSE_MP });
      expect(p.consentRecord.findFirst).not.toHaveBeenCalled();
      expect(create).toHaveBeenCalledTimes(1);
    }
  });

  it('attribution touchesFor overlaps consent tri-state read with touch query and never caches consent answers across calls', async () => {
    let releaseTouch!: (rows: unknown[]) => void;
    const touchGate = new Promise<unknown[]>((resolve) => { releaseTouch = resolve; });
    const port = triPortOf(async () => ({ state: 'GRANTED', version: 'v1', asOf: NOW_ISO }));
    const { svc, prisma } = attributionFor(port);
    const policy = { providerTouchWindowDays: 30, patientReferralWindowDays: 30, campaignClickWindowDays: 30 };
    (prisma.growthTouchpoint.findMany as jest.Mock).mockImplementationOnce(() => touchGate);
    const pending = svc.touchesFor({ sub: SUB, createdAt: TIE_AT }, null, policy, 'EG');
    await new Promise((r) => setImmediate(r));
    expect(port.consentState).toHaveBeenCalledTimes(1);
    releaseTouch(touchRows());
    expect(await pending).toHaveLength(2);
    await svc.touchesFor({ sub: SUB, createdAt: TIE_AT }, null, policy, 'EG');
    expect(port.consentState).toHaveBeenCalledTimes(2);
  });

  it('attribution touchesFor agrees with hasConsent on equal-createdAt ties in both directions and never reads consentRecord', async () => {
    for (const granted of [false, true]) {
      const rows = [row('consent-a', !granted, SUB, PURPOSE_ANALYTICS), row('consent-b', granted, SUB, PURPOSE_ANALYTICS)];
      const hasConsent = await new ConsentService(consentPrisma(rows) as never, {} as never).hasConsent(SUB, PURPOSE_ANALYTICS);
      expect(hasConsent).toBe(granted);
      const bcPort = createConsentTriStateReadPort({ listRows: async () => rows }, { now: () => new Date(NOW_ISO) });
      const port = triPortOf(() => bcPort.consentState({ sub: SUB, purpose: PURPOSE_ANALYTICS }));
      const { svc, prisma, b, policy } = attributionFor(port);
      const got = await svc.touchesFor(b, null, policy, 'EG');
      expect(port.consentState).toHaveBeenCalledWith({ sub: SUB, purpose: PURPOSE_ANALYTICS });
      expect(prisma.consentRecord.findFirst).not.toHaveBeenCalled();
      expect(got.length > 0).toBe(granted);
    }
  });
});

describe('Q-309 S3b 5/5 port fail-closed cases: zero consent granted on error, zero local consent-delegate fallback', () => {
  it.each(FAIL_CLOSED_CASES)('lab-orders intakeExternal: %s refuses with PATIENT_CONSENT_REQUIRED and never reads consentRecord', async (_name, answer) => {
    const port = portOf(answer);
    const { svc, prisma, create } = labFor(port);
    await expect(svc.intakeExternal('partner_1', { patientRef: claimCodeFor(SUB) })).rejects.toMatchObject({ code: 'PATIENT_CONSENT_REQUIRED' });
    expect(port.effectiveConsent).toHaveBeenCalledWith({ sub: SUB, purpose: PURPOSE_MP });
    expect(prisma.consentRecord.findFirst).not.toHaveBeenCalled();
    expect(prisma.consentRecord.findMany).not.toHaveBeenCalled();
    expect(prisma.consentRecord.create).not.toHaveBeenCalled();
    expect(prisma.consentRecord.update).not.toHaveBeenCalled();
    expect(create).not.toHaveBeenCalled();
  }, 15000);

  const PORT_FAILURE_TRI_CASES: Array<[string, () => Promise<unknown>]> = [
    ['timeout', () => new Promise<never>(() => undefined)],
    ['throw', async () => { throw new Error('synthetic untyped rejection'); }],
    ['malformed answer', async () => ({ state: 'BOGUS_STATE', version: null, asOf: NOW_ISO })],
    ['error', async () => { throw new ConsentPortError(CONSENT_ERROR_CODES.SOURCE_UNAVAILABLE); }],
  ];

  it.each(PORT_FAILURE_TRI_CASES)('attribution touchesFor: port failure %s throws CONSENT_READ_UNAVAILABLE (never NO_ROW keep) and never reads consentRecord', async (_name, answer) => {
    const port = triPortOf(answer);
    const { svc, prisma, b, policy } = attributionFor(port);
    await expect(svc.touchesFor(b, null, policy, 'EG')).rejects.toMatchObject({ code: 'CONSENT_READ_UNAVAILABLE' });
    expect(prisma.consentRecord.findFirst).not.toHaveBeenCalled();
    expect(prisma.consentRecord.findMany).not.toHaveBeenCalled();
  }, 15000);

  it.each(PORT_FAILURE_TRI_CASES)('model-data touchesOf: port failure %s THROWS CONSENT_READ_UNAVAILABLE (fails rollup before partial aggregates, never NO_ROW keep) and never reads consentRecord', async (_name, answer) => {
    const port = triPortOf(answer);
    const { svc, prisma } = modelDataFor(port);
    await expect(svc.touchesOf('EG', [SUB], new Date(TIE_AT.getTime() - 3_600_000), TIE_AT)).rejects.toMatchObject({ code: 'CONSENT_READ_UNAVAILABLE' });
    const err = await svc.touchesOf('EG', [SUB], new Date(TIE_AT.getTime() - 3_600_000), TIE_AT).catch((e: unknown) => e);
    expect(String(err?.message ?? '')).not.toContain(SUB);
    expect(prisma.consentRecord.findFirst).not.toHaveBeenCalled();
    expect(prisma.consentRecord.findMany).not.toHaveBeenCalled();
  }, 15000);

  const CUT_MS = Date.UTC(2027, 2, 10, 11, 0, 0);
  const CUT_ISO = new Date(CUT_MS).toISOString();
  const cutTouchRows = () => [
    { id: 't_pre', kind: 'DIRECT', providerOrgRef: null, occurredAt: new Date(CUT_MS - 3600_000), dwellMs: 100, linkCode: null },
    { id: 't_eq_cutoff', kind: 'DIRECT', providerOrgRef: null, occurredAt: new Date(CUT_MS), dwellMs: 100, linkCode: null },
    { id: 't_post', kind: 'DIRECT', providerOrgRef: null, occurredAt: new Date(CUT_MS + 1800_000), dwellMs: 100, linkCode: null },
  ];

  it.each([
    ['explicit withdrawal NO_GRANT', { state: 'NO_GRANT', version: 'v2', asOf: NOW_ISO, rowCreatedAt: CUT_ISO }],
    ['explicit withdrawal NO_GRANT with null version', { state: 'NO_GRANT', version: null, asOf: NOW_ISO, rowCreatedAt: CUT_ISO }],
  ])('Q-693 Option A NO_GRANT cutoff (%s): keeps touches strictly AFTER rowCreatedAt and drops touches AT OR BEFORE cutoff (never asOf) in attribution and model-data', async (_name, ans) => {
    const p1 = triPortOf(async () => ans);
    const att = attributionFor(p1);
    (att.prisma.growthTouchpoint.findMany as jest.Mock).mockImplementation(async () => cutTouchRows());
    const gotAtt = await att.svc.touchesFor(att.b, null, att.policy, 'EG');
    expect(gotAtt.map((t: { id: string }) => t.id)).toEqual(['t_post']);
    expect(p1.consentState).toHaveBeenCalledWith({ sub: SUB, purpose: PURPOSE_ANALYTICS });
    expect(att.prisma.consentRecord.findFirst).not.toHaveBeenCalled();
    expect(att.prisma.consentRecord.findMany).not.toHaveBeenCalled();

    const mdRows = cutTouchRows().map((r) => ({ id: r.id, sub: SUB, visitorKey: null, occurredAt: r.occurredAt, kind: r.kind, linkCode: null, utmCampaign: null }));
    const md = modelDataFor(triPortOf(async () => ans), mdRows);
    const gotMd = await md.svc.touchesOf('EG', [SUB], new Date(CUT_MS - 3600_000 - 1000), TIE_AT);
    expect(gotMd.map((t: { id: string }) => t.id)).toEqual(['t_post']);
    expect(md.prisma.consentRecord.findMany).not.toHaveBeenCalled();
  });

  it('model-data touchesOf: per-subject cutoffs are isolated (two NO_GRANT subjects with different cutoffs plus one NO_ROW subject in one call)', async () => {
    const cutA = Date.UTC(2027, 2, 10, 11, 0, 0), cutB = Date.UTC(2027, 2, 10, 11, 20, 0);
    const touch = (id: string, sub: string, ms: number) => ({ id, sub, visitorKey: null, occurredAt: new Date(ms), kind: 'DIRECT', linkCode: null, utmCampaign: null });
    const all = [
      touch('a1_pre', 'subA', cutA - 600_000), touch('a2_post', 'subA', cutA + 600_000),
      touch('b1_pre', 'subB', cutB - 120_000), touch('b2_post', 'subB', cutB + 120_000),
      touch('c1_keep', 'subC', cutB - 900_000),
    ];
    const port = triPortOf(async ({ sub }) => sub === 'subA'
      ? { state: 'NO_GRANT', version: null, asOf: NOW_ISO, rowCreatedAt: new Date(cutA).toISOString() }
      : sub === 'subB'
        ? { state: 'NO_GRANT', version: null, asOf: NOW_ISO, rowCreatedAt: new Date(cutB).toISOString() }
        : { state: 'NO_ROW', version: null, asOf: NOW_ISO, rowCreatedAt: null });
    const md = modelDataFor(port, all);
    const got = (await md.svc.touchesOf('EG', ['subA', 'subB', 'subC'], new Date(cutA - 3_600_000), TIE_AT)).map((t: { id: string }) => t.id).sort();
    expect(got).toEqual(['a2_post', 'b2_post', 'c1_keep'].sort());
  });

  it('defense in depth: timestamp-less or invalid-rowCreatedAt NO_GRANT answers are rejected as MALFORMED_ANSWER so attribution throws CONSENT_READ_UNAVAILABLE before any decision', async () => {
    for (const bad of [
      { state: 'NO_GRANT', version: 'v1', asOf: NOW_ISO },
      { state: 'NO_GRANT', version: 'v1', asOf: NOW_ISO, rowCreatedAt: null },
      { state: 'NO_GRANT', version: 'v1', asOf: NOW_ISO, rowCreatedAt: '2027-03-10T11:00:00Z' },
    ]) {
      const att = attributionFor(triPortOf(async () => bad));
      await expect(att.svc.touchesFor(att.b, null, att.policy, 'EG')).rejects.toMatchObject({ code: 'CONSENT_READ_UNAVAILABLE' });
      expect(att.prisma.consentRecord.findFirst).not.toHaveBeenCalled();
      expect(att.prisma.consentRecord.findMany).not.toHaveBeenCalled();
    }
  });

  it('Q-693 Option A NO_ROW: subject with zero ANALYTICS_MEASUREMENT rows KEEPS touches in attribution and model-data (pre-PR parity)', async () => {
    const noRow = { state: 'NO_ROW', version: null, asOf: NOW_ISO }; // zero ConsentRecord rows (profile or profileless subject alike)
    const p1 = triPortOf(async () => noRow);
    const att = attributionFor(p1);
    expect(await att.svc.touchesFor(att.b, null, att.policy, 'EG')).toHaveLength(2);
    expect(p1.consentState).toHaveBeenCalledWith({ sub: SUB, purpose: PURPOSE_ANALYTICS });
    expect(att.prisma.consentRecord.findFirst).not.toHaveBeenCalled();
    expect(att.prisma.consentRecord.findMany).not.toHaveBeenCalled();

    const p2 = triPortOf(async () => noRow);
    const md = modelDataFor(p2);
    expect(await md.svc.touchesOf('EG', [SUB], new Date(TIE_AT.getTime() - 3_600_000), TIE_AT)).toHaveLength(1);
    expect(p2.consentState).toHaveBeenCalledWith({ sub: SUB, purpose: PURPOSE_ANALYTICS });
    expect(md.prisma.consentRecord.findMany).not.toHaveBeenCalled();
  });

  it.each(FAIL_CLOSED_CASES)('automation CONSENT_CHANGED: %s enrols nobody and never reads consentRecord', async (_name, answer) => {
    const port = portOf(answer);
    const { svc, prisma, runner } = automationFor(port);
    const out = await svc.scan(new Date(TIE_AT.getTime() + 600_000));
    expect(out.anchors).toBe(0);
    expect(out.enrolled).toBe(0);
    expect(runner.enrol).not.toHaveBeenCalled();
    expect(prisma.consentRecord.findFirst).not.toHaveBeenCalled();
    expect(prisma.consentRecord.findMany).not.toHaveBeenCalled();
  }, 15000);

  it('no consent port wired: zero consent granted on every consumer and no consentRecord delegate read', async () => {
    const lab = labFor(undefined);
    await expect(lab.svc.intakeExternal('partner_1', { patientRef: claimCodeFor(SUB) })).rejects.toMatchObject({ code: 'PATIENT_CONSENT_REQUIRED' });
    expect(lab.prisma.consentRecord.findFirst).not.toHaveBeenCalled();

    const att = attributionFor(undefined);
    await expect(att.svc.touchesFor(att.b, null, att.policy, 'EG')).rejects.toMatchObject({ code: 'CONSENT_READ_UNAVAILABLE' });
    expect(att.prisma.consentRecord.findFirst).not.toHaveBeenCalled();

    const md = modelDataFor(undefined);
    await expect(md.svc.touchesOf('EG', [SUB], new Date(TIE_AT.getTime() - 3_600_000), TIE_AT)).rejects.toMatchObject({ code: 'CONSENT_READ_UNAVAILABLE' });
    expect(md.prisma.consentRecord.findMany).not.toHaveBeenCalled();
  });

  it('positive control: granted, known, well-formed port answers grant consent without reading consentRecord', async () => {
    const lab = labFor(portOf(async () => grantAnswer()));
    await lab.svc.intakeExternal('partner_1', { patientRef: claimCodeFor(SUB) });
    expect(lab.create).toHaveBeenCalledTimes(1);
    expect(lab.prisma.consentRecord.findFirst).not.toHaveBeenCalled();

    const att = attributionFor(triPortOf(async () => ({ state: 'GRANTED', version: 'v1', asOf: NOW_ISO })));
    expect(await att.svc.touchesFor(att.b, null, att.policy, 'EG')).toHaveLength(2);
    expect(att.prisma.consentRecord.findFirst).not.toHaveBeenCalled();

    const md = modelDataFor(triPortOf(async () => ({ state: 'GRANTED', version: 'v1', asOf: NOW_ISO })));
    expect(await md.svc.touchesOf('EG', [SUB], new Date(TIE_AT.getTime() - 3_600_000), TIE_AT)).toHaveLength(1);
    expect(md.prisma.consentRecord.findMany).not.toHaveBeenCalled();
  });
});

describe('Q-309 S3b source pin: the four converted files hold no ConsentRecord delegate call', () => {
  it.each([
    'diagnostics/lab-orders.service.ts',
    'growth/attribution/attribution.service.ts',
    'growth/attribution-models/model-data.service.ts',
    'growth/automation/automation-triggers.service.ts',
  ])('%s has no Prisma consentRecord delegate access', (file) => {
    const text = readFileSync(resolve(__dirname, '../..', file), 'utf8');
    expect(text).not.toMatch(/\b(?:prisma|tx|db|client|trx)\s*\??\.\s*consentRecord\b/);
  });

  it('BC CONSENT_PORT is the patient-identity effectiveConsent read op (3000 ms)', () => {
    const input: ConsentReadInput = { sub: SUB, purpose: PURPOSE_MP };
    expect(input).toEqual({ sub: SUB, purpose: 'MARKETPLACE_PROCESSING' });
    expect(CONSENT_PORT).toEqual({ port: 'patient-identity', op: 'effectiveConsent', mutating: false, timeoutMs: 3000 });
  });
});



describe('Q-693 Option A owner tri-state port parity with listRows-only source (0.100.0 emits rowCreatedAt)', () => {
  it('profileless zero rows NO_ROW keep, orphan grant GRANTED keep, orphan withdrawal cutoff drops <= cutoff and keeps > cutoff', async () => {
    const mk = (rows: Array<Record<string, unknown>>) => createConsentTriStateReadPort({ listRows: async () => rows } as never, { now: () => new Date(NOW_ISO) }).consentState({ sub: SUB, purpose: PURPOSE_ANALYTICS });
    const noRowP = triPortOf(async () => mk([]));
    const att1 = attributionFor(noRowP);
    expect(await att1.svc.touchesFor(att1.b, null, att1.policy, 'EG')).toHaveLength(2);
    const md1 = modelDataFor(triPortOf(async () => mk([])));
    expect(await md1.svc.touchesOf('EG', [SUB], new Date(TIE_AT.getTime() - 3_600_000), TIE_AT)).toHaveLength(1);
    const grantRow = [{ id: 'r1', granted: true, version: 'v1', createdAt: TIE_AT }];
    const attG = attributionFor(triPortOf(async () => mk(grantRow)));
    expect(await attG.svc.touchesFor(attG.b, null, attG.policy, 'EG')).toHaveLength(2);
    const wdCut = new Date(TIE_AT.getTime() - 90 * 60_000); // 10:30Z cutoff: t1 (11:00Z) and t2 (11:30Z) are > cutoff and kept; older touch at 10:20Z dropped
    const wdRow = [{ id: 'r2', granted: false, version: 'v2', createdAt: wdCut }];
    const older = { id: 't_older', kind: 'DIRECT', providerOrgRef: null, occurredAt: new Date(wdCut.getTime() - 10 * 60_000), dwellMs: 100, linkCode: null };
    const att2 = attributionFor(triPortOf(async () => mk(wdRow)));
    (att2.prisma.growthTouchpoint.findMany as jest.Mock).mockImplementation(async () => [...touchRows(), older]);
    expect((await att2.svc.touchesFor(att2.b, null, att2.policy, 'EG')).map((t: { id: string }) => t.id).sort()).toEqual(['t1', 't2']);
    const mdTouches = [...touchRows().map((t) => ({ id: t.id, sub: SUB, visitorKey: null, occurredAt: t.occurredAt, kind: t.kind, linkCode: null, utmCampaign: null })), { id: older.id, sub: SUB, visitorKey: null, occurredAt: older.occurredAt, kind: older.kind, linkCode: null, utmCampaign: null }];
    const md2 = modelDataFor(triPortOf(async () => mk(wdRow)), mdTouches);
    expect((await md2.svc.touchesOf('EG', [SUB], new Date(wdCut.getTime() - 3_600_000), TIE_AT)).map((t: { id: string }) => t.id).sort()).toEqual(['t1', 't2']);
  });
});

describe('CONSENT_CHANGED Option 1 pause (explicit non-parameterised guard so the pause cannot silently flip)', () => {
  it('CONSENT_CHANGED pause: returns zero anchors and zero enrolments even with a PUBLISHED journey and granted answers, and never reads consentRecord', async () => {
    const prisma = {
      ...consentPrisma([row('consent-at', true, SUB, PURPOSE_ANALYTICS, TIE_AT)]),
      lifecycleJourneyDefinition: { findMany: jest.fn(async () => [{ market: 'EG', key: 'consent_j', status: 'PUBLISHED', killedAt: null, graph: { nodes: [{ type: 'TRIGGER', event: 'CONSENT_CHANGED' }] } }]) },
    };
    const runner = { enrol: jest.fn(async () => ({ enrolled: true })) };
    const port = triPortOf(async () => ({ state: 'GRANTED', version: 'v1', asOf: NOW_ISO }));
    const svc = new (AutomationTriggersService as any)(prisma, runner, {}, port);
    const out = await svc.scan(new Date(TIE_AT.getTime() + 600_000));
    expect(out).toEqual({ journeys: 1, anchors: 0, enrolled: 0 });
    expect(prisma.lifecycleJourneyDefinition.findMany as jest.Mock).toHaveBeenCalledWith({ where: { status: 'PUBLISHED', killedAt: null }, select: { market: true, key: true, graph: true } });
    expect(runner.enrol).not.toHaveBeenCalled();
    expect(prisma.consentRecord.findFirst).not.toHaveBeenCalled();
    expect(prisma.consentRecord.findMany).not.toHaveBeenCalled();
  });
});
