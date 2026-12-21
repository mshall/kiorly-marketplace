import { createServer, Server } from 'node:http';
import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { signWebhook } from '@kiorly/contracts';
import { AppModule } from '../../src/app.module';
import { setupApp } from '../../src/app.setup';
import { PrismaService } from '@kiorly/platform/prisma/prisma.service';
import { FlagsService } from '@kiorly/platform/control-plane/control-plane-public';
import { CatalogService } from '../../src/catalog/catalog-public';
import { OutboxService } from '@kiorly/platform/outbox/outbox-public';
import { PartnerRegistry } from '@kiorly/platform/partners/partners-public';
import { RxRelayService } from '../../src/rx-relay/rx-relay-public';
import { FakePspAdapter } from '@kiorly/platform/pay/psp';
import { FakeKiorly } from '../fake-kiorly';
import { futureSlot, KIORLY_WEBHOOK_SECRET } from '../harness';
import { passportLogin } from './passport-login';

/**
 * Private-stack end to end (2 Dec 2026). REAL: Passport dev IdP (separate process, its own database; phone OTP + PKCE, no token shortcut), the Kiorly API
 * listening on a private TCP port with its own database, every request over HTTP. FIXTURES: the Clinic marketplace API (FakeKiorly, HMAC-verified both
 * ways), one pharmacy (HTTP server answering the machine API and the signed relay webhook), the sandbox fake PSP. Never 5433, 3000, 5173, 5175, the
 * shared databases or the live Clinic. Messaging stays in log/mock mode and every provider wiring flag (KX_WIRE_*) is off.
 *
 *   E2E_PASSPORT_URL   real dev IdP (default http://localhost:4491), started with its own DATABASE_URL and KX_DEV_OTP_BYPASS=true
 *   E2E_KIORLY_PORT    port the Kiorly API listens on (default 4091)
 *   TEST_DATABASE_URL  the private Kiorly database (migrated by the jest global setup)
 */
const PASSPORT = process.env.E2E_PASSPORT_URL ?? 'http://localhost:4491';
const PORT = Number(process.env.E2E_KIORLY_PORT ?? 4091);
const API = `http://127.0.0.1:${PORT}/api/v1`;

class Pharmacy {
  server!: Server; port = 0; seen: Array<{ type: string; eventId: string; body: any }> = [];
  async start() {
    this.server = createServer((req, res) => { let raw = ''; req.on('data', (d) => (raw += d)); req.on('end', () => {
      res.setHeader('content-type', 'application/json'); const url = req.url ?? '';
      if (req.method === 'GET' && url.startsWith('/marketplace/v1/pharmacies')) return void res.end(JSON.stringify({ items: [{ id: 'br_e2e', name: 'E2E Pharmacy', pickup: true, delivery: { enabled: false, feeMinor: 0 }, prepMinutes: 15 }] }));
      if (req.method === 'POST' && url.startsWith('/marketplace/v1/erx/handoff-state')) { const ids = JSON.parse(raw).prescriptionIds as string[]; return void res.end(JSON.stringify({ items: ids.map((prescriptionId) => ({ prescriptionId, found: true, status: 'VALIDATED', dispensed: false, inProgress: false })) })); }
      if (req.method === 'POST' && url.startsWith('/api/v1/webhooks/kiorly')) { const b = JSON.parse(raw); this.seen.push({ type: b.type, eventId: b.eventId, body: b }); return void res.end(JSON.stringify({ accepted: true })); }
      res.statusCode = 404; res.end('{}');
    }); });
    await new Promise<void>((r) => this.server.listen(0, '127.0.0.1', r)); this.port = (this.server.address() as { port: number }).port; return this;
  }
  stop() { return new Promise((r) => this.server.close(r)); }
}

