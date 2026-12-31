import { randomUUID } from 'node:crypto';
import { Module, type DynamicModule } from '@nestjs/common';
import { payAdminOwnerPort } from '@kiorly/platform/pay-admin-owner-port';
import { HttpPortTransport, type PortDef, type PortName } from '@kiorly/platform/service-ports/service-ports-public';
import { PSP_INGRESS_OWNER, type PspIngressOwner } from './psp-ingress-guard-root';

/**
 * Q-770: Marketplace binding of the owner-side PSP ingress op (`pay-ingress-owner.acceptPspWebhook`, BC Q-770).
 *
 * The guard (`psp-ingress-guard-root.ts`) forwards each delivery to the optional `PSP_INGRESS_OWNER` token and answers 2xx only after the owner acks
 * `{ status, durable: true }`. This file is the ONE real binding of that token: it calls the owner over the existing signed service-port transport
 * (`HttpPortTransport`: HMAC, timestamp skew, single-use nonce, per-op timeout/circuit breaker, retries with the SAME idempotency key) on the SHARED
 * peer, exactly like the `pay-admin-owner` client does for its ops. It is inert unless the existing pay-admin-owner caller mode is on AND
 * `KX_PAY_WEBHOOK_INBOX=true` (the same predicate the guard routes on); there is no new flag and no local fallback of any kind.
 *
 * Port definition parity: the platform pin on this branch (0.110.0, fc24ffd7) predates the BC Q-770 port, so the single port definition below is declared
 * here and pinned to the BC `PORT_DEFS['pay-ingress-owner']` entry by the binding spec (name, SHARED callee, op, mutating, 15000 ms, non-durable). The
 * L3 parity test in the binding spec asserts equality against `PORT_DEFS` automatically as soon as the pinned platform carries the BC entry; today the pin
 * predates it. When the platform pin next advances past Q-770 this local definition can be replaced by the platform `pay-ingress-owner` client module
 * without changing the guard, the composition gate or the wire contract.
 */
export const PSP_INGRESS_OWNER_PORT_NAME = 'pay-ingress-owner';
export const PSP_INGRESS_OWNER_OP = 'acceptPspWebhook';
export const PSP_INGRESS_OWNER_TIMEOUT_MS = 15000;
export const PSP_INGRESS_OWNER_ENV = Symbol('PSP_INGRESS_OWNER_ENV');
/** Literal mirror of BC `PORT_DEFS['pay-ingress-owner']` (same name/callee/op, mutating, non-durable, 15000 ms). */
export const PSP_INGRESS_OWNER_DEF: PortDef = {
  name: PSP_INGRESS_OWNER_PORT_NAME as unknown as PortName,
  callee: 'SHARED',
  description: 'PayIngressOwnerPort: owner-side verified PSP webhook ingress (BC Q-770)',
  ops: { [PSP_INGRESS_OWNER_OP]: { mutating: true, timeoutMs: PSP_INGRESS_OWNER_TIMEOUT_MS } },
};

/** One fresh key per logical PSP delivery (so a redelivery reaches the owner inbox and is deduped there); transport retries of that delivery reuse it. */
export function newPspIngressKey(nonce: string = randomUUID()): string { return `pay-ingress:${nonce}`; }

/** Builds the strictly REMOTE owner binding over the signed transport of the composed env. No local PayService/Prisma access; no durable outbox queue. */
export function buildPspIngressOwnerFromEnv(env: Record<string, string | undefined> = process.env): PspIngressOwner {
  const transport = new HttpPortTransport({ env });
  return {
    acceptPspWebhook: (input) => transport.call<unknown>(PSP_INGRESS_OWNER_DEF, PSP_INGRESS_OWNER_OP, input, newPspIngressKey()),
  };
}

/**
 * Provides the `PSP_INGRESS_OWNER` token resolved by the guard (`moduleRef.get(PSP_INGRESS_OWNER, { strict: false })`) from the composed env, so a
 * simulated or real boot uses the exact peer URL / pair secret / caller name the service was booted with. No other provider, no local dependency.
 */
@Module({})
export class PspIngressOwnerModule {
  static forEnv(env: Record<string, string | undefined> = process.env): DynamicModule {
    return {
      module: PspIngressOwnerModule,
      providers: [
        { provide: PSP_INGRESS_OWNER_ENV, useValue: env },
        { provide: PSP_INGRESS_OWNER, useFactory: (e: Record<string, string | undefined>) => buildPspIngressOwnerFromEnv(e), inject: [PSP_INGRESS_OWNER_ENV] },
      ],
      exports: [PSP_INGRESS_OWNER],
    };
  }
}

/**
 * Composition gate of the owner binding: caller mode = the existing pay-admin-owner caller predicate (`SEPARATION_PORT_PAY_ADMIN_OWNER_REMOTE`, else the
 * global http mode, exactly what the guard and the pay-admin-owner client use) AND the durable inbox enabled (`KX_PAY_WEBHOOK_INBOX=true`, strict).
 * A malformed caller flag is left to the existing boot checks (returns no binding here); a transport config problem is refused by
 * `assertMarketplacePayAdminOwnerConfig` in `serviceExtras` before this runs. In every other env the extras stay exactly as they were (no new module,
 * no new provider) and the guard keeps its unbound/inert behaviour.
 */
export function marketplacePspIngressOwnerImports(env: Record<string, string | undefined> = process.env): DynamicModule[] {
  let remote = false;
  try { remote = payAdminOwnerPort.payAdminOwnerRemoteMode(env); } catch { return []; }
  if (!remote || env.KX_PAY_WEBHOOK_INBOX !== 'true') return [];
  return [PspIngressOwnerModule.forEnv(env)];
}
