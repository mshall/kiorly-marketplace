import * as net from 'node:net';
import type { Server } from 'node:http';
import request from 'supertest';
import { FakePspAdapter } from '@kiorly/platform/pay/psp';
import type { TestCtx } from './harness';
import { book, marketplaceFixture, V1 } from './control-center-ao-helpers';
import { MARKETPLACE_PORT, providerPrisma, providerUrl } from './two-service';
import { PAY_E2E_PENDING } from './pay-e2e-pending';
import { GapError, gap, isBehaviourFailure } from './pay-e2e-helpers-pure';

/** Shared helpers of the Pay end-to-end suites (W108): fixtures, webhook builders, fault injection (Marketplace stop/start, delayed and duplicate webhooks), ledger checks. Synthetic data and the sandbox PSP only. */
export { V1 };

export { GapError, gap, isBehaviourFailure };

export function payCase(id: string, title: string, fn: () => Promise<void>, timeoutMs = 180_000): void {
  const pending = PAY_E2E_PENDING[id];
  it(`[${id}]${pending ? ' [PAY_E2E_PENDING]' : ''} ${title}`, async () => {
    if (!pending) return fn();
    let err: unknown;
    try { await fn(); } catch (e) { err = e; }
    if (!err) throw new Error(`${id} now passes: remove it from PAY_E2E_PENDING (test/pay-e2e-pending.ts), lower PAY_E2E_PENDING_CEILING and mark it GREEN in Docs/PAY_E2E_MATRIX.md`);
    if (!isBehaviourFailure(err)) throw err; // a broken test or environment is never "red as expected"
    console.warn(`[PAY_E2E_PENDING] ${id} fails as expected (${pending.unblockedBy}): ${String((err as Error).message).split('\n')[0]!.slice(0, 200)}`);
  }, timeoutMs);
}

export const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));
/** Polls `read` until `ok` holds (async effects such as outbox delivery); throws with the last value when it never does. */
export async function eventually<T>(read: () => Promise<T>, ok: (v: T) => boolean, what: string, ms = 45_000): Promise<T> {
  const end = Date.now() + ms; let last: T | undefined;
  for (;;) { last = await read(); if (ok(last)) return last; if (Date.now() > end) throw new Error(`timed out after ${ms}ms waiting for ${what}; last value ${JSON.stringify(last)}`); await sleep(500); }
}

// ── Pay fixtures ─────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
export const payRow = (id: string) => providerPrisma().paymentIntent.findUniqueOrThrow({ where: { id } });

/** A confirmed deposit booking and its CREATED payment, requested through the gateway exactly like the app does. The payment row lives in the Pay owner's (provider) database. */
export async function depositPayment(c: TestCtx, patient: Record<string, string>, providerId: string, slot: number): Promise<{ bookingId: string; paymentId: string }> {
  const bookingId = await book(c, patient, providerId, slot);
  const co = (await c.http().post(`${V1}/bookings/${bookingId}/deposit-checkout`).set(patient).expect(200)).body;
  return { bookingId, paymentId: co.paymentId as string };
}
export async function depositFixture(c: TestCtx) {
  const { providerId, patient } = await marketplaceFixture(c, { depositAmount: 150 });
  return { providerId, patient, stranger: await c.as('sub_e2e_stranger') };
}

/** A signed sandbox PSP event for a payment the Pay owner holds. */
export const pspEvent = (row: { id: string; pspRef: string | null; amountMinor: number }, type: string, eventId: string, extra: Record<string, unknown> = {}) =>
  ({ eventId, type, pspRef: row.pspRef, paymentId: row.id, amountMinor: row.amountMinor, occurredAt: new Date().toISOString(), ...extra });
export function postWebhook(psp: string, ev: Record<string, unknown>, base: () => ReturnType<typeof request>) {
  const raw = JSON.stringify(ev);
  return base().post(`${V1}/pay/webhooks/${psp}`).set('content-type', 'application/json').set('x-psp-signature', FakePspAdapter.sign(raw)).send(raw);
}
/** Direct to the Pay owner's process (independent of the in-process Marketplace and of the gateway). */
export const payDirect = (): ReturnType<typeof request> => request(providerUrl());

/** Every ledger transaction balances: debits equal credits over the whole Pay ledger (provider database). */
export async function ledgerBalance(): Promise<{ debitMinor: number; creditMinor: number }> {
  const s = (await providerPrisma().ledgerEntry.aggregate({ _sum: { debitMinor: true, creditMinor: true } }))._sum;
  return { debitMinor: s.debitMinor ?? 0, creditMinor: s.creditMinor ?? 0 };
}
export const expectBalancedLedger = async (): Promise<void> => { const b = await ledgerBalance(); if (b.debitMinor !== b.creditMinor) throw new Error(`Pay ledger is not balanced: debit ${b.debitMinor} credit ${b.creditMinor}`); };
export const captureCount = (paymentId: string) => providerPrisma().ledgerTx.count({ where: { idempotencyKey: `capture:${paymentId}` } });

/** Binary body of a supertest response (PDF). */
export const binary = (res: request.Response, cb: (err: Error | null, body: unknown) => void): void => { const d: Buffer[] = []; res.on('data', (x: Buffer) => d.push(x)); res.on('end', () => cb(null, Buffer.concat(d))); };

// ── fault injection ──────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
const refused = (port: number): Promise<boolean> => new Promise((resolve) => { const s = net.connect(port, '127.0.0.1'); s.once('connect', () => { s.destroy(); resolve(false); }); s.once('error', () => resolve(true)); });
export interface MarketplaceFault { stop(): Promise<void>; start(): Promise<void>; isDown(): Promise<boolean> }
/** Stops and restarts the in-process Marketplace listener on its fixed port (the provider process calls it back there): while stopped the provider gets connection refused, exactly as with a Marketplace that is down. While stopped, send nothing to `c.http()` paths the marketplace serves. */
export function marketplaceFault(c: TestCtx): MarketplaceFault {
  const srv = c.app.getHttpServer() as Server;
  return {
    stop: async () => { await new Promise<void>((res) => { srv.close(() => res()); (srv as Server & { closeAllConnections?: () => void }).closeAllConnections?.(); }); },
    start: async () => { await new Promise<void>((res, rej) => { srv.once('error', rej); srv.listen(MARKETPLACE_PORT, '127.0.0.1', () => res()); }); },
    isDown: () => refused(MARKETPLACE_PORT),
  };
}
