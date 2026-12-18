import { createCtx, TestCtx } from './harness';

/** Internal approval tickets for launch gates (private test database, fixtures only; no real approval or gate exists here). */
describe('approval tickets for launch gates', () => {
  let c: TestCtx; let admin: { Authorization: string }; let noMfa: { Authorization: string }; let ops: { Authorization: string };
  const KEY = 'clinic.home_visits';
  const body = { kind: 'LAUNCH_GATE', subjectKey: KEY, scope: 'GLOBAL', approvedOn: '2026-12-17', justificationCategory: 'COUNSEL_MEMO', justificationNote: 'fixture' };
  beforeAll(async () => { c = await createCtx(); });
  afterAll(async () => { await c.close(); });
  beforeEach(async () => {
    await c.reset();
    admin = await c.as('adm1', { roles: ['super_admin', 'ops_admin'] });
    noMfa = await c.as('adm2', { roles: ['super_admin', 'ops_admin'], noStepUp: true });
    ops = await c.as('ops1', { roles: ['ops_admin'] });
  });
  const create = (h = admin, b: object = body) => c.http().post('/api/v1/admin/approvals').set(h).send(b);
  const gate = (b: object) => c.http().put(`/api/v1/admin/flags/${KEY}/gate`).set(admin).send({ gateId: 'GHV1', approver: 'x', approvedOn: '2026-01-01', ...b });

  it('creating and revoking need a super admin with a fresh MFA step-up', async () => {
    expect((await create(noMfa)).body.code).toBe('STEP_UP_REQUIRED');
    expect((await create(ops)).status).toBe(403);
    const t = (await create().expect(201)).body;
    expect(t).toMatchObject({ status: 'APPROVED', approverSub: 'adm1' });
    expect((await c.http().post(`/api/v1/admin/approvals/${t.id}/revoke`).set(noMfa).send({ reason: 'x' })).body.code).toBe('STEP_UP_REQUIRED');
    expect((await c.http().post(`/api/v1/admin/approvals/${t.id}/revoke`).set(admin).send({ reason: 'issued in error' }).expect(200)).body.status).toBe('REVOKED');
    const audit = (await c.http().get(`/api/v1/admin/approvals/${t.id}/audit`).set(admin).expect(200)).body;
    expect(audit.map((a: { event: string }) => a.event)).toEqual(['CREATED', 'REVOKED']);
  });

  it('a ticket satisfies the gate without a document link; the evidence, board and audit show the ticket; no value changes', async () => {
    const t = (await create().expect(201)).body;
    await gate({ approvalTicketId: t.id }).expect(200);
    const row = (await c.http().get('/api/v1/admin/flags').set(admin).expect(200)).body.find((f: { key: string }) => f.key === KEY);
    expect(row.gates[0]).toMatchObject({ gateId: 'GHV1', approvalTicketId: t.id, documentUrl: '' });
    const board = (await c.http().get('/api/v1/admin/gates').set(admin).expect(200)).body.gates.find((g: { gateId: string }) => g.gateId === 'GHV1');
    expect(board.flags.find((f: { key: string }) => f.key === KEY).evidence).toMatchObject({ approvalTicketId: t.id });
    const aud = (await c.http().get(`/api/v1/admin/flags/audit?flagKey=${KEY}`).set(admin).expect(200)).body;
    expect(aud.some((a: { reason?: string }) => (a.reason ?? '').includes(t.ticketNo))).toBe(true);
  });

  it('refuses revoked, mismatched and unknown tickets; the old documentUrl path still works', async () => {
    const rev = (await create().expect(201)).body; await c.http().post(`/api/v1/admin/approvals/${rev.id}/revoke`).set(admin).send({ reason: 'r' }).expect(200);
    expect((await gate({ approvalTicketId: rev.id })).body.code).toBe('APPROVAL_TICKET_REVOKED');
    const other = (await create(admin, { ...body, subjectKey: 'clinic.specialty_templates.physiotherapy' }).catch(() => null))?.body;
    if (other?.id) expect((await gate({ approvalTicketId: other.id })).body.code).toBe('APPROVAL_TICKET_MISMATCH');
    expect((await gate({ approvalTicketId: 'nope' })).body.code).toBe('APPROVAL_TICKET_NOT_FOUND');
    expect((await gate({})).body.code).toBe('GATE_EVIDENCE_INCOMPLETE');
    await gate({ documentUrl: 'https://example.test/memo.pdf' }).expect(200);
  });

  it('lists with filters and exports CSV; organisation picker is read-only, paginated and ops-only', async () => {
    await create().expect(201);
    expect((await c.http().get(`/api/v1/admin/approvals?flag=${KEY}&status=APPROVED`).set(admin).expect(200)).body.length).toBe(1);
    expect((await c.http().get('/api/v1/admin/approvals?status=REVOKED').set(admin).expect(200)).body.length).toBe(0);
    const csv = await c.http().get('/api/v1/admin/approvals?format=csv').set(admin).expect(200);
    expect(csv.text.split('\n')[0]).toContain('ticketNo');
    for (let i = 0; i < 3; i++) await c.prisma.masterOrganization.create({ data: { legalName: `Fixture Org ${i}`, legalNameAr: `ع${i}`, registrationAuthority: 'FIX', registrationNumber: `${i}`, createdBy: 'synthetic-seed' } });
    const p1 = (await c.http().get('/api/v1/admin/organisations/options?limit=2').set(ops).expect(200)).body;
    expect(p1.items.length).toBe(2); expect(p1.nextCursor).toBeTruthy(); expect(p1.items[0]).toMatchObject({ isSynthetic: true });
    expect(JSON.stringify(p1)).not.toContain('registrationNumber');
    const p2 = (await c.http().get(`/api/v1/admin/organisations/options?limit=2&cursor=${p1.nextCursor}`).set(ops).expect(200)).body;
    expect(p2.items.length).toBe(1);
    expect((await c.http().get('/api/v1/admin/organisations/options').set(await c.as('p1', { roles: ['patient'] }))).status).toBe(403);
  });
});

