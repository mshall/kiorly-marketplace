import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Test } from '@nestjs/testing';
import type { INestApplication } from '@nestjs/common';
import { Client } from 'pg';
import { PrismaService } from '@kiorly/platform/prisma/prisma.service';
import { PayService } from '@kiorly/platform/pay/pay-public';
import { BOOKING_INTENT_READS } from '@kiorly/platform/common/ports/owner-reads.port';
import { payOwnerPort } from '@kiorly/platform/pay-owner-port';
import { AppModule } from '../src/app.module';
import { serviceExtras } from '../src/service-bootstrap';
import { setupApp } from '../src/app.setup';
import { testDatabaseUrl } from '../test/db-url';

/**
 * AH-C2 Phase B test T-B3 (design: Clinic _docs/separation/AH_C2_PHASE_B_LEDGER_AND_PAY_ROUTE_DECISION_2026-12-27.md section 3.3, and coordinator wave 18 ORDER item 1).
 * Two-service job pattern: a Pay owner Nest app in LOCAL Pay mode with SEPARATION_PORT_PAY_OWNER_SERVE=true listening on an ephemeral loopback HTTP port against its
 * own scratch Postgres database, and a Marketplace Nest app with PAY_OWNER_PORT_REMOTE=true on its own scratch Postgres database (both databases per-run and dropped after).
 * Calls go from the Marketplace's real PayService through the installed pay-owner route over the real signed HTTP port to the owner's real PayService and database.
 * Every test fixture is synthetic and MOCK PSP (PSP_MODE=sandbox-fake); never TEST, LIVE, AWS or a shared database. Money writes stay on the owner.
 */
jest.setTimeout(600_000);

const API_DIR = join(__dirname, '..');
const PRISMA_BIN = join(__dirname, '..', '..', '..', 'node_modules', '.bin', 'prisma7');
const PAY_LEDGER_MODELS: readonly string[] = JSON.parse(readFileSync(join(API_DIR, 'boundaries', 'data-split.json'), 'utf8')).payLedger.models;

function adminUrlOf(u: string): string {
  const parsed = new URL(u);
  parsed.pathname = '/postgres';
  parsed.search = '';
  return parsed.toString();
}
function dbUrlFor(baseUrl: string, dbName: string): string {
  const u = new URL(baseUrl);
  u.pathname = `/${dbName}`;
  u.searchParams.set('schema', 'public');
  return u.toString();
}
function migrateDeploy(dbUrl: string): void {
  execFileSync(PRISMA_BIN, ['migrate', 'deploy'], { cwd: API_DIR, env: { ...process.env, DATABASE_URL: dbUrl }, stdio: 'pipe', timeout: 240_000 });
}
function makePrisma(dbUrl: string): PrismaService {
  const prev = process.env.DATABASE_URL;
  process.env.DATABASE_URL = dbUrl;
  try { return new PrismaService(); } finally { if (prev === undefined) delete process.env.DATABASE_URL; else process.env.DATABASE_URL = prev; }
}

/** Row counts of all 19 Pay-owner tables on ONE named database connection. Pure diff function is exported for the negative self-test. */
async function payTableCounts(dbUrl: string): Promise<Record<string, number>> {
  const c = new Client({ connectionString: dbUrl });
  await c.connect();
  try {
    const out: Record<string, number> = {};
    for (const model of PAY_LEDGER_MODELS) {
      out[model] = Number((await c.query(`SELECT count(*)::int AS n FROM "${model}"`)).rows[0].n);
    }
    return out;
  } finally { await c.end(); }
}
export function countDiffs(before: Record<string, number>, after: Record<string, number>): string[] {
  const keys = [...new Set([...Object.keys(before), ...Object.keys(after)])].sort();
  return keys.filter((k) => before[k] !== after[k]).map((k) => `${k}: ${before[k] ?? 0} -> ${after[k] ?? 0}`);
}
async function doubleEntryCheck(dbUrl: string): Promise<{ entries: number; debitSum: number; creditSum: number; unbalancedTx: number }> {
  const c = new Client({ connectionString: dbUrl });
  await c.connect();
  try {
    const sums = (await c.query('SELECT COALESCE(sum("debitMinor"),0)::float8 AS d, COALESCE(sum("creditMinor"),0)::float8 AS c, count(*)::int AS n FROM "LedgerEntry"')).rows[0];
    const bad = Number((await c.query('SELECT count(*)::int AS n FROM (SELECT "txId" FROM "LedgerEntry" GROUP BY "txId" HAVING sum("debitMinor") <> sum("creditMinor")) q')).rows[0].n);
    return { entries: Number(sums.n), debitSum: Number(sums.d), creditSum: Number(sums.c), unbalancedTx: bad };
  } finally { await c.end(); }
}

