import { createCtx, TestCtx } from './harness';

/** V7-E (Patient First 07, section 07) on a real database. Synthetic data only. T07: independent reconciliation fixtures. */
const BASIC = 'PATIENT_EXPENSES_ENABLED'; const ADV = 'PATIENT_EXPENSES_ADVANCED_ENABLED';
const API = '/api/v1/me/expenses';
type R = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const PDF = (s: string) => Buffer.from(`%PDF-1.4 ${s}`).toString('base64');

describe('patient expenses (V7-E)', () => {
  let c: TestCtx;
  const http = () => c.http();
  const as = async (sub: string) => ({ Authorization: `Bearer ${await c.token({ sub, roles: ['patient'] })}` });
  const on = () => { process.env[BASIC] = 'true'; process.env[ADV] = 'true'; };
  beforeAll(async () => { on(); c = await createCtx(); }, 120_000);
  afterAll(async () => { delete process.env[BASIC]; delete process.env[ADV]; await c.close(); });
  beforeEach(async () => { await c.reset(); on(); });
  const add = async (h: R, o: R = {}) => (await http().post(API).set(h).send({ category: 'CONSULTATION', currency: 'EGP', occurredOn: '2027-01-05', ...o }).expect(201)).body;

  it('flag off answers 403 FEATURE_DISABLED; advanced off blocks reimbursements but not a basic expense', async () => {
    const h = await as('pe1');
    delete process.env[BASIC];
    expect(JSON.stringify((await http().get(API).set(h).expect(403)).body)).toMatch(/FEATURE_DISABLED/);
    on(); delete process.env[ADV];
    await add(h, { amountMinor: 1000 });
    await http().post(API).set(h).send({ kind: 'REIMBURSEMENT', amountMinor: 100, currency: 'EGP', occurredOn: '2027-01-06' }).expect(403);
    await http().get(`${API}/summary`).set(h).expect(403);
  });

  it('T07 fixture: 1,200 + 850 + 1,500 + 2,000 = 5,550 gross; a distinct 500 reimbursement leaves 5,050 net', async () => {
    const h = await as('pe2');
    const first = await add(h, { amountMinor: 120000, providerName: 'Dr A', occurredOn: '2027-01-05' });
    await add(h, { amountMinor: 85000, category: 'LAB', providerName: 'Lab B', occurredOn: '2027-01-20' });
    await add(h, { amountMinor: 150000, category: 'DENTAL', providerName: 'Dental C', occurredOn: '2027-02-02' });
    await add(h, { amountMinor: 200000, category: 'IMAGING', providerName: 'Rad D', occurredOn: '2027-02-14' });
    let s = (await http().get(`${API}/summary?year=2027&lang=en`).set(h).expect(200)).body;
    expect(s.totals[0]).toMatchObject({ currency: 'EGP', grossPaidMinor: 555000, netMinor: 555000 });
    const r = await add(h, { kind: 'REIMBURSEMENT', amountMinor: 50000, relatedExpenseId: first.entry.id, counterparty: 'INSURER', occurredOn: '2027-03-01' });
    expect(r.counted).toBe(true);
    s = (await http().get(`${API}/summary?year=2027&lang=ar`).set(h).expect(200)).body;
    expect(s.totals[0]).toMatchObject({ grossPaidMinor: 555000, reimbursedMinor: 50000, netMinor: 505000 });
    expect(s.accessible[0]).toContain('5050.00'); expect(s.conversion).toBe('NONE'); expect(s.months).toHaveLength(12);
    expect(s.months[0].totals[0].grossPaidMinor).toBe(205000);
    // reimbursements cannot exceed the expense they relate to
    await http().post(API).set(h).send({ kind: 'REIMBURSEMENT', amountMinor: 80000, relatedExpenseId: first.entry.id, currency: 'EGP', occurredOn: '2027-03-02' }).expect(422);
  });

  it('a duplicate (same details or same receipt) is held out of totals until reviewed; an outstanding instalment never counts as paid', async () => {
    const h = await as('pe3');
    const a = await add(h, { amountMinor: 120000, providerName: 'Dr A' });
    const dup = await add(h, { amountMinor: 120000, providerName: 'dr  a.' });
    expect(dup).toMatchObject({ counted: false, entry: { state: 'POSSIBLE_DUPLICATE', duplicateOfId: a.entry.id } });
    const withReceipt = await add(h, { amountMinor: 5000, occurredOn: '2027-01-09', providerName: 'Pharmacy' });
    await http().put(`${API}/${withReceipt.entry.id}/receipt`).set(h).send({ mimeType: 'application/pdf', contentBase64: PDF('r1') }).expect(200);
    const other = await add(h, { amountMinor: 7000, occurredOn: '2027-01-10', providerName: 'Elsewhere' });
    const up = (await http().put(`${API}/${other.entry.id}/receipt`).set(h).send({ mimeType: 'application/pdf', contentBase64: PDF('r1') }).expect(200)).body;
    expect(up).toMatchObject({ counted: false, entry: { state: 'POSSIBLE_DUPLICATE', duplicateReason: 'SAME_RECEIPT' } });
    const plan = (await http().post(`${API}/installments`).set(h).send({ amountMinor: 100000, count: 4, firstDueOn: '2027-02-28', category: 'DENTAL', currency: 'EGP' }).expect(201)).body;
    expect(plan.items.map((i: R) => i.amountMinor)).toEqual([25000, 25000, 25000, 25000]); expect(plan.items.map((i: R) => i.dueOn)).toEqual(['2027-02-28', '2027-03-28', '2027-04-28', '2027-05-28']);
    let t = (await http().get(`${API}/summary?year=2027`).set(h).expect(200)).body.totals[0];
    expect(t).toMatchObject({ grossPaidMinor: 125000, outstandingMinor: 100000, heldAsPossibleDuplicateMinor: 127000, netMinor: 125000 });
    await http().post(`${API}/${plan.items[0].id}/mark-paid`).set(h).send({ paidOn: '2027-02-28' }).expect(200);
    t = (await http().get(`${API}/summary?year=2027`).set(h).expect(200)).body.totals[0];
    expect(t).toMatchObject({ grossPaidMinor: 150000, outstandingMinor: 75000 });
    await http().post(`${API}/${plan.items[0].id}/mark-paid`).set(h).send({}).expect(409);
    // review: remove one, keep the other as a distinct payment
    await http().post(`${API}/${dup.entry.id}/duplicate-review`).set(h).send({ action: 'REMOVE_THIS' }).expect(200);
    await http().post(`${API}/${other.entry.id}/duplicate-review`).set(h).send({ action: 'KEEP_BOTH' }).expect(200);
    t = (await http().get(`${API}/summary?year=2027`).set(h).expect(200)).body.totals[0];
    expect(t).toMatchObject({ grossPaidMinor: 157000, outstandingMinor: 75000, heldAsPossibleDuplicateMinor: 0 });
  });

  it('receipts: type and content validated, private, downloadable only by the owner', async () => {
    const h = await as('pe4'); const o = await as('pe5');
    const e = await add(h, { amountMinor: 1000 });
    await http().put(`${API}/${e.entry.id}/receipt`).set(h).send({ mimeType: 'text/html', contentBase64: PDF('x') }).expect(400);
    await http().put(`${API}/${e.entry.id}/receipt`).set(h).send({ mimeType: 'application/pdf', contentBase64: Buffer.from('<html>').toString('base64') }).expect(400);
    await http().put(`${API}/${e.entry.id}/receipt`).set(o).send({ mimeType: 'application/pdf', contentBase64: PDF('x') }).expect(404);
    await http().put(`${API}/${e.entry.id}/receipt`).set(h).send({ mimeType: 'application/pdf', contentBase64: PDF('x') }).expect(200);
    const got = await http().get(`${API}/${e.entry.id}/receipt`).set(h).expect(200);
    expect(got.headers['cache-control']).toBe('private, no-store'); expect(got.headers['content-type']).toMatch(/pdf/);
    await http().get(`${API}/${e.entry.id}/receipt`).set(o).expect(404);
    const row = await c.prisma.patientExpense.findUnique({ where: { id: e.entry.id } });
    expect(row!.receiptKey).not.toContain('pe4');
    expect(JSON.stringify((await http().get(API).set(h).expect(200)).body)).not.toContain('receiptKey');
  });

  it('isolation: another account sees nothing and cannot read, edit or delete; a stranger dependant is the same 404', async () => {
    const h = await as('pe6'); const o = await as('pe7');
    const e = await add(h, { amountMinor: 4200 });
    expect((await http().get(API).set(o).expect(200)).body.items).toEqual([]);
    await http().get(`${API}/${e.entry.id}`).set(o).expect(404);
    await http().patch(`${API}/${e.entry.id}`).set(o).send({ note: 'x' }).expect(404);
    await http().delete(`${API}/${e.entry.id}`).set(o).expect(404);
    const dep = await c.prisma.dependant.create({ data: { guardianSub: 'pe6', nameEn: 'Kid', dateOfBirth: new Date('2018-01-01'), relationship: 'CHILD' } });
    await http().post(API).set(o).send({ amountMinor: 100, currency: 'EGP', occurredOn: '2027-01-01', dependantId: dep.id }).expect(404);
  });

  it('family breakdown shows self and own dependants only; export is localized, formula-safe and consistent with the summary', async () => {
    const h = await as('pe8');
    const dep = await c.prisma.dependant.create({ data: { guardianSub: 'pe8', nameEn: 'Kid', nameAr: 'طفل', dateOfBirth: new Date('2018-01-01'), relationship: 'CHILD' } });
    const foreign = await c.prisma.dependant.create({ data: { guardianSub: 'someone-else', nameEn: 'Hidden', dateOfBirth: new Date('2018-01-01'), relationship: 'CHILD' } });
    await c.prisma.patientExpense.create({ data: { id: 'kx_pe_fixture_foreign', ownerSub: 'pe8', person: `dep:${foreign.id}`, kind: 'EXPENSE', category: 'OTHER', amountMinor: 77700, currency: 'EGP', occurredOn: '2027-01-01', providerName: null } });
    await add(h, { amountMinor: 120000, providerName: '=HYPERLINK("http://x")' });
    await add(h, { amountMinor: 30000, dependantId: dep.id, occurredOn: '2027-01-07' });
    const f = (await http().get(`${API}/family?year=2027&lang=fr`).set(h).expect(200)).body;
    expect(f.people.map((p: R) => p.person).sort()).toEqual([`dep:${dep.id}`, 'sub:pe8'].sort());
    expect(JSON.stringify(f)).not.toContain('77700');
    for (const lang of ['ar', 'en', 'fr', 'es']) {
      const csv = (await http().get(`${API}/export.csv?year=2027&lang=${lang}`).set(h).expect(200));
      expect(csv.headers['content-type']).toMatch(/text\/csv/); expect(csv.headers['cache-control']).toBe('private, no-store');
      expect(csv.text.charCodeAt(0)).toBe(0xfeff); expect(csv.text).toContain('1200.00'); expect(csv.text).toContain('300.00'); expect(csv.text).not.toContain('777.00');
      expect(csv.text).toContain(`'=HYPERLINK`);
      if (lang === 'ar') expect(csv.text).toContain('طفل');
    }
  });

  it('overview keeps the private ledger beside settled payments and never sums them; unsupported currency refused; invalid input refused', async () => {
    const h = await as('pe9');
    await add(h, { amountMinor: 1000 });
    const o = (await http().get(`${API}/overview?year=2027`).set(h).expect(200)).body;
    expect(o.combinedTotal).toBeNull(); expect(o.manualPrivate[0].grossPaidMinor).toBe(1000); expect(o.settledKiorlyPayments).toBeDefined();
    const bad = (b: R) => http().post(API).set(h).send({ category: 'OTHER', currency: 'EGP', occurredOn: '2027-01-01', amountMinor: 100, ...b });
    expect(JSON.stringify((await bad({ currency: 'USD' }).expect(400)).body)).toMatch(/CURRENCY_NOT_SUPPORTED/);
    await bad({ amountMinor: 0 }).expect(400); await bad({ amountMinor: 1.5 }).expect(400); await bad({ occurredOn: '2027-02-30' }).expect(400); await bad({ category: 'NOPE' }).expect(400);
    const pol = (await http().get(`${API}/policy`).set(h).expect(200)).body;
    expect(pol.currencies.map((x: R) => x.code)).toEqual(['EGP']); expect(pol.text.ar).toMatch(/[؀-ۿ]/);
  });

  it('delete removes the entry and its receipt; an expense with linked reimbursements cannot be deleted first', async () => {
    const h = await as('pe10');
    const e = await add(h, { amountMinor: 10000 });
    const r = await add(h, { kind: 'REFUND', amountMinor: 2000, relatedExpenseId: e.entry.id, occurredOn: '2027-01-08' });
    await http().delete(`${API}/${e.entry.id}`).set(h).expect(409);
    await http().delete(`${API}/${r.entry.id}`).set(h).expect(200);
    await http().put(`${API}/${e.entry.id}/receipt`).set(h).send({ mimeType: 'application/pdf', contentBase64: PDF('del') }).expect(200);
    await http().delete(`${API}/${e.entry.id}`).set(h).expect(200);
    await http().get(`${API}/${e.entry.id}`).set(h).expect(404);
  });
});