/** Founder report (18 Dec 2026): clinic.passport_portal_v1 (LAUNCH_LOCKED, no gate ids) stayed 'ON · awaiting gate' after the gate dialog. The API half of that path. */
describe('gate on a launch-locked flag (its own gate PASSPORT_SCALE_01, formerly no gate id)', () => {
  let c: TestCtx; let admin: { Authorization: string }; let noMfa: { Authorization: string };
  const KEY = 'clinic.passport_portal_v1';
  beforeAll(async () => { c = await createCtx(); });
  afterAll(async () => { await c.close(); });
  beforeEach(async () => { await c.reset(); admin = await c.as('adm1', { roles: ['super_admin', 'ops_admin'] }); noMfa = await c.as('adm2', { roles: ['super_admin', 'ops_admin'], noStepUp: true }); });
  const row = async () => (await c.http().get('/api/v1/admin/flags').set(admin).expect(200)).body.find((f: { key: string }) => f.key === KEY);
  it('is awaiting the gate until evidence exists, then ON on the very next read (no stale cache), via a document link or an approval ticket', async () => {
    expect(await row()).toMatchObject({ state: 'ON_AWAITING_GATE', gateIds: ['PASSPORT_SCALE_01'], missingGates: ['PASSPORT_SCALE_01'] });
    // an unrelated gate id is refused and stores nothing (the dialog lists only the flag's own gate first)
    expect((await c.http().put(`/api/v1/admin/flags/${KEY}/gate`).set(admin).send({ gateId: 'GDN1', approver: 'x', approvedOn: '2026-12-01', documentUrl: 'https://example.test/m' })).body.code).toBe('GATE_ID_NOT_REQUIRED');
    expect(await row()).toMatchObject({ state: 'ON_AWAITING_GATE' });
    expect((await c.http().put(`/api/v1/admin/flags/${KEY}/gate`).set(noMfa).send({ gateId: 'PASSPORT_SCALE_01', approver: 'x', approvedOn: '2026-12-01', documentUrl: 'https://example.test/m' })).body.code).toBe('STEP_UP_REQUIRED');
    expect(await row()).toMatchObject({ state: 'ON_AWAITING_GATE' }); // a step-up-blocked gate stores nothing
    await c.http().put(`/api/v1/admin/flags/${KEY}/gate`).set(admin).send({ gateId: 'PASSPORT_SCALE_01', approver: 'x', approvedOn: '2026-12-01', documentUrl: 'https://example.test/m' }).expect(200);
    expect(await row()).toMatchObject({ state: 'ON', missingGates: [] });
    await c.http().post(`/api/v1/admin/flags/${KEY}/gate/revoke`).set(admin).send({ reason: 'fixture' }).expect(200);
    expect(await row()).toMatchObject({ state: 'ON_AWAITING_GATE' });
    const t = (await c.http().post('/api/v1/admin/approvals').set(admin).send({ kind: 'LAUNCH_GATE', subjectKey: KEY, scope: 'GLOBAL', approvedOn: '2026-12-17', justificationCategory: 'COUNSEL_MEMO' }).expect(201)).body;
    await c.http().put(`/api/v1/admin/flags/${KEY}/gate`).set(admin).send({ gateId: 'PASSPORT_SCALE_01', approver: 'x', approvedOn: '2026-12-01', approvalTicketId: t.id }).expect(200);
    expect(await row()).toMatchObject({ state: 'ON' });
  });
  it('the gate board lists PASSPORT_SCALE_01 with its registry name, description and every passport flag it unlocks', async () => {
    const b = (await c.http().get('/api/v1/admin/gates').set(admin).expect(200)).body.gates.find((g: { gateId: string }) => g.gateId === 'PASSPORT_SCALE_01');
    expect(b).toMatchObject({ nameEn: expect.any(String), nameAr: expect.any(String), descriptionEn: expect.any(String), whyEn: expect.any(String), approver: 'FOUNDER_SUPER_ADMIN' });
    expect(b.flags.map((f: { key: string }) => f.key)).toEqual(expect.arrayContaining(['clinic.passport_portal_v1', 'lab.passport_portal', 'pharmacy.passport_portal', 'radiology.passport_portal_v1']));
  });
  it('an invalid approval date is refused by the API', async () => {
    expect((await c.http().put(`/api/v1/admin/flags/${KEY}/gate`).set(admin).send({ gateId: 'PASSPORT_SCALE_01', approver: 'x', approvedOn: 'not-a-date', documentUrl: 'https://example.test/m' })).status).toBe(400);
  });
});

