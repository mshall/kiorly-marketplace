/**
 * AH-C2 P12-02-5d: the `OPS_LEAD_ALERT` send shim of `partner-leads/lead-alerts.service.ts`.
 * Design: `_docs/separation/P12_02_MESSAGELOG_WIRING_DESIGN_2026-12-27.md` revision 5; plan `_docs/separation/P12_02_5A_5D_MARKETPLACE_SWAP_PLAN_2026-12-27.md` section 4.5 (Clinic).
 *
 * `createPlatformNotifier` takes only `send(m)` and `channelMode(ch)` from its first argument and wraps it in `HubChannelAdapter`. That adapter reduces the layer's
 * rendered message to an `OutboundMessage` and calls `send(m)` with it — the shim never sees the notification id or the intent idempotency key. This file therefore
 * implements exactly those two members and nothing else:
 *  - `send(m)` → `DirectSendService.send({ site: 'OPS_LEAD_ALERT', queue: false, key, msg: m })`. `msg` is the very object the adapter built, so LOCAL hands the
 *    hub the identical object it always handed it (byte for byte), and REMOTE maps the contract fields only (purpose, template, locale, one explicit target,
 *    default market, subject, sub, body and the named template variables) and never forwards the hub-only rendering metadata (the F-6 delta: messageId,
 *    requestedLocale, templateVersion, translation fields, unsubscribeUrl).
 *  - `channelMode(ch)` → the injected hub's own answer (the Marketplace environment decides mock/real, unchanged).
 *
 * The key: the plan's `ops-alert:{notificationId}:{channel}:{n}` is not reachable across the hub boundary (no notificationId is carried there), so the identity part
 * is a random per-shim instance nonce and `n` is the shim's monotonic call counter. Every send call gets its own key within the owner cap, a layer-level retry
 * is a new logical call (never a 409 under a changed body), and a restarted process never reuses a key of a previous process. At-least-once on a timeout is
 * accepted for a staff alert (plan section 4.5). No recipient, body or variable is ever in the key or in a log line.
 *
 * `queue: false` is asserted on every call: OPS_LEAD_ALERT is never queued in the outbox (the alert state machine owns its retry). Owner down is the typed 503
 * mapped by the helper to `OWNER_UNAVAILABLE`, reported to the layer as a failed send (outcome FAILED, the row becomes FAILED; nothing is thrown).
 * A dead push token is reported by the owner as `invalidToken`; the layer never sees that flag, so the shim revokes it through the injected comms-owner revoke callback (W1 slice 3).
 */
import { randomBytes } from 'node:crypto';
import type { MessagingHub, MsgChannel, OutboundMessage } from '@kiorly/platform/messaging/messaging-public';
import { DirectSendService, directKey, type DirectSendMessage, type DirectSendResult } from '../common/ports/direct-send.service';

/** What `send` returns at runtime: the three `SendOutcome` fields `HubChannelAdapter` reads, and nothing else. */
export interface LeadAlertSendResult { ok: boolean; providerRef?: string; error?: string }
/** The two members `createPlatformNotifier` takes from its first argument (hub-shaped); a later layer change that needs a third member fails to type-check and red-tests. */
export type LeadAlertSendShim = Pick<MessagingHub, 'send' | 'channelMode'>;

export interface LeadAlertSendShimDeps {
  direct: DirectSendService;
  hub: Pick<MessagingHub, 'channelMode'>;
  /** W1 slice 3 (Q-702): revoke the dead push token through the comms owner port (no direct DeviceToken write here). */
  revokeToken: (token: string) => Promise<unknown>;
}

export function createLeadAlertSendShim(deps: LeadAlertSendShimDeps): LeadAlertSendShim {
  const instance = randomBytes(6).toString('hex');
  let sequence = 0;
  const send = async (m: OutboundMessage): Promise<LeadAlertSendResult> => {
    const n = ++sequence;
    const key = directKey('ops-alert', instance, m.channel, String(n));
    const r: DirectSendResult = await deps.direct.send({ site: 'OPS_LEAD_ALERT', key, queue: false, msg: m as unknown as DirectSendMessage });
    if (r.invalidToken === true && m.channel === 'PUSH') {
      // messaging.hub.ts revoked the dead token in its own database; in REMOTE the owner reports the token and the caller revokes it through the comms owner port.
      await deps.revokeToken(m.to);
    }
    return { ok: r.ok === true, providerRef: r.providerRef ?? r.id, error: r.error ?? undefined };
  };
  const channelMode = (ch: MsgChannel): 'mock' | 'real' => deps.hub.channelMode(ch);
  // Type-only bridge: at runtime the returned object owns exactly the two members the layer reads (`send`, `channelMode`); the result keeps the three SendOutcome fields.
  return { send, channelMode } as unknown as LeadAlertSendShim;
}
