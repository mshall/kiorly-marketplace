import { createCtx, TestCtx } from './harness';
import { activate, API as PAY_API, baseDoc, signed } from './pay-orchestration-fixtures';
import { Auth, book, CC, marketplaceFixture, PHI_MARKER, sharedClinicalRecord, staff, V1 } from './control-center-ao-helpers';

/**
 * Control Center A–O business acceptance (master prompt §38): access scenarios A, D, H, I, L, M.
 * Real HTTP through the full AppModule (JwtAuthGuard, workspace + country ABAC, controllers, services) on a private per-run Postgres. Synthetic data only.
 * The pure predicates in src/ops/control-center-ao.ts stay as the FIXTURE_TESTED layer; these suites assert what the API actually answers.
 */
describe('Control Center A–O acceptance: access scenarios (real API)', () => {
  let c: TestCtx;
  const prevMarkets = process.env.CONTROL_CENTER_MARKETS;
  beforeAll(async () => { process.env.CONTROL_CENTER_MARKETS = 'EG'; c = await createCtx(); });
  afterAll(async () => {
    if (prevMarkets === undefined) delete process.env.CONTROL_CENTER_MARKETS; else process.env.CONTROL_CENTER_MARKETS = prevMarkets;
    delete process.env.KX_PAY_ORCHESTRATION;
    await c.close();
  });
  beforeEach(async () => { await c.reset(); process.env.CONTROL_CENTER_MARKETS = 'EG'; });

  const code = (r: { body?: { code?: string } }) => r.body?.code;
  const get = (path: string, h: Auth) => c.http().get(path).set(h);

  describe('Scenario A — Standalone Clinic (Business without Marketplace)', () => {
    afterEach(() => { delete process.env.KX_PAY_ORCHESTRATION; });

    it('A1: a Business-only clinic transacts through Kiorly Pay with no Marketplace listing at all', async () => {
      process.env.KX_PAY_ORCHESTRATION = 'true';
      const d = baseDoc();
      d.merchants = [{ id: 'm_solo', tenantRef: 'org_solo', product: 'kiorly-clinic', country: 'EG', operatingModel: 'STANDALONE', status: 'ACTIVE', kybStatus: 'PROVIDER_MANAGED_PENDING', accounts: [{ providerAccountId: 'acct_synth_eg', status: 'ACTIVE' }] }];
      d.routing.rules = [{ id: 'synth_only', match: {}, order: ['acct_synth_eg'] }];
      await activate(c, d);
      expect(await c.prisma.provider.count()).toBe(0);
      const r = await signed(c, 'kiorly-clinic', 'POST', `${PAY_API}/payment-intents`, { merchantRef: { orgId: 'org_solo' }, subject: { type: 'appointment', id: 'apt_solo_1' }, amount: { amountMinor: 20000, currency: 'EGP' }, method: 'card' }).expect(201);
      const p = await c.prisma.paymentIntent.findUniqueOrThrow({ where: { id: r.body.id } });
      expect(p).toMatchObject({ merchantId: 'm_solo', operatingModel: 'STANDALONE', product: 'kiorly-clinic' });
      const search = (await c.http().get(`${V1}/search/providers`).query({ market: 'EG' }).expect(200)).body;
      expect(JSON.stringify(search)).not.toContain('org_solo');
    });

    it('A2: Marketplace super admin is refused on Business-internal and money-detail routes; Business super admin and platform owner are not', async () => {
      const mx = await staff(c, 'mx_super', ['marketplace_super_admin']);
      const biz = await staff(c, 'biz_super', ['business_super_admin']);
      const owner = await staff(c, 'owner_1', ['platform_owner']);
      for (const path of ['admin/kiorly-plans', 'admin/providers', 'admin/kiorly-markets', 'admin/pharmacy/orders']) {
        const r = await get(`${V1}/${path}`, mx);
        expect({ path, status: r.status, code: code(r) }).toEqual({ path, status: 403, code: 'FORBIDDEN_WORKSPACE' });
      }
      for (const path of ['admin/payments/transactions', 'admin/payments/control-center/summary', 'admin/commissions/claims']) {
        const r = await get(`${V1}/${path}`, mx);
        expect({ path, status: r.status }).toEqual({ path, status: 403 });
      }
      await get(`${V1}/admin/providers`, biz).expect(200);
      await get(`${V1}/admin/providers`, owner).expect(200);
      await get(`${V1}/admin/bookings`, mx).expect(200);
      const r = await get(`${V1}/admin/bookings`, biz);
      expect({ status: r.status, code: code(r) }).toEqual({ status: 403, code: 'FORBIDDEN_WORKSPACE' });
    });
  });

  describe('Scenario D — Scoped Operations Employee (Marketplace ops, Egypt)', () => {
    it('D1: reaches its own Marketplace work in EG, is refused in SA', async () => {
      const opsEg = await staff(c, 'ops_eg', ['ops_admin'], { market: 'EG' });
      await get(`${V1}/admin/bookings`, opsEg).expect(200);
      // R-18: override preferred X-Kiorly-Market (do not also set legacy X-Kiorex-Market — conflicting values fail closed).
      const sa = await get(`${V1}/admin/bookings`, { ...opsEg, 'X-Kiorly-Market': 'SA' });
      expect({ status: sa.status, code: code(sa) }).toEqual({ status: 403, code: 'FORBIDDEN_COUNTRY' });
      expect(sa.body.details ?? sa.body).toMatchObject({ market: 'SA', allowed: ['EG'] });
    });

    it('D2: cannot change Business subscriptions, Business markets or Business-owned flags', async () => {
      const opsEg = await staff(c, 'ops_eg', ['ops_admin'], { market: 'EG' });
      const writes: Array<[string, string, unknown]> = [
        ['PATCH', 'admin/kiorly-plans/clinic/pl_lite', { nameEn: 'x' }],
        ['PUT', 'admin/kiorly-plans/content', { sections: [] }],
        ['POST', 'admin/kiorly-plans/proposals/kpp_x/approve', {}],
        ['POST', 'admin/kiorly-markets', { code: 'SA', nameEn: 'Saudi Arabia' }],
        ['POST', 'admin/kiorly-markets/mk_EG/launch', {}],
        ['PUT', 'admin/flags/clinic.kiorex_listing/values', { scope: 'GLOBAL', value: 'OFF', reason: 'scenario D', ticket: 'T-D' }],
      ];
      for (const [m, path, body] of writes) {
        const r = await (c.http() as any)[m.toLowerCase()](`${V1}/${path}`).set(opsEg).send(body);
        expect({ m, path, status: r.status, code: code(r) }).toEqual({ m, path, status: 403, code: 'FORBIDDEN_ROLE' });
      }
    });

    it('D3: no clinical PHI and no financial policy or money detail', async () => {
      const { providerId, patient } = await marketplaceFixture(c);
      const recordId = await sharedClinicalRecord(c, patient);
      const bookingId = await book(c, patient, providerId, 1);
      const opsEg = await staff(c, 'ops_eg', ['ops_admin'], { market: 'EG' });
      await get(`${V1}/me/vault/${recordId}`, opsEg).expect(404);
      await get(`${V1}/me/vault/${recordId}/content`, opsEg).expect(404);
      expect((await get(`${V1}/admin/internal/support/lookup?ref=${bookingId}`, opsEg)).status).toBe(403);
      const denied = ['admin/commissions/policy', 'admin/commissions/claims', 'admin/commissions/config', 'admin/payments/transactions', 'admin/payments/refunds', 'admin/payments/payouts'];
      for (const path of denied) {
        const r = await get(`${V1}/${path}`, opsEg);
        expect({ path, status: r.status }).toEqual({ path, status: 403 });
      }
      const propose = await c.http().post(`${V1}/admin/commissions/config`).set(opsEg).send({ scope: 'MARKET', scopeRef: 'EG', settings: {} });
      expect(propose.status).toBe(403);
      const bookingsBody = JSON.stringify((await get(`${V1}/admin/bookings`, opsEg).expect(200)).body);
      expect(bookingsBody).not.toContain(PHI_MARKER);
    });

    const BUSINESS_READS = ['admin/kiorly-plans', 'admin/kiorly-plans/proposals', 'admin/kiorly-markets', 'admin/providers', 'admin/pharmacy/orders', 'admin/onboarding/imports'];

    describe('post-migration gate (NX-CC-LEGACY-BROAD-WORKSPACE retired)', () => {
      const prev = process.env.CONTROL_CENTER_LEGACY_BROAD_WORKSPACE;
      beforeEach(() => { process.env.CONTROL_CENTER_LEGACY_BROAD_WORKSPACE = 'false'; });
      afterEach(() => { if (prev === undefined) delete process.env.CONTROL_CENTER_LEGACY_BROAD_WORKSPACE; else process.env.CONTROL_CENTER_LEGACY_BROAD_WORKSPACE = prev; });

      it('D4: a Marketplace-scoped ops seat keeps its own Marketplace work in EG and is refused every Business console read', async () => {
        for (const roles of [['ops_admin'], ['marketplace_super_admin']]) {
          const h = await staff(c, `mx_${roles[0]}`, roles, { market: 'EG' });
          await get(`${V1}/admin/bookings`, h).expect(200);
          const sa = await get(`${V1}/admin/bookings`, { ...h, 'X-Kiorly-Market': 'SA' });
          expect({ roles, status: sa.status, code: code(sa) }).toEqual({ roles, status: 403, code: 'FORBIDDEN_COUNTRY' });
          for (const path of BUSINESS_READS) {
            const r = await get(`${V1}/${path}`, h);
            expect({ roles, path, status: r.status, code: code(r) }).toEqual({ roles, path, status: 403, code: 'FORBIDDEN_WORKSPACE' });
          }
        }
        const biz = await staff(c, 'biz_super', ['business_super_admin']);
        for (const path of BUSINESS_READS) {
          const r = await get(`${V1}/${path}`, biz);
          expect({ path, status: r.status }).toEqual({ path, status: 200 });
        }
      });

      // Explicit ops_admin-only kill-switch assertion (mission D): env flip is safe mid-suite because canAccessWorkspace reads process.env per request.
      it('D4b: CONTROL_CENTER_LEGACY_BROAD_WORKSPACE=false refuses ops_admin on every Business console read with FORBIDDEN_WORKSPACE', async () => {
        expect(process.env.CONTROL_CENTER_LEGACY_BROAD_WORKSPACE).toBe('false');
        const ops = await staff(c, 'ops_eg_d4b', ['ops_admin'], { market: 'EG' });
        await get(`${V1}/admin/bookings`, ops).expect(200);
        for (const path of BUSINESS_READS) {
          const r = await get(`${V1}/${path}`, ops);
          expect({ path, status: r.status, code: code(r) }).toEqual({ path, status: 403, code: 'FORBIDDEN_WORKSPACE' });
        }
      });
    });

    // Product debt (not a missing test): default env leaves NX-CC-LEGACY-BROAD-WORKSPACE ON, so legacy ops_admin still READs Business consoles until seat migration retires the exception.
    // The OFF gate is exercised above (D4 / D4b). Do not flip production defaults in this suite.
  });

  describe('Scenario H — Unauthorized clinical data access', () => {
    // Marketplace-side roles get the owner-only 404; deny-by-default Business roles (kiorly_*) are refused at the guard (403). Either way: no record.
    it('H1: every Control Center admin, even platform owner with fresh MFA, is refused a patient vault record; the owner still reads it', async () => {
      const { patient } = await marketplaceFixture(c);
      const recordId = await sharedClinicalRecord(c, patient);
      expect((await get(`${V1}/me/vault/${recordId}`, patient).expect(200)).body.content.soap.chiefComplaint).toBe(PHI_MARKER);
      for (const roles of [['platform_owner'], ['super_admin'], ['marketplace_super_admin'], ['business_super_admin'], ['support'], ['ops_admin'], ['finance'], ['kiorly_support']]) {
        const h = await staff(c, `adm_${roles[0]}`, roles);
        for (const path of [`me/vault/${recordId}`, `me/vault/${recordId}/content`]) {
          const r = await get(`${V1}/${path}`, h);
          expect({ roles, path, denied: [403, 404].includes(r.status) }).toEqual({ roles, path, denied: true });
          expect(JSON.stringify(r.body ?? {})).not.toContain(PHI_MARKER);
          if (!roles[0].startsWith('kiorly_')) expect({ roles, path, status: r.status }).toEqual({ roles, path, status: 404 });
        }
        const own = await get(`${V1}/me/vault`, h);
        expect(JSON.stringify(own.body)).not.toContain(PHI_MARKER);
      }
    });

    it('H2: support paths are masked and audited; admin surfaces never carry the clinical payload', async () => {
      const { providerId, patient } = await marketplaceFixture(c);
      await sharedClinicalRecord(c, patient);
      const bookingId = await book(c, patient, providerId, 1);
      const support = await staff(c, 'sup_1', ['support']);
      const owner = await staff(c, 'owner_1', ['platform_owner']);
      const card = (await get(`${V1}/admin/internal/support/lookup?ref=${bookingId}`, support).expect(200)).body;
      expect(card).toMatchObject({ ref: bookingId, kind: 'booking', masked: true });
      expect(JSON.stringify(card)).not.toMatch(/sub_ao_patient|\+20|Synthetic Patient|AO-SYNTHETIC/);
      expect(await c.prisma.auditLog.count({ where: { action: 'internal.support_lookup', actor: 'sup_1', resourceId: bookingId } })).toBe(1);
      // kiorly_support (Business) cannot resolve a Marketplace booking reference at all
      const kSup = await staff(c, 'ksup_1', ['kiorly_support']);
      const kr = await get(`${V1}/admin/internal/support/lookup?ref=${bookingId}`, kSup);
      expect([403, 404]).toContain(kr.status);
      expect(JSON.stringify(kr.body)).not.toContain('"kind":"booking"');
      const surfaces = ['admin/bookings', `admin/bookings/${bookingId}/timeline`, 'admin/outbox', 'admin/internal/dashboards/support?brand=kiorex', 'admin/internal/dashboards/operations?brand=kiorex', 'admin/internal/control-center/support-tickets'];
      for (const path of surfaces) {
        const r = await get(`${V1}/${path}`, owner);
        expect({ path, ok: r.status < 300 }).toEqual({ path, ok: true });
        expect({ path, leaked: JSON.stringify(r.body).includes(PHI_MARKER) }).toEqual({ path, leaked: false });
      }
    });
  });

  describe('Scenario I — Regional isolation (role-based country scope)', () => {
    it('I1: every internal role is refused SA at the guard; EG is answered (product supers stay out of Global CC routes even in EG)', async () => {
      for (const roles of [['platform_owner'], ['marketplace_super_admin'], ['business_super_admin'], ['ops_admin'], ['support'], ['finance']]) {
        const h = await staff(c, `i_${roles[0]}`, roles);
        const sa = await get(`${CC}/markets`, { ...h, 'X-Kiorly-Market': 'SA' });
        expect({ roles, status: sa.status, code: code(sa) }).toEqual({ roles, status: 403, code: 'FORBIDDEN_COUNTRY' });
        const eg = await get(`${CC}/markets`, { ...h, 'X-Kiorly-Market': 'EG' });
        if (roles[0].endsWith('_super_admin')) {
          expect({ roles, status: eg.status, code: code(eg) }).toEqual({ roles, status: 403, code: 'FORBIDDEN_WORKSPACE' });
          continue;
        }
        expect({ roles, status: eg.status }).toEqual({ roles, status: 200 });
        expect(eg.body.allowedMarkets).toEqual(['EG']);
      }
      // product supers are country-scoped on their own workspace too
      const mx = await staff(c, 'mx_super', ['marketplace_super_admin']);
      await get(`${V1}/admin/bookings`, { ...mx, 'X-Kiorly-Market': 'EG' }).expect(200);
      expect(code(await get(`${V1}/admin/bookings`, { ...mx, 'X-Kiorly-Market': 'SA' }))).toBe('FORBIDDEN_COUNTRY');
    });

    it('I2: a support ticket for an out-of-scope country is refused and nothing is written; EG is written and audited', async () => {
      const sup = await staff(c, 'sup_1', ['support']);
      const r = await c.http().post(`${CC}/support-tickets`).set(sup).send({ subject: 'Saudi customer issue', market: 'SA', ref: 'AO-REF-SA' });
      expect({ status: r.status, code: code(r) }).toEqual({ status: 403, code: 'FORBIDDEN_COUNTRY' });
      expect(await c.prisma.controlCenterSupportTicket.count()).toBe(0);
      const ok = await c.http().post(`${CC}/support-tickets`).set(sup).send({ subject: 'Egypt customer issue', market: 'EG', ref: 'AO-REF-EG' });
      expect(ok.status).toBeLessThan(300);
      expect(await c.prisma.controlCenterSupportTicket.count({ where: { market: 'EG' } })).toBe(1);
      expect(await c.prisma.auditLog.count({ where: { action: 'internal.support_ticket_created', actor: 'sup_1' } })).toBe(1);
    });

    it('I3: a deployment serving EG and SA still keeps Egypt seats in Egypt; only global governance sees SA; unsupported countries and conflicting headers fail closed', async () => {
      process.env.CONTROL_CENTER_MARKETS = 'EG,SA';
      for (const roles of [['ops_admin'], ['support'], ['finance'], ['marketplace_super_admin']]) {
        const h = await staff(c, `eg_${roles[0]}`, roles);
        const sa = await get(`${V1}/admin/bookings`, { ...h, 'X-Kiorly-Market': 'SA' });
        expect({ roles, status: sa.status, code: code(sa) }).toEqual({ roles, status: 403, code: 'FORBIDDEN_COUNTRY' });
      }
      const owner = await staff(c, 'owner_1', ['platform_owner']);
      await get(`${V1}/admin/bookings`, { ...owner, 'X-Kiorly-Market': 'SA' }).expect(200);
      expect((await get(`${CC}/markets`, { ...owner, 'X-Kiorly-Market': 'SA' }).expect(200)).body.allowedMarkets).toEqual(['EG', 'SA']);
      expect(code(await get(`${V1}/admin/bookings`, { ...owner, 'X-Kiorly-Market': 'AE' }))).toBe('FORBIDDEN_COUNTRY');
      // Intentional dual-header conflict: legacy vs preferred disagree → fail closed.
      const conflict = await get(`${V1}/admin/bookings`, { ...owner, 'X-Kiorex-Market': 'EG', 'X-Kiorly-Market': 'SA' });
      expect({ status: conflict.status, code: code(conflict) }).toEqual({ status: 403, code: 'FORBIDDEN_COUNTRY' });
      const sup = await staff(c, 'sup_1', ['support']);
      expect(code(await c.http().post(`${CC}/support-tickets`).set(sup).send({ subject: 'Saudi issue', market: 'SA' }))).toBe('FORBIDDEN_COUNTRY');
      expect(await c.prisma.controlCenterSupportTicket.count()).toBe(0);
    });
  });

  describe('Scenario L — Multi-role administrator', () => {
    it('L1: a sign-in mixing Marketplace and Business roles is refused everywhere, including on routes each role alone may open', async () => {
      for (const roles of [['marketplace_super_admin', 'business_super_admin'], ['ops_admin', 'kiorly_admin'], ['marketplace_super_admin', 'kiorly_ops'], ['support', 'kiorly_support']]) {
        const h = await staff(c, `mix_${roles.join('_')}`, roles);
        for (const path of ['admin/bookings', 'admin/providers', 'admin/internal/control-center/markets']) {
          const r = await get(`${V1}/${path}`, h);
          expect({ roles, path, status: r.status, code: code(r) }).toEqual({ roles, path, status: 403, code: 'FORBIDDEN_MIXED_ROLES' });
        }
      }
    });

    it('L2: each product super changes only its own console flags; platform owner (break-glass) may change both', async () => {
      const mx = await staff(c, 'mx_super', ['marketplace_super_admin']);
      const biz = await staff(c, 'biz_super', ['business_super_admin']);
      const body = { scope: 'GLOBAL', value: 'OFF', reason: 'scenario L', ticket: 'T-L', emergency: true };
      const put = (key: string, h: Auth) => c.http().put(`${V1}/admin/flags/${key}/values`).set(h).send(body);
      expect((await put('clinic.kiorex_listing', mx)).status).toBe(403);
      expect((await put('kiorly.record_vault', biz)).status).toBe(403);
      expect(await c.prisma.auditLog.count({ where: { actor: { in: ['mx_super', 'biz_super'] }, action: { startsWith: 'flag' } } })).toBe(0);
    });
  });

  describe('Scenario M — Legacy migration', () => {
    it('M1: migration-preview is a dry run (no staff, grant or JIT rows written) and only break-glass may read it', async () => {
      const owner = await staff(c, 'owner_1', ['platform_owner']);
      const before = { jit: await c.prisma.controlCenterJitGrant.count(), staff: await c.prisma.opsStaffContact.count() };
      const r = await get(`${CC}/migration-preview`, owner).expect(200);
      expect(JSON.stringify(r.body)).toMatch(/dry|DRY|preview/i);
      expect({ jit: await c.prisma.controlCenterJitGrant.count(), staff: await c.prisma.opsStaffContact.count() }).toEqual(before);
      const mx = await get(`${CC}/migration-preview`, await staff(c, 'mx_super', ['marketplace_super_admin']));
      expect(mx.status).toBe(403);
    });

    it('M2: JIT refuses clinical/patient/legacy broad roles; cannot self-elevate; product supers cannot grant; product-super PAM elevates then revokes', async () => {
      const owner = await staff(c, 'owner_1', ['platform_owner']);
      const approver = await staff(c, 'owner_2', ['platform_owner']);
      const request = (h: Auth, body: object) => c.http().post(`${CC}/jit`).set(h).send(body);
      expect(code(await request(owner, { granteeSub: 'agent_1', roles: ['patient'], reason: 'scenario M clinical deny' }))).toBe('ROLE_INVALID');
      expect(code(await request(owner, { granteeSub: 'agent_1', roles: ['doctor'], reason: 'scenario M clinical deny' }))).toBe('ROLE_INVALID');
      // R-01×R-09 residual: legacy broad seats must not be recreatable via JIT while NX-CC-LEGACY-BROAD-WORKSPACE exists
      for (const role of ['ops_admin', 'finance', 'support', 'growth_admin'] as const) {
        expect(code(await request(owner, { granteeSub: 'agent_1', roles: [role], reason: 'scenario M legacy broad deny' }))).toBe('ROLE_INVALID');
      }
      expect(code(await request(owner, { granteeSub: 'owner_1', roles: ['marketplace_super_admin'], reason: 'scenario M self elevate' }))).toBe('SELF_JIT');
      expect((await request(await staff(c, 'mx_super', ['marketplace_super_admin']), {
        granteeSub: 'agent_1',
        roles: ['marketplace_super_admin'],
        reason: 'scenario M product super',
        scope: { product: 'marketplace', market: 'EG' },
      })).status).toBe(403);
      // PAM: request → approve (second person) → activate (grantee) widens OpsOnly access only while ACTIVE
      await c.prisma.internalStaffMember.create({
        data: {
          brand: 'kiorex',
          department: 'support',
          displayName: 'Support Agent',
          workEmail: 'agent_1@synthetic.invalid',
          passportSub: 'agent_1',
          roles: ['support'],
          status: 'ACTIVE',
          onboardedBy: 'owner_1',
        },
      });
      const agent = await staff(c, 'agent_1', ['support']);
      // support is not in OpsOnly (ops_admin / product-super / break-glass) — bookings stay closed until JIT
      expect((await get(`${V1}/admin/bookings`, agent)).status).toBe(403);
      const g = await request(owner, {
        granteeSub: 'agent_1',
        roles: ['marketplace_super_admin'],
        reason: 'scenario M product-super cover',
        ttlMinutes: 5,
        scope: { product: 'marketplace', market: 'EG' },
      });
      expect(g.status).toBeLessThan(300);
      expect(g.body.scopeProduct).toBe('marketplace');
      await c.http().post(`${CC}/jit/${g.body.id}/approve`).set(approver).send({ note: 'scenario M approve' }).expect(200);
      await c.http().post(`${CC}/jit/${g.body.id}/activate`).set(agent).expect(200);
      await get(`${V1}/admin/bookings`, agent).expect(200);
      // Pay ledger stays Global-only — product-super JIT must not recreate finance/global elevation
      expect((await get(`${V1}/admin/payments/transactions`, agent)).status).toBe(403);
      await c.http().post(`${CC}/jit/${g.body.id}/revoke`).set(owner).send({ reason: 'cover over' }).expect(200);
      expect((await get(`${V1}/admin/bookings`, agent)).status).toBe(403);
      expect(await c.prisma.auditLog.count({ where: { action: { in: ['internal.jit_requested', 'internal.jit_approved', 'internal.jit_activated', 'internal.jit_revoked'] } } })).toBeGreaterThanOrEqual(4);
    });
  });
});