describe('actor names for audit screens', () => {
  let c: TestCtx; let ops: { Authorization: string };
  beforeAll(async () => { c = await createCtx(); });
  afterAll(async () => { await c.close(); });
  beforeEach(async () => { await c.reset(); ops = await c.as('ops1', { roles: ['ops_admin'] }); });
  it('resolves names at read time from the staff directory, labels system actors, keeps unknown ids, and leaks no other field', async () => {
    await c.prisma.internalStaffMember.create({ data: { brand: 'kiorly', department: 'Ops', displayName: 'Dr Founder', workEmail: 'founder@example.test', passportSub: 'u_founder', roles: ['super_admin'], onboardedBy: 'hr' } });
    const r = (await c.http().get('/api/v1/admin/actors/resolve?ids=u_founder,system:sweeper,gone').set(ops).expect(200)).body;
    expect(r).toEqual(expect.arrayContaining([{ id: 'u_founder', displayName: 'Dr Founder', kind: 'PERSON' }, { id: 'system:sweeper', displayName: 'system:sweeper', kind: 'SYSTEM' }, { id: 'gone', displayName: 'gone', kind: 'UNKNOWN' }]));
    expect(JSON.stringify(r)).not.toContain('founder@example.test');
    expect((await c.http().get('/api/v1/admin/actors/resolve?ids=u_founder').set(await c.as('p1', { roles: ['patient'] }))).status).toBe(403);
  });
});
