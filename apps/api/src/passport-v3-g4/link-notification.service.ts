import { Injectable, Logger, Optional } from '@nestjs/common';
import { quietWindowEnd } from '@kiorly/platform/common/market-time';
import { cfg } from '@kiorly/platform/common/config';
import { badRequest } from '@kiorly/platform/common/errors';
import { MessagingHub } from '@kiorly/platform/messaging/messaging-public';
import { partitionKey } from '../passport-v2-g4/passport-v2-g4-public';
import { PrismaService } from '@kiorly/platform/prisma/prisma.service';
import { isIntentRef, refHash } from './link-intent-core';
import { buildLockScreenPayload, decideSend, dedupeKey, lockScreenViolations, LOCALES, type Locale, type SendDecision } from './notification-policy-core';
import { entryFor, isIntentKind, type IntentKind } from './route-registry-core';
import { DirectSendService, directKey, type DirectSendMessage } from '../common/ports/direct-send.service';
import { NotificationPreferenceReads } from '../common/ports/notification-preference-reads';
import { CommsDeviceRegistry, deviceRegistryUnavailable } from '../common/ports/comms-device-registry';

/** Real delivery stays OFF unless an environment explicitly turns it on, and even then goes through the single MessagingHub whose push adapter is a sink in TEST (channelMode). */
export const dispatchOn = (): boolean => (process.env.KX_PASSPORT_V3_G4_PUSH_DISPATCH ?? 'false').trim().toLowerCase() === 'true';

/**
 * PASSPORT V3 section 09: link-carrying notifications. This service only DECIDES and RECORDS (dedupe, quiet hours, bindings, neutral payload); delivery is the platform
 * MessagingHub (single communication layer). The dedupe row is inserted BEFORE anything is sent, so two sources reporting the same event race on a unique key and exactly one wins.
 */
@Injectable()
export class LinkNotificationService {
  private readonly log = new Logger('link-notification');
  constructor(private readonly prisma: PrismaService, private readonly hub: MessagingHub, private readonly prefs: NotificationPreferenceReads, @Optional() private readonly direct?: DirectSendService, @Optional() private readonly devices?: CommsDeviceRegistry) {}

