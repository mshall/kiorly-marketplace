/**
 * Seed the private Payment Control Center stack (stack.mjs) with pay-core's WS2 fixtures, through the REAL API only (no SQL writes):
 * - the control plane: baseDoc() from apps/api/test/pay-orchestration-fixtures.ts, synthetic first (the same rule as pay-control-center.int.spec.ts), one
 *   credential reference that resolves (env:KX_PCC_SYNTH_KEY, set by stack.mjs) and one that does not; proposed by one super admin with a fresh step-up,
 *   approved by another (maker-checker);
 * - payments created by the signed product API (kiorly-clinic, org_1): captured, refunded, disputed, refused by the provider, outcome unknown, pending;
 *   captures arrive as signed synthetic provider webhooks; one unsigned webhook lands in the inbox as refused.
 * Synthetic data only: no real provider, merchant, account, payer or credential.
 *   cd apps/api && node -r ts-node/register/transpile-only ../ops/e2e/pay-control-real/seed.cts
 */
import Module from 'node:module';
import { createHmac } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { SignJWT, importJWK } from 'jose';
import { signControlPlaneRequest } from '@kiorly/contracts';

// The fixture module is loaded as-is. Its Nest-only helpers (activate, signed) need an in-process app, so the two modules they import are replaced by
// stubs: the seed does the same steps over HTTP below. baseDoc(), account() and ALL_SANDBOX are pay-core's code, unchanged.
const fixtures = path.resolve(__dirname, '../../../api/test/pay-orchestration-fixtures.ts');
const stubs: Record<string, unknown> = { './harness': { productHeaders: () => ({}) }, '../src/pay/orchestration/pay-control-plane.service': { PayControlPlaneService: class {} } };
const load = (Module as unknown as { _load: (r: string, p: { filename?: string }, m: boolean) => unknown })._load;
(Module as unknown as { _load: typeof load })._load = (r, p, m) => (p?.filename === fixtures && r in stubs ? stubs[r] : load(r, p, m));
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { baseDoc } = require(fixtures) as typeof import('../../../api/test/pay-orchestration-fixtures');

const STATE = path.resolve(__dirname, '../../test-results/pay-control-real/.state');
const s = JSON.parse(readFileSync(path.join(STATE, 'issuer-key.json'), 'utf8')) as { privateJwk: Record<string, unknown>; issuer: string; api: string };
const API = `${s.api}/api/v1`;
const SYNTH_SECRET = process.env.SYNTHETIC_PSP_SECRET ?? 'synthetic-dev-secret-not-for-production';

async function token(sub: string, roles: string[], stepUp = false) {
  const key = await importJWK(s.privateJwk as never, 'RS256');
  return new SignJWT({ kx_roles: roles, name: sub, ...(stepUp ? { acr: 'urn:kiorex:acr:mfa', amr: ['otp'], auth_time: Math.floor(Date.now() / 1000) } : {}) })
    .setProtectedHeader({ alg: 'RS256', kid: 'pcc-real' }).setIssuer(s.issuer).setAudience('kiorex-api').setSubject(sub).setIssuedAt().setExpirationTime('1h').sign(key);
}
async function call(method: string, p: string, body: unknown, headers: Record<string, string>, ok = true) {
  const raw = body === undefined ? undefined : JSON.stringify(body);
  const r = await fetch(`${API}${p}`, { method, headers: { ...(raw ? { 'content-type': 'application/json' } : {}), ...headers }, body: raw });
  const text = await r.text(); const json = text ? JSON.parse(text) : null;
  if (ok && !r.ok) throw new Error(`${method} ${p} -> ${r.status} ${text.slice(0, 400)}`);
  return { status: r.status, body: json };
}
const bearer = async (sub: string, roles: string[], stepUp = false) => ({ authorization: `Bearer ${await token(sub, roles, stepUp)}` });
let n = 0;
async function product(method: 'POST' | 'GET', p: string, body?: unknown) {
  const full = `/api/v1/kiorly-pay/v1${p}`; const raw = body === undefined ? undefined : JSON.stringify(body);
  const h = signControlPlaneRequest({ productKey: 'ff_kiorly-clinic_dev', productSecret: 'ff_dev_secret_change_me', method, path: full, body: raw }).headers as Record<string, string>;
  return call(method, `/kiorly-pay/v1${p}`, body, { ...h, 'idempotency-key': `pcc-seed-${Date.now()}-${++n}` });
}
async function synthWebhook(ev: Record<string, unknown>, sign = true) {
  const raw = JSON.stringify(ev);
  const r = await fetch(`${API}/pay/webhooks/synth`, { method: 'POST', headers: { 'content-type': 'application/json', ...(sign ? { 'x-synthetic-signature': createHmac('sha256', SYNTH_SECRET).update(raw).digest('hex') } : { 'x-synthetic-signature': 'not-a-valid-signature' }) }, body: raw });
  return r.status;
}

