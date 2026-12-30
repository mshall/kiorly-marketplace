import { jest } from '@jest/globals';
import { createCtx, TestCtx } from '../harness';

/**
 * RECOVERY WORKSTREAM D, task 4: local authentication/session qualification (synthetic tokens signed by the harness JWKS; no Cognito, no Keycloak, no founder account).
 * What is proven here is the API-side contract that holds whichever IdP issues the token (Passport / Cognito privileged pool / Keycloak): claim verification, MFA freshness,
 * session revocation, assignment reduction on refresh, environment (issuer / audience) isolation. Live IdP behaviour (enrolment, refresh-token rotation, hosted login,
 * workspace routing in the browser) is NOT proven here: see Docs/recovery/D_SESSION_QUALIFICATION_PLAN.md.
 */
describe('RECOVERY-D session qualification (API-side contract)', () => {
  let c: TestCtx;
  beforeAll(async () => { process.env.CONTROL_CENTER_MARKETS = 'EG,SA'; c = await createCtx(); });
  afterAll(async () => { delete process.env.CONTROL_CENTER_MARKETS; await c.close(); });
  beforeEach(async () => { await c.reset(); });

  const now = () => Math.floor(Date.now() / 1000);
  const STEP = '/api/v1/admin/flags/kiorly.reviews/values'; // SuperAdminOnly + StepUp
  const body = { scope: 'GLOBAL', value: 'ON', reason: 'recovery-d step-up probe', ticket: 'RD-3' };
  const stepUpWith = async (claims: Record<string, unknown>) => {
    const t = await c.token({ sub: 'stepper', roles: ['super_admin'], claims });
    const r = await c.http().put(STEP).set({ Authorization: `Bearer ${t}` }).send(body);
    return [r.status, r.body?.code ?? null] as const;
  };
  const MFA = { acr: 'urn:kiorly:acr:mfa', amr: ['otp', 'mfa'] };

  describe('MFA step-up freshness (KA-10: acr + mfa amr + auth_time within 300 s, 60 s forward skew)', () => {
    it('fresh step-up is accepted', async () => { expect((await stepUpWith({ ...MFA, auth_time: now() }))[0]).toBe(200); });
    it('299 s old is accepted, 301 s old is refused', async () => {
      // Freeze Date.now at one fixed second for the whole check (client auth_time and server guard default nowMs both read Date.now),
      // so a slow CI request (>1 s) cannot age the 299 s token past the 300 s window. No production code or window threshold changes.
      const frozenSec = Math.floor(Date.now() / 1000);
      const clock = jest.spyOn(Date, 'now').mockReturnValue(frozenSec * 1000);
      try {
        expect((await stepUpWith({ ...MFA, auth_time: frozenSec - 299 }))[0]).toBe(200);
        expect(await stepUpWith({ ...MFA, auth_time: frozenSec - 301 })).toEqual([401, 'STEP_UP_REQUIRED']);
      } finally {
        clock.mockRestore();
      }
    });
    it('a forward-dated auth_time beyond the clock skew is refused; within it is tolerated', async () => {
      expect(await stepUpWith({ ...MFA, auth_time: now() + 120 })).toEqual([401, 'STEP_UP_REQUIRED']);
      expect((await stepUpWith({ ...MFA, auth_time: now() + 30 }))[0]).toBe(200);
    });
    it('auth_time in milliseconds, missing, zero, negative or non-numeric never passes', async () => {
      for (const t of [Date.now(), undefined, 0, -5, '1700000000', null]) expect([t, await stepUpWith({ ...MFA, auth_time: t })]).toEqual([t, [401, 'STEP_UP_REQUIRED']]);
    });
    it('wrong acr, amr without mfa, or no acr/amr at all never passes', async () => {
      expect(await stepUpWith({ acr: 'urn:other', amr: ['mfa'], auth_time: now() })).toEqual([401, 'STEP_UP_REQUIRED']);
      expect(await stepUpWith({ acr: MFA.acr, amr: ['otp'], auth_time: now() })).toEqual([401, 'STEP_UP_REQUIRED']);
      expect(await stepUpWith({ noStepUp: true })).toEqual([401, 'STEP_UP_REQUIRED']);
    });
    it('privileged-pool claim names (kiorly:acr / kiorly:amr) are ignored for any other issuer (a non-privileged pool cannot stamp MFA)', async () => {
      expect(await stepUpWith({ 'kiorly:acr': MFA.acr, 'kiorly:amr': ['mfa'], auth_time: now(), noStepUp: true })).toEqual([401, 'STEP_UP_REQUIRED']);
    });
    it('step-up is per request, not remembered: a stale token after a fresh one is still refused', async () => {
      expect((await stepUpWith({ ...MFA, auth_time: now() }))[0]).toBe(200);
      expect(await stepUpWith({ ...MFA, auth_time: now() - 900 })).toEqual([401, 'STEP_UP_REQUIRED']);
    });
  });

  describe('assignment reduction and refresh', () => {
    const seat = (over: Record<string, unknown> = {}) => ({ role: 'finance', productScope: 'global', countries: ['EG'], verticals: ['*'], status: 'ACTIVE', ...over });
    const QUEUE = '/api/v1/admin/payments/matching/queue';
    const hdr = async (claims: unknown, sid?: string) => ({ Authorization: `Bearer ${await c.token({ sub: 'reduce_u', roles: [], sid, claims: { kx_role_assignments: claims } })}`, 'x-kiorly-market': 'EG' });

    it('a refreshed token with a reduced seat loses the access at once; the OLD token keeps working until it expires or its session is revoked (stateless JWT, documented)', async () => {
      const before = await hdr([seat()], 'sid_reduce');
      const after = await hdr([seat({ status: 'REVOKED' })], 'sid_reduce2');
      expect((await c.http().get(QUEUE).set(before)).status).toBe(200);
      const r = await c.http().get(QUEUE).set(after);
      expect([r.status, r.body.code]).toEqual([403, 'FORBIDDEN_ASSIGNMENT_CLAIM']);
      // the already issued token is only ended by session revocation
      expect((await c.http().get(QUEUE).set(before)).status).toBe(200);
      await c.http().post('/api/v1/auth/backchannel-logout').send({ logout_token: await c.logoutToken({ sub: 'reduce_u', sid: 'sid_reduce' }) }).expect(200);
      const ended = await c.http().get(QUEUE).set(before);
      expect([ended.status, ended.body.code]).toEqual([401, 'SESSION_REVOKED']);
    });
    it('country reduction on refresh: the same role seat narrowed from EG+SA to SA refuses EG', async () => {
      const wide = await hdr([seat({ countries: ['EG', 'SA'] })]);
      const narrow = await hdr([seat({ countries: ['SA'] })]);
      expect((await c.http().get(QUEUE).set(wide)).status).toBe(200);
      const r = await c.http().get(QUEUE).set(narrow);
      expect(r.status).toBe(403);
    });
    it('a logout issued BEFORE the first request of a session still kills it (tombstone), and revoke-by-subject ends every existing session', async () => {
      const t = { Authorization: `Bearer ${await c.token({ sub: 'tomb_u', roles: ['patient'], sid: 'sid_never_seen' })}` };
      await c.http().post('/api/v1/auth/backchannel-logout').send({ logout_token: await c.logoutToken({ sub: 'tomb_u', sid: 'sid_never_seen' }) }).expect(200);
      const r = await c.http().get('/api/v1/auth/me').set(t);
      expect([r.status, r.body.code]).toEqual([401, 'SESSION_REVOKED']);
      const a = { Authorization: `Bearer ${await c.token({ sub: 'all_u', roles: ['patient'], sid: 'sid_a' })}` };
      const b = { Authorization: `Bearer ${await c.token({ sub: 'all_u', roles: ['patient'], sid: 'sid_b' })}` };
      expect((await c.http().get('/api/v1/auth/me').set(a)).status).toBe(200); expect((await c.http().get('/api/v1/auth/me').set(b)).status).toBe(200);
      await c.http().post('/api/v1/auth/backchannel-logout').send({ logout_token: await c.logoutToken({ sub: 'all_u' }) }).expect(200);
      expect([(await c.http().get('/api/v1/auth/me').set(a)).status, (await c.http().get('/api/v1/auth/me').set(b)).status]).toEqual([401, 401]);
    });
  });

  describe('workspace routing and environment isolation', () => {
    it('workspace routing: each product super sees only its own workspace; the other is refused on the same API', async () => {
      const mp = { Authorization: `Bearer ${await c.token({ sub: 'ws_mp', roles: ['marketplace_super_admin'] })}` };
      const biz = { Authorization: `Bearer ${await c.token({ sub: 'ws_biz', roles: ['business_super_admin'] })}` };
      const mpRoute = '/api/v1/admin/policy'; const bizRoute = '/api/v1/admin/kiorly-markets';
      expect([(await c.http().get(mpRoute).set(mp)).status, (await c.http().get(bizRoute).set(mp)).status]).toEqual([200, 403]);
      expect([(await c.http().get(bizRoute).set(biz)).status, (await c.http().get(mpRoute).set(biz)).status]).toEqual([200, 403]);
      const me = await c.http().get('/api/v1/admin/internal/me').set(biz);
      expect(me.status).toBe(200);
      expect(JSON.stringify(me.body)).not.toMatch(/marketplace_super_admin/);
    });
    it('environment isolation: tokens minted for another environment (different issuer or audience) are refused on every protected surface', async () => {
      for (const o of [{ iss: 'https://passport.kx-prod.example' }, { aud: 'kiorex-api-prod' }, { iss: 'http://localhost:4400/', aud: 'kiorly-api' }]) {
        const t = await c.token({ sub: 'env_x', roles: ['platform_owner'], ...o });
        const r = await c.http().get('/api/v1/admin/internal/me').set({ Authorization: `Bearer ${t}` });
        expect([JSON.stringify(o), r.status]).toEqual([JSON.stringify(o), 401]);
      }
    });
    it('multiple Authorization shapes: lowercase scheme works, empty / malformed / double-bearer / query-string tokens do not', async () => {
      const t = await c.token({ sub: 'shape_u', roles: ['patient'] });
      expect((await c.http().get('/api/v1/auth/me').set({ Authorization: `bearer ${t}` })).status).toBe(200);
      for (const h of ['Bearer', 'Bearer ', `Basic ${t}`, `Bearer ${t} ${t}`, 'Bearer not.a.jwt']) expect([h.slice(0, 12), (await c.http().get('/api/v1/auth/me').set({ Authorization: h })).status]).toEqual([h.slice(0, 12), 401]);
      expect((await c.http().get(`/api/v1/auth/me?access_token=${t}`)).status).toBe(401);
    });
  });
});