  async plan(b: { sub: string; ref: string; locale?: string; at?: Date }, now = new Date()): Promise<{ decision: SendDecision; payload?: ReturnType<typeof buildLockScreenPayload>; deliveries?: number }> {
    if (!isIntentRef(b.ref) || !b.sub) throw badRequest('INVALID_REQUEST', 'sub and an intent reference are required');
    const at = b.at ?? now;
    const intent = await this.prisma.passportV3LinkIntent.findUnique({ where: { refHash: refHash(b.ref) } });
    if (!intent || intent.state === 'REVOKED' || !isIntentKind(intent.kind) || (intent.subjectSub && intent.subjectSub !== b.sub)) throw badRequest('INTENT_UNAVAILABLE', 'The link is not available for this person');
    const kind = intent.kind as IntentKind;
    const locale = (LOCALES as readonly string[]).includes(b.locale ?? '') ? (b.locale as Locale) : 'ar';
    const key = dedupeKey(b.sub, kind, intent.objectRef, at);

    const [prefs, bindings, prior] = await Promise.all([
      // the comms owner's PUSH switch, fail closed: a failed read is "not enabled" (PUSH_DISABLED); no stored row is the owner default (enabled, the configured quiet window)
      this.prefs.channel(b.sub, 'PUSH'),
      // only the PERSONAL context partition of this account may receive a patient push
      this.prisma.passportV3PushBinding.findMany({ where: { sub: b.sub, partition: partitionKey({ sub: b.sub, persona: 'PERSONAL', subjectRef: b.sub }), clearedAt: null } }),
      this.prisma.passportV3NotifyDedupe.findUnique({ where: { key } }),
    ]);
    const start = prefs.quietStart ?? cfg().quietStart; const end = prefs.quietEnd ?? cfg().quietEnd;
    const decision = decideSend({
      kind, locale, at, intentExpiresAt: intent.expiresAt, alreadySent: prior?.status === 'SENT', pushEnabled: prefs.enabled,
      quiet: { startHour: start, endHour: end, tzOffsetMinutes: 0 }, quietEndsAt: (t) => { const e = quietWindowEnd(t.getTime(), start, end); return e === null ? null : new Date(e); }, hasBinding: bindings.length > 0,
    });
    if (decision.action === 'SUPPRESS') {
      if (decision.reason !== 'DUPLICATE') await this.record(key, intent.id, kind, 'SUPPRESSED', null, decision.reason);
      return { decision };
    }
    if (decision.action === 'DEFER') {
      await this.record(key, intent.id, kind, 'DEFERRED', decision.until, 'QUIET_HOURS');
      return { decision };
    }
    const payload = buildLockScreenPayload(kind, locale, b.ref);
    const bad = lockScreenViolations(payload);
    const on = dispatchOn();
    // IR B2: the bound devices come from the comms owner port (a remote-capable read). Read them BEFORE claiming the dedupe row, so a failed read leaves
    // no SENT claim and a retry can still deliver. A neutral-payload violation keeps today's order: claim first, then refuse (nothing is sent either way).
    let devices: Awaited<ReturnType<CommsDeviceRegistry['devicesByIds']>> = [];
    if (bad.length === 0 && on) {
      if (!this.devices) throw deviceRegistryUnavailable('PORT_NOT_WIRED');
      devices = await this.devices.devicesByIds(b.sub, bindings.map((x) => x.deviceTokenId)); // owner-port explicit-id read of THIS subject (IR F2)
    }
    // SEND: win the unique key first; the loser of a race is a duplicate.
    const won = await this.claim(key, intent.id, kind, !!prior);
    if (!won) return { decision: { action: 'SUPPRESS', reason: 'DUPLICATE' } };
    if (bad.length) throw badRequest('PAYLOAD_NOT_NEUTRAL', 'Notification payload carries more than the neutral shape', { problems: bad });
    let deliveries = 0;
    if (on) {
      // P12-02-5a site 1: `DirectSendService` (PR 646). LOCAL = the hub receives the object built below, unchanged; REMOTE = notify.sendDirect (PUSH_PASSPORT_LINK, one target per device).
      // Without an injected helper (a unit that builds the class by hand) a LOCAL-only helper around the same hub is used; with the remote flag on and no PortClients it is a typed refusal, never a hub call.
      const sender = this.direct ?? new DirectSendService(this.hub);
      const remote = sender.isRemote('PUSH_PASSPORT_LINK');
      for (const d of devices) {
        const msg: DirectSendMessage = { channel: 'PUSH', sub: b.sub, to: d.token, templateId: payload.templateId, locale: effective(locale), body: payload.body, subject: payload.title, data: { ...payload.data, collapseId: payload.collapseId }, messageClass: entryFor(kind).notify === 'REMINDER' ? 'REMINDER' : 'TRANSACTIONAL' };
        // The key is built from the business event (the dedupe key, the device row id), never from the body: one key per device, deterministic across retries, capped by directKey.
        const r = await sender.send({ site: 'PUSH_PASSPORT_LINK', key: directKey('plink', key.slice(0, 40), d.id), msg });
        if (!remote) { deliveries++; continue; } // LOCAL: today's behaviour, the hub answer is ignored and every device counts (golden G2)
        if (r.ok || r.queued) deliveries++; // REMOTE: accepted or queued (owner down) counts; a refused or failed push does not
        // The owner reports a dead push token; the hub used to revoke by token in its own database (messaging.hub.ts:177), so in REMOTE the site revokes exactly the one row it tried.
        if (r.invalidToken === true) {
          // IR B2: dead-token cleanup is best-effort; a revoke failure must not drop this device's remaining bound devices (the claim is already SENT).
          try { await this.devices!.revokeById(b.sub, d.id); } // owner-port revoke by row id AND subject (W1 slice 3; IR F2)
          catch (e) { this.log.warn(`dead-token revoke failed device=${d.id} (${String((e as Error).message).slice(0, 80)})`); }
        }
      }
    }
    return { decision, payload, deliveries };
  }

  private async record(key: string, intentId: string, kind: string, status: string, sendAfter: Date | null, reason: string) {
    await this.prisma.passportV3NotifyDedupe.upsert({ where: { key }, create: { key, intentId, kind, status, sendAfter, reason }, update: status === 'DEFERRED' ? {} : { status, reason, sendAfter } });
  }
  /** True when this call owns the send. A previously DEFERRED or SUPPRESSED row is promoted with a compare-and-set so only one worker releases it. */
  private async claim(key: string, intentId: string, kind: string, existing: boolean): Promise<boolean> {
    if (existing) return (await this.prisma.passportV3NotifyDedupe.updateMany({ where: { key, status: { in: ['DEFERRED', 'SUPPRESSED'] } }, data: { status: 'SENT', reason: null } })).count === 1;
    try { await this.prisma.passportV3NotifyDedupe.create({ data: { key, intentId, kind, status: 'SENT' } }); return true; } catch (e) { if ((e as { code?: string }).code === 'P2002') return false; throw e; }
  }
}
const effective = (l: Locale): string => (l === 'fr' || l === 'es' ? 'en' : l);
