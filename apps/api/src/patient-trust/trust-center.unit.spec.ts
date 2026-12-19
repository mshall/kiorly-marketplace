import { TRUST_LINKS, TRUST_REVIEWERS, TRUST_SECTIONS } from './trust-center.content';
import { TrustCenterService, fill, hostingRegion, trustFacts } from './trust-center.service';

const ph = (s: string) => [...s.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort().join(',');
const L = ['en', 'ar', 'fr', 'es'] as const;

describe('Trust Center content (V7-I s13)', () => {
  it('every title, statement and link label exists in all four languages with the same placeholders', () => {
    for (const s of TRUST_SECTIONS) {
      for (const l of L) expect(s.title[l].length).toBeGreaterThan(3);
      for (const st of s.statements) { for (const l of L) { expect(st.text[l].length).toBeGreaterThan(10); expect(ph(st.text[l])).toBe(ph(st.text.en)); } expect(st.verify.length).toBeGreaterThan(0); }
      for (const id of s.links) expect(TRUST_LINKS[id]).toBeDefined();
    }
    for (const l of Object.values(TRUST_LINKS)) for (const k of L) expect(l.label[k].length).toBeGreaterThan(3);
  });
  it('covers every topic the programme requires and links access history, revoke, sessions, export and support', () => {
    const ids = TRUST_SECTIONS.map((s) => s.id);
    for (const need of ['who_can_view', 'requested_access', 'export_and_closure', 'devices_and_recovery', 'messages_and_marketing', 'hosting', 'incidents']) expect(ids).toContain(need);
    for (const need of ['access_history', 'revoke_grant', 'sessions', 'export', 'support']) expect(Object.keys(TRUST_LINKS)).toContain(need);
  });
  it('legal and clinical matters are routed to a reviewer role and nobody is recorded as having approved them', () => {
    const reviews = TRUST_SECTIONS.flatMap((s) => s.statements.flatMap((st) => st.verify.filter((v) => v.kind === 'review')));
    expect(reviews.length).toBeGreaterThan(0);
    for (const r of reviews) expect(Object.keys(TRUST_REVIEWERS)).toContain((r as { owner: string }).owner);
    for (const r of Object.values(TRUST_REVIEWERS)) expect(r.name).toBeNull(); // names come from the founder, never invented
  });
  it('facts come from code constants, not copy: share limit 90, 60 s withdrawal, quiet hours', () => {
    expect(trustFacts()).toEqual({ maxDays: 90, withdrawSeconds: 60, quietStart: '21:00', quietEnd: '09:00' });
    expect(fill('x {maxDays} {nope}', { maxDays: 90 })).toBe('x 90 {nope}');
  });
  it('hosting region is read from the environment and is null when unknown (never guessed)', () => {
    expect(hostingRegion({ KIORLY_DATA_REGION: 'eu-central-1' } as never)).toBe('eu-central-1');
    expect(hostingRegion({ AWS_REGION: 'me-south-1' } as never)).toBe('me-south-1');
    expect(hostingRegion({} as never)).toBeNull();
  });
});

describe('TrustCenterService.build verifies against the running deployment', () => {
  const routes = new Set(['GET me/continuity/access-history', 'POST me/continuity/shares', 'DELETE me/continuity/shares/:id', 'DELETE me/continuity/delegations/:id', 'POST me/export', 'POST me/deletion', 'GET me/sessions', 'DELETE me/sessions/:id', 'POST support/guest-tickets', 'GET me/notice-preferences', 'GET me/preferences']);
  const make = (flagOn: boolean, have = routes) => { const s = new TrustCenterService({ values: () => [] } as never, { isEnabled: async () => flagOn } as never); s.routeIndex = () => have; return s; };
  const stmt = (r: Awaited<ReturnType<TrustCenterService['build']>>, id: string) => r.sections.flatMap((s) => s.statements).find((x) => x.id === id)!;

  it('shows a statement as fact only when its route exists and its flag is on', async () => {
    process.env.KIORLY_DATA_REGION = 'eu-central-1';
    const on = await make(true).build('en');
    expect(stmt(on, 'share_limited')).toMatchObject({ state: 'VERIFIED' });
    expect(stmt(on, 'share_limited').text).toContain('90 days');
    expect(stmt(on, 'hosting_region').text).toBe('This environment is hosted in eu-central-1.');
    const off = await make(false).build('en'); // continuity flag off: not stated
    expect(stmt(off, 'share_limited')).toMatchObject({ state: 'NOT_ACTIVE', text: 'Not available yet.' });
    expect(stmt(off, 'export')).toMatchObject({ state: 'VERIFIED' }); // not behind that flag
    const missing = await make(true, new Set()).build('en');
    expect(stmt(missing, 'export')).toMatchObject({ state: 'UNVERIFIED' });
    expect(stmt(missing, 'export').text).not.toMatch(/export your data/);
  });
  it('an unknown hosting region is not stated', async () => {
    delete process.env.KIORLY_DATA_REGION; delete process.env.AWS_REGION;
    expect(stmt(await make(true).build('en'), 'hosting_region').state).toBe('UNVERIFIED');
  });
  it('legal statements are in review with the reviewer role, and the policy has no approval', async () => {
    const r = await make(true).build('en');
    expect(stmt(r, 'retention_periods')).toMatchObject({ state: 'IN_REVIEW', reviewer: { role: 'Legal counsel', name: null, tracked: expect.stringContaining('NEEDS_HUMAN') } });
    expect(r.policy.approvals).toEqual([]);
    expect(r.policy.reviewStatus).toBe('PENDING_NAMED_REVIEW');
    expect(r.policy.revision).toMatch(/^2026-12-19\.[0-9a-f]{10}$/);
    expect(r.contact.supportRequestRoute).toBe('support/guest-tickets');
  });
  it('serves Arabic as written and falls back from unreviewed French and Spanish to English with a notice', async () => {
    const ar = await make(true).build('ar'); expect(ar.language).toMatchObject({ rendered: 'ar', degraded: false }); expect(ar.sections[0].title).toBe('مين يقدر يشوف سجلاتي');
    for (const l of ['fr', 'es']) { const r = await make(true).build(l); expect(r.language).toMatchObject({ requested: l, rendered: 'en', degraded: true }); expect(r.language.notice).toBeTruthy(); }
    expect((await make(true).build('zz')).language.requested).toBe('en');
  });
  it('links report availability from the real routes', async () => {
    const r = await make(false).build('en');
    const links = r.sections.flatMap((s) => s.links);
    expect(links.find((l) => l.id === 'export')).toMatchObject({ available: true, appRoute: '/account/export' });
    expect(links.find((l) => l.id === 'access_history')).toMatchObject({ available: false });
  });
});
