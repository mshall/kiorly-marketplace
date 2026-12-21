import { createCtx, TestCtx } from './harness';
import { OutboxService, emitInternalEvent } from '@kiorly/platform/outbox/outbox-public';
import { LifecycleJob } from '../src/growth/lifecycle/lifecycle.job';
import { internalEvents } from './internal-events-assert';

/** G-P1-02: the INTERNAL contract-event emitter. A payload that fails its contract is never written; a duplicate step is written once; rows are delivered (SENT), never dead-lettered. */
describe('G-P1-02 internal contract events', () => {
  let c: TestCtx;
  beforeAll(async () => { c = await createCtx(); });
  afterAll(async () => { await c.close(); });
  beforeEach(async () => { await c.reset(); });

  it('validates, dedupes and delivers', async () => {
    const at = new Date().toISOString();
    expect(await emitInternalEvent(c.prisma, { type: 'FraudCaseOpened', aggregateType: 'FraudCase', aggregateId: 'fc_1', dedupeKey: 'fc_1', data: { caseId: 'fc_1', market: 'EG', surface: 'REWARD', band: 'HIGH', at } })).toBe(true);
    expect(await emitInternalEvent(c.prisma, { type: 'FraudCaseOpened', aggregateType: 'FraudCase', aggregateId: 'fc_1', dedupeKey: 'fc_1', data: { caseId: 'fc_1', market: 'EG', surface: 'REWARD', band: 'HIGH', at } })).toBe(false); // same step
    expect(await emitInternalEvent(c.prisma, { type: 'FraudCaseOpened', aggregateType: 'FraudCase', aggregateId: 'fc_2', dedupeKey: 'fc_2', data: { caseId: 'fc_2', surface: 'NOT_A_SURFACE', at } })).toBe(false); // off-contract: never written
    expect(await emitInternalEvent(c.prisma, { type: 'AssistantConversationEscalated', aggregateType: 'AssistantSession', aggregateId: 's1', dedupeKey: 's1', data: { sessionRef: 's1', reasonCode: 'user request with text', at } })).toBe(false); // free text in a code field
    expect(await c.prisma.outboxEvent.count()).toBe(1);
    const r = await c.get(OutboxService).processBatch();
    expect(r).toMatchObject({ processed: 1, sent: 1, failed: 0, dead: 0 });
  });

  it('LifecycleDecisionRecorded: a finished day becomes one count per journey step and message class (never a person), once', async () => {
    const at = new Date('2027-02-10T09:00:00.000Z');
    const row = (sub: string, step: number, decision: string, messageClass = 'MARKETING', day = at) => ({ id: `lmd_${Math.random().toString(36).slice(2)}`, sub, market: 'EG', journeyKey: 'win_back', step, messageClass, channel: 'PUSH', templateKey: 'tpl', decision, reason: decision === 'SKIP' ? 'QUIET_HOURS' : 'OK', at: day });
    await c.prisma.lifecycleMessageDecision.createMany({ data: [row('sub_a', 1, 'SEND'), row('sub_b', 1, 'SEND'), row('sub_c', 1, 'SKIP'), row('sub_a', 2, 'SKIP', 'TRANSACTIONAL'), row('sub_d', 1, 'SEND', 'MARKETING', new Date('2027-02-11T00:00:01.000Z'))] });
    const job = c.get(LifecycleJob);
    expect(await job.rollupDay('2027-02-10')).toBe(2);
    expect(await job.rollupDay('2027-02-10')).toBe(0); // rerun: nothing twice
    const evs = await internalEvents(c, 'LifecycleDecisionRecorded');
    expect(evs.map((e) => [e.journeyKey, e.step, e.messageClass, e.day, e.sent, e.skipped])).toEqual([['win_back', 1, 'MARKETING', '2027-02-10', 2, 1], ['win_back', 2, 'TRANSACTIONAL', '2027-02-10', 0, 1]]);
  });
});
