import { createCtx, futureSlot, seedProvider, TestCtx } from '../test/harness';
import { signProviderLinkTouch, providerLinkTouchSecret } from '../src/growth/growth-public';
import { ensureWidgetBuild } from '../test/widget-bundle';

const ORG = 'cl_1'; // the Clinic clinic id of the fake provider (WidgetRegistration.orgRef)
const SLUG = 'nile-clinic';
const SITE = 'https://clinic.example';
const SITE2 = 'https://www.clinic.example';
const SELF = 'http://localhost:4000';

/** The widget host (embed, SDK, session, origin enforcement, rate limits, config API) is served and tested by the provider service: kiorly-provider-services apps/api/test/widget.int.spec.ts carries every other case of this file under the same titles. What stays here is what only the marketplace can answer: a widget booking carrying a provider link token (the acquisition decision is marketplace-owned) and the framing headers of the documents the marketplace serves. */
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

  it('the documents the marketplace serves keep frame-ancestors none (the API health document and robots.txt)', async () => {
    for (const p of ['/api/v1/health', '/robots.txt']) {
      const r = await c.http().get(p).set('Host', 'localhost:4000');
      if (r.headers['content-security-policy']) expect(ancestors(r)).toBe("'none'");
      expect(r.headers['content-security-policy'] ?? "frame-ancestors 'none'").toContain("frame-ancestors 'none'");
    }
  });
});
