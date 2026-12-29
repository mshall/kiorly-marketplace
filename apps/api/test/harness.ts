import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { createHmac } from 'node:crypto';
import { SignJWT, createLocalJWKSet, exportJWK, generateKeyPair, JWK } from 'jose';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { setupApp } from '../src/app.setup';
import { TOKEN_VERIFIER, JoseTokenVerifier } from '@kiorly/platform/auth/auth-public';
import { FlagsService } from '@kiorly/platform/control-plane/control-plane-public';
import { PayOrchestratorService } from '@kiorly/platform/pay/pay-public';
import { PrismaService } from '@kiorly/platform/prisma/prisma.service';
import { FakeKiorly } from './fake-kiorly';
import { FakeProvider } from './fake-provider';
import { trackHttpDrain } from './http-drain';
import { installCatalogDefaults, installEnrolmentDefaults, installProviderDataDefaults, installRegistryDefaults } from './fake-provider-defaults';
import { providerRowFromDto } from './provider-rows';
import { PortError } from '@kiorly/platform/service-ports/port-contract';
import { useAppModule } from '@kiorly/platform/service-profile/service-profile-public';
import { providerRemoteEnv, composeServiceModule } from '../src/service-bootstrap';
import { FakePassportMaprReader } from './fake-passport-mapr-reader';
import { PASSPORT_MAPR_READER } from '@kiorly/platform/ops/control-center-seat-assignment-passport';
import { signControlPlaneRequest, signWebhook } from '@kiorly/contracts';
import { Client } from 'pg';
import { testDatabaseUrl } from './db-url';
import { OutboxService } from '@kiorly/platform/outbox/outbox.service';
import { PayService } from '@kiorly/platform/pay/pay-public';
import { PortClients, PORT_DEFS } from '@kiorly/platform/service-ports/service-ports-public';
import { HARNESS_ENV, markCtxReady, markCtxStart, MARKETPLACE_PORT, providerPrisma, providerUrl, gatewayHttp, loadKeyFile, resetProviderDb, splitPrisma, startProviderFault, twoServiceEnv, twoServiceMode, type ProviderFault } from './two-service';

let keys: { privateKey: CryptoKey; jwk: JWK } | undefined;
async function getKeys() {
  if (!keys && twoServiceMode()) {
    // the job's identity stub published the public half; the private half is in the key file
    const { jwk: priv } = loadKeyFile();
    const { importJWK } = await import('jose');
    const { d, p, q, dp, dq, qi, ...pub } = priv as Record<string, string>;
    keys = { privateKey: (await importJWK(priv as JWK, 'RS256')) as CryptoKey, jwk: { ...pub, kid: 'test-key', alg: 'RS256', use: 'sig' } as JWK };
  }
  if (!keys) {
    const { publicKey, privateKey } = await generateKeyPair('RS256');
    const jwk = { ...(await exportJWK(publicKey)), kid: 'test-key', alg: 'RS256', use: 'sig' } as JWK;
    keys = { privateKey: privateKey as CryptoKey, jwk };
  }
  return keys;
}

export const KIORLY_WEBHOOK_SECRET = 'kx_dev_webhook_secret';

export interface TestCtx {
  app: INestApplication; prisma: PrismaService; flags: FlagsService; kiorly: FakeKiorly;
  /** The provider service as a fake peer (signed HTTP, test database data plane). Present when the suite booted with `fakeProvider`. */
  provider?: FakeProvider;
  /** Two-service mode with `providerFault`: the marketplace reaches the real provider through a TCP proxy that a suite can stop and start (connection refused = provider down). */
  providerFault?: ProviderFault;
  passportMapr: FakePassportMaprReader;
  http: () => ReturnType<typeof request>;
  token(o?: { sub?: string; roles?: string[]; sid?: string; phone?: string; name?: string; aud?: string; iss?: string; email?: string; emailVerified?: boolean; claims?: Record<string, unknown> }): Promise<string>;
  logoutToken(o: { sub?: string; sid?: string; event?: string }): Promise<string>;
  as(sub: string, o?: { sid?: string; roles?: string[]; phone?: string; email?: string; emailVerified?: boolean; noStepUp?: boolean }): Promise<{ Authorization: string }>;
  webhook(type: string, data: Record<string, unknown>, o?: { aggregateId?: string; eventId?: string; aggregateType?: string; badSig?: boolean }): Promise<request.Response>;
  get<T>(c: new (...a: any[]) => T): T;
  reset(): Promise<void>;
  /** Two services: stop the marketplace listener and wait for in-flight port calls from the provider (its ~1 s profile refresh) to finish. close() does it too; call it earlier to quiesce before other teardown. No-op otherwise. */
  quiesce(): Promise<void>;
  close(): Promise<void>;
}

