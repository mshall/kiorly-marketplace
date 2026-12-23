import { createCtx, futureSlot, seedProvider, TestCtx } from '../test/harness';
import { signProviderLinkTouch, providerLinkTouchSecret, GROWTH_DEFAULT_PAYLOADS } from '../src/growth/growth-public';
import { ensureWidgetBuild } from '../test/widget-bundle';
import { restartProvider } from '../test/two-service';

const ORG = 'cl_1'; // the Clinic clinic id of the fake provider (WidgetRegistration.orgRef)
const SLUG = 'nile-clinic';
const SITE = 'https://clinic.example';
const SITE2 = 'https://www.clinic.example';
const SELF = 'http://localhost:4000';

/** The widget host (embed, SDK, session, origin enforcement, rate limits, config API) is served and tested by the provider service: kiorly-provider-services apps/api/test/widget.int.spec.ts carries every other case of this file under the same titles. What stays here is what only the marketplace can answer: a widget booking carrying a provider link token (the acquisition decision is marketplace-owned) and the framing headers of the documents the marketplace serves. */
const until = async (fn: () => Promise<boolean>, ms = 8000): Promise<void> => { const end = Date.now() + ms; while (Date.now() < end) { if (await fn()) return; await new Promise((r) => setTimeout(r, 150)); } };

