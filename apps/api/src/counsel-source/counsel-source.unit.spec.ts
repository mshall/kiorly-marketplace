import 'reflect-metadata';
import { Global, Inject, Injectable, Module, Optional } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { DataClients } from '@kiorly/platform/prisma/data-split/data-clients';
import {
  COUNSEL_RECORD_SOURCE, EXPECTED_COUNSEL_SOURCE_KINDS, ReplicaCounselRecordSource, assertCounselBoot, isCounselSourceShape,
  COUNSEL_KIND, COUNSEL_MAX_AGE_MS,
} from '@kiorly/platform/commissions/commission-policy-public';
import { COUNSEL_SOURCE_FLAG, buildCounselSource, isCounselSourceFlagOn, replicaSnapshotReader, type ReplicaRecordDelegate } from './counsel-source-public';
import { CounselSourceModule } from './counsel-source.module';

/** Fixture-only: value-blind (no counsel value is set here; the record body is an opaque marker). */
const NOW = new Date('2027-01-01T09:00:00Z');
const snap = (market: string) => ({ market, asOf: NOW.toISOString(), rows: [{ version: 1, status: 'ACTIVE', effectiveFrom: '2026-12-01T00:00:00.000Z', effectiveTo: null, record: { marker: 'opaque' } }] });
const delegateOf = (row: Awaited<ReturnType<ReplicaRecordDelegate['findUnique']>> | Error): ReplicaRecordDelegate => ({
  findUnique: async () => { if (row instanceof Error) throw row; return row; },
});

describe('counsel source flag (default OFF)', () => {
  it('is on only for the exact string true', () => {
    expect(isCounselSourceFlagOn({})).toBe(false);
    for (const v of ['', 'TRUE', '1', 'yes', 'on', ' true', 'false']) expect(isCounselSourceFlagOn({ [COUNSEL_SOURCE_FLAG]: v })).toBe(false);
    expect(isCounselSourceFlagOn({ [COUNSEL_SOURCE_FLAG]: 'true' })).toBe(true);
  });
});

describe('CounselSourceModule', () => {
  it('registers NOTHING by default (token stays unbound, exactly as before)', () => {
    for (const env of [{}, { [COUNSEL_SOURCE_FLAG]: 'false' }]) {
      const m = CounselSourceModule.register(env);
      expect(m.providers ?? []).toEqual([]);
      expect(m.exports ?? []).toEqual([]);
    }
  });
  it('with the flag on, provides and exports COUNSEL_RECORD_SOURCE only', () => {
    const m = CounselSourceModule.register({ [COUNSEL_SOURCE_FLAG]: 'true' });
    expect(m.providers).toHaveLength(1);
    expect((m.providers![0] as { provide: unknown }).provide).toBe(COUNSEL_RECORD_SOURCE);
    expect(m.exports).toEqual([COUNSEL_RECORD_SOURCE]);
  });
  it('is global: a consumer in another module injects the bound token (flag on) and gets undefined when off', async () => {
    @Global() @Module({ providers: [{ provide: DataClients, useValue: { platform: { replicaRecord: delegateOf(null) } } }], exports: [DataClients] }) class FakeClients {}
    @Injectable() class Consumer { constructor(@Optional() @Inject(COUNSEL_RECORD_SOURCE) readonly source?: unknown) {} }
    @Module({ providers: [Consumer], exports: [Consumer] }) class Other {}
    const build = async (env: NodeJS.ProcessEnv) => {
      const mod = await Test.createTestingModule({ imports: [FakeClients, CounselSourceModule.register(env), Other] }).compile();
      return mod.get(Consumer).source;
    };
    expect(await build({ [COUNSEL_SOURCE_FLAG]: 'true' })).toBeInstanceOf(ReplicaCounselRecordSource);
    expect(await build({})).toBeUndefined();
  });
  it('the factory builds a REPLICA source over the PLATFORM client', async () => {
    const m = CounselSourceModule.register({ [COUNSEL_SOURCE_FLAG]: 'true' });
    const factory = (m.providers![0] as { useFactory: (c: unknown) => unknown }).useFactory;
    const src = factory({ platform: { replicaRecord: delegateOf(null) } });
    expect(src).toBeInstanceOf(ReplicaCounselRecordSource);
    expect(isCounselSourceShape(src)).toBe(true);
    expect(EXPECTED_COUNSEL_SOURCE_KINDS).toContain((src as { sourceKind: string }).sourceKind);
  });
});

describe('boot assertion with the bound source', () => {
  const routeGate = { blockedReason: async () => null } as never;
  const source = () => buildCounselSource({ platform: { replicaRecord: delegateOf(null) } } as never);
  it('real mode refuses boot with no source, accepts the bound REPLICA source', () => {
    expect(() => assertCounselBoot({ real: true, routeGate, source: undefined })).toThrow(/Refusing to boot/);
    expect(() => assertCounselBoot({ real: true, routeGate, source: source() })).not.toThrow();
  });
  it('real mode still refuses with no route gate even when the source is bound', () => {
    expect(() => assertCounselBoot({ real: true, routeGate: undefined, source: source() })).toThrow(/Refusing to boot/);
  });
});

describe('replicaSnapshotReader and the bound source (fixture, no database)', () => {
  const at = new Date(NOW.getTime() + 60_000);
  const make = (row: Parameters<typeof delegateOf>[0], now = NOW) => new ReplicaCounselRecordSource(replicaSnapshotReader(delegateOf(row)), { now: () => now });
  const fresh = { payload: snap('EG'), version: BigInt(5), deleted: false, updatedAt: NOW };

  it('asks for the model/recordId key and maps version to a number with updatedAt kept', async () => {
    let seen: unknown;
    const r = await replicaSnapshotReader({ findUnique: async (a) => { seen = a; return fresh; } })('CommissionCounselSignoff', 'EG');
    expect(seen).toEqual({ where: { model_recordId: { model: 'CommissionCounselSignoff', recordId: 'EG' } } });
    expect(r).toEqual({ data: fresh.payload, version: 5, updatedAt: NOW });
  });
  it('no row and a deleted row both read as no row (OK with null, the NOT_REVIEWED default applies on the caller)', async () => {
    expect(await make(null).read(COUNSEL_KIND, 'EG', at)).toEqual({ state: 'OK', row: null });
    expect(await make({ ...fresh, deleted: true }).read(COUNSEL_KIND, 'EG', at)).toEqual({ state: 'OK', row: null });
  });
  it('a fresh valid snapshot reads OK with the row in force', async () => {
    const r = await make(fresh).read(COUNSEL_KIND, 'EG', at);
    expect(r).toMatchObject({ state: 'OK', row: { version: 1 } });
  });
  it('closed side: read error, stale, missing timestamp, market mismatch are UNAVAILABLE', async () => {
    expect(await make(new Error('db down')).read(COUNSEL_KIND, 'EG', at)).toEqual({ state: 'UNAVAILABLE', cause: 'READ_ERROR' });
    const later = new Date(NOW.getTime() + COUNSEL_MAX_AGE_MS + 1);
    expect(await make(fresh, later).read(COUNSEL_KIND, 'EG', at)).toEqual({ state: 'UNAVAILABLE', cause: 'STALE' });
    expect(await make({ ...fresh, updatedAt: null }).read(COUNSEL_KIND, 'EG', at)).toEqual({ state: 'UNAVAILABLE', cause: 'NO_TIMESTAMP' });
    expect(await make({ ...fresh, payload: snap('AE') }).read(COUNSEL_KIND, 'EG', at)).toEqual({ state: 'UNAVAILABLE', cause: 'MARKET_MISMATCH' });
  });
});