/** `devMarketGate: false` for suites that assert the pristine seed (no gate evidence, exact flag versions). */
/**
 * Every suite starts from what a freshly migrated database holds (3 Dec 2026). The last test of a suite is not followed by a reset, so without this a suite
 * that sets its state up once (beforeAll, no per-test reset) inherited the previous suite's rows: it passed alone and failed in a full run depending on order
 * (lead-routing: a foreign console user; lead-onboarding: foreign partner connections). Emptied BEFORE the app boots, so whatever the app seeds at start-up
 * is there exactly as on a fresh database.
 */

/**
 * CI only stalled (survey beforeEach and release-cohort timed out at 30 s on GitHub; the same suites take 3 s locally, 4 Dec 2026): a fire-and-forget
 * write left over from an earlier test or suite can sit "idle in transaction" holding locks, so the next TRUNCATE or insert waits on it. Before every reset,
 * end such sessions of THIS test database (never another database) and log what they were doing, so the CI log names the leak.
 */
const LEAK_SQL = `SELECT pid, (now() - state_change)::text AS idle_for, left(query, 160) AS query, pg_terminate_backend(pid) AS ended FROM pg_stat_activity
  WHERE datname = current_database() AND pid <> pg_backend_pid() AND state IN ('idle in transaction', 'idle in transaction (aborted)') AND now() - state_change > interval '1 second'`;
const reportLeaks = (rows: Array<{ pid: number; idle_for: unknown; query: string }>) => { for (const r of rows) console.warn(`[harness] ended a leaked idle-in-transaction session pid=${r.pid} idle=${JSON.stringify(r.idle_for)} last=${r.query}`); };

/**
 * After a TRUNCATE hit lock_timeout: logs every other session of the TEST database that holds a lock on one of its tables (who, state, wait event, how long
 * in a transaction, query) and ends it. Any granted lock, even a read, blocks TRUNCATE; the holders are leftovers of earlier tests or suites.
 */
async function endBlockers() {
  const cl = new Client({ connectionString: testDatabaseUrl().replace(/\?schema=.*$/, '') }); await cl.connect();
  try {
    const rows = (await cl.query(`SELECT a.pid, a.state, a.wait_event_type, a.wait_event, (now() - a.xact_start)::text AS in_xact, left(a.query, 200) AS query,
        left(string_agg(DISTINCT c.relname, ',' ORDER BY c.relname), 300) AS tables
      FROM pg_locks l JOIN pg_stat_activity a ON a.pid = l.pid LEFT JOIN pg_class c ON c.oid = l.relation LEFT JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE a.datname = current_database() AND a.pid <> pg_backend_pid() AND l.granted AND l.locktype = 'relation' AND n.nspname = 'public'
      GROUP BY a.pid, a.state, a.wait_event_type, a.wait_event, a.xact_start, a.query`)).rows as Array<{ pid: number } & Record<string, unknown>>;
    for (const r of rows) { console.warn(`[harness] reset blocked by: ${JSON.stringify(r)}`); await cl.query('SELECT pg_terminate_backend($1)', [r.pid]); }
    if (!rows.length) console.warn('[harness] reset hit lock_timeout but no session holds a table lock any more (retrying)');
  } finally { await cl.end(); }
}

