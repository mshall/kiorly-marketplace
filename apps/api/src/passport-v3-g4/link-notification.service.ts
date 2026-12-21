import { Injectable } from '@nestjs/common';
import { quietWindowEnd } from '@kiorly/platform/common/market-time';
import { cfg } from '@kiorly/platform/common/config';
import { badRequest } from '@kiorly/platform/common/errors';
import { MessagingHub } from '@kiorly/platform/messaging/messaging-public';
import { partitionKey } from '../passport-v2-g4/passport-v2-g4-public';
import { PrismaService } from '@kiorly/platform/prisma/prisma.service';
import { isIntentRef, refHash } from './link-intent-core';
import { buildLockScreenPayload, decideSend, dedupeKey, lockScreenViolations, LOCALES, type Locale, type SendDecision } from './notification-policy-core';
import { entryFor, isIntentKind, type IntentKind } from './route-registry-core';

/** Real delivery stays OFF unless an environment explicitly turns it on, and even then goes through the single MessagingHub whose push adapter is a sink in TEST (channelMode). */
export const dispatchOn = (): boolean => (process.env.KX_PASSPORT_V3_G4_PUSH_DISPATCH ?? 'false').trim().toLowerCase() === 'true';

/**
 * PASSPORT V3 section 09: link-carrying notifications. This service only DECIDES and RECORDS (dedupe, quiet hours, bindings, neutral payload); delivery is the platform
 * MessagingHub (single communication layer). The dedupe row is inserted BEFORE anything is sent, so two sources reporting the same event race on a unique key and exactly one wins.
 */
@Injectable()
export class LinkNotificationService {
  constructor(private readonly prisma: PrismaService, private readonly hub: MessagingHub) {}

  async plan(b: { sub: string; ref: string; locale?: string; at?: Date }, now = new Date()): Promise<{ decision: SendDecision; payload?: ReturnType<typeof buildLockScreenPayload>; deliveries?: number }> {
    if (!isIntentRef(b.ref) || !b.sub) throw badRequest('INVALID_REQUEST', 'sub and an intent reference are required');
    const at = b.at ?? now;
    const intent = await this.prisma.passportV3LinkIntent.findUnique({ where: { refHash: refHash(b.ref) } });
    if (!intent || intent.state === 'REVOKED' || !isIntentKind(intent.kind) || (intent.subjectSub && intent.subjectSub !== b.sub)) throw badRequest('INTENT_UNAVAILABLE', 'The link is not available for this person');
    const kind = intent.kind as IntentKind;
    const locale = (LOCALES as readonly string[]).includes(b.locale ?? '') ? (b.locale as Locale) : 'ar';
    const key = dedupeKey(b.sub, kind, intent.objectRef, at);

    const [prefs, bindings, prior] = await Promise.all([
      this.prisma.notificationPreference.findUnique({ where: { sub_channel: { sub: b.sub, channel: 'PUSH' } } }),
      // only the PERSONAL context partition of this account may receive a patient push
      this.prisma.passportV3PushBinding.findMany({ where: { sub: b.sub, partition: partitionKey({ sub: b.sub, persona: 'PERSONAL', subjectRef: b.sub }), clearedAt: null } }),
      this.prisma.passportV3NotifyDedupe.findUnique({ where: { key } }),
    ]);
    const start = prefs?.quietStart ?? cfg().quietStart; const end = prefs?.quietEnd ?? cfg().quietEnd;
    const decision = decideSend({
      kind, locale, at, intentExpiresAt: intent.expiresAt, alreadySent: prior?.status === 'SENT', pushEnabled: prefs ? prefs.enabled : true,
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
    // SEND: win the unique key first; the loser of a race is a duplicate.
    const won = await this.claim(key, intent.id, kind, !!prior);
    if (!won) return { decision: { action: 'SUPPRESS', reason: 'DUPLICATE' } };
    const payload = buildLockScreenPayload(kind, locale, b.ref);
    const bad = lockScreenViolations(payload);
    if (bad.length) throw badRequest('PAYLOAD_NOT_NEUTRAL', 'Notification payload carries more than the neutral shape', { problems: bad });
    let deliveries = 0;
    if (dispatchOn()) {
      const devices = await this.prisma.deviceToken.findMany({ where: { id: { in: bindings.map((x) => x.deviceTokenId) }, revokedAt: null } });
      for (const d of devices) {
        await this.hub.send({ channel: 'PUSH', sub: b.sub, to: d.token, templateId: payload.templateId, locale: effective(locale), body: payload.body, subject: payload.title, data: { ...payload.data, collapseId: payload.collapseId }, messageClass: entryFor(kind).notify === 'REMINDER' ? 'REMINDER' : 'TRANSACTIONAL' });
        deliveries++;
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
