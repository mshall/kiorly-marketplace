import { createCtx, TestCtx } from '../harness';
import { SignJWT, generateKeyPair } from 'jose';

/**
 * RECOVERY WORKSTREAM D, task 2: security regression probes over the real application and a private database (synthetic data only, no founder credentials).
 * Each test says what it covers; things that are only code-review concerns are NOT asserted here (they are listed in Docs/recovery/defects/D.md).
 */
describe('RECOVERY-D security regression (local, isolated)', () => {
  let c: TestCtx;
  const prev = process.env.CONTROL_CENTER_MARKETS;
  beforeAll(async () => { process.env.CONTROL_CENTER_MARKETS = 'EG,SA'; c = await createCtx(); });
  afterAll(async () => { if (prev === undefined) delete process.env.CONTROL_CENTER_MARKETS; else process.env.CONTROL_CENTER_MARKETS = prev; await c.close(); });
  beforeEach(async () => { await c.reset(); });
  const bearer = async (o: Parameters<TestCtx['token']>[0] & { market?: string }) => ({ Authorization: `Bearer ${await c.token(o)}`, ...(o?.market ? { 'x-kiorly-market': o.market } : {}) });
  const seat = (over: Record<string, unknown> = {}) => ({ role: 'support', productScope: 'marketplace', countries: ['EG'], verticals: ['*'], status: 'ACTIVE', ...over });

  describe('D-REG-01 assignment-preserving authorization (verified defect, fixed)', () => {
    it('a role held only for SA cannot be exercised for EG because a DIFFERENT seat covers EG (country from seat A + role from seat B)', async () => {
      const claims = { kx_role_assignments: [seat({ role: 'sales' }), seat({ role: 'support', countries: ['SA'] })] };
      const lookup = '/api/v1/admin/internal/support/lookup?q=x';
      const eg = await c.http().get(lookup).set(await bearer({ sub: 'xs1', roles: [], claims, market: 'EG' }));
      expect([eg.status, eg.body.code]).toEqual([403, 'FORBIDDEN_COUNTRY']);
      const sa = await c.http().get(lookup).set(await bearer({ sub: 'xs1', roles: [], claims, market: 'SA' }));
      expect(sa.status).not.toBe(403); // the seat that grants the role covers SA: the guard lets it through (handler answers 400 REF_INVALID for the probe query)
    });
    it('a role that authorizes the route but cannot open its workspace is not rescued by another role\'s workspace access (workspace from seat A + role from seat B)', async () => {
      // sales lists GET admin/commissions/summary on its allow-list but is a marketplace seat (route is GLOBAL); support carries the legacy broad-workspace exception.
      const claims = { kx_role_assignments: [seat({ role: 'sales' }), seat({ role: 'support', countries: ['SA'] })] };
      const r = await c.http().get('/api/v1/admin/commissions/summary').set(await bearer({ sub: 'xs2', roles: [], claims, market: 'EG' }));
      expect([r.status]).toEqual([403]);
      expect(['FORBIDDEN_WORKSPACE', 'FORBIDDEN_COUNTRY', 'FORBIDDEN_ROLE']).toContain(r.body.code);
    });
    it('a single seat that covers role + workspace + country still works (no over-correction)', async () => {
      const r = await c.http().get('/api/v1/admin/internal/support/lookup?q=x').set(await bearer({ sub: 'xs3', roles: [], claims: { kx_role_assignments: [seat()] }, market: 'EG' }));
      expect(r.status).not.toBe(403);
    });
    it('a legacy @Roles-only role without a seat (dpo) keeps the workspace access held by the same user\'s other roles (ops_admin + dpo), and neither role alone is enough', async () => {
      const url = '/api/v1/admin/growth/fraud/cases/case_x/identity';
      const both = await c.http().post(url).set(await bearer({ sub: 'dpo_both', roles: ['ops_admin', 'dpo'] })).send({ reason: 'x' });
      expect(both.status).toBe(400); // reaches validation: not refused by the workspace gate
      const opsOnly = await c.http().post(url).set(await bearer({ sub: 'ops_only', roles: ['ops_admin'] })).send({ reason: 'x' });
      expect([opsOnly.status, opsOnly.body.code]).toEqual([403, 'FORBIDDEN_ROLE']);
      const dpoOnly = await c.http().post(url).set(await bearer({ sub: 'dpo_only', roles: ['dpo'] })).send({ reason: 'x' });
      expect(dpoOnly.status).toBe(403); // no role of this user opens the workspace
    });
  });

  describe('D-REG-02 privilege escalation on the control plane', () => {
    const flagUrl = '/api/v1/admin/flags/platform.i18n_fr/values';
    it.each(['marketing', 'sales', 'hr', 'legal', 'support', 'finance', 'ops_admin', 'growth_admin', 'kiorly_ops', 'kiorly_admin', 'patient'])('%s cannot write a flag value', async (role) => {
      const r = await c.http().put(flagUrl).set(await bearer({ sub: `esc_${role}`, roles: [role] })).send({ scope: 'GLOBAL', value: 'ON', reason: 'escalation probe', ticket: 'RD-1' });
      expect([401, 403]).toContain(r.status);
      expect(await c.flags.isEnabled('platform.i18n_fr')).toBe(false);
    });
    it('a super admin without a fresh MFA step-up is refused (STEP_UP_REQUIRED) and the launch-locked flag stays OFF', async () => {
      const r = await c.http().put(flagUrl).set(await bearer({ sub: 'esc_super', roles: ['super_admin'], claims: { noStepUp: true } })).send({ scope: 'GLOBAL', value: 'ON', reason: 'probe', ticket: 'RD-1' });
      expect([r.status, r.body.code]).toEqual([401, 'STEP_UP_REQUIRED']);
      expect(await c.flags.isEnabled('platform.i18n_fr')).toBe(false);
    });
    it('even with a fresh step-up, turning a launch-locked flag ON without a founder-recorded gate does not make it effective', async () => {
      const h = await bearer({ sub: 'esc_super2', roles: ['super_admin'] });
      const put = await c.http().put(flagUrl).set(h).send({ scope: 'GLOBAL', value: 'ON', reason: 'probe: must not open the lock', ticket: 'RD-1' });
      expect(put.status).toBeLessThan(500);
      const e = await c.flags.evaluate('platform.i18n_fr');
      expect(e.effective).toBe(false);
      expect(e.reason).toBe('AWAITING_GATE');
    });
    it('a Business super admin cannot change a Marketplace-console flag and a Marketplace super admin cannot change a Business-console flag', async () => {
      const mfa = { acr: 'urn:kiorly:acr:mfa', amr: ['otp', 'mfa'], auth_time: Math.floor(Date.now() / 1000) };
      const biz = await bearer({ sub: 'esc_biz', roles: ['business_super_admin'], claims: mfa });
      const mp = await bearer({ sub: 'esc_mp', roles: ['marketplace_super_admin'], claims: mfa });
      const a = await c.http().put('/api/v1/admin/flags/kiorly.reviews/values').set(biz).send({ scope: 'GLOBAL', value: 'OFF', reason: 'cross-console probe', ticket: 'RD-2' });
      const b = await c.http().put('/api/v1/admin/flags/clinic.payers_tpa/values').set(mp).send({ scope: 'GLOBAL', value: 'OFF', reason: 'cross-console probe', ticket: 'RD-2' });
      expect([a.status, b.status]).toEqual([403, 403]);
      // and the same principals DO change their own console (no over-correction)
      const own = await c.http().put('/api/v1/admin/flags/kiorly.reviews/values').set(mp).send({ scope: 'GLOBAL', value: 'ON', reason: 'own console probe', ticket: 'RD-2' });
      expect(own.status).toBe(200);
    });
    it('self-grant: a staff role cannot mint a JIT / role grant for itself without the elevation route permissions', async () => {
      const r = await c.http().post('/api/v1/admin/internal/staff').set(await bearer({ sub: 'esc_mkt', roles: ['marketing'] })).send({ sub: 'esc_mkt', role: 'platform_owner' });
      expect([401, 403]).toContain(r.status);
    });
  });

  describe('D-REG-03 session, token confusion and revocation', () => {
    it('session reuse after back-channel revocation: the same token is refused with SESSION_REVOKED, other sessions of the subject survive', async () => {
      const t1 = await bearer({ sub: 'sess_u', roles: ['patient'], sid: 'sid_one' });
      const t2 = await bearer({ sub: 'sess_u', roles: ['patient'], sid: 'sid_two' });
      expect((await c.http().get('/api/v1/auth/me').set(t1)).status).toBe(200);
      await c.http().post('/api/v1/auth/backchannel-logout').send({ logout_token: await c.logoutToken({ sub: 'sess_u', sid: 'sid_one' }) }).expect(200);
      const after = await c.http().get('/api/v1/auth/me').set(t1);
      expect([after.status, after.body.code]).toEqual([401, 'SESSION_REVOKED']);
      expect((await c.http().get('/api/v1/auth/me').set(t2)).status).toBe(200);
    });
    it('revoke-all for a subject (offboarding) kills every session, including a privileged staff token', async () => {
      const staff = await bearer({ sub: 'off_staff', roles: ['platform_owner'], sid: 'sid_staff' });
      expect((await c.http().get('/api/v1/admin/internal/me').set(staff)).status).toBe(200);
      await c.http().post('/api/v1/auth/backchannel-logout').send({ logout_token: await c.logoutToken({ sub: 'off_staff' }) }).expect(200);
      const r = await c.http().get('/api/v1/admin/internal/me').set(staff);
      expect([r.status, r.body.code]).toEqual([401, 'SESSION_REVOKED']);
    });
    it('token confusion: wrong audience, wrong issuer, expired, unsigned (alg none), signed by another key, and an access token presented as a logout token are all refused', async () => {
      expect((await c.http().get('/api/v1/auth/me').set({ Authorization: `Bearer ${await c.token({ sub: 'tc', aud: 'some-other-api' })}` })).status).toBe(401);
      expect((await c.http().get('/api/v1/auth/me').set({ Authorization: `Bearer ${await c.token({ sub: 'tc', iss: 'https://evil.example' })}` })).status).toBe(401);
      const { privateKey } = await generateKeyPair('RS256');
      const foreign = await new SignJWT({ kx_roles: ['platform_owner'] }).setProtectedHeader({ alg: 'RS256', kid: 'test-key' }).setIssuer('http://localhost:4400').setAudience('kiorly-api').setSubject('forger').setIssuedAt().setExpirationTime('5m').sign(privateKey);
      expect((await c.http().get('/api/v1/admin/internal/me').set({ Authorization: `Bearer ${foreign}` })).status).toBe(401);
      const b64 = (o: object) => Buffer.from(JSON.stringify(o)).toString('base64url');
      const none = `${b64({ alg: 'none', typ: 'JWT' })}.${b64({ sub: 'forger', aud: 'kiorly-api', iss: 'http://localhost:4400', kx_roles: ['platform_owner'], exp: Math.floor(Date.now() / 1000) + 300 })}.`;
      expect((await c.http().get('/api/v1/admin/internal/me').set({ Authorization: `Bearer ${none}` })).status).toBe(401);
      const expired = await new SignJWT({ kx_roles: ['platform_owner'] }).setProtectedHeader({ alg: 'RS256', kid: 'test-key' }).setIssuer('http://localhost:4400').setAudience('kiorly-api').setSubject('old').setIssuedAt(1).setExpirationTime(2).sign(privateKey);
      expect((await c.http().get('/api/v1/admin/internal/me').set({ Authorization: `Bearer ${expired}` })).status).toBe(401);
      const access = await c.token({ sub: 'tc2', sid: 'sid_tc2' });
      const r = await c.http().post('/api/v1/auth/backchannel-logout').send({ logout_token: access });
      expect(r.status).toBe(400); // an access token is not a logout token (no logout event)
    });
    it('a back-channel LOGOUT token is not an access token: replaying it as a bearer is refused (OIDC back-channel logout 2.6 token confusion)', async () => {
      const lt = await c.logoutToken({ sub: 'sub_victim', sid: 'sid_victim' });
      for (const path of ['/api/v1/auth/me', '/api/v1/admin/internal/me']) {
        const r = await c.http().get(path).set({ Authorization: `Bearer ${lt}` });
        expect([path, r.status]).toEqual([path, 401]);
      }
    });
    it('a staff token whose assignment was revoked or expired mid-session loses admin access at once (claim fail-closed), even with a flat platform_owner role', async () => {
      const revoked = await bearer({ sub: 'rv', roles: ['platform_owner'], claims: { kx_role_assignments: [seat({ role: 'platform_owner', productScope: 'global', status: 'REVOKED' })] } });
      const r = await c.http().get('/api/v1/admin/internal/support/lookup?q=x').set(revoked);
      expect([r.status, r.body.code]).toEqual([403, 'FORBIDDEN_ASSIGNMENT_CLAIM']);
    });
    it('JIT: expired, revoked and self-granted grants elevate nothing; an ACTIVE grant is limited to its own workspace and market', async () => {
      const mk = (granteeSub: string, over: Record<string, unknown> = {}) => c.prisma.controlCenterJitGrant.create({ data: {
        granteeSub, grantedRoles: ['marketplace_super_admin'], status: 'ACTIVE', expiresAt: new Date(Date.now() + 3600_000), grantedBy: 'owner_x',
        reason: 'recovery-d qualification probe with a real justification', scopeProduct: 'marketplace', scopeMarket: 'EG', ...over } as never });
      await mk('jit_exp', { expiresAt: new Date(Date.now() - 60_000) });
      await mk('jit_rev', { status: 'REVOKED', revokedAt: new Date() });
      await mk('jit_self', { grantedBy: 'jit_self' });
      await mk('jit_ok');
      const mpRoute = '/api/v1/admin/policy'; const bizRoute = '/api/v1/admin/kiorly-markets';
      const h = async (sub: string, market = 'EG') => ({ ...(await bearer({ sub, roles: ['support'] })), 'x-kiorly-market': market });
      // baseline: plain support cannot open this route, so a 200 can only come from the elevation
      expect((await c.http().get(mpRoute).set(await h('jit_nogrant'))).status).toBe(403);
      for (const sub of ['jit_exp', 'jit_rev', 'jit_self']) expect([sub, (await c.http().get(mpRoute).set(await h(sub))).status]).toEqual([sub, 403]);
      expect((await c.http().get(mpRoute).set(await h('jit_ok'))).status).toBe(200);
      expect((await c.http().get(mpRoute).set(await h('jit_ok', 'SA'))).status).toBe(403); // grant is pinned to EG
      expect((await c.http().get(bizRoute).set(await h('jit_ok'))).status).toBe(403); // marketplace grant never reaches the Business workspace
    });
  });

  describe('D-REG-04 webhooks and duplicate financial / business events', () => {
    it('invalid, missing and stale signatures are refused and leave no receipt', async () => {
      const bad = await c.webhook('NO_SHOW', { externalReference: 'sig_probe' }, { badSig: true, eventId: 'ev_bad_1' });
      expect(bad.status).toBe(401);
      const none = await c.http().post('/api/v1/webhooks/kiorly').set('content-type', 'application/json').send(JSON.stringify({ eventId: 'ev_none', type: 'NO_SHOW', aggregateType: 'Appointment', aggregateId: 'a', data: {} }));
      expect(none.status).toBe(401);
      expect(await c.prisma.webhookReceipt.count({ where: { eventId: { in: ['ev_bad_1', 'ev_none'] } } })).toBe(0);
    });
    it('a duplicate event id (replay) is stored exactly once', async () => {
      const a = await c.webhook('NO_SHOW', { externalReference: 'dup_probe' }, { eventId: 'ev_dup_1' });
      const b = await c.webhook('NO_SHOW', { externalReference: 'dup_probe' }, { eventId: 'ev_dup_1' });
      expect([200, 202]).toContain(a.status); expect([200, 202]).toContain(b.status);
      expect(await c.prisma.webhookReceipt.count({ where: { eventId: 'ev_dup_1' } })).toBe(1);
    });
    it('a pharmacy webhook with an unknown client key and no signature is refused', async () => {
      const r = await c.http().post('/api/v1/webhooks/pharmacy').set({ 'content-type': 'application/json', 'x-kiorly-client-key': 'ck_unknown' }).send('{"eventId":"ev_ph","type":"OrderReady","aggregateType":"Order","aggregateId":"o","data":{}}');
      expect(r.status).toBe(401);
    });
  });

  describe('D-REG-05 cross-workspace / product / resource-id manipulation and unauthorized export', () => {
    it('support ticket ids cannot be read across product workspaces or countries with a seat that does not cover them', async () => {
      const owner = await bearer({ sub: 'x_owner', roles: ['platform_owner'] });
      const T = '/api/v1/admin/internal/control-center/support-tickets';
      const mk = async (productScope: string, market: string) => (await c.http().post(T).set(owner).send({ subject: `probe ${productScope} ${market}`, productScope, market, ref: `ref_${productScope}_${market}` })).body.id as string;
      const bizEG = await mk('business', 'EG'); const mpSA = await mk('marketplace', 'SA');
      const mpSeat = await bearer({ sub: 'x_sup', roles: [], claims: { kx_role_assignments: [seat()] }, market: 'EG' });
      const a = await c.http().get(`${T}/${bizEG}`).set(mpSeat); const b = await c.http().get(`${T}/${mpSA}`).set(mpSeat);
      for (const r of [a, b]) { expect([403, 404]).toContain(r.status); expect(JSON.stringify(r.body)).not.toContain('probe business'); expect(JSON.stringify(r.body)).not.toContain('probe marketplace SA'); }
      const list = await c.http().get(T).set(mpSeat);
      expect(list.status).toBe(200);
      expect(JSON.stringify(list.body)).not.toContain('probe business EG'); expect(JSON.stringify(list.body)).not.toContain('probe marketplace SA');
    });
    it('exports and downloads are refused to principals that have no business with them (non-staff, identity stewards, and every role for the reporting download while the module is off)', async () => {
      const exec = '/api/v1/admin/internal/control-center/executive/export.csv'; const dl = '/api/v1/admin/internal/control-center/reporting/exports/exp_probe/download';
      for (const role of ['patient', 'identity_org_steward', 'identity_provider_steward']) {
        const r = await c.http().get(exec).set(await bearer({ sub: `exp_${role}`, roles: [role] }));
        expect([role, r.status === 200 ? 'LEAK' : 'denied']).toEqual([role, 'denied']);
      }
      for (const role of ['marketing', 'sales', 'hr', 'legal', 'kiorly_marketing', 'kiorly_sales', 'kiorly_support', 'kiorly_finance', 'patient']) {
        const r = await c.http().get(dl).set(await bearer({ sub: `dl_${role}`, roles: [role] }));
        expect([role, r.status === 200 ? 'LEAK' : 'denied']).toEqual([role, 'denied']);
      }
    });
    it('OBSERVATION (design question, not asserted as a defect): what a department role receives from the executive overview and CSV', async () => {
      for (const role of ['hr', 'legal', 'marketing', 'sales', 'kiorly_hr']) {
        const r = await c.http().get('/api/v1/admin/internal/control-center/executive').set(await bearer({ sub: `obs_${role}`, roles: [role] }));
        const metrics: Array<{ key: string; product: string; state: string }> = r.body?.metrics ?? [];
        const open = metrics.filter((m) => m.state !== 'forbidden');
        // eslint-disable-next-line no-console
        console.log(`RECOVERY-D executive overview as ${role}: status ${r.status}, ${open.length}/${metrics.length} metrics not forbidden, products ${[...new Set(open.map((m) => m.product))].join('+')}, sample ${open.slice(0, 4).map((m) => m.key).join(',')}`);
        expect([200, 403]).toContain(r.status);
      }
    });
    it('secure-export approve / revoke are not available to a marketing seat even with the reporting module switched on (service-level capability check)', async () => {
      const prevRep = process.env.CONTROL_CENTER_REPORTING_ENABLED; process.env.CONTROL_CENTER_REPORTING_ENABLED = 'true';
      try {
        for (const action of ['approve', 'revoke']) {
          const r = await c.http().post(`/api/v1/admin/internal/control-center/reporting/exports/exp_probe/${action}`).set(await bearer({ sub: `mk_${action}`, roles: ['marketing'], claims: { acr: 'urn:kiorly:acr:mfa', amr: ['mfa'], auth_time: Math.floor(Date.now() / 1000) } })).send({ reason: 'probe' });
          expect([action, r.status]).not.toEqual([action, 200]);
          expect(r.status).toBeLessThan(500);
          // eslint-disable-next-line no-console
          console.log(`RECOVERY-D reporting ${action} as marketing (flag ON): ${r.status} ${r.body?.code ?? ''}`);
        }
      } finally { if (prevRep === undefined) delete process.env.CONTROL_CENTER_REPORTING_ENABLED; else process.env.CONTROL_CENTER_REPORTING_ENABLED = prevRep; }
    });
    it('a download id that belongs to no one answers 404/403/feature-off, never another principal\'s file', async () => {
      const r = await c.http().get('/api/v1/admin/internal/control-center/reporting/exports/exp_does_not_exist/download').set(await bearer({ sub: 'x_owner2', roles: ['platform_owner'] }));
      expect([403, 404]).toContain(r.status);
    });
  });

  describe('D-REG-06 secret disclosure', () => {
    // A leak is a VALUE that looks like key material or a known dev secret, or a populated ciphertext / hash / private-key field. Names of env vars, secret references and purposes are metadata, not secrets.
    const STRONG_PREFIX = /^(sk_(live|test)_|pk_(live|test)_|whsec_|AKIA[0-9A-Z]{12,}|ASIA[0-9A-Z]{12,}|eyJ[A-Za-z0-9_-]{10,}\.|-----BEGIN [A-Z ]*PRIVATE KEY|ghp_|xox[bp]-)/;
    const looksLikeKeyMaterial = (x: string) => STRONG_PREFIX.test(x) || (x.length >= 40 && /^[A-Za-z0-9+/_=-]+$/.test(x) && /[a-z]/.test(x) && /[A-Z]/.test(x) && /\d/.test(x));
    const KNOWN_DEV_SECRETS = ['ff_dev_secret_change_me', 'kx_dev_webhook_secret'];
    const SECRET_FIELD = /(secretenc|webhooksecretenc|passwordhash|privatekey|private_key|clientsecretvalue|apikeyvalue|accesstoken|refreshtoken)$/i;
    const scan = (v: unknown, path = '$', out: string[] = []): string[] => {
      if (Array.isArray(v)) v.slice(0, 50).forEach((x, i) => scan(x, `${path}[${i}]`, out));
      else if (v && typeof v === 'object') for (const [k, x] of Object.entries(v as Record<string, unknown>)) {
        if (typeof x === 'string' && x.length > 0) {
          if (looksLikeKeyMaterial(x) || KNOWN_DEV_SECRETS.some((d) => x.includes(d)) || (SECRET_FIELD.test(k) && !/^(\*+|redacted|masked|\[redacted\])$/i.test(x))) out.push(`${path}.${k}=${x.slice(0, 8)}…`);
        }
        scan(x, `${path}.${k}`, out);
      }
      return out;
    };
    it('no parameterless admin GET route returns a secret-shaped field with a real value, as the broadest principal (platform_owner)', async () => {
      const { ModulesContainer } = await import('@nestjs/core');
      const { RequestMethod } = await import('@nestjs/common');
      const wrappers = [...c.app.get(ModulesContainer, { strict: false }).values()].flatMap((m) => [...m.controllers.values()]);
      const paths = new Set<string>();
      for (const w of wrappers) {
        const cls = w.metatype as Function | null; const inst = w.instance as Record<string, unknown> | undefined; if (!cls || !inst) continue;
        const cp = Reflect.getMetadata('path', cls); if (typeof cp !== 'string') continue;
        for (const n of Object.getOwnPropertyNames(Object.getPrototypeOf(inst))) {
          const h = (inst as any)[n]; if (typeof h !== 'function' || Reflect.getMetadata('method', h) !== RequestMethod.GET) continue;
          const hp = Reflect.getMetadata('path', h); if (typeof hp !== 'string') continue;
          const p = `${cp}/${hp}`.split('/').filter(Boolean).join('/');
          if (/^(admin|ops)\//.test(p) && !p.includes(':') && !/(export|download|stream|events|sse)/.test(p)) paths.add(p);
        }
      }
      const h = await bearer({ sub: 'sec_scan', roles: ['platform_owner'] });
      const leaks: string[] = []; const stacks: string[] = []; let probed = 0;
      for (const p of [...paths].sort()) {
        const r = await c.http().get(`/api/v1/${p}`).set(h);
        probed++;
        if (r.status >= 500) stacks.push(`${p} -> ${r.status}`);
        if (/\bat .*\(.*:\d+:\d+\)|node_modules|PrismaClient/.test(JSON.stringify(r.body ?? ''))) stacks.push(`${p} body leaks stack/internal text`);
        for (const f of scan(r.body)) leaks.push(`${p}: ${f}`);
      }
      // eslint-disable-next-line no-console
      console.log(`RECOVERY-D secret scan: ${probed} admin GET routes probed, ${leaks.length} secret-shaped values, ${stacks.length} 5xx/stack findings`);
      expect(leaks).toEqual([]);
      expect(stacks.filter((s) => s.includes('leaks'))).toEqual([]);
    });
    it('the product-registration read never returns the product secret', async () => {
      const r = await c.http().get('/api/v1/admin/flags').set(await bearer({ sub: 'sec_scan2', roles: ['platform_owner'] }));
      expect(JSON.stringify(r.body)).not.toContain('ff_dev_secret_change_me');
      expect(JSON.stringify(r.body)).not.toContain('kx_dev_webhook_secret');
    });
  });

  describe('D-REG-07 redirects, hostnames and CORS', () => {
    it('the checkout redirect allow-list refuses foreign hosts, credentials in the URL and plain http in production', async () => {
      const { payRedirectAllowed } = await import('@kiorly/platform/pay/pay-redirect-allowlist');
      const prod = { NODE_ENV: 'production', PUBLIC_BASE_URL: 'https://pay.example-kiorly.test', PAY_REDIRECT_HOSTS: '*.example-kiorly.test' } as NodeJS.ProcessEnv;
      expect(payRedirectAllowed('https://pay.example-kiorly.test/c/1', prod)).toBe(true);
      for (const u of ['https://evil.test/c/1', 'https://pay.example-kiorly.test.evil.test/x', 'https://user:pw@pay.example-kiorly.test/x', 'http://pay.example-kiorly.test/x', 'javascript:alert(1)', '//evil.test/x', 'https://evilexample-kiorly.test/x']) expect([u, payRedirectAllowed(u, prod)]).toEqual([u, false]);
    });
    it('the public site never redirects off-site for protocol-relative, backslash or encoded host paths', async () => {
      for (const p of ['//evil.test/', '/\\evil.test/', '/%2F%2Fevil.test/', '/en//evil.test/', '/ar/%5Cevil.test', '/%0d%0aLocation:%20https://evil.test']) {
        const r = await c.http().get(p).redirects(0);
        const loc = String(r.headers.location ?? '');
        expect([p, /^(https?:)?\/\/(?!localhost|127\.0\.0\.1)[^/]*evil\.test/i.test(loc) || /^\\/.test(loc)]).toEqual([p, false]);
        expect(r.headers['set-cookie'] ?? []).toEqual([]);
      }
    });
    it('an unsupported Host header does not poison redirects, canonical URLs or CORS', async () => {
      const r = await c.http().get('/en/').set('Host', 'evil.test').set('X-Forwarded-Host', 'evil.test').redirects(0);
      expect(String(r.headers.location ?? '')).not.toMatch(/evil\.test/);
      expect(r.text ?? '').not.toMatch(/https?:\/\/evil\.test/);
      const pre = await c.http().options('/api/v1/admin/internal/me').set('Origin', 'https://evil.test').set('Access-Control-Request-Method', 'GET');
      expect(pre.headers['access-control-allow-origin']).toBeUndefined();
      const sim = await c.http().get('/api/v1/auth/me').set('Origin', 'https://evil.test').set(await bearer({ sub: 'cors1', roles: ['patient'] }));
      expect(sim.headers['access-control-allow-origin']).toBeUndefined();
      expect(sim.headers['access-control-allow-credentials']).toBeUndefined();
    });
  });

  describe('D-REG-08 unsafe upload (Control Center DAM)', () => {
    it('with the DAM feature off, an upload is refused outright', async () => {
      const r = await c.http().post('/api/v1/admin/internal/control-center/cms/dam/assets').set(await bearer({ sub: 'up1', roles: ['platform_owner'] })).send({ name: 'x.png', mime: 'image/png', contentBase64: Buffer.from('x').toString('base64') });
      expect([r.status === 200 || r.status === 201 ? 'ACCEPTED' : 'refused']).toEqual(['refused']);
    });
  });

  describe('D-REG-09 error handling and cache headers on authenticated surfaces', () => {
    it('an unexpected input never produces a 5xx with a stack trace', async () => {
      const r = await c.http().post('/api/v1/admin/flags/definitions').set(await bearer({ sub: 'e1', roles: ['platform_owner'] })).send({ key: { $ne: 1 }, product: 123 });
      expect(r.status).toBeLessThan(500);
      expect(JSON.stringify(r.body)).not.toMatch(/node_modules|\bat \w+.*:\d+:\d+/);
    });
    it('OBSERVATION (not asserted as a defect): whether authenticated admin responses carry Cache-Control: no-store', async () => {
      const r = await c.http().get('/api/v1/admin/internal/me').set(await bearer({ sub: 'cc1', roles: ['platform_owner'] }));
      // eslint-disable-next-line no-console
      console.log('RECOVERY-D cache headers on GET admin/internal/me:', JSON.stringify({ cacheControl: r.headers['cache-control'] ?? null, vary: r.headers.vary ?? null, etag: r.headers.etag ?? null, status: r.status }));
      expect(r.status).toBe(200);
    });
  });
});
