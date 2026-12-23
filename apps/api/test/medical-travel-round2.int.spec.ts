import 'reflect-metadata';
import { signKiorlyRequest } from '@kiorly/contracts';
import { encryptField } from '@kiorly/platform/common/crypto';
import { createCtx, TestCtx } from './harness';
import { seedEligibility } from '@kiorly/platform/test-kit/surgical-registry-fixture';

/** Medical travel round 2 on the real database: shifts, supplier blackout, documents, white label, API keys, multi-party agreements. Synthetic only. */
type H = Record<string, string>;
const MT = '/api/v1/medical-travel';

describe('medical travel round 2', () => {
  let c: TestCtx;
  let pat: H, pat2: H, ops: H, hpA: H, hpB: H, owner: H, other: H, coord: H, driver: H;
  const post = (h: H, url: string, body: unknown = {}) => c.http().post(url).set(h).send(body as object);
  const put = (h: H, url: string, body: unknown = {}) => c.http().put(url).set(h).send(body as object);
  const patch = (h: H, url: string, body: unknown = {}) => c.http().patch(url).set(h).send(body as object);
  const get = (h: H, url: string) => c.http().get(url).set(h);
  const del = (h: H, url: string) => c.http().delete(url).set(h);
  const later = (days: number) => new Date(Date.now() + days * 86_400_000).toISOString();

  beforeAll(async () => { c = await createCtx(); });
  afterAll(async () => { await c.close(); });

  let agency: string, base: string, surgeonId: string;
  beforeEach(async () => {
    await c.reset();
    pat = await c.as('sub_p1'); pat2 = await c.as('sub_p2');
    ops = { Authorization: `Bearer ${await c.token({ sub: 'adm1', roles: ['super_admin', 'ops_admin'], claims: { acr: 'urn:kiorly:acr:mfa', amr: ['mfa'], auth_time: Math.floor(Date.now() / 1000) } })}` };
    hpA = await c.as('sub_hp_a', { roles: ['hospital_partner'] }); hpB = await c.as('sub_hp_b', { roles: ['hospital_partner'] });
    owner = await c.as('sub_owner'); other = await c.as('sub_other'); coord = await c.as('sub_coord'); driver = await c.as('sub_drv');
    for (const sub of ['sub_p1', 'sub_p2']) await put(await c.as(sub), '/api/v1/me/profile', { nameEn: 'Synthetic Person', dateOfBirth: '1980-01-01', gender: 'FEMALE' }).expect(200);
    for (const key of ['kiorly.surgical_care', 'kiorly.surgical_travel']) await put(ops, `/api/v1/admin/flags/${key}/gate`, { gateId: 'TEST-FIXTURE-GATE', approver: 'test fixture', approvedOn: '2027-01-01', documentUrl: 'https://example.test/fixture' }).expect(200);
    await seedEligibility(c, ['sub_cl1'], ['fac_a', 'fac_b'], ['proc_knee']);
    surgeonId = (await c.prisma.registryPractitioner.findUniqueOrThrow({ where: { accountSub: 'sub_cl1' } })).id;
    await c.prisma.surgicalProcedure.create({ data: { procedureId: 'proc_knee', specialty: 'ORTHOPAEDICS', nameEn: 'Knee arthroscopy', nameAr: 'منظار ركبة', publicationStatus: 'PUBLISHED', marketsEnabled: ['EG'], categoryApprovedByMarket: { EG: true }, clinicalReviewBy: 'x', clinicalReviewedAt: new Date() } });
    for (const [sub, ref] of [['sub_hp_a', 'fac_a'], ['sub_hp_b', 'fac_b']]) await post(ops, '/api/v1/surgical-care/ops/scopes', { sub, kind: 'FACILITY', ref }).expect(201);
    agency = (await post(owner, `${MT}/agencies`, { country: 'EG', legalName: 'Synthetic Travel LLC', nameEn: 'Synthetic Travel', nameAr: 'سفر', licenceAuthority: 'SYN', licenceNumber: 'T-1', licenceValidTo: '2999-01-01', insuranceEvidenceRef: 'ins-1', languages: ['ar'], destinations: ['EG'], services: ['TRANSPORT'], supportContact: '+20000000000' }).expect(201)).body.id;
    base = `${MT}/agencies/${agency}`;
    await post(owner, `${base}/submit`).expect(201);
    await post(ops, `${MT}/review/agencies/${agency}`, { decision: 'APPROVED', reason: 'verified', agreementRef: 'kx-1' }).expect(201);
    await put(owner, `${base}/members`, { sub: 'sub_coord', role: 'COORDINATOR' }).expect(200);
    await put(owner, `${base}/members`, { sub: 'sub_drv', role: 'DRIVER' }).expect(200);
  });

  it('shifts show uncovered work; a supplier marked unavailable cannot be booked; recorded invoices raise signals', async () => {
    const trip = (await post(coord, `${base}/trips`, { travellerName: 'Direct One' }).expect(201)).body.id as string;
    const at = later(2);
    await post(coord, `${base}/trips/${trip}/items`, { responsibleKind: 'AGENCY', kind: 'ARRIVAL', title: 'Arrival', startsAt: at }).expect(201);
    expect((await get(coord, `${base}/coverage`).expect(200)).body.gaps).toHaveLength(1);
    const shift = { sub: 'sub_coord', startsAt: new Date(new Date(at).getTime() - 3_600_000).toISOString(), endsAt: new Date(new Date(at).getTime() + 3_600_000).toISOString() };
    await post(coord, `${base}/shifts`, shift).expect(201);
    await post(coord, `${base}/shifts`, shift).expect(409);
    await post(coord, `${base}/shifts`, { ...shift, sub: 'sub_drv' }).expect(400);
    expect((await get(coord, `${base}/coverage`).expect(200)).body.gaps).toEqual([]);

    const hotel = (await post(coord, `${base}/suppliers`, { kind: 'HOTEL', name: 'Synthetic Inn' }).expect(201)).body.id as string;
    for (const price of [900, 1200]) await post(owner, `${base}/suppliers/${hotel}/contracts`, { serviceScope: 'rooms', validFrom: later(-1), rates: [{ key: 'std', label: 'Standard', unitPriceMinor: price, currency: 'EGP' }] }).expect(201);
    const block = (await post(coord, `${base}/suppliers/${hotel}/unavailable`, { startsAt: later(10), endsAt: later(12) }).expect(201)).body.id as string;
    const stay = { supplierId: hotel, roomCategory: 'STD', checkIn: later(11), checkOut: later(13) };
    await post(coord, `${base}/trips/${trip}/accommodation`, stay).expect(409);
    await del(coord, `${base}/unavailable/${block}`).expect(200);
    const id = (await post(coord, `${base}/trips/${trip}/accommodation`, stay).expect(201)).body.id as string;
    await patch(owner, `${base}/accommodation/${id}`, { invoiceRef: 'inv-1', invoiceMinor: 5_000, invoiceDueAt: later(-1) }).expect(200);
    await get(coord, `${base}/supplier-signals`).expect(403);
    const signals = (await get(owner, `${base}/supplier-signals`).expect(200)).body;
    expect([signals.priceIncreases[0].fromMinor, signals.priceIncreases[0].toMinor, signals.overdueInvoices.length]).toEqual([900, 1200, 1]);
  });

  it('shares a document only with consent and only until withdrawn', async () => {
    const record = (await post(pat, '/api/v1/me/vault/uploads', { fileName: 'scan.pdf', mimeType: 'application/pdf', contentBase64: Buffer.from('%PDF-1.4 synthetic').toString('base64') }).expect(201)).body.id as string;
    const inquiry = (await c.prisma.travelInquiry.create({ data: { agencyId: agency, patientSub: 'sub_p1', procedureId: 'proc_knee', market: 'EG', sourceCountry: 'DE', groupRef: 'g1', origin: 'MARKETPLACE' } })).id;
    await post(pat, `${MT}/inquiries/${inquiry}/documents`, { recordId: record, consent: false }).expect(400);
    await post(pat2, `${MT}/inquiries/${inquiry}/documents`, { recordId: record, consent: true }).expect(404);
    const share = (await post(pat, `${MT}/inquiries/${inquiry}/documents`, { recordId: record, consent: true }).expect(201)).body.id as string;
    expect((await get(coord, `${base}/inquiries/${inquiry}/documents`).expect(200)).body).toHaveLength(1);
    await get(driver, `${base}/inquiries/${inquiry}/documents`).expect(403);
    await get(other, `${base}/documents/${share}/content`).expect(404);
    const file = await get(coord, `${base}/documents/${share}/content`).expect(200);
    expect(file.headers['content-disposition']).toContain('scan.pdf');
    expect(await c.prisma.auditLog.count({ where: { action: 'medical_travel.document_read' } })).toBe(1);
    await del(pat, `${MT}/document-shares/${share}`).expect(200);
    await get(coord, `${base}/documents/${share}/content`).expect(404);
  });

  it('white label page, scoped agency API keys, and an agreement that needs every party', async () => {
    await get({}, `${MT}/portals/synthetic-travel`).expect(404);
    await put(owner, `${base}/portal`, { slug: 'synthetic-travel', published: true, headlineEn: 'Hello', accent: '#112233' }).expect(200);
    expect((await get({}, `${MT}/portals/synthetic-travel`).expect(200)).body.agency.nameEn).toBe('Synthetic Travel');

    await post(coord, `${base}/api-keys`, { name: 'crm', scopes: ['leads:write'] }).expect(403);
    const made = (await post(owner, `${base}/api-keys`, { name: 'crm', scopes: ['leads:write'] }).expect(201)).body;
    expect(JSON.stringify((await get(owner, `${base}/api-keys`).expect(200)).body)).not.toContain(made.key);
    const api = { 'x-kx-agency-key': made.key as string };
    await post(api, `${MT}/partner-api/leads`, { name: 'From API' }).expect(201);
    await get(api, `${MT}/partner-api/trips`).expect(403);
    await post({ 'x-kx-agency-key': 'kxa_wrong' }, `${MT}/partner-api/leads`, { name: 'No' }).expect(401);
    await del(owner, `${base}/api-keys/${made.id}`).expect(200);
    await post(api, `${MT}/partner-api/leads`, { name: 'Late' }).expect(401);

    const agr = (await post(owner, `${base}/agreements`, { counterpartyKind: 'FACILITY', counterpartyId: 'fac_a', validFrom: later(-1), parties: [{ partyKind: 'FACILITY', partyId: 'fac_b' }] }).expect(201)).body.id as string;
    expect((await post(hpA, `${MT}/facilities/fac_a/agreements/${agr}/decision`, { decision: 'ACTIVE' }).expect(201)).body.status).toBe('PROPOSED');
    await post(hpA, `${MT}/facilities/fac_a/agreements/${agr}/decision`, { decision: 'ACTIVE' }).expect(409);
    expect((await get(hpA, `${MT}/facilities/fac_a/agreements`).expect(200)).body[0].status).toBe('WAITING_OTHERS');
    expect((await post(hpB, `${MT}/facilities/fac_b/agreements/${agr}/decision`, { decision: 'ACTIVE' }).expect(201)).body.status).toBe('ACTIVE');

    const mf = await get(hpA, '/api/v1/surgical-care/discovery/my-facilities'); expect([mf.status, mf.body.error ?? null]).toEqual([200, null]); expect(mf.body.map((f: { id: string }) => f.id)).toEqual(['fac_a']);
    const links = (await get(hpA, '/api/v1/surgical-care/discovery/facilities/fac_a/affiliations').expect(200)).body;
    expect(links[0].practitioner.id).toBe(surgeonId);
    await get(hpB, '/api/v1/surgical-care/discovery/facilities/fac_a/affiliations').expect(403);
  });

  /** A signed call exactly as a provider's own product sends it. */
  const signed = (method: 'GET' | 'POST', path: string, org: string, body?: unknown) => {
    const { headers } = signKiorlyRequest({ clientKey: 'kx_dev_client', clientSecret: 'kx_dev_webhook_secret', method, path, ...(body ? { body: JSON.stringify(body) } : {}) });
    const req = method === 'GET' ? c.http().get(path) : c.http().post(path).set('content-type', 'application/json');
    req.set({ ...headers, 'X-Kiorly-Org-Ref': org });
    return body ? req.send(JSON.stringify(body)) : req;
  };

  it('a provider sees a coordination request only after the patient agrees, and only its own; entitlement can be withdrawn', async () => {
    const trip = (await post(coord, `${base}/trips`, { travellerName: 'Synthetic Person' }).expect(201)).body.id as string;
    await post(coord, `${base}/trips/${trip}/coordinations`, { product: 'CLINIC', providerOrgRef: 'org_alpha', service: 'CONSULTATION' }).expect(400);
    await c.prisma.travelTrip.update({ where: { id: trip }, data: { patientSub: 'sub_p1' } });
    await post(driver, `${base}/trips/${trip}/coordinations`, { product: 'CLINIC', providerOrgRef: 'org_alpha', service: 'CONSULTATION' }).expect(403);
    const id = (await post(coord, `${base}/trips/${trip}/coordinations`, { product: 'NURSE', providerOrgRef: 'org_alpha', service: 'NURSING_VISIT', preferredAt: later(3) }).expect(201)).body.id as string;
    const P = '/api/v1/vertical/medical-travel/coordinations';
    expect((await signed('GET', P, 'org_alpha').expect(200)).body).toEqual([]);
    await c.http().get(P).expect(401);
    await post(pat2, `${MT}/coordinations/${id}/consent`, { agree: true }).expect(404);
    await post(pat, `${MT}/coordinations/${id}/consent`, { agree: true }).expect(201);
    const seen = (await signed('GET', P, 'org_alpha').expect(200)).body;
    expect(seen).toHaveLength(1);
    expect(seen[0]).toMatchObject({ service: 'NURSING_VISIT', patientName: 'Synthetic Person' });
    expect(JSON.stringify(seen)).not.toMatch(/sub_p1|dateOfBirth/);
    expect((await signed('GET', P, 'org_beta').expect(200)).body).toEqual([]);
    await signed('POST', `${P}/${id}/response`, 'org_beta', { status: 'ACCEPTED' }).expect(404);
    await signed('POST', `${P}/${id}/response`, 'org_alpha', { status: 'COMPLETED' }).expect(409);
    await signed('POST', `${P}/${id}/response`, 'org_alpha', { status: 'ACCEPTED', scheduledAt: later(3) }).expect(201);
    await post(pat, `${MT}/coordinations/${id}/consent`, { agree: false }).expect(201);
    expect((await signed('GET', P, 'org_alpha').expect(200)).body).toEqual([]);

    await post(owner, `${MT}/review/agencies/${agency}/entitlement`, { active: false, reason: 'test' }).expect(403);
    await post(ops, `${MT}/review/agencies/${agency}/entitlement`, { active: false, reason: 'contract ended' }).expect(201);
    await get(owner, `${base}/coordinations`).expect(403);
    expect((await c.prisma.travelAgency.findUniqueOrThrow({ where: { id: agency } })).status).toBe('APPROVED');
    await post(ops, `${MT}/review/agencies/${agency}/entitlement`, { active: true, reason: 'renewed' }).expect(201);
    await get(owner, `${base}/coordinations`).expect(200);
  });

  it('a Dental registration shared by many practices sees only the requests of the practice it names', async () => {
    const KEY = { id: 'reg_dental_syn', key: 'kd_syn_client', secret: 'kd_syn_webhook_secret_000' };
    await c.prisma.partnerRegistration.create({ data: { id: KEY.id, kind: 'DENTAL', name: KEY.id, baseUrl: 'http://127.0.0.1:1', clientKey: KEY.key, clientSecretEnc: encryptField('cs_unused_0123456789'), webhookSecretEnc: encryptField(KEY.secret) } });
    const P = '/api/v1/vertical/medical-travel/coordinations';
    const dental = (practice: string) => {
      const sig = signKiorlyRequest({ clientKey: KEY.key, clientSecret: KEY.secret, method: 'GET', path: P });
      return c.http().get(P).set({ ...(sig.headers as unknown as H), 'x-kiorly-org-ref': practice });
    };
    const trip = (await post(coord, `${base}/trips`, { travellerName: 'Synthetic Person' }).expect(201)).body.id as string;
    await c.prisma.travelTrip.update({ where: { id: trip }, data: { patientSub: 'sub_p1' } });
    const id = (await post(coord, `${base}/trips/${trip}/coordinations`, { product: 'DENTAL', providerOrgRef: 'practice_a', service: 'DENTAL_VISIT' }).expect(201)).body.id as string;
    await post(pat, `${MT}/coordinations/${id}/consent`, { agree: true }).expect(201);
    expect((await dental('practice_a').expect(200)).body).toHaveLength(1);
    expect((await dental('practice_b').expect(200)).body).toEqual([]);
  });
});
