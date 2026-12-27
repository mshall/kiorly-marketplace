/**
 * AH-C2 P12-02-5c: the one place a Marketplace SECURITY send site chooses between the in-process hub `sendWithFailover` and the owner port `notify.sendSecure`.
 * Design: `_docs/separation/P12_02_MESSAGELOG_WIRING_DESIGN_2026-12-27.md` revision 5 section 2.5 (W948 F1, F2, F5, F10) and the P12-02-5A/5D swap plan (site list, BC-1/BC-2 are
 * for the durable op and do not apply here). The two sites are `leads/lead-reveal.service.ts:126` (`LEAD_REVEAL_LINK`) and `:197` (`LEAD_REVEAL_OTP`).
 *
 *  - LOCAL (flag `SEPARATION_PORT_NOTIFY_SENDSECURE_REMOTE` unset or `false`): the hub receives exactly the base object, targets map and explicit order the site built before this
 *    change (`hub.sendWithFailover(base, targets, { order })`), and its answer is returned untouched. Never calls a port. Rollback is "flag to LOCAL", nothing else.
 *  - REMOTE: the same logical message becomes ONE `SendSecureInput` (the failover targets travel together, one explicit entry per channel; no `messageClass` — the class is fixed
 *    per purpose at the owner; no `issuedAt`, no `data`, no `sub`), is checked by the owner contract's own `assertSendSecureInput` BEFORE the call (a shape bug is a Marketplace-side
 *    refusal, never a production 400), and goes through `PortClients` with the caller's business-event idempotency key. `sendSecure` is non-durable and has no transport retry
 *    (`PORT_DEFS.notify.ops.sendSecure`: durable absent, retries 0, timeout 8000): this helper never queues and never calls it a second time. The answer is mapped to a hub-shaped
 *    `{ ok, channel }`; `unknown: true` marks an UNCERTAIN outcome (timeout / first call still in flight): the caller treats it as UNKNOWN and does not resend before the previous
 *    code expired. Never throws.
 *  - ORDER/CLASS PARITY (C1, P12-02-5c): the owner's closed purpose tables are authoritative: `DIRECT_SEND_PURPOSE_ORDER` pins LEAD_REVEAL_LINK to `EMAIL, WHATSAPP, SMS` and
 *    LEAD_REVEAL_OTP to `WHATSAPP, SMS`; `DIRECT_SEND_PURPOSE_CLASS` pins them to `TRANSACTIONAL` and `SECURITY`. REMOTE builds the `targets` array in the site's explicit `order`
 *    and refuses BEFORE any call when that order (filtered to the targets present) or the site's class disagrees with those pinned owner tables (`DIRECT_SEND_ORDER_MISMATCH` /
 *    `DIRECT_SEND_CLASS_MISMATCH`), so a future site change can never silently be sent by the owner in a different order/class than LOCAL. The default-order test drives the
 *    real pinned owner handler with `MESSAGING_CHANNELS_DEFAULT`: the default class orders (`TRANSACTIONAL` puts EMAIL last, `SECURITY` puts SMS first) do not apply to these
 *    two purposes because the purpose tables above override them; actual attempts are EMAIL -> WHATSAPP -> SMS (link with e-mail; WHATSAPP -> SMS without) and WHATSAPP -> SMS (OTP).
 *
 * Nothing here logs, stores or returns a recipient, body, code, token or key: a refusal logs the purpose and a code only. The caller renders the body (the real code / link reaches
 * the owner over the signed port); the owner masks what a mock `MessageLog` row may keep (`logBody`) and stores only a keyed hash of the non-secret fields in its idempotency record.
 */
import { Injectable, Logger, Optional } from '@nestjs/common';
import { ModuleRef } from '@nestjs/core';
import { cfg } from '@kiorly/platform/common/config';
import { MessagingHub } from '@kiorly/platform/messaging/messaging-public';
import {
  DIRECT_SEND_PURPOSE_CLASS, DIRECT_SEND_PURPOSE_ORDER, DirectSendInputError, PortClients, PortError, PortNotWiredError, PortUnavailableError, assertSendSecureInput, isOpRemote,
} from '@kiorly/platform/service-ports/service-ports-public';

