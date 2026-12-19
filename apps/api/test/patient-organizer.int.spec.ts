import { createHash } from 'node:crypto';
import { createCtx, TestCtx } from './harness';

/** V7-B Personal Health Organizer + My Doctors on a real database. Synthetic data only. */
const FLAG = 'PATIENT_ORGANIZER_ENABLED';
const API = '/api/v1/me/organizer';
const b64 = (b: Buffer) => b.toString('base64');
const PDF = Buffer.from('%PDF-1.4\nsynthetic lab report\n%%EOF');
const sha = (b: Buffer) => createHash('sha256').update(b).digest('hex');

describe('patient organizer (V7-B)', () => {
  let c: TestCtx;
  const http = () => c.http();
  const as = async (sub: string) => ({ Authorization: `Bearer ${await c.token({ sub, roles: ['patient'] })}` });
  beforeAll(async () => { process.env[FLAG] = 'true'; c = await createCtx(); }, 120_000);
  afterAll(async () => { delete process.env[FLAG]; await c.close(); });
  beforeEach(async () => { await c.reset(); process.env[FLAG] = 'true'; });
  const add = async (h: Record<string, string>, o: object = {}) => (await http().post(`${API}/items`).set(h).send({ category: 'EXTERNAL_REPORT', title: 'Cardiology report', fileName: 'r.pdf', mimeType: 'application/pdf', contentBase64: b64(PDF), ...o }).expect(201)).body;

  it('flag off answers 403 FEATURE_DISABLED', async () => {
    delete process.env[FLAG];
    expect(JSON.stringify((await http().get(`${API}/overview`).set(await as('a')).expect(403)).body)).toMatch(/FEATURE_DISABLED/);
  });

  it('T01 standalone patient: empty state needs no provider/payment/location; save doctor, upload, personal appointment, second visit keeps value', async () => {
    const h = await as('solo');
    expect((await http().get(`${API}/overview`).set(h).expect(200)).body).toMatchObject({ isEmpty: true, requires: { provider: false, payment: false, location: false, marketplace: false } });
    const doc = (await http().post(`${API}/doctors`).set(h).send({ name: 'Dr Mona', specialty: 'Cardiology', phone: '0100 000 0001' }).expect(201)).body;
    expect(doc).toMatchObject({ connection: 'SAVED_PRIVATELY', isPrivate: true });
    const it1 = await add(h, { contactId: doc.id, visitRef: 'visit-1', tags: ['heart'] });
    expect(it1.label).toEqual({ origin: 'PATIENT_ENTERED', verification: 'UNVERIFIED', uploadedBy: 'SELF' });
    const ap = (await http().post(`${API}/appointments`).set(h).send({ title: 'Follow-up', startsAt: new Date(Date.now() + 86_400_000).toISOString(), contactId: doc.id }).expect(201)).body;
    expect(ap).toMatchObject({ kind: 'PERSONAL_ENTRY', isConfirmedReservation: false });
    // second visit/session: the value is still there, searchable by doctor, tag and category
    const again = (await http().get(`${API}/items`).query({ q: 'mona heart' }).set(h).expect(200)).body;
    expect(again.items.map((i: { id: string }) => i.id)).toEqual([it1.id]);
    expect((await http().get(`${API}/overview`).set(h).expect(200)).body).toMatchObject({ isEmpty: false, items: 1, contacts: 1, upcomingPersonalAppointments: 1 });
    expect((await http().get(`${API}/items/${it1.id}/content`).set(h).expect(200)).body).toBeDefined();
  });

  it('a patient cannot declare an item provider-issued or verified; uploads stay UNVERIFIED', async () => {
    const h = await as('p1');
    await http().post(`${API}/items`).set(h).send({ category: 'LAB_RESULT', title: 't', source: 'PROVIDER_ISSUED', fileName: 'a.pdf', mimeType: 'application/pdf', contentBase64: b64(PDF) }).expect(403);
    const row = await add(h, { verifyStatus: 'VERIFIED_BY_PROVIDER' });
    expect(row.label.verification).toBe('UNVERIFIED');
  });

  it('unsafe files are quarantined without keeping bytes; mismatches and empty are refused', async () => {
    const h = await as('p2');
    const q = await add(h, { contentBase64: b64(Buffer.from('%PDF-1.4\n/JavaScript (x)\n%%EOF')) });
    expect(q).toMatchObject({ status: 'QUARANTINED', quarantineReason: 'ACTIVE_CONTENT', hasFile: false });
    await http().get(`${API}/items/${q.id}/content`).set(h).expect(403);
    const mism = await add(h, { contentBase64: b64(Buffer.from('MZ not a pdf')) });
    expect(mism.quarantineReason).toBe('MIME_MISMATCH');
    await http().post(`${API}/items`).set(h).send({ category: 'EXTERNAL_REPORT', title: 't', fileName: 'x.exe', mimeType: 'application/x-msdownload', contentBase64: b64(Buffer.from('MZ')) }).expect(400);
  });

  it('authorization: another account sees and changes nothing (404), lists stay disjoint', async () => {
    const a = await as('owner'); const o = await as('other');
    const it1 = await add(a); const doc = (await http().post(`${API}/doctors`).set(a).send({ name: 'Dr X' }).expect(201)).body;
    for (const r of [http().get(`${API}/items/${it1.id}`), http().get(`${API}/items/${it1.id}/content`), http().post(`${API}/items/${it1.id}/archive`), http().delete(`${API}/items/${it1.id}`), http().get(`${API}/doctors/${doc.id}`), http().post(`${API}/doctors/${doc.id}/connection-request`).send({ providerRef: 'x' })]) await r.set(o).expect(404);
    expect((await http().get(`${API}/items`).set(o).expect(200)).body.items).toHaveLength(0);
    expect((await http().get(`${API}/doctors`).set(o).expect(200)).body.contacts).toHaveLength(0);
    await http().patch(`${API}/items/${it1.id}`).set(o).send({ title: 'hacked' }).expect(404);
  });

  it('T02 family subjects: only a guarded dependant is a valid subject; wrong-person review hides and reassigns; revoked guardian loses access', async () => {
    const h = await as('guardian');
    const dep = await c.prisma.dependant.create({ data: { guardianSub: 'guardian', nameEn: 'Child One', dateOfBirth: new Date('2020-01-01'), relationship: 'CHILD' } });
    const stranger = await c.prisma.dependant.create({ data: { guardianSub: 'someone-else', nameEn: 'Not Mine', dateOfBirth: new Date('2020-01-01'), relationship: 'CHILD' } });
    await http().post(`${API}/items`).set(h).send({ category: 'FAMILY_DOCUMENT', title: 'x', subjectRef: stranger.id, fileName: 'a.pdf', mimeType: 'application/pdf', contentBase64: b64(PDF) }).expect(403);
    const mine = await add(h, { category: 'FAMILY_DOCUMENT', subjectRef: dep.id });
    expect((await http().get(`${API}/items`).query({ subject: dep.id }).set(h).expect(200)).body.items).toHaveLength(1);
    await http().get(`${API}/items`).query({ subject: stranger.id }).set(h).expect(403);
    const flagged = (await http().post(`${API}/items/${mine.id}/wrong-person`).set(h).send({ reason: 'WRONG_PERSON' }).expect(200)).body;
    expect(flagged.status).toBe('UNDER_REVIEW');
    expect((await http().get(`${API}/items`).set(h).expect(200)).body.items.map((i: { status: string }) => i.status)).toEqual(['UNDER_REVIEW']);
    await http().get(`${API}/items/${mine.id}/content`).set(h).expect(403);
    await http().post(`${API}/items/${mine.id}/wrong-person/resolve`).set(h).send({ action: 'REASSIGN', subjectRef: stranger.id }).expect(403);
    expect((await http().post(`${API}/items/${mine.id}/wrong-person/resolve`).set(h).send({ action: 'REASSIGN', subjectRef: 'SELF' }).expect(200)).body).toMatchObject({ status: 'ACTIVE', subjectRef: 'SELF' });
    const second = await add(h, { subjectRef: dep.id });
    await c.prisma.dependant.update({ where: { id: dep.id }, data: { deletedAt: new Date() } });
    await http().get(`${API}/items/${second.id}`).set(h).expect(403);
    await http().get(`${API}/items/${second.id}/content`).set(h).expect(403);
    expect((await http().get(`${API}/items`).set(h).expect(200)).body.items.map((i: { id: string }) => i.id)).not.toContain(second.id);
  });

  it('edit, new version, archive/restore, delete removes bytes, idempotent repeat submit', async () => {
    const h = await as('p3');
    const it1 = await add(h, { clientRequestId: 'req-1' });
    expect((await add(h, { clientRequestId: 'req-1' })).id).toBe(it1.id);
    expect(await c.prisma.patientOrganizerItem.count()).toBe(1);
    expect((await http().patch(`${API}/items/${it1.id}`).set(h).send({ title: 'New title', note: 'private words', docDate: '2026-03-01' }).expect(200)).body.title).toBe('New title');
    expect((await http().get(`${API}/items/${it1.id}`).set(h).expect(200)).body.note).toBe('private words');
    expect((await http().get(`${API}/items`).query({ q: 'private words' }).set(h).expect(200)).body.items).toHaveLength(0); // notes are not searchable
    const v2 = Buffer.from('%PDF-1.4\nsecond\n%%EOF');
    expect((await http().post(`${API}/items/${it1.id}/versions`).set(h).send({ mimeType: 'application/pdf', fileName: 'r2.pdf', contentBase64: b64(v2) }).expect(201)).body.version).toBe(2);
    expect((await http().get(`${API}/items/${it1.id}/content`).query({ version: 1 }).set(h).expect(200)).body.toString()).toContain('synthetic');
    await http().post(`${API}/items/${it1.id}/archive`).set(h).expect(200);
    expect((await http().get(`${API}/items`).set(h).expect(200)).body.items).toHaveLength(0);
    expect((await http().get(`${API}/items`).query({ archived: 'true' }).set(h).expect(200)).body.items).toHaveLength(1);
    await http().post(`${API}/items/${it1.id}/restore`).set(h).expect(200);
    await http().delete(`${API}/items/${it1.id}`).set(h).expect(200);
    const row = await c.prisma.patientOrganizerItem.findUnique({ where: { id: it1.id } });
    expect(row).toMatchObject({ status: 'DELETED', storageKey: null, textEnc: null, noteEnc: null });
    await http().get(`${API}/items/${it1.id}`).set(h).expect(404);
  });

  it('provider-issued originals cannot be deleted or replaced, only archived', async () => {
    const h = await as('p4');
    const id = 'kx_org_provider_1';
    await c.prisma.patientOrganizerItem.create({ data: { id, sub: 'p4', subjectRef: 'SELF', category: 'LAB_RESULT', title: 'Lab', source: 'PROVIDER_ISSUED', uploaderSub: 'provider:x', verifyStatus: 'VERIFIED_BY_PROVIDER' } });
    await http().delete(`${API}/items/${id}`).set(h).expect(403);
    await http().post(`${API}/items/${id}/versions`).set(h).send({ mimeType: 'application/pdf', contentBase64: b64(PDF) }).expect(403);
    await http().patch(`${API}/items/${id}`).set(h).send({ text: 'rewrite' }).expect(403);
    expect((await http().post(`${API}/items/${id}/archive`).set(h).expect(200)).body.status).toBe('ARCHIVED');
  });

  it('text items: medication list is patient-entered, private note stays out of search and audit', async () => {
    const h = await as('p5');
    const m = (await http().post(`${API}/items`).set(h).send({ category: 'MEDICATION_LIST', title: 'My medicines', text: 'Metformin 500 mg, as written by me', note: 'secret-note-123' }).expect(201)).body;
    expect(m.label.origin).toBe('PATIENT_ENTERED');
    expect((await http().get(`${API}/items/${m.id}`).set(h).expect(200)).body.text).toContain('Metformin');
    const raw = await c.prisma.patientOrganizerItem.findUnique({ where: { id: m.id } });
    expect(JSON.stringify(raw)).not.toContain('Metformin'); expect(JSON.stringify(raw)).not.toContain('secret-note-123');
    await http().get(`${API}/items`).query({ q: 'Metformin' }).set(h).expect(200);
    const audit = JSON.stringify(await c.prisma.auditLog.findMany({ where: { action: { startsWith: 'patient_organizer.' } } }));
    for (const leak of ['Metformin', 'secret-note-123', 'My medicines', 'Cardiology report']) expect(audit).not.toContain(leak);
  });

  it('T05 interrupted upload resumes by clientRequestId, rejects a corrupt assembly, completes once', async () => {
    const h = await as('p6');
    const big = Buffer.concat([Buffer.from('%PDF-1.4\n'), Buffer.alloc(1_500_000, 65), Buffer.from('\n%%EOF')]);
    const plan = { clientRequestId: 'up-1', category: 'IMAGING_REPORT', title: 'MRI', fileName: 'mri.pdf', mimeType: 'application/pdf', totalBytes: big.length, chunkCount: 2, sha256: sha(big) };
    const u = (await http().post(`${API}/uploads`).set(h).send(plan).expect(200)).body;
    await http().put(`${API}/uploads/${u.id}/chunks/0`).set(h).send({ contentBase64: b64(big.subarray(0, 1024 * 1024)) }).expect(200);
    // connection drops; client restarts and asks again with the same clientRequestId
    const resumed = (await http().post(`${API}/uploads`).set(h).send(plan).expect(200)).body;
    expect(resumed).toMatchObject({ id: u.id, received: [0] });
    expect((await http().post(`${API}/uploads/${u.id}/complete`).set(h).send({}).expect(409)).body.error?.details ?? {}).toBeDefined();
    await http().put(`${API}/uploads/${u.id}/chunks/1`).set(h).send({ contentBase64: b64(Buffer.from('tampered')) }).expect(200);
    await http().post(`${API}/uploads/${u.id}/complete`).set(h).send({}).expect(409);
    await http().put(`${API}/uploads/${u.id}/chunks/0`).set(h).send({ contentBase64: b64(big.subarray(0, 1024 * 1024)) }).expect(200);
    await http().put(`${API}/uploads/${u.id}/chunks/1`).set(h).send({ contentBase64: b64(big.subarray(1024 * 1024)) }).expect(200);
    const done = (await http().post(`${API}/uploads/${u.id}/complete`).set(h).send({}).expect(200)).body;
    expect(done).toMatchObject({ category: 'IMAGING_REPORT', status: 'ACTIVE', sizeBytes: big.length });
    expect((await http().post(`${API}/uploads/${u.id}/complete`).set(h).send({}).expect(200)).body.id).toBe(done.id);
    expect(await c.prisma.patientOrganizerItem.count()).toBe(1);
    await http().get(`${API}/uploads/${u.id}`).set(await as('intruder')).expect(404);
  });

  it('T03 My Doctors: no automatic matching; request is patient-initiated; verification is not patient-reachable; reversal and merge are reversible; history preserved', async () => {
    const h = await as('p7');
    await c.prisma.provider.create({ data: { id: 'prov_live_1', clinicId: 'c1', clinicianId: 'd1', status: 'LIVE', sourceVersion: 'v1', raw: {}, nameEn: 'Dr Mona' } as never });
    const a = (await http().post(`${API}/doctors`).set(h).send({ name: 'Dr Mona', phone: '0100 000 0001' }).expect(201)).body;
    expect(a.connection).toBe('SAVED_PRIVATELY'); // same name and phone as a live provider: still no link
    const b = (await http().post(`${API}/doctors`).set(h).send({ name: 'dr  mona', phone: '+20 100 000 0001' }).expect(201)).body;
    const list = (await http().get(`${API}/doctors`).set(h).expect(200)).body;
    expect(list.duplicates).toEqual([[a.id, b.id].sort()]);
    const doc = await add(h, { contactId: b.id });
    await http().post(`${API}/doctors/${a.id}/connection-request`).set(h).send({ providerRef: 'nope' }).expect(400);
    expect((await http().post(`${API}/doctors/${a.id}/connection-request`).set(h).send({ providerRef: 'prov_live_1' }).expect(200)).body.connection).toBe('CONNECTION_REQUESTED');
    await http().post(`${API}/doctors/${a.id}/connection-request`).set(h).send({ providerRef: 'prov_live_1' }).expect(409);
    await http().patch(`${API}/doctors/${a.id}`).set(h).send({ connection: 'VERIFIED_CONNECTION' }).expect(200);
    expect((await http().get(`${API}/doctors/${a.id}`).set(h).expect(200)).body.connection).toBe('CONNECTION_REQUESTED'); // not patient-writable
    expect((await http().post(`${API}/doctors/${b.id}/merge`).set(h).send({ intoId: a.id }).expect(200)).body.id).toBe(a.id);
    expect((await http().get(`${API}/doctors`).set(h).expect(200)).body.contacts.map((x: { id: string }) => x.id)).toEqual([a.id]);
    expect((await http().get(`${API}/doctors/${a.id}`).set(h).expect(200)).body.documents).toBe(1);
    // unmerge puts the document back with its original contact
    await http().post(`${API}/doctors/${b.id}/unmerge`).set(h).expect(200);
    expect((await http().get(`${API}/items/${doc.id}`).set(h).expect(200)).body.contactId).toBe(b.id);
    // reverse the (mistaken) link; private history is kept and the provider has no access
    expect((await http().post(`${API}/doctors/${a.id}/connection-reverse`).set(h).expect(200)).body).toMatchObject({ connection: 'SAVED_PRIVATELY', providerRef: null });
    expect((await http().get(`${API}/doctors/${a.id}`).set(h).expect(200)).body.history.map((e: { type: string }) => e.type)).toEqual(expect.arrayContaining(['CREATED', 'CONNECTION_REQUESTED', 'LINK_REVERSED']));
    // the provider-side hook is the only path to VERIFIED
    const svc = c.app.get((await import('../src/patient-organizer/patient-organizer-public')).PatientOrganizerService);
    await http().post(`${API}/doctors/${a.id}/connection-request`).set(h).send({ providerRef: 'prov_live_1' }).expect(200);
    await svc.markVerifiedByProvider(a.id, 'prov_live_1');
    expect((await http().get(`${API}/doctors/${a.id}`).set(h).expect(200)).body.connection).toBe('VERIFIED_CONNECTION');
    expect(await c.prisma.patientOrganizerItem.count({ where: { sub: 'p7' } })).toBe(1); // no history copied to anyone
  });

  it('T06 a manual appointment is never a confirmed reservation and creates no provider booking', async () => {
    const h = await as('p8');
    const before = await c.prisma.bookingIntent.count();
    const a = (await http().post(`${API}/appointments`).set(h).send({ title: 'Dentist', startsAt: new Date(Date.now() + 3600_000).toISOString(), place: 'Maadi' }).expect(201)).body;
    expect(a).toMatchObject({ kind: 'PERSONAL_ENTRY', isConfirmedReservation: false, status: 'PLANNED' });
    expect(await c.prisma.bookingIntent.count()).toBe(before);
    await http().post(`${API}/appointments`).set(h).send({ title: 'x', startsAt: 'garbage' }).expect(400);
    await http().post(`${API}/appointments`).set(h).send({ title: 'x', startsAt: '2027-01-02T10:00:00Z', endsAt: '2027-01-02T09:00:00Z' }).expect(400);
    expect((await http().patch(`${API}/appointments/${a.id}`).set(h).send({ status: 'CANCELLED' }).expect(200)).body.status).toBe('CANCELLED');
    await http().patch(`${API}/appointments/${a.id}`).set(await as('other')).send({ status: 'DONE' }).expect(404);
  });

  it('export carries the account data and is audited; only the owner’s data', async () => {
    const h = await as('p9'); await add(h); await add(await as('p10'));
    const e = (await http().get(`${API}/export`).set(h).expect(200)).body;
    expect(e.items).toHaveLength(1);
    expect(await c.prisma.auditLog.count({ where: { action: 'patient_organizer.exported', actor: 'p9' } })).toBe(1);
  });
});