async function emptyDatabase() {
  const cl = new Client({ connectionString: testDatabaseUrl().replace(/\?schema=.*$/, '') }); await cl.connect();
  try {
    reportLeaks((await cl.query(LEAK_SQL)).rows);
    // CI root cause of the 30 s stalls (growth-slugs, release-cohort, survey; Postgres logged "skipping analyze ... lock not available"): autovacuum works on the
    // tables the previous suite wrote, and a TRUNCATE of every table waits on it table by table. The test database is emptied before every test, so
    // statistics are worthless here: switch autovacuum off for its tables (this test database only, never a real one).
    await cl.query(`DO $$ DECLARE t text; BEGIN FOR t IN SELECT c.relname FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = 'public' AND c.relkind = 'r'
      AND NOT coalesce(c.reloptions @> ARRAY['autovacuum_enabled=false'], false) LOOP EXECUTE format('ALTER TABLE public.%I SET (autovacuum_enabled = false, toast.autovacuum_enabled = false)', t); END LOOP; END $$`);
    const tables = (await cl.query(`SELECT tablename FROM pg_tables WHERE schemaname = 'public' AND tablename <> '_prisma_migrations'`)).rows.map((r) => `"${r.tablename}"`);
    for (let attempt = 1; ; attempt++) {
      try { if (tables.length) await cl.query(`TRUNCATE ${tables.join(',')} RESTART IDENTITY CASCADE`); break; }
      catch (e) { if (attempt >= 6 || !/40P01|deadlock detected|40001/.test(String((e as { message?: string }).message ?? e))) throw e; await new Promise((r) => setTimeout(r, 150 * attempt)); }
    }
  } finally { await cl.end(); }
}

