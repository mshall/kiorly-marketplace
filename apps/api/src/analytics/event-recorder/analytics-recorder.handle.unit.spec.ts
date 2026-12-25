import { Prisma } from '@kiorly/prisma-client';
import { SERVICE_HANDLE_EXPOSURE } from '@kiorly/platform/service-ports/owner-port-catalogue';
import { SVC } from '@kiorly/platform/common/ports/service-handles';
import { FLAG_CATALOGUE } from '@kiorly/platform/control-plane/flag-catalogue';
import { json, eventDataSchema } from '../../served-handles/d09-contract';
import { AnalyticsAggregateHandle } from '../owner-reads/analytics-aggregate.handle';
import { ANALYTICS_EVENT_DELIVERY_FLAG, AnalyticsRecorderHandle } from './analytics-recorder.handle';
import { RECORDER_ALLOWED_KEYS, RECORDER_EVENT_NAMES, RECORDER_FUTURE_SKEW_MS, RECORDER_PAST_MAX_MS, eventKeyDigest, parseAnalyticsEvent, storedTimestamp } from './analytics-event-parse';

/**
 * W418, contract analytics.event.v1 (write half). The marketplace recorder behind SVC.analyticsRecorder: idempotent by eventKey, closed classified set (G01 S12 R006), tenant (market) scoped, kill switch.
 * Seeded synthetic data only; the database is an in-memory double with the same unique-index behaviour (P2002) as the migration's index. The real index is exercised in test/analytics-event-recorder.int.spec.ts.
 */
type Row = { id: number; name: string; eventKey: string | null; market: string; specialtyCode: string | null; providerId: string | null; code: string | null; district: string | null; careType: string | null; serviceLocation: string | null; createdAt: Date };
function fakeDb() {
  const rows: Row[] = []; let seq = 0;
  const analyticsEvent = {
    create: jest.fn(async ({ data }: { data: Omit<Row, 'id'> }) => {
      if (data.eventKey && rows.some((r) => r.eventKey === data.eventKey)) throw new Prisma.PrismaClientKnownRequestError('Unique constraint failed', { code: 'P2002', clientVersion: 'test' });
      const r = { id: ++seq, ...data } as Row; rows.push(r); return r;
    }),
    findUnique: jest.fn(async ({ where }: { where: { eventKey: string } }) => rows.find((r) => r.eventKey === where.eventKey) ?? null),
    groupBy: jest.fn(async (q: any) => {
      const w = q.where; const m = new Map<string, any>();
      for (const r of rows) {
        if (r.createdAt < w.createdAt.gte || r.createdAt >= w.createdAt.lt || !w.name.in.includes(r.name) || (w.market && !w.market.in.includes(r.market))) continue;
        const k = `${r.name}|${r.careType}|${r.serviceLocation}`; const g = m.get(k) ?? { name: r.name, careType: r.careType, serviceLocation: r.serviceLocation, _count: { _all: 0 } }; g._count._all++; m.set(k, g);
      }
      return [...m.values()];
    }),
  };
  return { rows, prisma: { analyticsEvent } as never, analyticsEvent };
}
const flagsOn = (off: string[] = []) => ({ isEnabled: jest.fn(async (key: string, ctx: { market?: string }) => !(key === ANALYTICS_EVENT_DELIVERY_FLAG && off.includes(ctx.market ?? ''))) }) as never;
const NOW = new Date();
const iso = (msAgo: number) => new Date(NOW.getTime() - msAgo).toISOString();
const ev = (o: Record<string, unknown> = {}) => ({ eventKey: 'booking_confirmed:synthetic-booking-0001', action: 'booking_confirmed', market: 'EG', occurredAt: iso(60_000), providerId: 'prv_synthetic01', careType: 'DOCTORS', serviceLocation: 'IN_CLINIC', ...o });
const mk = (off: string[] = []) => { const db = fakeDb(); return { ...db, h: new AnalyticsRecorderHandle(db.prisma, flagsOn(off)), agg: new AnalyticsAggregateHandle(db.prisma) }; };
const since = () => new Date(NOW.getTime() - 7 * 86_400_000).toISOString();
const invalid = { status: 400, response: expect.objectContaining({ code: 'ANALYTICS_EVENT_INVALID' }) };