describe('private-stack E2E: Passport sign-in, discovery and booking with deposit, refund, eRx to the chosen pharmacy, record read-through, waitlist offer, notifications, failure paths', () => {
  let app: INestApplication; let prisma: PrismaService; let kiorly: FakeKiorly; let pharmacy: Pharmacy;
  let patient: { accessToken: string; sub: string }; let H: Record<string, string>; let providerId: string;
  const http = async (method: string, path: string, body?: unknown, headers: Record<string, string> = H) => {
    const r = await fetch(`${API}${path}`, { method, headers: { ...headers, ...(body !== undefined ? { 'content-type': 'application/json' } : {}) }, body: body !== undefined ? JSON.stringify(body) : undefined });
    const text = await r.text(); let json: any = null; try { json = text ? JSON.parse(text) : null; } catch { json = text; }
    return { status: r.status, body: json };
  };
  const clinicEvent = (type: string, data: Record<string, unknown>, o: { aggregateType?: string; aggregateId?: string; eventId?: string; tenantId?: string } = {}) => {
    const raw = JSON.stringify({ eventId: o.eventId ?? `ev_${Math.random().toString(36).slice(2)}`, type, tenantId: o.tenantId, aggregateType: o.aggregateType ?? 'Appointment', aggregateId: o.aggregateId ?? 'apt_1', target: 'KIORLY', occurredAt: new Date().toISOString(), data });
    const s = signWebhook({ secret: KIORLY_WEBHOOK_SECRET, body: raw, eventType: type });
    return fetch(`${API}/webhooks/kiorly`, { method: 'POST', headers: s.headers, body: raw }).then(async (r) => { const body = await r.json(); if (process.env.E2E_DEBUG) console.log(type, r.status, JSON.stringify(body)); return { status: r.status, body }; });
  };
  const psp = async (p: { id: string; psp: string; pspRef: string | null; amountMinor: number }, type: string, over: Record<string, unknown> = {}) => {
    const raw = JSON.stringify({ eventId: `pspev_${Math.random()}`, type, pspRef: p.pspRef, paymentId: p.id, amountMinor: p.amountMinor, currency: 'EGP', occurredAt: new Date().toISOString(), ...over });
    const r = await fetch(`${API}/pay/webhooks/${p.psp}`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-psp-signature': FakePspAdapter.sign(raw) }, body: raw });
    return { status: r.status, body: await r.json() };
  };
  const flush = () => app.get(OutboxService).processBatch();

  beforeAll(async () => {
    process.env.OIDC_ISSUER = PASSPORT; process.env.OIDC_AUDIENCE = 'kiorly-api';
    process.env.QUIET_HOURS_START = '0'; process.env.QUIET_HOURS_END = '0';
    kiorly = await new FakeKiorly().start(); pharmacy = await new Pharmacy().start();
    const mod = await Test.createTestingModule({ imports: [AppModule] }).compile(); // NO token-verifier override: Passport's real JWKS
    app = mod.createNestApplication({ rawBody: true, logger: process.env.KX_TEST_LOGGER ? ['error'] : false }); setupApp(app); await app.listen(PORT, '127.0.0.1');
    prisma = app.get(PrismaService);
    const tables = await prisma.$queryRaw<{ tablename: string }[]>`SELECT tablename FROM pg_tables WHERE schemaname=current_schema() AND tablename <> '_prisma_migrations'`;
    await prisma.$executeRawUnsafe(`TRUNCATE ${tables.map((t) => `"${t.tablename}"`).join(',')} RESTART IDENTITY CASCADE`);
    await app.get(FlagsService).seed();
    await prisma.flagGateEvidence.create({ data: { flagKey: 'market.eg.live', gateId: 'DEV-TEST-FIXTURE-NOT-A-REAL-GATE', approver: 'test fixture', approvedOn: new Date(), documentUrl: 'https://dev.invalid/test-fixture', recordedBy: 'TEST_FIXTURE' } });
    await prisma.flagGateEvidence.create({ data: { flagKey: 'kiorly.pharmacy_orders', gateId: 'DEV-TEST-FIXTURE-NOT-A-REAL-GATE', approver: 'test fixture', approvedOn: new Date(), documentUrl: 'https://dev.invalid/test-fixture', recordedBy: 'TEST_FIXTURE' } });
    app.get(FlagsService).invalidate();
    const p = FakeKiorly.provider({ depositAmount: 150 }); kiorly.providers.push(p); await app.get(CatalogService).syncOnce(); providerId = p.listingId;
    patient = await passportLogin(PASSPORT, '+201000000001'); H = { Authorization: `Bearer ${patient.accessToken}` };
  }, 120_000);
  afterAll(async () => { await app?.close(); await kiorly?.stop(); await pharmacy?.stop(); });

  it('E01 registration and sign-in: a real Passport token is accepted; a forged or foreign token is 401', async () => {
    expect((await http('PUT', '/me/profile', { nameEn: 'Amira Samy' })).status).toBe(200);
    expect((await http('PUT', '/me/consents/MARKETPLACE_PROCESSING', { granted: true })).status).toBeLessThan(300);
    const me = await http('GET', '/me/profile'); expect(me.status).toBe(200); expect(me.body).toMatchObject({ nameEn: 'Amira Samy' });
    const parts = patient.accessToken.split('.'); const forged = `${parts[0]}.${Buffer.from(JSON.stringify({ ...JSON.parse(Buffer.from(parts[1]!, 'base64url').toString()), sub: 'someone_else' })).toString('base64url')}.${parts[2]}`;
    expect((await http('GET', '/me/profile', undefined, { Authorization: `Bearer ${forged}` })).status).toBe(401);
    expect((await http('GET', '/me/profile', undefined, {})).status).toBe(401);
  });

  it('E36/E30/E31 discovery and booking with deposit: search, hold, confirm, checkout, signed capture (duplicate ignored), clinic cancellation refunds, ledger balanced', async () => {
    const s = futureSlot(80); kiorly.slots = [s];
    const search = await http('GET', '/search/providers?specialty=dermatology'); expect(search.status).toBe(200);
    expect(JSON.stringify(search.body)).toContain(providerId);
    const hold = await http('POST', '/bookings', { providerId, typeId: 'typ_1', ...s }); expect(hold.status).toBe(201); expect(hold.body).toMatchObject({ status: 'HELD', depositStatus: 'REQUIRED', depositAmountMinor: 15000 });
    const conf = await http('POST', `/bookings/${hold.body.id}/confirm`, { marketplaceConsent: true }); expect(conf.status).toBe(200);
    const co = await http('POST', `/bookings/${hold.body.id}/deposit-checkout`, {}); expect(co.status).toBe(200);
    const p = await prisma.paymentIntent.findUniqueOrThrow({ where: { id: co.body.paymentId } });
    expect((await psp(p, 'payment.captured', { currency: 'USD' })).status).toBe(409); // currency mismatch refused
    const cap = await psp(p, 'payment.captured'); expect(cap.status).toBeLessThan(300);
    await psp(p, 'payment.captured'); // duplicate delivery
    await flush();
    expect(await prisma.ledgerTx.count({ where: { idempotencyKey: `capture:${p.id}` } })).toBe(1);
    const cancel = await clinicEvent('CANCELLED_BY_CLINIC', { externalReference: hold.body.id, reason: 'doctor unavailable' }); expect(cancel.status).toBe(200);
    await flush();
    const after = await prisma.paymentIntent.findUniqueOrThrow({ where: { id: p.id } }); expect(after.refundedMinor).toBe(after.amountMinor);
    const sums = await prisma.ledgerEntry.aggregate({ _sum: { debitMinor: true, creditMinor: true } }); expect(sums._sum.debitMinor).toBe(sums._sum.creditMinor);
    // E38: the patient was notified through the mock/log provider (no real provider: every KX_WIRE_* flag is off)
    const msgs = await prisma.message.findMany({ where: { sub: patient.sub } }); expect(msgs.length).toBeGreaterThan(0);
    expect(msgs.some((m) => m.channel === 'INAPP' && m.status === 'SENT')).toBe(true); // in-app copy delivered; external channels go through the log/mock providers only
  });

  it('E36 failure path: the Clinic is down -> 503 CLINIC_SYSTEM_BUSY, nothing is charged', async () => {
    const s = futureSlot(90); kiorly.slots = [s]; kiorly.holdMode = '5xx';
    const before = await prisma.paymentIntent.count();
    const r = await http('POST', '/bookings', { providerId, typeId: 'typ_1', ...s });
    expect([503]).toContain(r.status); expect(r.body.code).toBe('CLINIC_SYSTEM_BUSY');
    expect(await prisma.paymentIntent.count()).toBe(before);
    kiorly.holdMode = undefined;
  });

  it('E16 eRx: the patient chooses the pharmacy, the signed Issued reaches only it; a controlled medicine is never relayed', async () => {
    const reg = await app.get(PartnerRegistry).upsert('pharmacy', undefined, { name: 'E2E', baseUrl: `http://127.0.0.1:${pharmacy.port}`, clientKey: 'kp_e2e', clientSecret: 'cs_e2e_eeeeeeeeee', webhookSecret: 'whs_e2e_eeeeeeeee' });
    await prisma.kiorlyPatientLink.create({ data: { sub: patient.sub, clinicId: 'cl_1', kiorlyPatientId: 'pat_e2e', evidence: 'PHONE' } });
    await prisma.sharedRecord.create({ data: { id: 'kx_rec_rx_e2e', sub: patient.sub, kind: 'PRESCRIPTION', clinicId: 'cl_1', sourceRef: 'enc_e2e', status: 'ACTIVE', signedAt: new Date() } });
    const list = await http('GET', '/me/prescriptions/kx_rec_rx_e2e/pharmacy'); expect(list.status).toBe(200);
    const choose = await http('PUT', '/me/prescriptions/kx_rec_rx_e2e/pharmacy', { partnerId: reg.id, pharmacyId: 'br_e2e', acknowledgedShare: true }); if (choose.status !== 200) console.log('choose', JSON.stringify(choose.body), JSON.stringify(list.body)); expect(choose.status).toBe(200);
    const issued = await clinicEvent('PrescriptionIssued', { prescriptionId: 'enc_e2e', encounterId: 'enc_e2e', clinicId: 'cl_1', patientRef: 'pat_e2e', prescriberId: 'doc_1', consentToken: 'rsc_e2e', issuedAt: new Date().toISOString(), version: 1, items: [{ activeIngredient: 'amoxicillin', strength: '500 mg', quantity: 21, quantitySource: 'PRESCRIBER' }], prescriber: { name: 'Dr E2E' } }, { aggregateType: 'Prescription', aggregateId: 'enc_e2e', eventId: 'ev_rx_e2e' });
    expect(issued.status).toBe(200);
    await app.get(RxRelayService).processBatch();
    expect(pharmacy.seen.filter((x) => x.type === 'PrescriptionIssued')).toHaveLength(1);
    expect(JSON.stringify(pharmacy.seen)).not.toContain(patient.sub); // the Kiorly subject never travels
    // controlled: refused, nothing delivered
    const ctrl = await clinicEvent('PrescriptionIssued', { prescriptionId: 'enc_ctrl', encounterId: 'enc_ctrl', clinicId: 'cl_1', patientRef: 'pat_e2e', prescriberId: 'doc_1', consentToken: 'rsc_c', issuedAt: new Date().toISOString(), version: 1, items: [{ activeIngredient: 'tramadol', strength: '50 mg', quantity: 10, quantitySource: 'PRESCRIBER', controlled: true, controlledSchedule: 'SCHEDULE_II' }], prescriber: { name: 'Dr E2E' } }, { aggregateType: 'Prescription', aggregateId: 'enc_ctrl', eventId: 'ev_rx_ctrl' });
    expect(ctrl.status).toBe(200); expect(ctrl.body.status).toBe('IGNORED');
    await app.get(RxRelayService).processBatch();
    expect(pharmacy.seen.filter((x) => x.body?.data?.prescriptionId === 'enc_ctrl')).toHaveLength(0);
  });

  it('E12/E19 record read-through: a consented visit summary shared by the Clinic appears in the patient vault; a bad signature is refused', async () => {
    const { createHmac } = await import('node:crypto');
    const summary = { encounterId: 'enc_vs', clinicId: 'cl_1', signedAt: new Date().toISOString(), soap: { chiefComplaint: 'cc', subjective: null, objective: null, assessment: 'a', plan: 'p' } };
    const sig = createHmac('sha256', 'dev-record-share-secret').update(JSON.stringify(summary), 'utf8').digest('hex');
    expect((await clinicEvent('VISIT_SUMMARY_SHARED', { patientId: 'pat_e2e', scope: 'VISIT_SUMMARY', summary, signature: sig }, { aggregateType: 'Encounter', aggregateId: 'enc_vs' })).body.status).toBe('APPLIED');
    const vault = await http('GET', '/me/vault'); expect(vault.status).toBe(200);
    expect(vault.body.items.some((i: any) => i.kind === 'VISIT_SUMMARY')).toBe(true);
    const raw = JSON.stringify({ eventId: 'ev_forged', type: 'VISIT_SUMMARY_SHARED', data: {} });
    const forged = await fetch(`${API}/webhooks/kiorly`, { method: 'POST', headers: signWebhook({ secret: 'wrong', body: raw, eventType: 'VISIT_SUMMARY_SHARED' }).headers, body: raw });
    expect(forged.status).toBe(401);
  });

  it('G-P0-03 a Clinic-originated waitlist offer reaches the patient and accept books through the Clinic', async () => {
    process.env.KIORLY_WAITLIST_OFFERS_INBOUND = 'true';
    try {
      kiorly.slots = [];
      const e = await http('POST', '/waitlist', { providerId, typeId: 'typ_1' }); expect(e.status).toBe(201);
      const s = futureSlot(120);
      const ev = await clinicEvent('WAITLIST_OFFER', { offerId: 'wso_e2e', waitlistRef: e.body.id, clinicId: 'cl_1', clinicianId: 'dr_1', typeId: 'typ_1', startsAt: s.startsAt, endsAt: s.endsAt, expiresAt: new Date(Date.now() + 15 * 60_000).toISOString() }, { aggregateType: 'WaitlistOffer', aggregateId: 'wso_e2e', tenantId: 'tn_1' });
      expect(ev.body.status).toBe('APPLIED');
      const offer = (await http('GET', '/waitlist')).body[0].offers[0]; expect(offer).toMatchObject({ source: 'CLINIC', status: 'OFFERED' });
      const acc = await http('POST', `/waitlist/offers/${offer.id}/accept`); expect(acc.status).toBe(200); expect(acc.body.status).toBe('CONFIRMED');
    } finally { delete process.env.KIORLY_WAITLIST_OFFERS_INBOUND; }
  });
});
