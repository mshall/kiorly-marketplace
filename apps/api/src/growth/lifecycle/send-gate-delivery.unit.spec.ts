import { SendGateService, type SendRequest } from './send-gate.service';

// The decision log must say what happened: the notification layer re-checks consent, opt-out and the cap, and may refuse what the gate allowed.
const run = async (status: string, second: 'CAP_DAY' | 'CAP_WEEK' = 'CAP_DAY', opts: { byIdFails?: boolean } = {}) => {
  const written: any[] = [];
  const prisma = { lifecycleMessageDecision: { create: async (a: any) => (written.push(a.data), a.data) } };
  // W1 slice 3: Message status via the comms owner port; byIdFails models an owner read failure after the send.
  const messages = { byDedupeKey: async () => null, byId: opts.byIdFails ? async () => { throw new Error('owner down'); } : async () => ({ status }) };
  const gate = new SendGateService(prisma as never, {} as never, { notify: async () => ['msg_1'] } as never, {} as never, { marketOf: async () => 'EG' } as never, {} as never, {} as never, messages as never);
  jest.spyOn(gate, 'evaluate')
    .mockResolvedValueOnce({ outcome: { decision: 'SEND', reason: 'OK' }, input: {} as never, params: {} })
    .mockResolvedValue({ outcome: { decision: 'SKIP', reason: second }, input: {} as never, params: {} });
  const r = await gate.send({ sub: 's1', def: { key: 'reengagement' }, step: { step: 1, kind: 'REENGAGE_DORMANT', messageClass: 'MARKETING' }, channel: 'PUSH', anchorId: 'a' } as unknown as SendRequest);
  return { outcome: r.outcome, row: written[0] };
};

describe('send gate: the decision follows what the notification layer did', () => {
  it.each([
    ['SENT', 'SEND', 'OK'],
    ['QUEUED', 'SEND', 'OK'],
    ['SKIPPED_FREQUENCY_CAP', 'SKIP', 'CAP_DAY'],
    ['SKIPPED_CONSENT', 'SKIP', 'NO_CONSENT'],
    ['SKIPPED_OPTOUT', 'SKIP', 'CHANNEL_OPTED_OUT'],
  ])('message %s is recorded as %s %s', async (status, decision, reason) => {
    const { outcome, row } = await run(status);
    expect(outcome).toMatchObject({ decision, reason });
    expect(row).toMatchObject({ decision, reason, messageLogId: 'msg_1' });
  });
  it('names the weekly cap when that is the one that is full', async () => {
    expect((await run('SKIPPED_FREQUENCY_CAP', 'CAP_WEEK')).row).toMatchObject({ decision: 'SKIP', reason: 'CAP_WEEK' });
  });
  it('IR 1425Z follow-up: a status read failure after notify keeps the allowed outcome (SEND recorded, budget not undercounted)', async () => {
    const { outcome, row } = await run('SENT', 'CAP_DAY', { byIdFails: true });
    expect(outcome).toMatchObject({ decision: 'SEND', reason: 'OK' });
    expect(row).toMatchObject({ decision: 'SEND', reason: 'OK', messageLogId: 'msg_1' });
  });
});