/** The two SECURITY purposes of `notify.sendSecure` (closed list; `sendDirect` rejects them and `sendSecure` rejects every other purpose). */
export type SecureSendPurpose = 'LEAD_REVEAL_LINK' | 'LEAD_REVEAL_OTP';
/** The channels a SECURITY message may target today (the owner contract accepts exactly these for the two purposes). */
export type SecureSendChannel = 'EMAIL' | 'WHATSAPP' | 'SMS';
const CHANNELS: readonly SecureSendChannel[] = ['EMAIL', 'WHATSAPP', 'SMS'];

/** What the two sites hand to `hub.sendWithFailover`'s base today (the subset the sites use; the LOCAL branch passes it through unchanged). */
export interface SecureSendMessage {
  templateId: string; locale: string; body: string; subject?: string; market?: string;
  /** LOCAL only: the hub builds the provider message from it; REMOTE leaves it off the request (the class is fixed per purpose at the owner). */
  messageClass?: string;
  /** Named template values: the one-time code (`{ code }`) for LEAD_REVEAL_OTP; never logged. */
  variables?: Record<string, string>;
}
export interface SecureSendArgs {
  purpose: SecureSendPurpose;
  /** Business-event idempotency key (8 to 120 safe characters): one per logical message, never a digest of the body. */
  key: string;
  msg: SecureSendMessage;
  /** One address per channel; the explicit failover targets of the message. */
  targets: Partial<Record<SecureSendChannel, string>>;
  /** The explicit channel order the site passes to `sendWithFailover` today (LOCAL) / the pinned purpose order (REMOTE). */
  order: SecureSendChannel[];
}
export interface SecureSendResult {
  ok: boolean; channel?: string | null; error?: string;
  /** true only for an UNCERTAIN transport outcome (PORT_TIMEOUT / PORT_IN_FLIGHT): the owner may still deliver the message. */
  unknown?: boolean;
  [k: string]: unknown;
}

const KEY_OK = /^[A-Za-z0-9][A-Za-z0-9:_.\-]{7,119}$/;
const kindOf = (channel: SecureSendChannel): 'EMAIL' | 'PHONE_E164' => (channel === 'EMAIL' ? 'EMAIL' : 'PHONE_E164');

@Injectable()
export class SecureSendService {
  private readonly log = new Logger('secure-send');
  env: NodeJS.ProcessEnv = process.env; // overridable in tests (same convention as DirectSendService / PortClients.env)
  /**
   * `PortClients` lives in `ServicePortsModule`, which only the service entry points mount (the monolith has no remote ports), so a feature module cannot import it without
   * adding the port server to the monolith. It is therefore resolved lazily from the container (the GuardianReads / DirectSendService pattern); `ports` is a direct
   * injection for tests. Undefined with the flag ON is a typed refusal, never a silent hub send.
   */
  constructor(private readonly hub: MessagingHub, @Optional() private readonly ports?: PortClients, @Optional() private readonly ref?: ModuleRef) {}

  private clients(): PortClients | undefined {
    if (this.ports) return this.ports;
    try { return this.ref?.get(PortClients, { strict: false }); } catch { return undefined; }
  }

  /** True when SECURITY sends cross to the owner right now. Any flag value but `true`/`false` is the start-up error of the pinned per-op flag. */
  isRemote(): boolean {
    return isOpRemote('notify', 'sendSecure', this.env);
  }

  async send(a: SecureSendArgs): Promise<SecureSendResult> {
    if (!this.isRemote()) {
      // P12-02 LOCAL FALLBACK: today's code path, the exact base object, targets map and explicit order the site built, the hub's own answer.
      return (await this.hub.sendWithFailover(a.msg as never, a.targets as never, { order: a.order as never })) as unknown as SecureSendResult;
    }
    return this.remote(a);
  }