async function main() {
  const doc = baseDoc();
  doc.routing.rules = [{ id: 'synth_first', match: {}, order: ['acct_synth_eg'] }];
  doc.providerAccounts[1]!.secretRefs = { apiKey: 'env:KX_PCC_SYNTH_KEY', webhook: 'env:KX_PCC_MISSING_KEY' };
  const maker = await bearer('pcc_super_maker', ['super_admin'], true), checker = await bearer('pcc_super_checker', ['super_admin'], true);
  const prop = await call('POST', '/admin/payments/control-plane/proposals', { doc, reason: 'WS6 real-stack seed: pay-core fixture document' }, maker);
  await call('POST', `/admin/payments/control-plane/proposals/${prop.body.id}/approve`, undefined, checker);
  const inForce = await call('GET', '/admin/payments/control-plane', undefined, checker);
  console.log('[seed] control plane in force: version', inForce.body.version);

  const intent = async (subjectId: string, amountMinor: number) => (await product('POST', '/payment-intents', { merchantRef: { orgId: 'org_1' }, subject: { type: 'appointment', id: subjectId }, amount: { amountMinor, currency: 'EGP' }, method: 'card' })).body as { id: string; status: string };
  const detail = async (id: string) => (await call('GET', `/admin/payments/transactions/${id}`, undefined, await bearer('pcc_fin', ['finance']))).body as { payment: { pspRef?: string } };
  const capture = async (id: string, amountMinor: number) => {
    const d = await detail(id);
    const st = await synthWebhook({ eventId: `cap_${id}`, type: 'payment.captured', pspRef: d.payment.pspRef, paymentId: id, amountMinor, currency: 'EGP', occurredAt: new Date().toISOString() });
    if (st !== 200) throw new Error(`capture webhook ${st}`);
  };
  const ops = await bearer('pcc_ops', ['ops_admin']);

  const captured = await intent('apt_pcc_captured', 25_000); await capture(captured.id, 25_000);
  const refunded = await intent('apt_pcc_refunded', 40_000); await capture(refunded.id, 40_000);
  await product('POST', `/payment-intents/${refunded.id}/refunds`, { orgId: 'org_1', amountMinor: 10_000, reason: 'WS6 seed partial refund' });
  const disputed = await intent('apt_pcc_disputed', 30_000); await capture(disputed.id, 30_000);
  const dsp = await call('POST', `/admin/payments/${disputed.id}/dispute`, { state: 'OPEN', reference: 'DSP-PCC-1', reasonCode: 'fraud', evidenceDueAt: new Date(Date.now() + 3 * 86400_000).toISOString() }, ops, false);
  const script = await call('POST', '/dev/payments/synthetic/script', { providerAccountId: 'acct_synth_eg', outcomes: ['reject'] }, {}, false);
  const refused = await intent('apt_pcc_refused', 12_000);
  await call('POST', '/dev/payments/synthetic/script', { providerAccountId: 'acct_synth_eg', outcomes: ['timeout'] }, {}, false);
  const unknown = await intent('apt_pcc_unknown', 18_000);
  const pending = await intent('apt_pcc_pending', 9_000);
  const inbox = await synthWebhook({ eventId: 'bad_sig_1', type: 'payment.captured', paymentId: pending.id, amountMinor: 9_000, currency: 'EGP', occurredAt: new Date().toISOString() }, false);
  // a provider settlement report with a line our ledger does not know, then the daily PSP reconciliation run: real settlement file, run and exception rows
  const day = new Date().toISOString().slice(0, 10);
  const csv = `Order ID,Type,Status,Amount,Fees,Settlement Date,Payout ID\nPCC-UNKNOWN-1,Sale,Success,120.00,3.00,${day},PO-PCC-1\n`;
  const imp = await call('POST', '/admin/payments/settlement/import', { psp: 'paymob', filename: 'pcc-settlement.csv', content: csv }, ops, false);
  const recon = await call('POST', `/admin/reconciliation/psp/run?date=${day}`, undefined, ops, false);
  // a correctly signed provider event for a payment we do not hold: the inbox keeps it as an exception to replay or dismiss
  const orphan = await synthWebhook({ eventId: 'pcc_orphan_1', type: 'payment.captured', pspRef: 'syn_unknown_ref', paymentId: 'pay_not_ours', amountMinor: 5_000, currency: 'EGP', occurredAt: new Date().toISOString() });
  console.log('[seed] settlement', imp.status, JSON.stringify(imp.body).slice(0, 160), 'recon', recon.status, JSON.stringify(recon.body).slice(0, 200), 'orphan webhook', orphan);
  console.log('[seed] payments', JSON.stringify({ captured: captured.id, refunded: refunded.id, disputed: disputed.id, dispute: dsp.status, devScript: script.status, refused: [refused.id, refused.status], unknown: [unknown.id, unknown.status], pending: pending.id, badWebhook: inbox }));
}
main().catch((e) => { console.error('[seed] failed', e); process.exit(1); });