export async function createCtx(opts: { devMarketGate?: boolean; fakeProvider?: boolean | FakeProvider; providerFault?: boolean; /** P12-30-F1: extra testing modules (e.g. a global token provider bound only for this suite); default none, the graph is unchanged. */ extraImports?: readonly unknown[] } = {}): Promise<TestCtx> {
  await emptyDatabase();
  // Never the dev defaults (localhost:3100 / :3200): a partner server a developer happens to be running would answer the tests (WS5, 10 Dec 2026: a real lab refused the
  // test's booking and it was refunded). Unreachable by default; a suite that needs a partner starts a FakePartner, which sets its own URL.
  process.env.KIORLY_PHARMACY_BASE_URL ??= 'http://127.0.0.1:1';
  process.env.KIORLY_LAB_BASE_URL ??= 'http://127.0.0.1:1';
  const kiorly = await new FakeKiorly().start();
  const { privateKey, jwk } = await getKeys();
  const verifier = new JoseTokenVerifier(createLocalJWKSet({ keys: [jwk] }) as any);
  const passportMapr = new FakePassportMaprReader();
  // `fakeProvider`: the marketplace boots as the real marketplace service does (every provider port remote, signed HTTP) against an in-process fake provider.
  // DEFAULT since stage 4: the marketplace is a service whose provider ports are remote by construction (no provider zone in this repository), so every suite boots it against the in-process fake
  // provider. `fakeProvider: false` is the explicit opt-out for a suite that builds its own service module.
  const twoService = twoServiceMode();
  if (twoService) markCtxStart();
  const provider = opts.fakeProvider === false || twoService ? undefined : opts.fakeProvider && opts.fakeProvider !== true ? opts.fakeProvider : new FakeProvider();
  const savedEnv: Record<string, string | undefined> = {};
  if (provider) {
    await provider.start();
    for (const [k, v] of Object.entries(provider.env())) { savedEnv[k] = process.env[k]; process.env[k] = v; }
    useAppModule(AppModule);
  }
  const providerFault = twoService && opts.providerFault ? await startProviderFault() : undefined;
  if (twoService) { for (const [k, v] of Object.entries(twoServiceEnv(providerFault?.url))) { savedEnv[k] = process.env[k]; process.env[k] = v; HARNESS_ENV.add(k); } useAppModule(AppModule); }
  if (provider || twoService) { // as bootstrapService does: the provider zone is remote by construction; code that asks isPortRemote() (patient export/deletion) reads process.env
    for (const [k, v] of Object.entries(providerRemoteEnv())) if (/^SEPARATION_PORT_.+_REMOTE$/.test(k) && v !== undefined && !(k in savedEnv)) { savedEnv[k] = process.env[k]; process.env[k] = v; }
  }
  const baseImports = [provider || twoService ? composeServiceModule('marketplace') : AppModule];
  const mod = await Test.createTestingModule({ imports: [...baseImports, ...((opts.extraImports ?? []) as never[])] })
    .overrideProvider(TOKEN_VERIFIER)
    .useValue(verifier)
    .overrideProvider(PASSPORT_MAPR_READER)
    .useValue(passportMapr)
    .compile();
  const app = mod.createNestApplication({ rawBody: true, logger: process.env.KX_TEST_LOGGER ? ['error'] : false }); // KX_TEST_LOGGER=1 prints the stack of every 500 (the HTTP filter logs it at error level)
  setupApp(app);
  await app.init();
  let prisma: PrismaService;
  try { prisma = twoService ? splitPrisma(app.get(PrismaService)) : app.get(PrismaService); if (twoService) { await app.listen(MARKETPLACE_PORT, '127.0.0.1'); } } // fixed port: the provider calls the marketplace's signed ports back
  catch (e) { await app.close(); throw e; } // never leave the fixed port bound after a failed boot
  const httpDrain = twoService ? trackHttpDrain(app.getHttpServer()) : undefined; // see test/http-drain.ts
  provider?.attach(prisma, () => app.get(PayOrchestratorService, { strict: false }));
  provider?.withDefaults((f) => { installRegistryDefaults(f, () => prisma); installEnrolmentDefaults(f, () => prisma); installCatalogDefaults(f, () => prisma); installProviderDataDefaults(f, () => prisma); });
  const flags = app.get(FlagsService);
  const sign = async (claims: Record<string, unknown>, o: { aud?: string; iss?: string; sub?: string }) =>
    new SignJWT(claims).setProtectedHeader({ alg: 'RS256', kid: 'test-key' }).setIssuer(o.iss ?? 'http://localhost:4400').setAudience(o.aud ?? 'kiorly-api').setSubject(o.sub ?? 'sub_x').setIssuedAt().setExpirationTime('15m').sign(privateKey);
  process.env.KX_ENV ??= 'test';
  const ctx: TestCtx = {
    app, prisma, flags, kiorly, passportMapr, provider, providerFault,
    http: twoService ? gatewayHttp(app) : () => request(app.getHttpServer()),
    token: (o = {}) => sign({ kx_roles: o.roles ?? ['patient'], phone_number: o.phone ?? '+201000000001', name: o.name ?? 'Amira Samy', locale: 'ar', ...(o.sid ? { sid: o.sid } : {}), ...(o.email ? { email: o.email, email_verified: o.emailVerified === true } : {}), ...(o.roles?.includes('super_admin') && !o.claims?.acr && !o.claims?.noStepUp ? { acr: 'urn:kiorly:acr:mfa', amr: ['otp', 'totp', 'mfa'], auth_time: Math.floor(Date.now() / 1000) } : {}), ...(twoService && o.roles?.includes('super_admin') && !o.claims?.noStepUp ? { 'cognito:groups': o.roles, kx_role_assignments: [{ role: 'super_admin', productScope: '*', countries: ['*'], verticals: ['*'] }] } : {}), ...(o.claims ?? {}) }, { aud: o.aud, iss: o.iss, sub: o.sub ?? 'sub_amira' }),
    logoutToken: (o) => sign({ events: { 'http://schemas.openid.net/event/backchannel-logout': {} }, ...(o.event ? { event: o.event } : {}), ...(o.sid ? { sid: o.sid } : {}) }, { aud: 'kiorly-api', sub: o.sub }),
    as: async (sub, o = {}) => ({ Authorization: `Bearer ${await ctx.token({ sub, sid: o.sid, roles: o.roles, phone: o.phone, email: o.email, emailVerified: o.emailVerified, claims: o.noStepUp ? { noStepUp: true } : undefined })}` }),
    webhook: async (type, data, o = {}) => {
      const body = JSON.stringify({ eventId: o.eventId ?? `ev_${Math.random().toString(36).slice(2)}`, type, aggregateType: o.aggregateType ?? 'Appointment', aggregateId: o.aggregateId ?? 'apt_1', target: 'KIORLY', occurredAt: new Date().toISOString(), data });
      const s = signWebhook({ secret: o.badSig ? 'wrong' : KIORLY_WEBHOOK_SECRET, body, eventType: type });
      const hdrs = { ...s.headers, 'content-type': 'application/json' };
      return ctx.http().post('/api/v1/webhooks/kiorly').set(hdrs).send(body); // two services: the gateway delivers it to both (each applies the event types it owns)
    },
    get: (c) => {
      const inst = app.get(c as any);
      // Two services: the provider drains its own outbox on a 250 ms loop (OUTBOX_POLL_INTERVAL_MS); a flush therefore also gives that loop two cycles to run, so what a paid order or a booking enqueued on the provider has been delivered when the call returns.
      if (twoService && (c as unknown) === OutboxService) return new Proxy(inst as object, { get: (t, k) => k === 'processBatch' ? async (...a: unknown[]) => { const r = await (t as any).processBatch(...a); await new Promise((res) => setTimeout(res, 700)); return r; } : (t as any)[k] }) as any;
      // Two services: payments are created and held by the provider service. The ops entry points of the Pay service are driven through the same admin routes an operator uses (fresh MFA), never against the marketplace's own (empty) copy of the tables.
      if (twoService && (c as unknown) === PayService) return new Proxy(inst as object, {
        get: (t, k) => {
          const ops = async () => ({ Authorization: `Bearer ${await ctx.token({ sub: 'pay-ops-fixture', roles: ['super_admin', 'ops_admin'], claims: { acr: 'urn:kiorly:acr:mfa', amr: ['otp', 'totp', 'mfa'], auth_time: Math.floor(Date.now() / 1000) } })}` });
          // The same commands the booking flow sends to the provider's Pay service: the `pay` port, with the business-derived idempotency keys
          // sent over the signed port transport to the provider's served `pay` port (SEPARATION_PORT_PAY_SERVE on the provider process, fixture stacks only), never to the marketplace's own empty Pay tables
          const pay = () => { const t = (ctx.get(PortClients) as any).transport; const call = (op: string, input: unknown, opts: { idempotencyKey: string }) => t.call(PORT_DEFS.pay, op, input, opts.idempotencyKey); return { refund: (i: unknown, o: { idempotencyKey: string }) => call('refund', i, o), release: (i: unknown, o: { idempotencyKey: string }) => call('release', i, o), createDeposit: (i: unknown, o: { idempotencyKey: string }) => call('createDeposit', i, o) }; };
          if (k === 'refund') return async (paymentId: string, o: { reason: string; amountMinor?: number; idempotencyKey?: string; destination?: string; source?: string }) =>
            pay().refund({ paymentId, reason: o.reason, ...(o.amountMinor !== undefined ? { amountMinor: o.amountMinor } : {}), ...(o.destination ? { destination: o.destination } : {}), ...(o.source ? { source: o.source } : {}) }, { idempotencyKey: o.idempotencyKey ?? `refund-order:${paymentId}:${o.reason}` });
          if (k === 'releaseForBooking') return async (bookingId: string, kind: 'COMPLETED' | 'FORFEITED') => (await pay().release({ bookingId, kind }, { idempotencyKey: `release:${bookingId}:${kind}` })).outcome;
          if (k === 'createDepositIntent') return async (i: { bookingId: string; sub: string; clinicId: string; amountMinor: number; currency: string; psp?: string }) => { const r = await pay().createDeposit(i, { idempotencyKey: `deposit:${i.bookingId}` }); return { ...r, id: r.paymentId }; };
          if (k === 'runPayouts') return async () => {
            const r = await ctx.http().post('/api/v1/admin/payouts/run').set(await ops());
            if (r.status >= 300) throw Object.assign(new Error(`payouts ${r.status}: ${JSON.stringify(r.body)}`), { status: r.status, body: r.body });
            return r.body;
          };
          if (k === 'reconcileDaily') return async (date?: Date) => {
            const r = await ctx.http().post(`/api/v1/admin/reconciliation/psp/run${date ? `?date=${date.toISOString()}` : ''}`).set(await ops());
            if (r.status >= 300) throw Object.assign(new Error(`reconcile ${r.status}: ${JSON.stringify(r.body)}`), { status: r.status, body: r.body });
            return r.body;
          };
          if (k === 'balances') return async () => (await ctx.prisma.ledgerEntry.groupBy({ by: ['account'], _sum: { debitMinor: true, creditMinor: true } })).map((r) => ({ account: r.account, debitMinor: r._sum.debitMinor ?? 0, creditMinor: r._sum.creditMinor ?? 0 }));
          const v = (t as any)[k]; return typeof v === 'function' && !v._isMockFunction ? v.bind(t) : v; // an installed spy answers as itself
        },
        set: (t, k, v) => { (t as any)[k] = v; return true; },
        deleteProperty: (t, k) => delete (t as any)[k],
      });
      return inst;
    },
    reset: async () => {
      kiorly.reset();
      provider?.reset();
      if (twoService) await resetProviderDb();
      passportMapr.clear();
      // Pool exhaustion under the full CI suite: first queries after a slow previous test can hit
      // "timeout exceeded when trying to connect" — retry before treating it as a hard failure.
      const withPoolRetry = async <T>(fn: () => Promise<T>): Promise<T> => {
        for (let attempt = 1; ; attempt++) {
          try {
            return await fn();
          } catch (e) {
            const msg = String((e as { message?: string }).message ?? e);
            if (attempt < 6 && /timeout exceeded when trying to connect|Connection terminated|ECONNRESET|too many clients/i.test(msg)) {
              await new Promise((r) => setTimeout(r, 200 * attempt));
              continue;
            }
            throw e;
          }
        }
      };
      reportLeaks(await withPoolRetry(() => prisma.$queryRawUnsafe(LEAK_SQL)));
      const tables = await withPoolRetry(() => prisma.$queryRaw<{ tablename: string }[]>`SELECT tablename FROM pg_tables WHERE schemaname=current_schema() AND tablename <> '_prisma_migrations'`);
      // A fire-and-forget write of the previous test (an outbox flush, a visitor-consent insert) can still hold a row lock when the next reset starts; TRUNCATE then loses the deadlock race (40P01, seen once in three full runs). The victim is retried: the other transaction commits and the truncate goes through.
      for (let attempt = 1; ; attempt++) {
        try {
          // a bounded wait instead of a silent 30 s hook timeout: on lock_timeout (55P03) the blockers are logged and ended, then the TRUNCATE retries
          // interactive transaction with its own limit: a TRUNCATE of every table took 6 s on a loaded CI runner, past Prisma's 5 s default
          await prisma.$transaction(async (tx) => { await tx.$executeRawUnsafe(`SET LOCAL lock_timeout = '10s'`); await tx.$executeRawUnsafe(`TRUNCATE ${tables.map((t) => `"${t.tablename}"`).join(',')} RESTART IDENTITY CASCADE`); }, { timeout: 60_000, maxWait: 20_000 });
          break;
        } catch (e) {
          const msg = String((e as { message?: string }).message ?? e);
          if (attempt < 6 && /timeout exceeded when trying to connect|Connection terminated|ECONNRESET|too many clients/i.test(msg)) {
            await new Promise((r) => setTimeout(r, 200 * attempt));
            continue;
          }
          if (attempt < 6 && /55P03|lock timeout|canceling statement due to lock timeout/i.test(msg)) { await endBlockers(); continue; }
          if (attempt >= 6 || !/40P01|deadlock detected|40001/.test(msg)) throw e;
          await new Promise((r) => setTimeout(r, 150 * attempt));
        }
      }
      await flags.seed();
      if (twoService) { // the dev product registrations are seeded with the flags in the marketplace database; the provider serves identity/authorize/product and verifies the same signed requests
        const rows = await app.get(PrismaService).productRegistration.findMany();
        if (rows.length) await providerPrisma().productRegistration.createMany({ data: rows as never, skipDuplicates: true });
      }
      // TEST FIXTURE — DEV label, not a real gate: Egypt must be live for the booking/search suites (see prisma/seed.ts)
      // direct insert (no audit/bump/outbox) so suites asserting flag versions and outbox contents stay pristine
      // upsert: a timed-out prior beforeEach can leave the DEV row while the next reset re-seeds
      if (opts.devMarketGate !== false) {
        await prisma.flagGateEvidence.upsert({
          where: { flagKey_gateId: { flagKey: 'market.eg.live', gateId: 'DEV-TEST-FIXTURE-NOT-A-REAL-GATE' } },
          create: { flagKey: 'market.eg.live', gateId: 'DEV-TEST-FIXTURE-NOT-A-REAL-GATE', approver: 'test fixture', approvedOn: new Date(), documentUrl: 'https://dev.invalid/test-fixture', recordedBy: 'TEST_FIXTURE' },
          update: { approvedOn: new Date() },
        });
        flags.invalidate();
        if (twoService) await providerPrisma().flagGateEvidence.upsert({ // the provider keeps its own gate evidence (its own flag state)
          where: { flagKey_gateId: { flagKey: 'market.eg.live', gateId: 'DEV-TEST-FIXTURE-NOT-A-REAL-GATE' } },
          create: { flagKey: 'market.eg.live', gateId: 'DEV-TEST-FIXTURE-NOT-A-REAL-GATE', approver: 'test fixture', approvedOn: new Date(), documentUrl: 'https://dev.invalid/test-fixture', recordedBy: 'TEST_FIXTURE' },
          update: { approvedOn: new Date() },
        });
      }
      kiorly.reset();
    },
    quiesce: async () => { if (httpDrain) { const r = await httpDrain.drain(); if (r.inFlightAtStart > 0 || r.remaining > 0) process.stdout.write(`[harness quiesce ${new Date().toISOString()}] in flight ${r.inFlightAtStart}, remaining ${r.remaining}, waited ${r.waitedMs} ms\n`); } },
    close: async () => {
      // every step is bounded (a hung step is logged, forced and skipped, never awaited past its limit) and timed to stdout and to $TWO_SERVICE_CLOSE_LOG (uploaded as a CI artifact)
      const t0 = Date.now();
      const note = (m: string) => { const line = `[harness close ${new Date().toISOString()}] ${m}\n`; process.stdout.write(line); const f = process.env.TWO_SERVICE_CLOSE_LOG; if (f) { try { require('node:fs').appendFileSync(f, line); } catch { /* best effort */ } } };
      const step = async (name: string, fn: () => unknown, limitMs = 5_000) => {
        const s0 = Date.now(); let timer: NodeJS.Timeout | undefined;
        const outcome = await Promise.race([Promise.resolve().then(fn).then(() => 'ok', (e: unknown) => `error: ${(e as Error)?.message ?? e}`), new Promise<string>((r) => { timer = setTimeout(() => r(`TIMED OUT after ${limitMs} ms (forced)`), limitMs); })]);
        if (timer) clearTimeout(timer);
        if (outcome !== 'ok' || Date.now() - s0 > 1_000) note(`${name}: ${outcome} (${Date.now() - s0} ms)`);
      };
      await step('quiesce in-flight port calls', () => ctx.quiesce(), 7_000);
      await step('app.close', async () => { (app.getHttpServer() as { closeAllConnections?: () => void }).closeAllConnections?.(); await app.close(); }, 20_000);
      if (providerFault) await step('provider fault stop', () => providerFault.stop());
      await step('fake clinic stop', () => kiorly.stop());
      if (provider) await step('fake provider stop', () => provider.stop());
      if (provider || twoService) { for (const [k, v] of Object.entries(savedEnv)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; } }
      if (Date.now() - t0 > 2_000) note(`total ${Date.now() - t0} ms`);
    },
  };
  if (twoService) await providerCircuitClosed(await ctx.token({ sub: 'sub_circuit_probe' }));
  if (twoService) markCtxReady();
  if (twoService) { // gate evidence recorded straight on the marketplace service (not through the admin route) must also reach the provider service, which evaluates the same launch gates; the real admin endpoint is used there
    const recordGate = flags.recordGate.bind(flags);
    (flags as { recordGate: typeof flags.recordGate }).recordGate = async (actor, key, g) => {
      const r = await recordGate(actor, key, g);
      const auth = await ctx.as('gate-fixture', { roles: ['super_admin', 'ops_admin'] });
      await request(providerUrl()).put(`/api/v1/admin/flags/${key}/gate`).set(auth).send({ gateId: g.gateId, approver: g.approver, approvedOn: g.approvedOn, documentUrl: g.documentUrl }).catch(() => undefined); // a flag the provider does not define answers 4xx: the marketplace answer stands
      return r;
    };
    const revokeGate = flags.revokeGate.bind(flags);
    (flags as { revokeGate: typeof flags.revokeGate }).revokeGate = async (actor, key, reason, gateId) => {
      const r = await revokeGate(actor, key, reason, gateId);
      const auth = await ctx.as('gate-fixture', { roles: ['super_admin', 'ops_admin'] });
      await request(providerUrl()).post(`/api/v1/admin/flags/${key}/gate/revoke`).set(auth).send({ reason, gateId }).catch(() => undefined);
      return r;
    };
  }
  return ctx;
}

