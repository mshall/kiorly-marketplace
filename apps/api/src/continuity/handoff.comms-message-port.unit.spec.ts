import { HandoffService } from './handoff.service';

/** W1 slice 3 (Q-677): the lab-result notification evidence and replay of a failed notification go through the comms owner port, scoped to the order's subject. */
const NOW = new Date('2027-03-10T12:00:00.000Z');
const ISSUED = new Date('2027-03-10T11:00:00.000Z');
const CONTINUITY = 'continuity.handoff';

function harness(port: Record<string, unknown>) {
  const audit: Array<Record<string, unknown>> = [];
  const prisma: any = {
    sharedRecord: { findUnique: jest.fn(async () => ({ id: 'rec1', status: 'ACTIVE', verifyStatus: 'OK', reportVersion: 2, signedAt: new Date('2027-03-10T11:10:00.000Z'), updatedAt: NOW })) },
    handoffEventLog: { findMany: jest.fn(async () => []) },
    continuityException: { findUnique: jest.fn(async () => ({ id: 'x1', kind: 'NOTIFICATION_FAILED', ref: 'lab:lo1', version: 2, replays: 0, status: 'OPEN', key: 'k' })), updateMany: jest.fn(async () => ({ count: 1 })) },
    auditLog: { create: jest.fn(async (a: { data: Record<string, unknown> }) => { audit.push(a.data); return {}; }) },
  };
  const flags: any = { isEnabled: jest.fn(async () => true), assertEnabled: jest.fn(async () => true) };
  const providerOwned: any = {
    labOrder: {
      findMany: jest.fn(async () => [{ labOrderId: 'lo1', version: 1, sub: 's1', clinicId: 'cl1', labBookingId: 'bk1', issuedAt: ISSUED, status: 'FULFILLED', supersededBy: null }]),
      findFirst: jest.fn(async () => ({ labOrderId: 'lo1', version: 2, sub: 's1', labBookingId: 'bk1' })),
    },
    labBooking: { findUnique: jest.fn(async () => ({ id: 'bk1', status: 'RESULT_RELEASED', createdAt: ISSUED, updatedAt: NOW, labId: 'lab1', resultRecordId: 'rec1' })) },
    imagingReferral: { findMany: jest.fn(async () => []) }, imagingBooking: { findFirst: jest.fn(async () => null) },
  };
  const svc = new HandoffService(prisma, flags, {} as never, providerOwned, port as never);
  return { svc, prisma, providerOwned, audit };
}

describe('HandoffService notification evidence and replay through the comms owner port (W1 slice 3)', () => {
  it('chains: byPrefix on the order subject and allow-listed record prefix; the SENT notification becomes PATIENT_NOTIFIED at its sentAt', async () => {
    const messages = { byPrefix: jest.fn(async () => [{ id: 'm1', status: 'SENT', channel: 'PUSH', templateId: 'lab_result_released', createdAt: '2027-03-10T11:05:00.000Z', sentAt: '2027-03-10T11:06:00.000Z' }]) };
    const h = harness(messages);
    const chains = await h.svc.chains(NOW);
    expect(messages.byPrefix).toHaveBeenCalledWith('s1', 'LAB_RESULT_RELEASED:rec1:2:', 20);
    expect(chains).toHaveLength(1);
    expect(chains[0]!.events.find((e) => e.eventId === 'notify:rec1:2')).toMatchObject({ stage: 'PATIENT_NOTIFIED', at: new Date('2027-03-10T11:06:00.000Z'), version: 2 });
    expect(h.prisma.sharedRecord.findUnique).toHaveBeenCalledWith({ where: { id: 'rec1' } });
  });
  it('chains: a FAILED notification with no SENT row becomes a failed PATIENT_NOTIFIED event (id and createdAt from the owner view)', async () => {
    const messages = { byPrefix: jest.fn(async () => [{ id: 'm2', status: 'FAILED', channel: 'PUSH', templateId: 'lab_result_released', createdAt: '2027-03-10T11:05:00.000Z', sentAt: null }]) };
    const chains = await harness(messages).svc.chains(NOW);
    expect(chains[0]!.events.find((e) => e.eventId === 'notify-failed:m2')).toMatchObject({ failed: true, at: new Date('2027-03-10T11:05:00.000Z'), version: 2 });
  });
  it('replay: requeueFailed scoped to the lab order subject and the record/version prefix, looping while a call moves the 5-row cap', async () => {
    const messages = { requeueFailed: jest.fn().mockResolvedValueOnce({ retried: 5, delivered: 4 }).mockResolvedValueOnce({ retried: 2, delivered: 2 }) };
    const h = harness(messages);
    const r = await h.svc.replay('ops1', 'x1');
    expect(r).toEqual({ id: 'x1', retried: 7, delivered: 6 });
    expect(messages.requeueFailed).toHaveBeenCalledTimes(2);
    expect(messages.requeueFailed).toHaveBeenNthCalledWith(1, 's1', 'LAB_RESULT_RELEASED:rec1:2:');
    expect(h.audit[0]).toMatchObject({ action: 'continuity.exception_replay', resourceId: 'x1', metadata: { attempt: 1, retried: 7, delivered: 6 } });
    expect(h.providerOwned.labOrder.findFirst).toHaveBeenCalledWith({ where: { labOrderId: 'lo1' }, orderBy: { version: 'desc' } });
  });
  it('replay: an owner failure rejects (nothing is reported as retried) and no audit row is written', async () => {
    const messages = { requeueFailed: jest.fn(async () => { throw new Error('owner down'); }) };
    const h = harness(messages);
    await expect(h.svc.replay('ops1', 'x1')).rejects.toThrow('owner down');
    expect(h.audit).toHaveLength(0);
  });
});
