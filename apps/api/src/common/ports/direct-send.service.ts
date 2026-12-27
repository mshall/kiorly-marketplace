/**
 * AH-C2 P12-02-5a: the one place a Marketplace send site chooses between the in-process hub and the owner port `notify.sendDirect`.
 * Design: `_docs/separation/P12_02_MESSAGELOG_WIRING_DESIGN_2026-12-27.md` revision 5, plan `P12_02_5A_5D_MARKETPLACE_SWAP_PLAN_2026-12-27.md` (Clinic).
 *
 *  - LOCAL (flag `SEPARATION_PORT_NOTIFY_SENDDIRECT_REMOTE` unset or `false`, or the purpose listed in `SEPARATION_NOTIFY_SENDDIRECT_LOCAL_PURPOSES`):
 *    the hub receives exactly the object the site built, and its answer is returned untouched (today's behaviour byte for byte; never calls a port).
 *  - REMOTE: the hub-shaped message becomes a `SendDirectInput` (explicit single `targets` entry, no class where the contract fixes it, a market),
 *    is checked by the owner contract's own `assertSendDirectInput` BEFORE the call (a shape bug is a Marketplace-side refusal, never a production 400),
 *    and goes through `PortClients` with the caller's idempotency key. The answer is mapped back to a hub-shaped result. Never throws.
 *
 * No recipient, body, token or variable is ever logged or put in an error: only the purpose and a code.
 */
import { createHash } from 'node:crypto';
import { Injectable, Logger, Optional } from '@nestjs/common';
import { ModuleRef } from '@nestjs/core';
import { cfg } from '@kiorly/platform/common/config';
import { MessagingHub } from '@kiorly/platform/messaging/messaging-public';
import {
  DIRECT_SEND_PURPOSE_CLASS, DirectSendInputError, PortClients, PortError, PortNotWiredError, PortUnavailableError, assertSendDirectInput, isOpRemote,
} from '@kiorly/platform/service-ports/service-ports-public';

/** The `LOCAL fallback` marker the scanner of the plan (F-8) looks for: the single `hub.send(` below is the LOCAL branch. */
export const DIRECT_SEND_LOCAL_PURPOSES_ENV = 'SEPARATION_NOTIFY_SENDDIRECT_LOCAL_PURPOSES';

export type DirectSendSite = 'PUSH_PASSPORT_LINK' | 'AVAILABILITY_NOTICE' | 'LEAD_ACK_AND_TEAM_NOTICE' | 'AI_COST_ALERT' | 'OPS_LEAD_ALERT' | 'WA_BOOKING_REPLY' | 'AI_ASSISTANT_REPLY';
const SITES: readonly DirectSendSite[] = ['PUSH_PASSPORT_LINK', 'AVAILABILITY_NOTICE', 'LEAD_ACK_AND_TEAM_NOTICE', 'AI_COST_ALERT', 'OPS_LEAD_ALERT', 'WA_BOOKING_REPLY', 'AI_ASSISTANT_REPLY'];
const CONVERSATIONAL: ReadonlySet<DirectSendSite> = new Set(['WA_BOOKING_REPLY', 'AI_ASSISTANT_REPLY']);
/** The durable age tier per purpose (swap plan section 4). `OPS_LEAD_ALERT` and the conversational replies are never queued. */
const TIER: Record<DirectSendSite, 'hour' | 'hours4' | 'notice' | undefined> = {
  PUSH_PASSPORT_LINK: 'hour', AVAILABILITY_NOTICE: 'notice', LEAD_ACK_AND_TEAM_NOTICE: 'notice', AI_COST_ALERT: 'hours4', OPS_LEAD_ALERT: undefined, WA_BOOKING_REPLY: undefined, AI_ASSISTANT_REPLY: undefined,
};

/** P12-02-5b: conversational replies cross to the owner only when `WA_CONVERSATION_REMOTE` is exactly true. Any other value except unset/false is a start-up error. */
export function waConversationRemote(env: NodeJS.ProcessEnv = process.env): boolean {
  const v = (env.WA_CONVERSATION_REMOTE ?? '').trim().toLowerCase();
  if (!v || v === 'false') return false;
  if (v === 'true') return true;
  throw new Error('WA_CONVERSATION_REMOTE must be true or false');
}