/** HMAC-signed control-plane / product-key request headers. */
export function productHeaders(product: string, path: string, secret = 'ff_dev_secret_change_me', method = 'GET', body?: string) {
  const s = signControlPlaneRequest({ productKey: `ff_${product}_dev`, productSecret: secret, method, path, body });
  return s.headers;
}

export const hmacHex = (secret: string, raw: string) => createHmac('sha256', secret).update(raw).digest('hex');

/**
 * Seed one LIVE provider and register it in Kiorly's fake; returns the provider id. Stage 4: the provider zone is not in this repository, so the Provider row (a provider-owned
 * table of the shared test database) is written directly, as the provider's catalog projection would, and the fake provider's `catalog.getRow` answers from it.
 */
export async function seedProvider(ctx: TestCtx, o: Parameters<typeof FakeKiorly.provider>[0] = {}) {
  const dto = FakeKiorly.provider(o) as any;
  ctx.kiorly.providers.push(dto);
  const row = providerRowFromDto(dto);
  await (ctx.prisma.provider as any).upsert({ where: { id: row.id }, create: row, update: row });
  ctx.provider?.on('catalog', 'getRow', async (id: string) => {
    const r = await (ctx.prisma.provider as any).findUnique({ where: { id } });
    if (!r) throw new PortError(404, 'PROVIDER_NOT_FOUND');
    return r;
  });
  return dto.listingId as string;
}

export const futureSlot = (hours = 48) => {
  const s = new Date(Date.now() + hours * 3600_000);
  s.setUTCMinutes(0, 0, 0);
  return { startsAt: s.toISOString(), endsAt: new Date(s.getTime() + 30 * 60_000).toISOString() };
};

/** The provider calls the marketplace back over signed ports; while the marketplace was down between suites its circuit breaker (5 failures, 15 s reset) may have opened. Wait until a route that reads the marketplace port answers without 503, so a suite never starts against an open circuit. */
async function providerCircuitClosed(bearer: string): Promise<void> {
  const deadline = Date.now() + 40_000;
  while (Date.now() < deadline) {
    const r = await fetch(`${providerUrl()}/api/v1/pharmacy/search?q=x`, { headers: { authorization: `Bearer ${bearer}` } }).catch(() => undefined);
    if (r && r.status !== 503) return;
    await new Promise((res) => setTimeout(res, 1000));
  }
}
