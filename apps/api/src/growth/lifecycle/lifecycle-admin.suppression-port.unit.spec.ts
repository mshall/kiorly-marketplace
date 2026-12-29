import { LifecycleAdminController } from './lifecycle-admin.controller';

/**
 * W1 slice 2 (Q-677): the super-admin suppression endpoints of the lifecycle console go through the comms owner port wrapper (`this.suppression`), never through a
 * local `communicationSuppression` Prisma delegate. The fake prisma here has NO communicationSuppression delegate at all, so the pre-conversion code fails these tests.
 */
function harness() {
  const audit: Array<Record<string, unknown>> = [];
  const req = { id: 'req1', actor: 'u_req', resource: 'CommunicationSuppression', resourceId: 'sup1', action: 'growth.lifecycle.suppression.lift_requested' };
  const findFirst = jest.fn(async () => req as typeof req | null); // the real AuditReads.findFirst reads prisma.auditLog.findFirst locally
  const suppression = {
    list: jest.fn(async () => [{ id: 'sup1', market: 'EG', channel: 'WHATSAPP', reason: 'STOP', source: 'whatsapp-inbound', createdAt: '2027-03-10T10:00:00.000Z', liftedAt: null, hashTail: 'AAAAAA' }, { id: 'sup2', market: 'SA', channel: 'EMAIL', reason: 'MANUAL', source: 'ops:u1', createdAt: '2027-03-09T10:00:00.000Z', liftedAt: '2027-03-09T12:00:00.000Z', hashTail: 'BBBBBB' }]),
    status: jest.fn(async (_id: string): Promise<{ id: string; liftedAt: string | null } | null> => ({ id: 'sup1', liftedAt: null })),
    add: jest.fn(async () => ({ id: 'sup3', market: 'EG', channel: 'SMS', reason: 'MANUAL', source: 'ops:u1', createdAt: '2027-03-10T11:00:00.000Z', liftedAt: null, hashTail: 'CCCCCC' })),
    lift: jest.fn(async (_id: string) => true),
  };
  const ctrl: any = Object.create(LifecycleAdminController.prototype);
  ctrl.prisma = { auditLog: { create: jest.fn(async (a: { data: Record<string, unknown> }) => { audit.push(a.data); return { id: 'a1' }; }), findFirst } };
  ctrl.suppression = suppression;
  ctrl.auditRd = undefined;
  return { ctrl, suppression, findFirst, audit, req };
}
const USER = { sub: 'u1', roles: ['ops_admin'] } as never;

describe('lifecycle console suppression endpoints read/write through the comms owner port (W1 slice 2)', () => {
  it('GET suppressions: active by default (take 100), includeLifted for active=0, take clamped to 200, dates mapped, hash tail only', async () => {
    const h = harness();
    const rows = await h.ctrl.suppressions(undefined, '100');
    expect(h.suppression.list).toHaveBeenLastCalledWith({ includeLifted: false, take: 100 });
    expect(rows[0]).toEqual({ id: 'sup1', market: 'EG', channel: 'WHATSAPP', reason: 'STOP', source: 'whatsapp-inbound', createdAt: new Date('2027-03-10T10:00:00.000Z'), liftedAt: null, hashTail: 'AAAAAA' });
    expect(rows[1]).toMatchObject({ id: 'sup2', liftedAt: new Date('2027-03-09T12:00:00.000Z') });
    await h.ctrl.suppressions('0', '500');
    expect(h.suppression.list).toHaveBeenLastCalledWith({ includeLifted: true, take: 200 });
  });
  it('POST suppressions: the manual add goes through the wrapper (source ops:<sub>, reason MANUAL), audits and answers the hash tail', async () => {
    const h = harness();
    const out = await h.ctrl.addSuppression(USER, { address: '+201555555555', channel: 'SMS', note: 'patient asked' });
    expect(h.suppression.add).toHaveBeenCalledWith({ address: '+201555555555', channel: 'SMS', reason: 'MANUAL', source: 'ops:u1' });
    expect(out).toEqual({ id: 'sup3', channel: 'SMS', reason: 'MANUAL', hashTail: 'CCCCCC' });
    expect(h.audit[0]).toMatchObject({ actor: 'u1', action: 'growth.lifecycle.suppression.add', resource: 'CommunicationSuppression', resourceId: 'sup3', metadata: { channel: 'SMS', note: 'patient asked' } });
  });
  it('lift-request checks the owner status: missing or already lifted is 404; an active row records the request', async () => {
    const h = harness();
    expect(await h.ctrl.liftRequest(USER, 'sup1', { evidence: 'consent ref 1' })).toEqual({ requestId: 'a1', state: 'AWAITING_SECOND_PERSON' });
    expect(h.suppression.status).toHaveBeenCalledWith('sup1');
    expect(h.audit[0]).toMatchObject({ actor: 'u1', action: 'growth.lifecycle.suppression.lift_requested', resourceId: 'sup1', metadata: { evidence: 'consent ref 1' } });
    h.suppression.status.mockResolvedValueOnce(null);
    await expect(h.ctrl.liftRequest(USER, 'missing', { evidence: 'x' })).rejects.toMatchObject({ status: 404, code: 'SUPPRESSION_NOT_FOUND' });
    h.suppression.status.mockResolvedValueOnce({ id: 'sup2', liftedAt: '2027-03-09T12:00:00.000Z' });
    await expect(h.ctrl.liftRequest(USER, 'sup2', { evidence: 'x' })).rejects.toMatchObject({ status: 404 });
  });
  it('lift-approve keeps the second-person guards and lifts through the owner CAS: no request 400, self-approval 403, already lifted 404, success audits', async () => {
    const h = harness();
    h.findFirst.mockResolvedValueOnce(null);
    await expect(h.ctrl.liftApprove(USER, 'sup1')).rejects.toMatchObject({ status: 400, code: 'LIFT_NOT_REQUESTED' });
    h.findFirst.mockResolvedValueOnce({ ...h.req, actor: 'u1' });
    await expect(h.ctrl.liftApprove(USER, 'sup1')).rejects.toMatchObject({ status: 403 });
    expect(h.suppression.lift).not.toHaveBeenCalled();
    h.suppression.lift.mockResolvedValueOnce(false);
    await expect(h.ctrl.liftApprove(USER, 'sup1')).rejects.toMatchObject({ status: 404 });
    expect(await h.ctrl.liftApprove(USER, 'sup1')).toEqual({ lifted: true });
    expect(h.suppression.lift).toHaveBeenCalledWith('sup1');
    expect(h.audit[0]).toMatchObject({ actor: 'u1', action: 'growth.lifecycle.suppression.lifted', resourceId: 'sup1', metadata: { requestedBy: 'u_req', requestId: 'req1' } });
  });
});
