import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { KIORLY_HEADERS, LOINC_REQUIRED_NOTICE, RADLEX_LICENCE_URL, signKiorlyRequest, validateReferenceFeedPage, verifyReferenceFeedPage } from '@kiorly/contracts';
import { createCtx, productHeaders, TestCtx } from './harness';

/** Reference catalogues (ADR-063). Every row used here is SYNTHETIC and labelled TEST (test/fixtures/reference/README.md); none of it is catalogue content. */
const BASE = '/api/v1/admin/reference-catalogues';
const FEED = '/api/v1/reference/v1';
const SECRET = 'ff_dev_secret_change_me';
const fx = (n: string) => readFileSync(join(__dirname, 'fixtures/reference', n));

describe('reference catalogues: import, maker-checker, versions, feed', () => {
  let c: TestCtx;
  beforeAll(async () => { c = await createCtx(); });
  afterAll(async () => { await c.close(); });
  beforeEach(async () => { await c.reset(); await resetRef(); });
  // the catalogue tables are append-only (triggers); a test run starts from the empty state by truncating, which skips row triggers
  const resetRef = async () => {
    await c.prisma.$executeRawUnsafe(`TRUNCATE "ReferenceItem", "ReferenceImport", "ReferenceImportRow", "ReferenceImportIssue" RESTART IDENTITY`);
    await c.prisma.$executeRawUnsafe(`UPDATE "ReferenceCatalogue" SET "currentSnapshotSeq" = 0, "itemCount" = 0, "licenceCode" = NULL, "asOf" = NULL, "sourceName" = NULL, "sourceVersion" = NULL, "exportAllowed" = (kind = 'LAB_LOINC')`);
  };
  const tok = async (sub: string, roles: string[]) => ({ Authorization: `Bearer ${await c.token({ sub, roles, email: `${sub}@example.com` })}` });
  const sa1 = () => tok('super_1', ['super_admin']), sa2 = () => tok('super_2', ['super_admin']), ops = () => tok('ops_1', ['ops_admin']), fin = () => tok('fin_1', ['finance']), kadm = () => tok('kadm_1', ['kiorly_admin']), kops = () => tok('kops_1', ['kiorly_ops']);
  type H = () => Promise<{ Authorization: string }>;
  const meta = (o: Record<string, unknown> = {}) => ({ sourceName: 'TEST file (synthetic)', sourceAsOf: '2026-11-01', licenceCode: 'TEST_FIXTURE', licenceEvidenceRef: 'TEST-EVIDENCE-0001', ...o });
  const create = async (who: H, kind: string, o: Record<string, unknown> = {}, status = 201) => (await c.http().post(`${BASE}/${kind}/imports`).set(await who()).send(meta(o)).expect(status)).body;
  const upload = async (who: H, id: string, file: string, status = 200) => (await c.http().put(`${BASE}/imports/${id}/file?name=${file}`).set(await who()).set('Content-Type', 'application/octet-stream').send(fx(file)).expect(status)).body;
  const act = async (who: H, id: string, action: string, body: object = {}, status = 200) => (await c.http().post(`${BASE}/imports/${id}/${action}`).set(await who()).send(body).expect(status)).body;
  /** create + upload + submit by the maker, approve by the second admin */
  const publish = async (kind: string, file: string, o: Record<string, unknown> = {}) => {
    const imp = await create(sa1, kind, o); const v = await upload(sa1, imp.id, file);
    expect(v.status).toBe('VALIDATED');
    await act(sa1, imp.id, 'submit', { acknowledgeWarnings: true });
    return act(sa2, imp.id, 'approve', { note: 'checked' });
  };
  const items = async (kind: string, qs = '', who: H = ops) => (await c.http().get(`${BASE}/${kind}/items${qs}`).set(await who()).expect(200)).body;

  it('roles: nobody anonymous, finance refused, ops_admin reads but cannot import, kiorly roles follow the allow-list', async () => {
    await c.http().get(BASE).expect(401);
    await c.http().get(BASE).set(await fin()).expect(403);
    await c.http().get(BASE).set(await ops()).expect(200);
    await c.http().post(`${BASE}/DRUG_EG/imports`).set(await ops()).send(meta()).expect(403);
    await c.http().get(BASE).set(await kops()).expect(200);
    await c.http().post(`${BASE}/DRUG_EG/imports`).set(await kops()).send(meta()).expect(403);
    const imp = await create(kadm, 'DRUG_EG'); // kiorly_admin may MAKE an import
    expect(imp.createdBy).toBe('kadm_1');
    await c.http().post(`${BASE}/imports/${imp.id}/approve`).set(await kadm()).send({}).expect(403); // never approve
    await c.http().post(`${BASE}/imports/${imp.id}/approve`).set(await ops()).send({}).expect(403);
  });

  it('both catalogues start EMPTY with licence pending, attribution and the LOINC notice verbatim; nothing is seeded', async () => {
    const o = (await c.http().get(BASE).set(await ops()).expect(200)).body;
    expect(o.catalogues.map((x: any) => [x.kind, x.itemCount, x.snapshotSeq, x.licenceCode])).toEqual([['DRUG_EG', 0, 0, null], ['LAB_LOINC', 0, 0, null], ['RAD_LOINC_PLAYBOOK', 0, 0, null], ['DENTAL_PROCEDURE_CURATED', 0, 0, null]]); // 1.70.0 appends imaging and dental
    expect(o.catalogues[1].attributionText).toBe(LOINC_REQUIRED_NOTICE);
    expect(o.catalogues[0].exportAllowed).toBe(false);
    expect((await items('DRUG_EG')).items).toEqual([]);
    expect(o.capabilities).toMatchObject({ canImport: false, canApprove: false });
  });

  it('an import needs source, as-of date, an allowed licence and licence evidence; TEST_FIXTURE is refused outside a test run; LOINC needs its release', async () => {
    await create(sa1, 'DRUG_EG', { licenceEvidenceRef: '' }, 400);
    await create(sa1, 'DRUG_EG', { sourceName: '' }, 400);
    await create(sa1, 'DRUG_EG', { sourceAsOf: 'yesterday' }, 400);
    await create(sa1, 'DRUG_EG', { sourceAsOf: '2999-01-01' }, 400);
    await create(sa1, 'DRUG_EG', { licenceCode: 'LOINC_LICENCE' }, 400);
    await create(sa1, 'NOPE', {}, 400);
    await create(sa1, 'LAB_LOINC', { licenceCode: 'LOINC_LICENCE' }, 400); // no release
    const prev = process.env.NODE_ENV; process.env.NODE_ENV = 'production';
    try { const r = await create(sa1, 'DRUG_EG', {}, 403); expect(r.code).toBe('TEST_FIXTURE_REFUSED'); } finally { process.env.NODE_ENV = prev; }
    const ok = await create(sa1, 'LAB_LOINC', { licenceCode: 'LOINC_LICENCE', sourceVersion: 'TEST 0.0' });
    expect(ok.status).toBe('DRAFT');
  });

  it('a bad file never reaches approval: errors are listed per row, the import stays DRAFT and cannot be submitted', async () => {
    const imp = await create(sa1, 'DRUG_EG');
    const v = await upload(sa1, imp.id, 'TEST-drugs-bad.csv');
    expect(v.status).toBe('DRAFT'); expect(v.errorCount).toBe(5);
    const issues = (await c.http().get(`${BASE}/imports/${imp.id}/issues?severity=ERROR`).set(await ops()).expect(200)).body.items;
    expect(issues.map((x: any) => x.code).sort()).toEqual(['BAD_DATE', 'BAD_GTIN', 'DUPLICATE_KEY', 'MISSING_REG_NO', 'PRICE_WITHOUT_SOURCE']);
    expect((await act(sa1, imp.id, 'submit', {}, 409)).code).toBe('NOT_VALIDATED');
    await c.http().put(`${BASE}/imports/${imp.id}/file?name=x.csv`).set(await sa2()).set('Content-Type', 'application/octet-stream').send(fx('TEST-drugs-v1.csv')).expect(403); // only the maker uploads
    await c.http().put(`${BASE}/imports/${imp.id}/file?name=x.csv`).set(await sa1()).set('Content-Type', 'application/json').send({}).expect(400);
  });

  it('maker-checker: the maker cannot approve or reject, a second super admin applies it in one step, the diff is exact', async () => {
    const imp = await create(sa1, 'DRUG_EG');
    const v = await upload(sa1, imp.id, 'TEST-drugs-v1.csv');
    expect(v.diff).toMatchObject({ added: 3, changed: 0, unchanged: 0, withdrawn: 0, baseSnapshotSeq: 0 });
    await act(sa1, imp.id, 'submit', {});
    expect((await act(sa1, imp.id, 'approve', {}, 403)).code).toBe('TWO_PERSON_RULE');
    expect((await act(sa1, imp.id, 'reject', { note: 'no' }, 403)).code).toBe('TWO_PERSON_RULE');
    expect((await act(sa1, imp.id, 'cancel', {}, 200)).status).toBe('CANCELLED'); // the maker may withdraw it
    const imp2 = await create(sa1, 'DRUG_EG'); await upload(sa1, imp2.id, 'TEST-drugs-v1.csv'); await act(sa1, imp2.id, 'submit', {});
    const done = await act(sa2, imp2.id, 'approve', { note: 'ok' });
    expect(done).toMatchObject({ status: 'APPLIED', appliedSnapshotSeq: 1, decidedBy: 'super_2' });
    const o = (await c.http().get(BASE).set(await ops()).expect(200)).body.catalogues[0];
    expect(o).toMatchObject({ snapshotSeq: 1, itemCount: 3, licenceCode: 'TEST_FIXTURE', asOf: '2026-11-01' });
    expect((await act(sa2, imp2.id, 'approve', {}, 409)).code).toBe('NOT_PENDING');
    const audit = await c.prisma.auditLog.findMany({ where: { action: { startsWith: 'reference.' } } });
    expect(audit.map((a) => a.action)).toEqual(expect.arrayContaining(['reference.import_created', 'reference.import_submitted', 'reference.import_applied', 'reference.import_cancelled']));
    expect(JSON.stringify(audit.map((a) => a.metadata))).not.toMatch(/TEST BRAND/); // checksums and counts only, no row data
  });

  it('the database repeats the rules: no update or delete of a version, no self-approval, no change of provenance', async () => {
    await publish('DRUG_EG', 'TEST-drugs-v1.csv');
    await expect(c.prisma.$executeRawUnsafe(`UPDATE "ReferenceItem" SET "nameEn" = 'x'`)).rejects.toThrow(/append-only/);
    await expect(c.prisma.$executeRawUnsafe(`DELETE FROM "ReferenceItem"`)).rejects.toThrow(/append-only/);
    await expect(c.prisma.$executeRawUnsafe(`UPDATE "ReferenceImport" SET "decidedBy" = "createdBy"`)).rejects.toThrow();
    await expect(c.prisma.$executeRawUnsafe(`UPDATE "ReferenceImport" SET "sourceName" = 'x'`)).rejects.toThrow();
    await expect(c.prisma.$executeRawUnsafe(`DELETE FROM "ReferenceImport"`)).rejects.toThrow(/history/);
    await expect(c.prisma.$executeRawUnsafe(`UPDATE "ReferenceItem" SET "isCurrent" = false`)).rejects.toThrow(); // closing needs effectiveTo (CHECK)
  });

  it('search is Arabic aware, filtered and keyset paginated; withdrawn items stay visible on request', async () => {
    await publish('DRUG_EG', 'TEST-drugs-v1.csv');
    expect((await items('DRUG_EG', '?q=alpha')).items.map((x: any) => x.code)).toEqual(['TEST-REG-0001']);
    expect((await items('DRUG_EG', `?q=${encodeURIComponent('الفا')}`)).items.map((x: any) => x.code)).toEqual(['TEST-REG-0001']); // matches the stored "ألفا"
    expect((await items('DRUG_EG', '?q=6299000000026')).items.map((x: any) => x.code)).toEqual(['TEST-REG-0002']);
    expect((await items('DRUG_EG', '?form=TEST-FORM-SYRUP')).items.map((x: any) => x.code)).toEqual(['TEST-REG-0003']);
    expect((await items('DRUG_EG', '?hasArabic=true')).items).toHaveLength(2);
    const p1 = await items('DRUG_EG', '?limit=2'); expect(p1.items).toHaveLength(2); expect(p1.nextCursor).toBeTruthy();
    const p2 = await items('DRUG_EG', `?limit=2&cursor=${p1.nextCursor}`); expect(p2.items).toHaveLength(1); expect(p2.nextCursor).toBeNull();
    expect([...p1.items, ...p2.items].map((x: any) => x.code).sort()).toEqual(['TEST-REG-0001', 'TEST-REG-0002', 'TEST-REG-0003']);
    await c.http().get(`${BASE}/DRUG_EG/items?cursor=!!`).set(await ops()).expect(400);
    const f = (await c.http().get(`${BASE}/DRUG_EG/facets`).set(await ops()).expect(200)).body;
    expect(f.form).toEqual(['TEST-FORM-CAPSULE', 'TEST-FORM-SYRUP', 'TEST-FORM-TABLET']);
  });

  it('a second import shows the diff, appends versions, withdraws absent items (tombstone) and keeps history', async () => {
    await publish('DRUG_EG', 'TEST-drugs-v1.csv');
    const imp = await create(sa2, 'DRUG_EG', { sourceAsOf: '2026-11-15' });
    const v = await upload(sa2, imp.id, 'TEST-drugs-v2.csv');
    expect(v.diff).toMatchObject({ added: 1, changed: 1, unchanged: 1, withdrawn: 1, baseSnapshotSeq: 1 });
    expect(v.diff.samples.changed[0].fields.some((x: any) => x.field === 'name' && x.to === 'TEST BRAND BETA 250 RENAMED')).toBe(true);
    expect(v.diff.samples.withdrawn[0].code).toBe('TEST-REG-0003');
    const csv = (await c.http().get(`${BASE}/imports/${imp.id}/diff.csv`).set(await ops()).expect(200)).text;
    expect(csv).toContain('ADDED,"TEST-REG-0004"'); expect(csv).toContain('WITHDRAWN,"TEST-REG-0003"');
    expect((await act(sa2, imp.id, 'submit', {}, 409)).code).toBe('WARNINGS_NOT_ACKNOWLEDGED'); expect(v.warningCount).toBe(1); // 1 of 3 items withdrawn: a large removal needs an explicit acknowledgement
    await act(sa2, imp.id, 'submit', { acknowledgeWarnings: true }); await act(sa1, imp.id, 'approve', {});
    expect((await items('DRUG_EG')).items.map((x: any) => x.code)).toEqual(['TEST-REG-0001', 'TEST-REG-0002', 'TEST-REG-0004']);
    expect((await items('DRUG_EG', '?status=WITHDRAWN')).items.map((x: any) => x.code)).toEqual(['TEST-REG-0003']);
    const h = (await c.http().get(`${BASE}/DRUG_EG/items/TEST-REG-0002`).set(await ops()).expect(200)).body;
    expect(h.history.map((x: any) => [x.version, x.nameEn, x.snapshotSeq])).toEqual([[2, 'TEST BRAND BETA 250 RENAMED', 2], [1, 'TEST BRAND BETA 250', 1]]);
    const unchanged = (await c.http().get(`${BASE}/DRUG_EG/items/TEST-REG-0001`).set(await ops()).expect(200)).body;
    expect(unchanged.history).toHaveLength(1); // an unchanged row is not re-versioned
  });

  it('a stale base is refused: a file checked before another import was applied must be compared again', async () => {
    const a = await create(sa1, 'DRUG_EG'); await upload(sa1, a.id, 'TEST-drugs-v1.csv');
    const b = await create(sa1, 'DRUG_EG'); await upload(sa1, b.id, 'TEST-drugs-v2.csv');
    await act(sa1, a.id, 'submit', {}); await act(sa1, b.id, 'submit', { acknowledgeWarnings: true });
    await act(sa2, a.id, 'approve', {});
    expect((await act(sa2, b.id, 'approve', {}, 409)).code).toBe('BASE_CHANGED');
    const r = await act(sa1, b.id, 'rediff'); expect(r.diff.baseSnapshotSeq).toBe(1); expect(r.status).toBe('PENDING_APPROVAL');
    await act(sa2, b.id, 'approve', {});
  });

  it('rollback is a new maker-checker import that republishes an earlier snapshot; nothing is deleted', async () => {
    await publish('DRUG_EG', 'TEST-drugs-v1.csv');
    const imp2 = await create(sa1, 'DRUG_EG'); await upload(sa1, imp2.id, 'TEST-drugs-v2.csv'); await act(sa1, imp2.id, 'submit', { acknowledgeWarnings: true }); await act(sa2, imp2.id, 'approve', {});
    await c.http().post(`${BASE}/DRUG_EG/restore`).set(await sa1()).send({ toSnapshotSeq: 2 }).expect(400); // not an earlier snapshot
    const r = (await c.http().post(`${BASE}/DRUG_EG/restore`).set(await sa1()).send({ toSnapshotSeq: 1, note: 'undo' }).expect(201)).body;
    expect(r).toMatchObject({ status: 'VALIDATED', restoreOfSeq: 1 }); expect(r.diff).toMatchObject({ added: 0, changed: 1, reinstated: 1, withdrawn: 1 });
    await act(sa1, r.id, 'submit', { acknowledgeWarnings: true }); expect((await act(sa1, r.id, 'approve', {}, 403)).code).toBe('TWO_PERSON_RULE'); await act(sa2, r.id, 'approve', {});
    expect((await items('DRUG_EG')).items.map((x: any) => [x.code, x.nameEn])).toEqual([['TEST-REG-0001', 'TEST BRAND ALPHA 100'], ['TEST-REG-0002', 'TEST BRAND BETA 250'], ['TEST-REG-0003', 'TEST BRAND GAMMA 5']]);
    const h = (await c.http().get(`${BASE}/DRUG_EG/items/TEST-REG-0002`).set(await ops()).expect(200)).body;
    expect(h.history).toHaveLength(3); // v1, v2 (renamed), v3 (restored): the middle version is still there
    expect(await c.prisma.referenceImport.count({ where: { status: { in: ['APPLIED', 'SUPERSEDED'] } } })).toBe(3);
  });

  it('LOINC: the release is recorded, the notice is on the catalogue and in every export, the export is licence gated and audited', async () => {
    await c.http().get(`${BASE}/DRUG_EG/export.csv`).set(await ops()).expect(403); // EDA list: export off until a human switches it on
    await c.http().get(`${BASE}/LAB_LOINC/export.csv`).set(await ops()).expect(404); // nothing imported yet
    await publish('LAB_LOINC', 'TEST-loinc-v1.csv', { licenceCode: 'TEST_FIXTURE', sourceVersion: 'TEST 0.0' });
    const o = (await c.http().get(BASE).set(await ops()).expect(200)).body.catalogues[1];
    expect(o).toMatchObject({ sourceVersion: 'TEST 0.0', itemCount: 4 }); expect(o.attributionText).toContain('http://loinc.org/license');
    const ex = await c.http().get(`${BASE}/LAB_LOINC/export.csv?q=analyte`).set(await ops()).expect(200);
    expect(ex.text).toContain(`# ${LOINC_REQUIRED_NOTICE}`); expect(ex.text).toContain('version TEST 0.0'); expect(ex.text).toContain('990011-9'); expect(ex.text).not.toContain('990041-6'); // filter respected (the survey row has no "analyte")
    expect((await c.prisma.auditLog.count({ where: { action: 'reference.export' } }))).toBe(1);
    const dep = (await items('LAB_LOINC', '?lifecycle=DEPRECATED')).items; expect(dep.map((x: any) => x.code)).toEqual(['990031-7']);
    const tp = (await items('LAB_LOINC', '?q=survey')).items[0]; expect(tp.payload.externalCopyrightNotice).toMatch(/TEST third-party/);
    await c.http().patch(`${BASE}/DRUG_EG`).set(await ops()).send({ exportAllowed: true, reason: 'because' }).expect(403);
    await c.http().patch(`${BASE}/DRUG_EG`).set(await sa1()).send({ exportAllowed: true }).expect(400); // reason required
    await c.http().patch(`${BASE}/DRUG_EG`).set(await sa1()).send({ exportAllowed: true, reason: 'counsel decision TEST' }).expect(200);
  });

  it('feed: signed pages, since and keyset paging, tombstones, product scoping, replay and wrong secret refused', async () => {
    await publish('DRUG_EG', 'TEST-drugs-v1.csv');
    const imp2 = await create(sa1, 'DRUG_EG'); await upload(sa1, imp2.id, 'TEST-drugs-v2.csv'); await act(sa1, imp2.id, 'submit', { acknowledgeWarnings: true }); await act(sa2, imp2.id, 'approve', {});
    const get = (product: string, qs = '', secret = SECRET) => { const path = `${FEED}/DRUG_EG/snapshot`; return c.http().get(`${path}${qs}`).set(productHeaders(product, path, secret)); };
    const full = (await get('kiorly-pharmacy').expect(200)).body;
    expect(validateReferenceFeedPage(full)).toEqual([]); expect(verifyReferenceFeedPage(SECRET, full)).toBe(true); expect(verifyReferenceFeedPage('another-secret-another-secret-1', full)).toBe(false);
    expect(full).toMatchObject({ contract: 'kiorex.reference-feed.v1', kind: 'DRUG_EG', since: 0, snapshotSeq: 2, nextAfter: null });
    expect(full.items.map((x: any) => [x.itemKey, x.status, x.version, x.snapshotSeq])).toEqual([['TEST-REG-0001', 'ACTIVE', 1, 1], ['TEST-REG-0002', 'ACTIVE', 2, 2], ['TEST-REG-0003', 'WITHDRAWN', 2, 2], ['TEST-REG-0004', 'ACTIVE', 1, 2]]);
    expect(full.items[0].source).toMatchObject({ licenceCode: 'TEST_FIXTURE', asOf: '2026-11-01' }); expect(full.catalogue.attributionText).toMatch(/Egyptian Drug Authority/);
    const delta = (await get('kiorly-pharmacy', '?since=1').expect(200)).body; expect(delta.items.map((x: any) => x.itemKey)).toEqual(['TEST-REG-0002', 'TEST-REG-0003', 'TEST-REG-0004']);
    expect((await get('kiorly-pharmacy', '?since=2').expect(200)).body.items).toEqual([]);
    const p1 = (await get('kiorly-pharmacy', '?limit=3').expect(200)).body; expect(p1.nextAfter).toBe('TEST-REG-0003');
    const p2 = (await get('kiorly-pharmacy', `?limit=3&after=${p1.nextAfter}`).expect(200)).body; expect(p2.items.map((x: any) => x.itemKey)).toEqual(['TEST-REG-0004']);
    await get('kiorly-lab').expect(403); // the Lab does not use the medicine list
    await get('kiorly-pharmacy', '', 'wrong-secret').expect(401);
    await get('kiorly-pharmacy', '?since=-1').expect(400); await get('kiorly-pharmacy', '?limit=99999').expect(400);
    await c.http().get(`${FEED}/DRUG_EG/snapshot`).expect(401);
    const path = `${FEED}/DRUG_EG/snapshot`; const hdr = productHeaders('kiorly-pharmacy', path);
    await c.http().get(path).set(hdr).expect(200); await c.http().get(path).set(hdr).expect(401); // nonce replay
    const cats = (await c.http().get(`${FEED}/catalogues`).set(productHeaders('kiorly-lab', `${FEED}/catalogues`)).expect(200)).body; expect(cats.items.map((x: any) => x.kind)).toEqual(['LAB_LOINC']);
    const etagRes = await get('kiorly-pharmacy').expect(200); const etag = etagRes.headers.etag; expect(etag).toBeTruthy();
    const p = `${FEED}/DRUG_EG/snapshot`; await c.http().get(p).set(productHeaders('kiorly-pharmacy', p)).set('If-None-Match', etag).expect(304);
    process.env.REFERENCE_FEED_DISABLED = 'true'; try { await get('kiorly-pharmacy').expect(404); } finally { delete process.env.REFERENCE_FEED_DISABLED; }
  });

  it('feed with the DEDICATED per-product clients (KIORLY_REFERENCE_FEED_CLIENTS): scoped by kind (403), rotation with two secrets, revoke one product, no fallback to the plan-price pair', async () => {
    await publish('DRUG_EG', 'TEST-drugs-v1.csv');
    const PH = { product: 'kiorly-pharmacy', keyId: 'rf-pharmacy-key-1', secret: 'pharmacy-secret-pharmacy-secret-0123456789' };
    const PH2 = { product: 'kiorly-pharmacy', keyId: 'rf-pharmacy-key-2', secret: 'pharmacy-NEXT-secret-pharmacy-0123456789' };
    const LAB = { product: 'kiorly-lab', keyId: 'rf-lab-key-00001', secret: 'lab-secret-lab-secret-lab-secret-0123456789' };
    const PLANS = { key: 'kx-plans-key-1', secret: 'plans-secret-plans-secret-0123456789' };
    const signed = (path: string, k: { keyId: string; secret: string }) => { const h = { ...signKiorlyRequest({ clientKey: k.keyId, clientSecret: k.secret, method: 'GET', path }).headers }; delete (h as Record<string, string>)[KIORLY_HEADERS.clientSecret]; return h; };
    const path = `${FEED}/DRUG_EG/snapshot`, lab = `${FEED}/LAB_LOINC/snapshot`;
    delete process.env.KIORLY_REFERENCE_FEED_CLIENTS;
    process.env.KIORLY_PLANS_ADMIN_CLIENT_KEY = PLANS.key; process.env.KIORLY_PLANS_ADMIN_CLIENT_SECRET = PLANS.secret;
    try {
      await c.http().get(path).set(signed(path, PH)).expect(401); // unset: nothing is served
      await c.http().get(path).set(signed(path, { keyId: PLANS.key, secret: PLANS.secret })).expect(401); // the plan-price pair is NOT accepted on the feed
      process.env.KIORLY_REFERENCE_FEED_CLIENTS = JSON.stringify([PH, LAB]);
      const page = (await c.http().get(`${path}?since=0`).set(signed(path, PH)).expect(200)).body;
      expect(validateReferenceFeedPage(page)).toEqual([]); expect(verifyReferenceFeedPage(PH.secret, page)).toBe(true); expect(verifyReferenceFeedPage(LAB.secret, page)).toBe(false); expect(page.items).toHaveLength(3);
      await c.http().get(lab).set(signed(lab, PH)).expect(403); // the Pharmacy key may not read the lab tests
      await c.http().get(path).set(signed(path, LAB)).expect(403); // and the Lab key may not read the medicines
      const empty = (await c.http().get(lab).set(signed(lab, LAB)).expect(200)).body; expect(empty.items).toEqual([]); expect(verifyReferenceFeedPage(LAB.secret, empty)).toBe(true);
      const cats = (await c.http().get(`${FEED}/catalogues`).set(signed(`${FEED}/catalogues`, LAB)).expect(200)).body; expect(cats.items.map((x: any) => x.kind)).toEqual(['LAB_LOINC']);
      await c.http().get(path).set(signed(path, { ...PH, secret: 'wrong-secret-wrong-secret-0123456789ab' })).expect(401);
      await c.http().get(path).set(signed(path, { keyId: 'unknown-key-12', secret: PH.secret })).expect(401);
      const replay = signed(path, PH); await c.http().get(path).set(replay).expect(200); await c.http().get(path).set(replay).expect(401);
      // rotation: two active secrets for one product, both work; removing the old one revokes it while the Lab is untouched
      process.env.KIORLY_REFERENCE_FEED_CLIENTS = JSON.stringify([PH, PH2, LAB]);
      await c.http().get(path).set(signed(path, PH)).expect(200); await c.http().get(path).set(signed(path, PH2)).expect(200);
      process.env.KIORLY_REFERENCE_FEED_CLIENTS = JSON.stringify([PH2, LAB]);
      await c.http().get(path).set(signed(path, PH)).expect(401); await c.http().get(path).set(signed(path, PH2)).expect(200);
      process.env.KIORLY_REFERENCE_FEED_CLIENTS = JSON.stringify([PH2]); // revoke the Lab only
      await c.http().get(lab).set(signed(lab, LAB)).expect(401); await c.http().get(path).set(signed(path, PH2)).expect(200);
      process.env.KIORLY_REFERENCE_FEED_CLIENTS = 'not json'; await c.http().get(path).set(signed(path, PH2)).expect(401); // malformed: fail closed
    } finally { delete process.env.KIORLY_REFERENCE_FEED_CLIENTS; delete process.env.KIORLY_PLANS_ADMIN_CLIENT_KEY; delete process.env.KIORLY_PLANS_ADMIN_CLIENT_SECRET; }
  });

  it('1.70.0 imaging and dental catalogues: empty, unexportable, licence-scoped imports, curated dental rules, and a feed only Radiology or Dental can read', async () => {
    const o = (await c.http().get(BASE).set(await ops()).expect(200)).body;
    const rad = o.catalogues.find((x: any) => x.kind === 'RAD_LOINC_PLAYBOOK'), dent = o.catalogues.find((x: any) => x.kind === 'DENTAL_PROCEDURE_CURATED');
    expect(rad).toMatchObject({ itemCount: 0, exportAllowed: false }); expect(rad.attributionText.startsWith(LOINC_REQUIRED_NOTICE)).toBe(true); expect(rad.attributionText).toContain(RADLEX_LICENCE_URL);
    expect(dent).toMatchObject({ itemCount: 0, exportAllowed: false }); expect(dent.attributionText).toMatch(/not CDT and not SNOMED CT/);
    // licences: the Playbook needs LOINC + RadLex on record and its release; the dental list is the platform's own curation; nothing else is accepted
    await create(sa1, 'RAD_LOINC_PLAYBOOK', { licenceCode: 'LOINC_LICENCE', sourceVersion: 'TEST 0.0' }, 400);
    await create(sa1, 'RAD_LOINC_PLAYBOOK', { licenceCode: 'LOINC_RADLEX_LICENCE' }, 400); // no release
    expect((await create(sa1, 'RAD_LOINC_PLAYBOOK', { licenceCode: 'LOINC_RADLEX_LICENCE', sourceVersion: 'TEST 0.0' })).status).toBe('DRAFT');
    await create(sa1, 'DENTAL_PROCEDURE_CURATED', { licenceCode: 'SUPPLIER_OWN_DATA' }, 400);
    expect((await create(sa1, 'DENTAL_PROCEDURE_CURATED', { licenceCode: ['KIOR','EX_CURATED'].join('') })).status).toBe('DRAFT');
    // a bad dental list never reaches approval: CDT-shaped code, missing Arabic, an unlicensed CDT mapping, unknown category and scope
    const bad = await create(sa1, 'DENTAL_PROCEDURE_CURATED'); const vb = await upload(sa1, bad.id, 'TEST-dental-bad.csv');
    expect(vb.status).toBe('DRAFT');
    const codes = (await c.http().get(`${BASE}/imports/${bad.id}/issues`).set(await sa1()).expect(200)).body.items.map((x: any) => x.code);
    expect(codes).toEqual(expect.arrayContaining(['BAD_DENTAL_CODE', 'MISSING_NAME_AR', 'UNLICENSED_MAPPING', 'BAD_CATEGORY', 'BAD_TOOTH_SCOPE']));
    // maker-checker publish of the TEST fixtures (synthetic rows only)
    await publish('RAD_LOINC_PLAYBOOK', 'TEST-radplaybook-v1.csv', { sourceVersion: 'TEST 0.0' });
    await publish('DENTAL_PROCEDURE_CURATED', 'TEST-dental-v1.csv');
    const ri = (await items('RAD_LOINC_PLAYBOOK')).items; expect(ri.map((x: any) => x.code)).toEqual(expect.arrayContaining(['990101-8', '990111-7', '990121-6']));
    const di = (await items('DENTAL_PROCEDURE_CURATED')).items; expect(di.map((x: any) => x.code).sort()).toEqual(['KXD-9001', 'KXD-9002', 'KXD-9003']);
    expect(di.find((x: any) => x.code === 'KXD-9003').payload).toMatchObject({ category: 'ORAL_SURGERY', toothScope: 'TOOTH' });
    await c.http().get(`${BASE}/DENTAL_PROCEDURE_CURATED/export.csv`).set(await sa1()).expect(403); // export stays off until the licence record allows it
    // feed: only the product that uses the catalogue
    const RAD = { product: 'kiorly-radiology', keyId: 'rf-radiology-key-1', secret: 'radiology-secret-radiology-secret-0123456789' }; // gitleaks:allow (synthetic test credential)
    const DEN = { product: 'kiorly-dental', keyId: 'rf-dental-key-0001', secret: 'dental-secret-dental-secret-dental-0123456789' }; // gitleaks:allow (synthetic test credential)
    const signed = (path: string, k: { keyId: string; secret: string }) => { const h = { ...signKiorlyRequest({ clientKey: k.keyId, clientSecret: k.secret, method: 'GET', path }).headers }; delete (h as Record<string, string>)[KIORLY_HEADERS.clientSecret]; return h; };
    const rp = `${FEED}/RAD_LOINC_PLAYBOOK/snapshot`, dp = `${FEED}/DENTAL_PROCEDURE_CURATED/snapshot`, mp = `${FEED}/DRUG_EG/snapshot`;
    process.env.KIORLY_REFERENCE_FEED_CLIENTS = JSON.stringify([RAD, DEN]);
    try {
      const rpage = (await c.http().get(`${rp}?since=0`).set(signed(rp, RAD)).expect(200)).body;
      expect(validateReferenceFeedPage(rpage)).toEqual([]); expect(verifyReferenceFeedPage(RAD.secret, rpage)).toBe(true); expect(rpage.items).toHaveLength(3);
      expect(rpage.items.find((x: any) => x.code === '990101-8').payload).toMatchObject({ rpid: 'RPID990001', modality: 'CT' });
      const dpage = (await c.http().get(`${dp}?since=0`).set(signed(dp, DEN)).expect(200)).body;
      expect(verifyReferenceFeedPage(DEN.secret, dpage)).toBe(true); expect(dpage.items).toHaveLength(3); expect(dpage.catalogue.licenceCode).toBe('TEST_FIXTURE');
      await c.http().get(dp).set(signed(dp, RAD)).expect(403); await c.http().get(rp).set(signed(rp, DEN)).expect(403); await c.http().get(mp).set(signed(mp, DEN)).expect(403);
      const cats = (await c.http().get(`${FEED}/catalogues`).set(signed(`${FEED}/catalogues`, DEN)).expect(200)).body; expect(cats.items.map((x: any) => x.kind)).toEqual(['DENTAL_PROCEDURE_CURATED']);
    } finally { delete process.env.KIORLY_REFERENCE_FEED_CLIENTS; }
  });

  it('feed of an empty catalogue is a signed empty page at snapshot 0 (the product shows "being licensed")', async () => {
    const path = `${FEED}/LAB_LOINC/snapshot`;
    const page = (await c.http().get(path).set(productHeaders('kiorly-lab', path)).expect(200)).body;
    expect(page).toMatchObject({ snapshotSeq: 0, items: [], nextAfter: null }); expect(verifyReferenceFeedPage(SECRET, page)).toBe(true); expect(page.catalogue.itemCount).toBe(0);
  });
});
