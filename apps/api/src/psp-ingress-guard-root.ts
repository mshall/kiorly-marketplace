import { Injectable, Module, type OnApplicationBootstrap, type OnModuleDestroy } from '@nestjs/common';
import { ModuleRef } from '@nestjs/core';
import { unavailable } from '@kiorly/platform/common/errors';
import { PAY_ADMIN_OWNER_ERROR, PAY_ADMIN_OWNER_PORT_NAME, payAdminOwnerRemoteMode } from '@kiorly/platform/common/ports/pay-admin-owner-port';
import { wrapPayAdminSeam } from '@kiorly/platform/common/ports/pay-admin-owner-http-error';
import { PayController } from '@kiorly/platform/pay/pay.controller';

/**
 * Q-338 slice 1 (ruling 20261228T1217Z D-3): caller-side fail-closed guard of the PSP webhook ingress `accept`.
 *
 * `PayWebhookInbox` and `PspSetting` are PLATFORM tables. On a process that is a pay-admin-owner CALLER (`payAdminOwnerRemoteMode`, the same predicate as the
 * inbox drain and list seams) with the durable inbox on (`KX_PAY_WEBHOOK_INBOX=true`), the platform ingress would read `PspSetting` to verify the signature and
 * write the inbox row on this process's database. The guard replaces that path on the one PayService instance:
 *   - an owner ingress op is bound (PSP_INGRESS_OWNER): the delivery is forwarded and the PSP gets 2xx only after a durable owner ack;
 *   - no owner op bound, owner unreachable, timeout, 5xx, 429, malformed ack, or a malformed remote flag: typed 503 PAY_ADMIN_OWNER_UNAVAILABLE with
 *     `retryable: true`, so the PSP redelivers; 0 local reads, 0 local writes;
 *   - the owner refuses the delivery with 400 PAY_ADMIN_OWNER_BAD_INPUT: 400 passes through.
 * Inbox off, or remote unset/false: the existing ingress runs unchanged. Separation switch, not a product flag (no FEATURE_DISABLED). Nothing is logged.
 * No composition binds PSP_INGRESS_OWNER yet (the owner op is a later additive slice in kiorly-backend-components), so in caller mode the ingress answers 503.
 */
export const PSP_INGRESS_OWNER = Symbol('PSP_INGRESS_OWNER');

/** PROPOSAL shape of the owner ingress op, to be agreed with the backend-components owner before it ships: the owner verifies the signature and dedupes on (psp, provider event id). */
export interface PspIngressOwner {
  acceptPspWebhook(input: { psp: string; rawBody: string; headers: Record<string, string>; query: Record<string, string> }): Promise<unknown>;
}

type Env = Record<string, string | undefined>;
type Ingress = (psp: string, rawBody: string, headers: Record<string, unknown>, query?: Record<string, unknown>) => Promise<{ status: string }>;

const NOT_FORWARDED = new Set(['cookie', 'authorization', 'proxy-authorization']);
const ACK_STATUS = /^[A-Za-z_]{1,64}$/;

const ingressUnavailable = (reason: string) =>
  unavailable(PAY_ADMIN_OWNER_ERROR.UNAVAILABLE, 'The pay admin owner did not accept the PSP delivery; retry later', { port: PAY_ADMIN_OWNER_PORT_NAME, reason, retryable: true });

/** True when this delivery must go to the owner. Must stay equal to the platform's `payWebhookInboxOn` (strict 'true'). A malformed remote flag fails closed. */
export function pspIngressRoutesToOwner(env: Env): boolean {
  if (env.KX_PAY_WEBHOOK_INBOX !== 'true') return false;
  try { return payAdminOwnerRemoteMode(env); } catch { throw ingressUnavailable('PAY_ADMIN_OWNER_FLAG_INVALID'); }
}

const stringsOnly = (src: Record<string, unknown> | undefined, skip?: Set<string>): Record<string, string> => {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(src ?? {})) {
    const key = k.toLowerCase();
    if (skip?.has(key)) continue;
    if (typeof v === 'string') out[key] = v;
    else if (Array.isArray(v) && v.every((x) => typeof x === 'string')) out[key] = v.join(', ');
  }
  return out;
};

async function acceptAtOwner(owner: PspIngressOwner | undefined, psp: string, rawBody: string, headers: Record<string, unknown>, query: Record<string, unknown>): Promise<{ status: string }> {
  if (!owner) throw ingressUnavailable('PSP_INGRESS_OWNER_NOT_BOUND');
  const ack = await wrapPayAdminSeam(() => owner.acceptPspWebhook({ psp, rawBody, headers: stringsOnly(headers, NOT_FORWARDED), query: stringsOnly(query) }));
  const a = ack as { status?: unknown; durable?: unknown } | null;
  if (!a || typeof a !== 'object' || Array.isArray(a) || a.durable !== true || typeof a.status !== 'string' || !ACK_STATUS.test(a.status)) throw ingressUnavailable('PSP_INGRESS_ACK_NOT_DURABLE');
  return { status: a.status };
}

/** Wraps `handlePspWebhook` on one PayService instance. The env is read per delivery. `uninstall()` restores the original. */
export function installPspIngressGuard(pay: object, o: { owner?: PspIngressOwner; env?: () => Env }): { installed: boolean; uninstall(): void } {
  const target = pay as Record<string, unknown>;
  const original = target.handlePspWebhook as Ingress | undefined;
  if (typeof original !== 'function') return { installed: false, uninstall: () => undefined };
  const own = Object.prototype.hasOwnProperty.call(target, 'handlePspWebhook');
  const env = o.env ?? (() => process.env);
  const guarded: Ingress = async (psp, rawBody, headers, query = {}) =>
    pspIngressRoutesToOwner(env()) ? acceptAtOwner(o.owner, psp, rawBody, headers, query) : original.call(pay, psp, rawBody, headers, query);
  target.handlePspWebhook = guarded;
  return {
    installed: true,
    uninstall: () => { if (target.handlePspWebhook !== guarded) return; if (own) target.handlePspWebhook = original; else delete target.handlePspWebhook; },
  };
}

/**
 * Installs the guard after every module has initialised. A process without the embedded PayService stays inert; PSP_INGRESS_OWNER is optional and resolved globally.
 * The live PayService instance is obtained through the exported platform PayController seam (`controller.svc`), so this file value-imports no embedded Pay runtime symbol.
 */
@Injectable()
export class PspIngressGuard implements OnApplicationBootstrap, OnModuleDestroy {
  private guard?: { uninstall(): void };
  constructor(private readonly moduleRef: ModuleRef) {}

  onApplicationBootstrap() {
    let pay: object | undefined;
    try { pay = (this.moduleRef.get(PayController, { strict: false }) as unknown as { svc?: object } | undefined)?.svc; } catch { return; }
    if (!pay || typeof (pay as { handlePspWebhook?: unknown }).handlePspWebhook !== 'function') return;
    let owner: PspIngressOwner | undefined;
    try { owner = this.moduleRef.get<PspIngressOwner>(PSP_INGRESS_OWNER, { strict: false }); } catch { owner = undefined; }
    const g = installPspIngressGuard(pay, { owner });
    if (g.installed) this.guard = g;
  }

  onModuleDestroy() { this.guard?.uninstall(); this.guard = undefined; }
}

@Module({ providers: [PspIngressGuard] })
export class PspIngressGuardModule {}