describe('analyticsRecorder.record: idempotent write that feeds analyticsAggregate', () => {
  it('records a new event and the aggregate count moves by one', async () => {
    const { h, agg } = mk();
    await expect(h.record(ev())).resolves.toEqual({ outcome: 'RECORDED' });
    const a = await agg.aggregate({ since: since(), names: ['booking_confirmed'] });
    expect(a.totals).toEqual([{ name: 'booking_confirmed', count: 1 }]);
    expect(a.groups).toEqual([{ name: 'booking_confirmed', careType: 'DOCTORS', serviceLocation: 'IN_CLINIC', count: 1 }]);
  });

  it('duplicate delivery counts once: sequential, repeated and concurrent redelivery of one eventKey store a single row', async () => {
    const { h, agg, rows } = mk();
    const outcomes = [await h.record(ev()), await h.record(ev()), ...(await Promise.all([h.record(ev()), h.record(ev()), h.record(ev())]))].map((o) => o.outcome);
    expect(outcomes.filter((o) => o === 'RECORDED')).toHaveLength(1);
    expect(outcomes.filter((o) => o === 'DUPLICATE')).toHaveLength(4);
    expect(rows).toHaveLength(1);
    expect((await agg.aggregate({ since: since(), names: ['booking_confirmed'] })).totals).toEqual([{ name: 'booking_confirmed', count: 1 }]);
  });

  it('two different events are two counts (the key, not the action, is the identity)', async () => {
    const { h, rows } = mk();
    await h.record(ev({ eventKey: 'booking_confirmed:synthetic-booking-0001' })); await h.record(ev({ eventKey: 'booking_confirmed:synthetic-booking-0002' }));
    expect(rows).toHaveLength(2);
  });

  it('out of order delivery: every arrival order of the same events gives the same aggregate, and a late event lands in its own window', async () => {
    const events = [ev({ eventKey: 'results_viewed:synthetic-a0000001', action: 'results_viewed', occurredAt: iso(5 * 86_400_000) }), ev({ eventKey: 'results_viewed:synthetic-b0000002', action: 'results_viewed', occurredAt: iso(3_600_000) }), ev({ eventKey: 'no_show:synthetic-c00000003', action: 'no_show', occurredAt: iso(120_000) })];
    const orders = [[0, 1, 2], [2, 1, 0], [1, 2, 0], [1, 0, 2], [0, 2, 1], [2, 0, 1]];
    const answers: string[] = [];
    for (const order of orders) {
      const { h, agg } = mk();
      for (const i of order) await h.record(events[i]);
      const a = await agg.aggregate({ since: since(), names: ['results_viewed', 'no_show'] });
      answers.push(JSON.stringify({ totals: a.totals, groups: a.groups }));
    }
    expect(new Set(answers).size).toBe(1);
    expect(JSON.parse(answers[0]).totals).toEqual([{ name: 'no_show', count: 1 }, { name: 'results_viewed', count: 2 }]);
    const { h, agg } = mk(); for (const e of events) await h.record(e);
    const lastDay = await agg.aggregate({ since: new Date(NOW.getTime() - 86_400_000).toISOString(), names: ['results_viewed'] });
    expect(lastDay.totals).toEqual([{ name: 'results_viewed', count: 1 }]); // the five-day-old event is outside the last-day window even if it arrived just now
  });

  it('tenant mismatch is refused: an eventKey already recorded for one market cannot be re-delivered for another, and nothing is stored', async () => {
    const { h, rows } = mk();
    await h.record(ev({ market: 'EG' }));
    await expect(h.record(ev({ market: 'AE' }))).rejects.toMatchObject({ status: 409, response: expect.objectContaining({ code: 'ANALYTICS_EVENT_TENANT_MISMATCH' }) });
    expect(rows).toHaveLength(1); expect(rows[0].market).toBe('EG');
    await expect(h.record(ev({ market: 'EG' }))).resolves.toEqual({ outcome: 'DUPLICATE' }); // the owning market still replays
  });

  it('the aggregate stays market scoped: an event of one market never counts for another', async () => {
    const { h, agg } = mk();
    await h.record(ev({ market: 'EG', eventKey: 'booking_confirmed:synthetic-eg000001' })); await h.record(ev({ market: 'AE', eventKey: 'booking_confirmed:synthetic-ae000001' }));
    expect((await agg.aggregate({ since: since(), markets: ['EG'], names: ['booking_confirmed'] })).totals).toEqual([{ name: 'booking_confirmed', count: 1 }]);
    expect((await agg.aggregate({ since: since(), markets: ['AE', 'EG'], names: ['booking_confirmed'] })).totals).toEqual([{ name: 'booking_confirmed', count: 2 }]);
  });

  it('kill switch OFF acknowledges and stores nothing, per market; a market still ON records', async () => {
    const { h, rows } = mk(['EG']);
    await expect(h.record(ev({ market: 'EG' }))).resolves.toEqual({ outcome: 'DISABLED' });
    expect(rows).toHaveLength(0);
    await expect(h.record(ev({ market: 'AE', eventKey: 'booking_confirmed:synthetic-ae000001' }))).resolves.toEqual({ outcome: 'RECORDED' });
    expect(rows).toHaveLength(1);
  });

  it('a poison event is refused BEFORE the switch and the database, so the provider outbox dead-letters it', async () => {
    const { h, analyticsEvent } = mk(['EG']);
    await expect(h.record({ ...ev(), patientName: 'Synthetic Person' } as never)).rejects.toMatchObject(invalid);
    expect(analyticsEvent.create).not.toHaveBeenCalled();
  });

  it('a database failure propagates (the signed port answers a typed 503 and the provider retries); it is never reported as a duplicate', async () => {
    const { h, analyticsEvent } = mk();
    analyticsEvent.create.mockRejectedValueOnce(new Error('connection refused'));
    await expect(h.record(ev())).rejects.toThrow('connection refused');
  });

  it('a Prisma error that is not the unique-index clash (connection lost, timeout) is never reported as a duplicate', async () => {
    for (const code of ['P1001', 'P2024', 'P2003']) {
      const { h, analyticsEvent } = mk();
      analyticsEvent.create.mockRejectedValueOnce(new Prisma.PrismaClientKnownRequestError('synthetic database fault', { code, clientVersion: 'test' }));
      await expect(h.record(ev())).rejects.toMatchObject({ code });
    }
  });

  it('stores only the closed set: no producer key, no booking id and no free text in the row', async () => {
    const { h, rows } = mk();
    await h.record(ev({ specialtyCode: 'cardiology', code: 'SLOT_TAKEN', district: 'maadi' }));
    const r = rows[0];
    expect(Object.keys(r).sort()).toEqual(['careType', 'code', 'createdAt', 'district', 'eventKey', 'id', 'market', 'name', 'providerId', 'serviceLocation', 'specialtyCode']);
    expect(r.eventKey).toBe(eventKeyDigest('booking_confirmed:synthetic-booking-0001'));
    expect(r.eventKey).toMatch(/^[0-9a-f]{64}$/);
    expect(JSON.stringify(r)).not.toContain('synthetic-booking-0001');
  });
});