  private async remote(a: SecureSendArgs): Promise<SecureSendResult> {
    const fail = (error: string, extra: { unknown?: boolean } = {}): SecureSendResult => {
      this.log.warn(`secure send refused purpose=${a.purpose} code=${error}${extra.unknown ? ' uncertain=true' : ''}`);
      return { ok: false, error, ...(extra.unknown ? { unknown: true } : {}) };
    };
    const ports = this.clients();
    if (!ports) return fail('DIRECT_SEND_NOT_CONFIGURED');
    if (!KEY_OK.test(a.key)) return fail('DIRECT_SEND_BAD_KEY');
    const m = a.msg;
    // C1 order/class parity: the REMOTE attempt order/class is the site's explicit LOCAL order/class, checked against the owner's pinned closed purpose tables.
    const available = new Set<SecureSendChannel>(CHANNELS.filter((ch) => typeof a.targets[ch] === 'string' && (a.targets[ch] as string).length > 0));
    const localOrder = a.order.filter((ch, i, arr) => available.has(ch) && arr.indexOf(ch) === i);
    const ownerOrder = ((DIRECT_SEND_PURPOSE_ORDER as Record<string, readonly string[]>)[a.purpose] ?? []).filter((ch) => available.has(ch as SecureSendChannel));
    if (localOrder.length > 0 && localOrder.join(',') !== ownerOrder.join(',')) return fail('DIRECT_SEND_ORDER_MISMATCH');
    const ownerClass = (DIRECT_SEND_PURPOSE_CLASS as Record<string, string | readonly string[]>)[a.purpose];
    if (typeof ownerClass !== 'string' || m.messageClass !== ownerClass) return fail('DIRECT_SEND_CLASS_MISMATCH');
    const input: Record<string, unknown> = {
      purpose: a.purpose, templateId: m.templateId, locale: m.locale, market: m.market ?? cfg().defaultMarket,
      // the targets array follows the site's explicit order (and the owner purpose table above accepts exactly that order)
      targets: localOrder.map((ch) => ({ channel: ch, kind: kindOf(ch), value: a.targets[ch] as string })),
      body: m.body,
    };
    if (m.subject !== undefined) input.subject = m.subject;
    if (m.variables !== undefined) input.variables = m.variables;
    try { assertSendSecureInput(input); } catch (e) { return fail(e instanceof DirectSendInputError ? e.code : 'DIRECT_SEND_BAD_INPUT'); }
    try {
      // One call per logical message; the op is non-durable so PortClients never queues it, and `retries: 0` means the transport never re-sends it. No option queue/tier here.
      const answer = await ports.get('notify').sendSecure(input, { idempotencyKey: a.key });
      return this.map(a.purpose, answer);
    } catch (e) {
      if (e instanceof PortUnavailableError) return fail('OWNER_UNAVAILABLE', e.uncertain ? { unknown: true } : {});
      if (e instanceof PortNotWiredError) return fail('DIRECT_SEND_NOT_WIRED');
      if (e instanceof PortError) return fail(e.code);
      return fail('DIRECT_SEND_ERROR');
    }
  }

  private map(purpose: SecureSendPurpose, answer: unknown): SecureSendResult {
    const r = (answer ?? {}) as { outcome?: unknown; channel?: unknown; queued?: unknown };
    if (r.queued === true) { this.log.warn(`secure send answer not understood purpose=${purpose}`); return { ok: false, error: 'DIRECT_SEND_BAD_ANSWER' }; } // sendSecure is non-durable: a queued answer cannot be honoured
    if (r.outcome === 'SENT') {
      if (r.channel === 'EMAIL' || r.channel === 'WHATSAPP' || r.channel === 'SMS') return { ok: true, channel: r.channel };
      this.log.warn(`secure send answer not understood purpose=${purpose}`);
      return { ok: false, error: 'DIRECT_SEND_BAD_ANSWER' };
    }
    if (r.outcome === 'FAILED') { this.log.warn(`secure send refused purpose=${purpose} code=SEND_FAILED`); return { ok: false, error: 'SEND_FAILED' }; }
    if (r.outcome === 'SUPPRESSED') { this.log.warn(`secure send refused purpose=${purpose} code=ADDRESS_SUPPRESSED`); return { ok: false, error: 'ADDRESS_SUPPRESSED' }; }
    this.log.warn(`secure send answer not understood purpose=${purpose}`);
    return { ok: false, error: 'DIRECT_SEND_BAD_ANSWER' };
  }
}
