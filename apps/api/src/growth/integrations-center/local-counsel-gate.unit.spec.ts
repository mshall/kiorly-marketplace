import { COUNSEL_DEFAULT, COUNSEL_KIND, PAYOUT_ROUTES } from '@kiorly/platform/commissions/commission-policy-public';
import { COLLECTION_MODES } from '@kiorly/platform/commissions/commission-collect';
import { COUNSEL_STATE_UNAVAILABLE, LOCAL_COLLECTION_MODES, LocalCounselGate } from './local-counsel-gate';

// Fixture payloads are structural test data only; they are not legal wording or a legal decision.
const gateWith = (payload: unknown | Error) => {
  const resolve = jest.fn(async () => { if (payload instanceof Error) throw payload; return { payload }; });
  return { gate: new LocalCounselGate({ resolve } as never), resolve };
};
const find = (s: Awaited<ReturnType<LocalCounselGate['state']>>, key: string) => s.gates.find((g) => g.key === key)!;

describe('LocalCounselGate (P12-21)', () => {
  it('the local collection modes equal the library list', () => { expect([...LOCAL_COLLECTION_MODES]).toEqual([...COLLECTION_MODES]); });

  it('NOT_REVIEWED default: every real gate closed, 8 blocked', async () => {
    const { gate, resolve } = gateWith({ ...COUNSEL_DEFAULT });
    const s = await gate.state('eg');
    expect(resolve).toHaveBeenCalledWith(COUNSEL_KIND, { market: 'EG' });
    expect(s).toMatchObject({ market: 'EG', realBlocked: 8, counsel: { record: { status: 'NOT_REVIEWED', reviewedOn: '' } } });
    expect(s.gates).toHaveLength(LOCAL_COLLECTION_MODES.length + PAYOUT_ROUTES.length);
    expect(s.gates.every((g) => !g.allowed && g.reason === 'COUNSEL_NOT_REVIEWED')).toBe(true);
  });

  it('REJECTED closes every gate', async () => {
    const { gate } = gateWith({ ...COUNSEL_DEFAULT, status: 'REJECTED' });
    const s = await gate.state('EG');
    expect(s.realBlocked).toBe(8);
    expect(s.gates.every((g) => g.reason === 'COUNSEL_REJECTED')).toBe(true);
  });

  it('APPROVED: only routes in the approved list are allowed, others NOT_IN_APPROVED_LIST', async () => {
    const { gate } = gateWith({ ...COUNSEL_DEFAULT, status: 'APPROVED', reviewedOn: '2026-01-01', payoutRoutes: ['PAYMOB'] });
    const s = await gate.state('EG');
    expect(find(s, 'PAYMOB')).toMatchObject({ allowed: true, reason: 'APPROVED', status: 'APPROVED' });
    expect(find(s, 'FAWRY')).toMatchObject({ allowed: false, reason: 'NOT_IN_APPROVED_LIST' });
    expect(s.counsel.record.reviewedOn).toBe('2026-01-01');
    expect(s.realBlocked).toBe(7);
  });

  it('APPROVED_WITH_CONDITIONS: allowed route carries that status', async () => {
    const { gate } = gateWith({ ...COUNSEL_DEFAULT, status: 'APPROVED_WITH_CONDITIONS', payoutRoutes: ['FAWRY'], conditions: 'x' });
    expect(find(await gate.state('EG'), 'FAWRY')).toMatchObject({ allowed: true, reason: 'APPROVED_WITH_CONDITIONS' });
  });

  it('fails closed with COUNSEL_STATE_UNAVAILABLE when the config read throws', async () => {
    const s = await gateWith(new Error('db down')).gate.state('EG');
    // P12-22 carry (W862/W863): an unreadable state is shown as UNAVAILABLE, never as the NOT_REVIEWED fallback (which would read as a counsel decision)
    expect(s.counsel.record.status).toBe('UNAVAILABLE');
    expect(s.counsel.record.reviewedOn).toBe('');
    expect(s.realBlocked).toBe(8);
    expect(s.gates.every((g) => !g.allowed && g.reason === COUNSEL_STATE_UNAVAILABLE && g.status === 'UNAVAILABLE')).toBe(true);
  });

  it('an unparseable payload falls back to the closed default', async () => {
    const s = await gateWith('garbage').gate.state('EG');
    expect(s.gates.every((g) => !g.allowed)).toBe(true);
  });

  it('returns no reviewer, document id, conditions, lists or history', async () => {
    const { gate } = gateWith({ ...COUNSEL_DEFAULT, status: 'APPROVED_WITH_CONDITIONS', reviewerName: 'R-NAME', documentId: 'D-ID', conditions: 'C-TEXT', payoutRoutes: ['PAYMOB'] });
    const json = JSON.stringify(await gate.state('EG'));
    for (const t of ['R-NAME', 'D-ID', 'C-TEXT', 'reviewerName', 'documentId', 'conditions', 'history', 'payoutRoutes']) expect(json).not.toContain(t);
  });

  it('rejects an invalid market with a 400 and never reads config', async () => {
    const { gate, resolve } = gateWith({ ...COUNSEL_DEFAULT });
    await expect(gate.state('EGY')).rejects.toBeDefined();
    expect(resolve).not.toHaveBeenCalled();
  });
});