describe('parseAnalyticsEvent: the closed classified set (poison payloads)', () => {
  const POISON: Array<[string, unknown]> = [
    ['not an object', 'text'], ['an array', []], ['null', null],
    ['unknown action', ev({ action: 'patient_diagnosed' })], ['missing action', ev({ action: undefined })],
    ['extra key patientName', { ...ev(), patientName: 'Synthetic Person' }], ['extra key phone', { ...ev(), phone: '+201000000001' }], ['extra key sub', { ...ev(), sub: 'user-1' }], ['extra key notes', { ...ev(), notes: 'free text' }],
    ['missing eventKey', ev({ eventKey: undefined })], ['short eventKey', ev({ eventKey: 'abc' })], ['eventKey with spaces', ev({ eventKey: 'booking confirmed 0001' })], ['long eventKey', ev({ eventKey: 'a'.repeat(129) })],
    ['lowercase market', ev({ market: 'eg' })], ['three letter market', ev({ market: 'EGY' })], ['missing market', ev({ market: undefined })],
    ['bad occurredAt', ev({ occurredAt: 'yesterday' })], ['numeric occurredAt', ev({ occurredAt: 1_700_000_000 })],
    ['careType outside the list', ev({ careType: 'SURGERY' })], ['serviceLocation outside the list', ev({ serviceLocation: 'ROOFTOP' })],
    ['district is an address', ev({ district: '12 Synthetic Street, Cairo' })], ['district with uppercase', ev({ district: 'Maadi' })],
    ['code is free text', ev({ code: 'synthetic diagnosis text' })], ['code looks like a phone number', ev({ code: '01000000001' })], ['code looks like a national id', ev({ code: '29001011234567' })],
    ['specialtyCode is an email', ev({ specialtyCode: 'synthetic.person@example.test' })], ['providerId too long', ev({ providerId: 'p'.repeat(65) })],
    ['number where a token belongs', ev({ code: 12 })], ['aggregateId not a string', ev({ aggregateId: 5 })],
  ];
  it.each(POISON)('refuses %s with a typed 400', (_n, payload) => { expect(() => parseAnalyticsEvent(payload)).toThrow(expect.objectContaining(invalid)); });

  it('accepts the outbox mirror fields and ignores them', () => {
    const p = parseAnalyticsEvent(ev({ aggregateType: 'AnalyticsEvent', aggregateId: 'booking_confirmed:synthetic-booking-0001' }));
    expect(Object.keys(p)).not.toContain('aggregateType'); expect(p.action).toBe('booking_confirmed');
  });

  it('timestamp clamp: a plausible claim is kept, a far-future or older-than-a-window claim becomes the arrival time', () => {
    const now = new Date('2027-03-04T12:00:00.000Z');
    const keep = new Date(now.getTime() - 3_600_000); expect(storedTimestamp(keep, now)).toBe(keep);
    const soon = new Date(now.getTime() + RECORDER_FUTURE_SKEW_MS); expect(storedTimestamp(soon, now)).toBe(soon);
    expect(storedTimestamp(new Date(now.getTime() + RECORDER_FUTURE_SKEW_MS + 1), now)).toBe(now);
    expect(storedTimestamp(new Date(now.getTime() - RECORDER_PAST_MAX_MS - 1), now)).toBe(now);
  });
});

