import { createCtx, TestCtx } from './harness';

/** Flag changes (value, gate, definitions, approvals) are super-admin AND need a fresh MFA step-up; each applied change leaves an audit row; non-admins are refused. */
describe('control plane flag changes: step-up, audit, roles', () => {
  let c: TestCtx;
  beforeAll(async () => { c = await createCtx(); });
  afterAll(async () => { await c.close(); });
  beforeEach(async () => { await c.reset(); });
  const key = 'kiorly.marketplace';
  const body = (value: 'ON' | 'OFF') => ({ scope: 'GLOBAL', value, reason: 'test toggle', ticket: 'T-1' });
  const put = (h: Record<string, string>, value: 'ON' | 'OFF') => c.http().put(`/api/v1/admin/flags/${key}/values`).set(h).send(body(value));
  const staleMfa = { acr: 'urn:kiorex:acr:mfa', amr: ['mfa'], auth_time: Math.floor(Date.now() / 1000) - 3600 };

  it('refuses a super admin without a fresh MFA step-up (401 STEP_UP_REQUIRED) and changes nothing', async () => {
    const noMfa = await c.as('sa', { roles: ['super_admin'], noStepUp: true });
    expect((await put(noMfa, 'OFF')).body.code).toBe('STEP_UP_REQUIRED');
    const stale = { Authorization: `Bearer ${await c.token({ sub: 'sa', roles: ['super_admin'], claims: staleMfa })}` };
    expect((await put(stale, 'OFF')).body.code).toBe('STEP_UP_REQUIRED');
    expect(await c.prisma.flagValue.count({ where: { flagKey: key } })).toBe(0);
  });

  it('flips a flag OFF then ON with a step-up and writes an audit row for each', async () => {
    const sa = await c.as('sa', { roles: ['super_admin'] });
    expect((await put(sa, 'OFF').expect(200)).body.status).toBe('APPLIED');
    expect((await put(sa, 'ON').expect(200)).body.status).toBe('APPLIED');
    const rows = await c.prisma.flagAudit.findMany({ where: { flagKey: key, event: 'TOGGLE' }, orderBy: { createdAt: 'asc' } });
    expect(rows.map((r) => r.newValue)).toEqual(['OFF', 'ON']);
    expect(rows.every((r) => r.actor === 'sa' && r.reason === 'test toggle')).toBe(true);
  });

  it('refuses non-admin users, including ops_admin and patients', async () => {
    for (const roles of [['ops_admin'], ['patient']]) {
      const h = await c.as('u', { roles });
      expect((await put(h, 'OFF')).status).toBe(403);
    }
    expect(await c.prisma.flagValue.count({ where: { flagKey: key } })).toBe(0);
  });
});