/** What a site hands to `hub.send` today (the subset the nine sites use). */
export interface DirectSendMessage {
  channel: 'WHATSAPP' | 'PUSH' | 'SMS' | 'EMAIL'; to: string; templateId: string; locale: string; body: string;
  subject?: string; sub?: string; market?: string; messageClass?: string; data?: Record<string, unknown>;
  /** Named template values (the notification layer's WhatsApp template parameters, site 9 OPS_LEAD_ALERT: `{ org, kindLabel }`); `body` already carries the rendered text. */
  variables?: Record<string, string>;
  [k: string]: unknown;
}
export interface DirectSendResult {
  ok: boolean; id?: string; providerRef?: string; error?: string | null; queued?: boolean; retryable?: boolean; invalidToken?: boolean; [k: string]: unknown;
}

/**
 * Owner contract refusals that a relay retry will not change. Every other failed send is retryable,
 * including a code this list does not name, so the inbound stays unacknowledged and the same step replays.
 * `DIRECT_SEND_NO_ELIGIBLE_CHANNEL` is terminal (owner stores it as a DONE idempotent answer).
 */
const TERMINAL_DIRECT_SEND = new Set([
  'ADDRESS_SUPPRESSED',
  'DIRECT_SEND_BAD_INPUT',
  'DIRECT_SEND_BAD_KEY',
  'DIRECT_SEND_STALE',
  'DIRECT_SEND_CALLER_NOT_ALLOWED',
  'CALLER_NOT_ALLOWED',
  'DIRECT_SEND_NO_ELIGIBLE_CHANNEL',
  'IDEMPOTENCY_KEY_REUSED',
  'INVALID_INPUT',
]);

export function isTerminalDirectSend(result: { error?: string | null; retryable?: boolean }): boolean {
  const code = result.error ?? '';
  if (TERMINAL_DIRECT_SEND.has(code)) return true;
  return code === 'SEND_FAILED' && result.retryable !== true;
}
export interface DirectSendArgs { site: DirectSendSite; key: string; msg: DirectSendMessage; issuedAt?: Date; /** `false` only for `OPS_LEAD_ALERT` */ queue?: boolean }

const KEY_OK = /^[A-Za-z0-9][A-Za-z0-9:_.\-]{7,119}$/;
const SAFE_PART = /^[A-Za-z0-9_.\-]{1,40}$/;
/**
 * One part of an idempotency key. A part that already is a short safe id stays readable; anything else (an address, free text) becomes `h` plus 16 hex of its sha256,
 * so a raw address never appears in a key (keys are stored and logged by the owner).
 */
export const keyPart = (s: string): string => (SAFE_PART.test(s) ? s : `h${createHash('sha256').update(s).digest('hex').slice(0, 16)}`);
/** Joins parts with `:`; the first part is a purpose prefix. */
export const DIRECT_KEY_MAX = 120;
export const directKey = (...parts: string[]): string => {
  const k = parts.map(keyPart).join(':');
  if (k.length <= DIRECT_KEY_MAX) return k;
  // Over the contract cap (max-length ids): keep the readable prefix, hash the rest. Deterministic, so a retry still gets the same key.
  const [head, ...rest] = parts.map(keyPart);
  return `${head}:h${createHash('sha256').update(rest.join(':')).digest('hex').slice(0, 40)}`;
};

const kindOf = (channel: string): 'EMAIL' | 'PHONE_E164' | 'DEVICE_TOKEN' => (channel === 'EMAIL' ? 'EMAIL' : channel === 'PUSH' ? 'DEVICE_TOKEN' : 'PHONE_E164');
const SAFE_SUB = /^[A-Za-z0-9][A-Za-z0-9:_.\-]{0,119}$/;

/** Parses the purpose list that is forced to LOCAL; an unknown name is a start-up error (a typo must not silently keep a purpose remote). */
export function localPurposes(env: NodeJS.ProcessEnv = process.env): Set<string> {
  const raw = (env[DIRECT_SEND_LOCAL_PURPOSES_ENV] ?? '').trim();
  const out = new Set<string>();
  if (!raw) return out;
  for (const p of raw.split(',').map((x) => x.trim()).filter(Boolean)) {
    if (!(SITES as readonly string[]).includes(p)) throw new Error(`${DIRECT_SEND_LOCAL_PURPOSES_ENV}: unknown purpose`);
    out.add(p);
  }
  return out;
}