describe('contract: the contract example against the marketplace parser, closed sets against the schema', () => {
  const schema = eventDataSchema('analytics.event.recorded.v1.schema.json');
  const fixtures = [json('events/examples/analytics.event.recorded.v1.example.json')];

  it('the contract schema accepts the contract example, and the marketplace parser accepts the same data', () => {
    for (const f of fixtures) {
      const data = f.data ?? f;
      expect(schema.validate(data)).toEqual({ ok: true, errors: [] });
      expect(() => parseAnalyticsEvent(data)).not.toThrow();
    }
  });
  it('the marketplace key set equals the contract key set (no extra key accepted, none dropped)', () => {
    expect([...RECORDER_ALLOWED_KEYS].sort()).toEqual(Object.keys(schema.raw.properties).sort());
    expect(schema.raw.additionalProperties).toBe(false);
    expect([...schema.raw.required].sort()).toEqual(['action', 'eventKey', 'market', 'occurredAt']);
  });
  it('the marketplace action list equals the contract action enum', () => { expect([...RECORDER_EVENT_NAMES]).toEqual(schema.raw.properties.action.enum); });
  it('every action of the contract enum is recorded, and the schema and the parser agree on a matrix of refused values', () => {
    for (const action of schema.raw.properties.action.enum!) {
      const d = ev({ action, eventKey: `${action}:synthetic-0001` }); expect(schema.validate(d).ok).toBe(true); expect(() => parseAnalyticsEvent(d)).not.toThrow();
    }
    for (const bad of [ev({ action: 'nope' }), ev({ market: 'eg' }), ev({ careType: 'X' }), ev({ serviceLocation: 'X' }), ev({ district: 'A B' }), ev({ eventKey: 'short' }), { ...ev(), extra: 1 }]) {
      expect(schema.validate(bad).ok).toBe(false); expect(() => parseAnalyticsEvent(bad)).toThrow();
    }
  });
});

describe('wiring: signed port exposure and the kill switch flag', () => {
  it('SVC.analyticsRecorder is exposed as one strict marketplace command and the recorder implements it', () => {
    const ex = SERVICE_HANDLE_EXPOSURE.analyticsRecorder;
    expect(ex).toMatchObject({ zone: 'MARKETPLACE', read: [], command: ['record'] });
    expect(typeof (SVC as Record<string, unknown>).analyticsRecorder).toBe('symbol');
    expect(typeof AnalyticsRecorderHandle.prototype.record).toBe('function');
  });
  it('the kill switch is a catalogued default-ON Kiorly Module flag with no launch lock or gate', () => {
    const f = FLAG_CATALOGUE.find((x) => x.key === ANALYTICS_EVENT_DELIVERY_FLAG);
    expect(f).toMatchObject({ product: 'kiorly', class: 'MODULE' }); expect(f!.launchLocked).toBeFalsy(); expect(f!.gateIds ?? []).toEqual([]);
  });
});