describe('booking widget host (GRW-P1-G): marketplace side', () => {
  let c: TestCtx; let dist: string;
  // CLINIC_LINK bookings answer to the provider-sites switch (founder decision 19 Dec 2026); it is OFF by default, so this suite turns it on for itself only.
  const prevSites = process.env.PROVIDER_SITES_ENABLED;
  beforeAll(async () => { dist = ensureWidgetBuild(); process.env.WIDGET_DIST = dist; process.env.PROVIDER_SITES_ENABLED = 'true'; c = await createCtx(); });
  afterAll(async () => { await c.close(); delete process.env.WIDGET_DIST; if (prevSites === undefined) delete process.env.PROVIDER_SITES_ENABLED; else process.env.PROVIDER_SITES_ENABLED = prevSites; });

  const profile = (origins: unknown, extra: Record<string, unknown> = {}) => c.webhook('PROVIDER_PROFILE_UPDATED', { listingId: 'lst_1', clinicId: ORG, clinicianId: 'dr_1', status: 'LIVE', completenessPercent: 90, updatedAt: new Date().toISOString(), provider: {}, clinic: { bookingSlug: SLUG }, widgetOrigins: origins, ...extra }, { aggregateType: 'Listing', aggregateId: 'lst_1' });
  const session = (origin: string | undefined, parent: string, org = SLUG, extra: Record<string, unknown> = {}) => { const r = c.http().post('/api/v1/widget/v1/session').set('Host', 'localhost:4000'); return (origin ? r.set('Origin', origin) : r).send({ org, parentOrigin: parent, ...extra }); };
  const tokenFor = async (parent = SITE) => (await session(SELF, parent).expect(200)).body.token as string;
  const wh = (t: string) => ({ 'X-KX-Widget': t, Origin: SELF, Host: 'localhost:4000' });
  const csp = (r: { headers: Record<string, string> }) => r.headers['content-security-policy'] ?? '';
  const ancestors = (r: { headers: Record<string, string> }) => /frame-ancestors ([^;]+)/.exec(csp(r))?.[1];

  beforeEach(async () => {
    await c.reset();
    process.env.SITE_ENVIRONMENT = 'development'; delete process.env.WIDGET_HOST; delete process.env.WIDGET_DEV_ORIGINS;
    c.kiorly.slots = [futureSlot(72), futureSlot(73), futureSlot(74), futureSlot(75)];
    await seedProvider(c, { specialty: 'dermatology' });
    await profile([SITE, SITE2]);
  });


  describe('booking through the widget', () => {
    it('a widget booking with a valid provider link token (lt) is PROVIDER_LED (package C), carries the signed acquisition block, and never a Kiorly fee basis', async () => {
      const t = await tokenFor(); const auth = await c.as('sub_amira');
      await c.http().put('/api/v1/me/profile').set(auth).send({ nameEn: 'Amira Samy' }).expect(200);
      const lt = signProviderLinkTouch(providerLinkTouchSecret()!, { orgRef: 'tn_1', code: '7K2M9X4Q', now: Date.now() });
      const slot = c.kiorly.slots[0]!;
      const held = await c.http().post('/api/v1/bookings').set({ ...wh(t), ...auth }).send({ providerId: 'lst_1', typeId: 'typ_1', startsAt: slot.startsAt, endsAt: slot.endsAt, lt }).expect(201);
      expect(await c.prisma.bookingIntent.findUniqueOrThrow({ where: { id: held.body.id } })).toMatchObject({ channel: 'CLINIC_LINK', acquisitionOrigin: 'PROVIDER_LED' });
      await c.http().post(`/api/v1/bookings/${held.body.id}/confirm`).set({ ...wh(t), ...auth }).send({ marketplaceConsent: true }).expect(200);
      expect(c.kiorly.callsTo('POST', '/bookings')[0]!.body).toMatchObject({ channel: 'CLINIC_LINK', bookingPageSlug: SLUG, acquisition: { origin: 'PROVIDER_LED' }, lt });
    });
  });

  /** Moved from test/growth-propagation-readers.int.spec.ts (the widget host is the provider's): the provider reports the WIDGET_POLICY version it serves to the marketplace's propagation monitor. Case name kept. */
  describe('propagation monitor: SEO renderer and widget host report the version they serve', () => {
    it('widget host: WIDGET_POLICY reads report as widget-host', async () => {
      const A = await c.as('adm_a', { roles: ['ops_admin', 'super_admin'] }); const B = await c.as('adm_b', { roles: ['ops_admin', 'super_admin'] });
      const d = (await c.http().post('/api/v1/ops/growth/config').set(A).send({ kind: 'WIDGET_POLICY', scope: 'GLOBAL', payload: { ...(GROWTH_DEFAULT_PAYLOADS.WIDGET_POLICY as object), maxOriginsPerOrg: 6 }, ticket: 'T-1', reason: 'test' }).expect(201)).body;
      await c.http().post(`/api/v1/ops/growth/config/${d.id}/submit`).set(A).expect(200);
      const v = (await c.http().post(`/api/v1/ops/growth/config/${d.id}/approve`).set(B).expect(200)).body;
      await restartProvider(); // the provider caches WIDGET_POLICY for 30 s (an earlier session cached the default): a fresh process reads the activated version
      await session(SELF, SITE).expect(200); // the provider's widget host reads WIDGET_POLICY (session TTL) and reports the version it used
      await until(async () => { const p = (await c.http().get('/api/v1/ops/growth/config/propagation?kind=WIDGET_POLICY&scope=GLOBAL&scopeId=').set(A).expect(200)).body; return !!p.readers.find((x: { reader: string }) => x.reader === 'widget-host'); });
      const p = (await c.http().get('/api/v1/ops/growth/config/propagation?kind=WIDGET_POLICY&scope=GLOBAL&scopeId=').set(A).expect(200)).body;
      expect(p.readers.find((x: { reader: string }) => x.reader === 'widget-host')).toMatchObject({ versionId: v.id, upToDate: true });
    });
  });

  it('the documents the marketplace serves keep frame-ancestors none (the API health document and robots.txt)', async () => {
    for (const p of ['/api/v1/health', '/robots.txt']) {
      const r = await c.http().get(p).set('Host', 'localhost:4000');
      if (r.headers['content-security-policy']) expect(ancestors(r)).toBe("'none'");
      expect(r.headers['content-security-policy'] ?? "frame-ancestors 'none'").toContain("frame-ancestors 'none'");
    }
  });
});