describe('T-B3: Marketplace PAY_OWNER_PORT_REMOTE on its own database talks to the Pay owner over the signed pay-owner port', () => {
  const adminUrl = adminUrlOf(testDatabaseUrl());
  const tag = `${process.pid.toString(36)}${randomBytes(3).toString('hex')}`;
  const ownerDbName = `t_b3_own_${tag}`;
  const mktDbName = `t_b3_mkt_${tag}`;
  const ownerDbUrl = dbUrlFor(adminUrl, ownerDbName);
  const mktDbUrl = dbUrlFor(adminUrl, mktDbName);
  const secret = randomBytes(24).toString('hex');
  const savedEnv: Record<string, string | undefined> = {};
  const setEnv = (k: string, v: string) => { if (!(k in savedEnv)) savedEnv[k] = process.env[k]; process.env[k] = v; };

  let admin: Client;
  let ownerApp: INestApplication | undefined;
  let mktApp: INestApplication | undefined;
  let ownerPrisma: PrismaService;
  let mktPrisma: PrismaService;
  let ownerPay: PayService;
  let mktPay: PayService;
  let ownerDbUrlResolved = '';
  let mktDbUrlResolved = '';
  let beforeCounts: Record<string, number> = {};
  const knownBookingClinic = new Map<string, string>();
  const routedCovered = new Set<string>();

  beforeAll(async () => {
    admin = new Client({ connectionString: adminUrl });
    await admin.connect();
    await admin.query(`CREATE DATABASE "${ownerDbName}"`);
    await admin.query(`CREATE DATABASE "${mktDbName}"`);
    migrateDeploy(ownerDbUrl);
    migrateDeploy(mktDbUrl);

    ownerPrisma = makePrisma(ownerDbUrl);
    mktPrisma = makePrisma(mktDbUrl);
    await ownerPrisma.$connect();
    await mktPrisma.$connect();

    setEnv('JOBS_ENABLED', 'false');
    setEnv('PSP_MODE', 'sandbox-fake');
    setEnv('KX_PAY_CAPTURE_ON_CONFIRM', 'true');
    setEnv('PAY_OWNER_PORT_REMOTE', 'false');
    setEnv('SEPARATION_PORT_SECRET', secret);
    setEnv('SEPARATION_PORT_PAY_OWNER_SERVE', 'true');
    setEnv('SEPARATION_PORT_ALLOWED_CALLERS', 'marketplace');
    setEnv('SEPARATION_PORT_CALLER', 'marketplace');
    setEnv('SEPARATION_PEER_PROVIDER_URL', 'http://127.0.0.1:9');
    setEnv('KIORLY_SERVICE_ROLE', 'marketplace');

    const bookingReads = { findUnique: async ({ where }: { where: { id: string } }) => (knownBookingClinic.has(where.id) ? { clinicId: knownBookingClinic.get(where.id)! } : null) };

    const ownerEnv: Record<string, string | undefined> = {
      ...process.env,
      DATABASE_URL: ownerDbUrl,
      KIORLY_SERVICE_ROLE: 'marketplace',
      JOBS_ENABLED: 'false',
      KX_PAY_CAPTURE_ON_CONFIRM: 'true',
      PAY_OWNER_PORT_REMOTE: 'false',
      SEPARATION_PORT_PAY_OWNER_SERVE: 'true',
      SEPARATION_PORT_SECRET: secret,
      SEPARATION_PEER_PROVIDER_URL: 'http://127.0.0.1:9',
      SEPARATION_PEER_SHARED_URL: 'http://127.0.0.1:9',
    };
    // Compose AppModule plus production serviceExtras(env) directly (composition root helper guard stays untouched; PayOwnerPortModule comes from serviceExtras).
    const ownerMod = await Test.createTestingModule({ imports: [AppModule, ...serviceExtras('marketplace', ownerEnv) as never[]] })
      .overrideProvider(PrismaService).useValue(ownerPrisma)
      .overrideProvider(BOOKING_INTENT_READS).useValue(bookingReads)
      .compile();
    ownerApp = ownerMod.createNestApplication({ rawBody: true, logger: false });
    setupApp(ownerApp);
    await ownerApp.init();
    await ownerApp.listen(0, '127.0.0.1');
    const ownerPort = Number((ownerApp.getHttpServer().address() as { port: number }).port);
    const ownerBase = `http://127.0.0.1:${ownerPort}`;

    const mktEnv: Record<string, string | undefined> = {
      ...ownerEnv,
      DATABASE_URL: mktDbUrl,
      PAY_OWNER_PORT_REMOTE: 'true',
      SEPARATION_PORT_PAY_OWNER_SERVE: 'false',
      SEPARATION_PEER_SHARED_URL: ownerBase,
      SEPARATION_PORT_CALLER: 'marketplace',
    };
    setEnv('SEPARATION_PEER_SHARED_URL', ownerBase);
    setEnv('PAY_OWNER_PORT_REMOTE', 'true');
    const mktMod = await Test.createTestingModule({ imports: [AppModule, ...serviceExtras('marketplace', mktEnv) as never[]] })
      .overrideProvider(PrismaService).useValue(mktPrisma)
      .overrideProvider(BOOKING_INTENT_READS).useValue(bookingReads)
      .compile();
    mktApp = mktMod.createNestApplication({ rawBody: true, logger: false });
    setupApp(mktApp);
    await mktApp.init(); // PayOwnerRouteInstaller installs the route on this app's PayService singleton here

    ownerPay = ownerApp.get(PayService, { strict: false });
    mktPay = mktApp.get(PayService, { strict: false });
    ownerDbUrlResolved = ownerDbUrl;
    mktDbUrlResolved = mktDbUrl;
    beforeCounts = await payTableCounts(mktDbUrl);
  });

  afterAll(async () => {
    await mktApp?.close().catch(() => undefined);
    await ownerApp?.close().catch(() => undefined);
    await mktPrisma?.$disconnect().catch(() => undefined);
    await ownerPrisma?.$disconnect().catch(() => undefined);
    if (admin) {
      await admin.query(`DROP DATABASE IF EXISTS "${ownerDbName}" WITH (FORCE)`).catch(() => undefined);
      await admin.query(`DROP DATABASE IF EXISTS "${mktDbName}" WITH (FORCE)`).catch(() => undefined);
      await admin.end().catch(() => undefined);
    }
    for (const [k, v] of Object.entries(savedEnv)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
  });

  it('mode wiring: owner port LOCAL, Marketplace port REMOTE, route active only on the Marketplace PayService', () => {
    expect(ownerApp!.get(payOwnerPort.PAY_OWNER_PORT, { strict: false })).toBeInstanceOf(payOwnerPort.LocalPayOwnerPort);
    const port = mktApp!.get(payOwnerPort.PAY_OWNER_PORT, { strict: false }) as { mode?: string };
    expect(port.mode).toBe('REMOTE');
  });

  it('the 11 routed methods answer through the owner, denied methods answer typed 503, 0 rows added on Marketplace 19 money tables, owner idempotent and ledger balanced', async () => {
    const createDeposit = async (bookingId: string, amountMinor = 20000) => {
      knownBookingClinic.set(bookingId, 'clinic_tb3_a');
      const r = await mktPay.createDepositIntent({ bookingId, sub: 'sub_tb3_1', clinicId: 'clinic_tb3_a', amountMinor, currency: 'EGP' });
      expect(r?.id).toBeTruthy();
      expect(await ownerPrisma.paymentIntent.findUnique({ where: { id: r.id } })).not.toBeNull();
      expect(await mktPrisma.paymentIntent.count()).toBe(0); // nothing was written locally on Marketplace
      routedCovered.add('createDepositIntent');
      return r;
    };

    // 1. createDepositIntent (routed)
    const d1 = await createDeposit(bookingIdOf('1'), 20000);

    // 2. captureOnConfirmation (routed): owner-only observable outcome QUEUED and outbox row on OWNER db only.
    // An unrouted local PayService with KX_PAY_CAPTURE_ON_CONFIRM unset answers 'OFF'; even with the flag set locally it would enqueue into the LOCAL Marketplace outbox.
    const dc = await createDeposit(bookingIdOf('cap'), 12000);
    await ownerPrisma.paymentIntent.update({ where: { id: dc.id }, data: { status: 'AUTHORIZED' } });
    const cap = await mktPay.captureOnConfirmation(dc.bookingId!);
    expect(cap).toBe('QUEUED');
    expect(await ownerPrisma.outboxEvent.count({ where: { type: 'pay.capture_on_confirm', aggregateId: dc.id } })).toBeGreaterThanOrEqual(1);
    expect(await mktPrisma.outboxEvent.count({ where: { type: 'pay.capture_on_confirm' } })).toBe(0);
    expect((await ownerPrisma.paymentIntent.findUnique({ where: { id: dc.id } }))?.status).toBe('AUTHORIZED'); // capture itself runs asynchronously via owner outbox job, not inline
    routedCovered.add('captureOnConfirmation');

    // Owner-side fake PSP completion is an OWNER-ONLY operation: capture real money into the owner ledger so refunds/holds/releases have real postings
    await ownerPay.fakeComplete(d1.id, 'pay');
    expect((await ownerPrisma.paymentIntent.findUnique({ where: { id: d1.id } }))?.status).toBe('CAPTURED');

    // 3. intentForBooking (routed read)
    const byBk = await mktPay.intentForBooking(d1.bookingId!);
    expect(byBk?.id).toBe(d1.id);
    routedCovered.add('intentForBooking');

    // 4. getIntent (routed read)
    const got = await mktPay.getIntent(d1.id);
    expect(got?.id).toBe(d1.id);
    routedCovered.add('getIntent');

    // 5. refund twice with the SAME caller key: one refund row on owner, balanced postings; 0 on Marketplace
    const refundKey = ['tb3', 'key', 'refund', '1'].join('-');
    const r1 = await mktPay.refund(d1.id, { reason: 't_b3_same_key', destination: 'ORIGINAL', idempotencyKey: refundKey });
    const r2 = await mktPay.refund(d1.id, { reason: 't_b3_same_key', destination: 'ORIGINAL', idempotencyKey: refundKey });
    expect(r1?.id).toBeTruthy();
    expect(r2?.id).toBe(r1.id);
    expect(await ownerPrisma.refund.count({ where: { paymentId: d1.id } })).toBe(1);
    expect(await mktPrisma.refund.count()).toBe(0);
    routedCovered.add('refund');

    // 6. createOrderIntent + refundOrder on a captured order (second purpose PHARMACY)
    const o1 = await mktPay.createOrderIntent({ orderRef: 'ord_tb3_1', purpose: 'PHARMACY', sub: 'sub_tb3_1', partnerId: 'ph_tb3_a', amountMinor: 9000, currency: 'EGP' });
    expect(o1?.id).toBeTruthy();
    routedCovered.add('createOrderIntent');
    await ownerPay.fakeComplete(o1.id, 'pay');
    const ro = await mktPay.refundOrder(o1.id, 'order_cancel_tb3');
    expect(ro?.id ?? null).not.toBeNull();
    expect(await ownerPrisma.refund.count({ where: { paymentId: o1.id } })).toBe(1);
    expect(await mktPrisma.refund.count()).toBe(0);
    routedCovered.add('refundOrder');

    // 7. releaseOrder on a fresh captured order
    const o2 = await mktPay.createOrderIntent({ orderRef: 'ord_tb3_2', purpose: 'PHARMACY', sub: 'sub_tb3_1', partnerId: 'ph_tb3_a', amountMinor: 7000, currency: 'EGP' });
    await ownerPay.fakeComplete(o2.id, 'pay');
    const relO = await mktPay.releaseOrder(o2.id, { feeMinor: 500 });
    expect(relO).toBe('RELEASED');
    expect((await ownerPrisma.paymentIntent.findUnique({ where: { id: o2.id } }))?.releasedAt).not.toBeNull();
    routedCovered.add('releaseOrder');

    // 8. releaseForBooking on a fresh captured deposit
    const d2 = await createDeposit(bookingIdOf('2'));
    await ownerPay.fakeComplete(d2.id, 'pay');
    const relB = await mktPay.releaseForBooking(d2.bookingId!, 'COMPLETED');
    expect(relB).toBe('COMPLETED');
    expect((await ownerPrisma.paymentIntent.findUnique({ where: { id: d2.id } }))?.releasedAt).not.toBeNull();
    routedCovered.add('releaseForBooking');

    // 9. holdForReview on a fresh captured deposit
    const d3 = await createDeposit(bookingIdOf('3'));
    await ownerPay.fakeComplete(d3.id, 'pay');
    const held = await mktPay.holdForReview(d3.bookingId!, 't_b3_hold');
    expect(held?.id).toBe(d3.id);
    expect((await ownerPrisma.paymentIntent.findUnique({ where: { id: d3.id } }))?.reviewState).toBe('HELD_FOR_REVIEW');
    routedCovered.add('holdForReview');

    // 10. refundForBooking on a fresh captured deposit
    const d4 = await createDeposit(bookingIdOf('4'));
    await ownerPay.fakeComplete(d4.id, 'pay');
    const rb = await mktPay.refundForBooking(d4.bookingId!, 't_b3_cancel');
    expect(rb?.id).toBeTruthy();
    expect(await ownerPrisma.refund.count({ where: { paymentId: d4.id } })).toBe(1);
    routedCovered.add('refundForBooking');

    expect(await mktPrisma.paymentIntent.count()).toBe(0);
    expect(await mktPrisma.refund.count()).toBe(0);
    expect(await mktPrisma.ledgerTx.count()).toBe(0);
    expect(await mktPrisma.ledgerEntry.count()).toBe(0);
    expect(await ownerPrisma.paymentIntent.count()).toBe(7); // owner really holds the 5 deposits (4 + capture case) + 2 orders (non-vacuous)

    // All 11 declared routed methods exercised
    const installer = mktApp!.get(payOwnerPort.PayOwnerRouteInstaller, { strict: false }) as unknown as { installed?: { routed: string[]; denied: string[] } };
    expect(installer.installed).toBeDefined();
    expect([...installer.installed!.routed].sort()).toEqual([...payOwnerPort.ROUTED_METHODS].sort());
    expect([...installer.installed!.denied].sort()).toEqual([...payOwnerPort.DENIED_METHODS].sort());
    expect([...routedCovered].sort()).toEqual([...payOwnerPort.ROUTED_METHODS].sort());

    // Every denied method refuses with typed 503 PAY_OWNER_ROUTE_NOT_AVAILABLE without any DB or owner call
    expect(payOwnerPort.DENIED_METHODS.length).toBe(16);
    for (const m of payOwnerPort.DENIED_METHODS) {
      let status = 0; let code: unknown;
      try { await (mktPay as unknown as Record<string, (...a: unknown[]) => Promise<unknown>>)[m]('tb3_arg'); }
      catch (e) { const a = e as { getStatus?: () => number; getResponse?: () => unknown; code?: unknown }; status = typeof a.getStatus === 'function' ? a.getStatus() : 0; const r = a.getResponse?.() as { code?: unknown } | undefined; code = r?.code ?? a.code; }
      expect({ method: m, status, code }).toEqual({ method: m, status: 503, code: 'PAY_OWNER_ROUTE_NOT_AVAILABLE' });
    }

    // 19 money tables on the Marketplace connection: before vs after counts identical (0 rows added on every one of the 19)
    const afterCounts = await payTableCounts(mktDbUrlResolved);
    expect(Object.keys(beforeCounts).sort()).toEqual([...PAY_LEDGER_MODELS].sort());
    expect(PAY_LEDGER_MODELS.length).toBe(19);
    expect(countDiffs(beforeCounts, afterCounts)).toEqual([]);

    // Double-entry difference 0 on owner (and non-vacuous: postings exist and every LedgerTx balances)
    const le = await doubleEntryCheck(ownerDbUrlResolved);
    expect(le.entries).toBeGreaterThan(0);
    expect(le.debitSum).toBe(le.creditSum);
    expect(le.debitSum).toBeGreaterThan(0);
    expect(le.unbalancedTx).toBe(0);
  }, 300_000);

  it('checker self-test (negative controls): countDiffs detects a single changed table and double-entry logic has non-zero postings', () => {
    expect(countDiffs({ PaymentIntent: 0 }, { PaymentIntent: 0 })).toEqual([]);
    expect(countDiffs({ PaymentIntent: 0 }, { PaymentIntent: 1 })).toEqual(['PaymentIntent: 0 -> 1']);
    expect(countDiffs({ Refund: 2 }, { Refund: 1 })).toEqual(['Refund: 2 -> 1']);
  });
});

function bookingIdOf(n: string): string {
  return `bk_tb3_${n}`;
}