@Injectable()
export class DirectSendService {
  private readonly log = new Logger('direct-send');
  env: NodeJS.ProcessEnv = process.env; // overridable in tests (same convention as PortClients.env)
  /**
   * `PortClients` lives in `ServicePortsModule`, which only the service entry points mount (the monolith has no remote ports), so a feature module cannot import it without
   * adding the port server to the monolith. It is therefore resolved lazily from the container (the GuardianReads pattern); `ports` is a direct injection for tests.
   */
  constructor(private readonly hub: MessagingHub, @Optional() private readonly ports?: PortClients, @Optional() private readonly ref?: ModuleRef) {}

  private clients(): PortClients | undefined {
    if (this.ports) return this.ports;
    try { return this.ref?.get(PortClients, { strict: false }); } catch { return undefined; }
  }

  /** True when this site would cross to the owner right now (the flag is on and the purpose is not forced LOCAL). */
  isRemote(site: DirectSendSite): boolean {
    if (CONVERSATIONAL.has(site) && !waConversationRemote(this.env)) return false;
    return isOpRemote('notify', 'sendDirect', this.env) && !localPurposes(this.env).has(site);
  }

  async send(a: DirectSendArgs): Promise<DirectSendResult> {
    if (!this.isRemote(a.site)) {
      // P12-02 LOCAL FALLBACK: today's code path, the object the site built, the hub's own answer.
      return (await this.hub.send(a.msg as never)) as unknown as DirectSendResult;
    }
    return this.remote(a);
  }

  private async remote(a: DirectSendArgs): Promise<DirectSendResult> {
    const fail = (error: string): DirectSendResult => { this.log.warn(`direct send refused purpose=${a.site} code=${error}`); return { ok: false, error }; };
    const ports = this.clients();
    if (!ports) return fail('DIRECT_SEND_NOT_CONFIGURED');
    if (!KEY_OK.test(a.key)) return fail('DIRECT_SEND_BAD_KEY');
    const m = a.msg;
    const classRule = DIRECT_SEND_PURPOSE_CLASS[a.site];
    const input: Record<string, unknown> = {
      purpose: a.site, templateId: m.templateId, locale: m.locale, market: m.market ?? cfg().defaultMarket,
      targets: [{ channel: m.channel, kind: kindOf(m.channel), value: m.to }], body: m.body, issuedAt: (a.issuedAt ?? new Date()).toISOString(),
    };
    if (m.subject !== undefined) input.subject = m.subject;
    if (m.sub !== undefined && SAFE_SUB.test(m.sub)) input.sub = m.sub; // an id the owner would refuse is left out (preference lookup then runs without it)
    if (Array.isArray(classRule) && m.messageClass !== undefined) input.messageClass = m.messageClass; // a fixed class is never a request field
    if (m.data !== undefined) input.data = m.data;
    if (m.variables !== undefined) input.variables = m.variables; // P12-02-5d: named template values of the notification layer (OPS_LEAD_ALERT WhatsApp); the contract checks the map
    try { assertSendDirectInput(input); } catch (e) { return fail(e instanceof DirectSendInputError ? e.code : 'DIRECT_SEND_BAD_INPUT'); }
    try {
      const answer = await ports.get('notify').sendDirect(input, { idempotencyKey: a.key, ...(a.queue === false || TIER[a.site] === undefined ? { queue: false } : { tier: TIER[a.site] }) });
      return this.map(a.site, answer);
    } catch (e) {
      if (e instanceof PortUnavailableError) return fail('OWNER_UNAVAILABLE');
      if (e instanceof PortNotWiredError) return fail('DIRECT_SEND_NOT_WIRED');
      if (e instanceof PortError) return fail(e.code);
      return fail('DIRECT_SEND_ERROR');
    }
  }

  private map(site: DirectSendSite, answer: unknown): DirectSendResult {
    const r = (answer ?? {}) as { queued?: boolean; outcome?: string; messageLogId?: string | null; retryable?: boolean; invalidToken?: boolean };
    if (r.queued === true) return { ok: false, queued: true, error: 'QUEUED' }; // not an error: each site decides what a queued message means
    if (r.outcome === 'SENT' || r.outcome === 'ACCEPTED') return { ok: true, ...(r.messageLogId ? { id: r.messageLogId } : {}) };
    if (r.outcome === 'SUPPRESSED') return { ok: false, error: 'ADDRESS_SUPPRESSED' };
    if (r.outcome === 'FAILED') return { ok: false, error: 'SEND_FAILED', retryable: r.retryable === true, ...(r.invalidToken === true ? { invalidToken: true } : {}) };
    this.log.warn(`direct send answer not understood purpose=${site}`);
    return { ok: false, error: 'DIRECT_SEND_BAD_ANSWER' };
  }
}
