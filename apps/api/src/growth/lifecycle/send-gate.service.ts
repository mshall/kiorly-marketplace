import { DEFAULT_MARKET, marketTimezone } from '@kiorly/platform/market/market-core-public';
import { PatientProfileReads } from '../../common/patient-profile-reads';
import { NotificationPreferenceReads } from '../../common/ports/notification-preference-reads';
import { CommsMessageReads } from '../../common/ports/comms-message-reads';
import { PatientProfileOps } from '../../common/ports/patient-profile-ops';
import { Inject, Injectable, forwardRef } from '@nestjs/common';
import { channelMode } from '@kiorly/platform/messaging/messaging-public';
import { EngagementService, humanizeTimes, render, TEMPLATES, type NotifyKind } from '@kiorly/platform/engagement/engagement-public';
import { ConsentService, PreferenceCentreService } from '@kiorly/platform/patient/patient-public';
import { PrismaService } from '@kiorly/platform/prisma/prisma.service';
import { detectPhi } from '@kiorly/platform/safety/safety-public';
import { newId } from '@kiorly/platform/common/ids';
import { capCounts, inHoldout } from './frequency-cap';
import type { JourneyDef, JourneyStep } from './journey.types';
import type { LifecyclePolicy } from './lifecycle-policy.service';
import { quietWindow } from './quiet-hours';
import { evaluateSendGate, type GateChannel, type GateInput, type GateOutcome } from './send-gate';

export interface SendRequest {
  sub: string; def: JourneyDef; step: JourneyStep; channel: GateChannel;
  /** Idempotency anchor (booking id, reward id, or `-`). Part of the dedupe key. */
  anchorId: string; anchorParams: Record<string, unknown>; now: Date; policy: LifecyclePolicy; marketingFlagOn: boolean; journeyEnabled: boolean;
}
export interface SendResult { outcome: GateOutcome; decisionId: string; messageId: string | null; channel: GateChannel }

const consentKeyOf = (purpose: JourneyStep['purpose'], channel: GateChannel) =>
  purpose === 'REMINDER' ? 'REMINDERS' : purpose === 'MARKETING' ? `MARKETING_${channel === 'INAPP' ? 'PUSH' : channel}` : 'MARKETPLACE_PROCESSING';

/**
 * Wraps the notification layer (GRW-P2-E): gathers the facts about ONE person for ONE step on ONE channel, runs the pure gate (`evaluateSendGate`), writes the decision
 * (`LifecycleMessageDecision`, append-only, with a reason code) and only on SEND hands the message to `EngagementService.notify`, whose own layer checks consent, opt-out,
 * quiet hours and PHI again (defence in depth: this gate can only make a send rarer, never looser). Nothing is cached: a STOP, a suppression or a withdrawal is seen by the very next
 * evaluation (well inside the 60 second SLO).
 */
@Injectable()
export class SendGateService {
  constructor(
    private readonly prisma: PrismaService, @Inject(forwardRef(() => ConsentService)) private readonly consents: ConsentService,
    @Inject(forwardRef(() => EngagementService)) private readonly engagement: EngagementService, @Inject(forwardRef(() => PreferenceCentreService)) private readonly prefCentre: PreferenceCentreService,
    private readonly profiles: PatientProfileReads, private readonly prefs: NotificationPreferenceReads, private readonly profileOps: PatientProfileOps, private readonly messages: CommsMessageReads,
  ) {}

  dedupeKeyOf(r: Pick<SendRequest, 'sub' | 'def' | 'step' | 'anchorId'>) { return `lc:${r.def.key}:${r.step.step}:${r.anchorId}:${r.sub}`; }

  /** The facts and the verdict, without writing anything (used by the console test and the run). */
  async evaluate(r: SendRequest): Promise<{ outcome: GateOutcome; input: GateInput; params: Record<string, unknown> }> {
    const { sub, step, channel, now } = r;
    // Q-534 S3d: N1 profileFacts replaces the indirect full-row profile read (market + address presence as booleans only).
    const facts = await this.profileOps.profileFacts(sub);
    const market = facts.market ?? DEFAULT_MARKET;
    const marketing = step.messageClass === 'MARKETING';
    const consentKey = consentKeyOf(step.purpose, channel);
    // PUSH and INAPP carry no address (the owner's N7 answers hasAddress:false, suppressed:false for both); the gate's PUSH hasAddress is device-based.
    const needsSuppression = marketing && channel !== 'INAPP' && channel !== 'PUSH';
    const [consent, pref, devices, channelState] = await Promise.all([
      step.messageClass === 'SECURITY' || step.messageClass === 'CLINICAL' ? Promise.resolve(true) : this.consents.hasConsent(sub, consentKey),
      // the comms owner's switch, fail closed (a failed read is "not enabled", so the gate skips CHANNEL_OPTED_OUT); the inbox has no switch and the gate applies neither opt-out nor quiet hours to it
      channel === 'INAPP' ? Promise.resolve(null) : this.prefs.channel(sub, channel),
      channel === 'PUSH' ? this.engagement.activeDevices(sub) : Promise.resolve([]),
      // Q-534 S3d: N7 contactChannelState hashes the address on the owner and answers only booleans; fail closed (a failed read rejects the evaluation, never "not suppressed").
      needsSuppression ? this.profileOps.contactChannels(sub, [channel], market) : Promise.resolve(null),
    ]);
    const suppressed = needsSuppression ? channelState?.get(channel)?.suppressed === true : false;
    const sent = marketing ? await this.engagement.marketingSentSince(sub, new Date(now.getTime() - 7 * 86_400_000), null) : [];
    const counts = capCounts(sent, now.getTime());
    const centre = await this.prefCentre.consentDefaults(market);
    const caps = { perDay: Math.min(r.policy.caps.perDay, centre.maxMarketingPerDay), perWeek: Math.min(r.policy.caps.perWeek, centre.maxMarketingPerWeek) };
    const t = TEMPLATES[step.kind as NotifyKind];
    const params = this.paramsFor(r);
    const text = `${render(t.en, humanizeTimes(params, 'en', marketTimezone(market)))}\n${render(t.ar, humanizeTimes(params, 'ar', marketTimezone(market)))}`;
    const dedupeKey = `${this.dedupeKeyOf(r)}:${channel}`;
    // W1 slice 3: the duplicate check goes through the comms owner port (messageStatus by dedupeKey), scoped to this subject; a failed read fails the evaluation.
    const dup = await this.messages.byDedupeKey(r.sub, dedupeKey);
    const mock = channel === 'INAPP' ? true : channelMode(channel as 'WHATSAPP' | 'SMS' | 'EMAIL' | 'PUSH') === 'mock';
    const input: GateInput = {
      messageClass: step.messageClass, channel, now: now.getTime(), critical: false, quietBypass: t.bypassQuiet === true,
      journeyEnabled: r.journeyEnabled, marketingFlagOn: r.marketingFlagOn,
      inHoldout: marketing && inHoldout(sub, r.def.key, r.policy.holdoutBps),
      consent, channelOptedOut: !!pref && !pref.enabled, suppressed,
      quiet: quietWindow(r.policy.quiet, pref ? { start: pref.quietStart, end: pref.quietEnd } : null),
      sentDay: counts.day, sentWeek: counts.week, caps,
      whatsappWindowOpen: false, // the platform has no inbound-window signal yet: WhatsApp always goes as an approved template
      templateApproved: mock || !t.templateId.startsWith('TODO_NEEDS_HUMAN'),
      hasAddress: channel === 'INAPP' ? true : channel === 'PUSH' ? devices.length > 0 || mock : channel === 'EMAIL' ? facts.hasEmail : facts.hasPhone,
      phiHits: detectPhi(text), duplicate: !!dup,
    };
    return { outcome: evaluateSendGate(input), input, params };
  }

  /** Parameters allowlisted by the template (placeholders only); anything else in the anchor never reaches a message. */
  private paramsFor(r: SendRequest): Record<string, unknown> {
    const t = TEMPLATES[r.step.kind as NotifyKind];
    const allowed = new Set([...t.en.matchAll(/\{(\w+)\}/g), ...t.ar.matchAll(/\{(\w+)\}/g)].map((m) => m[1]!));
    return Object.fromEntries(Object.entries(r.anchorParams).filter(([k, v]) => allowed.has(k) && (typeof v === 'string' || typeof v === 'number')));
  }

  async send(r: SendRequest): Promise<SendResult> {
    const evaluated = await this.evaluate(r);
    const { params } = evaluated;
    let outcome = evaluated.outcome;
    let messageId: string | null = null;
    if (outcome.decision === 'SEND') {
      const ids = await this.engagement.notify(r.sub, { kind: r.step.kind as NotifyKind, params, dedupeKey: this.dedupeKeyOf(r), channels: [r.channel], exact: true });
      messageId = ids[0] ?? null;
      if (messageId) outcome = await this.asDelivered(r, messageId, outcome);
    }
    const decision = await this.prisma.lifecycleMessageDecision.create({
      data: { id: newId('kx_lmd'), sub: r.sub, market: (await this.profiles.marketOf(r.sub)) ?? DEFAULT_MARKET, journeyKey: r.def.key, step: r.step.step, messageClass: r.step.messageClass, channel: r.channel, templateKey: r.step.kind, decision: outcome.decision, reason: outcome.reason, messageLogId: messageId },
    });
    return { outcome, decisionId: decision.id, messageId, channel: r.channel };
  }

  /**
   * The notification layer checks consent, opt-out and the frequency cap again, and may refuse what this gate allowed (two enrolments of one person
   * running in the same tick both read the cap before either send was stored). The append-only decision then says SKIP: a refused message was not sent
   * and must not count against the journey's send budget.
   */
  private async asDelivered(r: SendRequest, messageId: string, allowed: GateOutcome): Promise<GateOutcome> {
    // IR 1425Z follow-up: the message is already queued/sent; if the status read fails now, keep the allowed outcome so the decision log records SEND.
    // Throwing here would drop the SEND row and undercount the journey's send budget on the retry (which sees DUPLICATE and records SKIP).
    let status: string | undefined;
    try { status = (await this.messages.byId(r.sub, messageId))?.status; } catch { return allowed; }
    if (status === 'SKIPPED_CONSENT') return { decision: 'SKIP', reason: 'NO_CONSENT' };
    if (status === 'SKIPPED_OPTOUT') return { decision: 'SKIP', reason: 'CHANNEL_OPTED_OUT' };
    if (status !== 'SKIPPED_FREQUENCY_CAP') return allowed;
    const again = (await this.evaluate(r)).outcome; // the other send is stored by now, so the gate names the cap that is full
    return { decision: 'SKIP', reason: again.reason === 'CAP_WEEK' ? 'CAP_WEEK' : 'CAP_DAY' };
  }

  /** Writes a decision without a send (stop conditions, enrolment skips, holdout). */
  async record(i: { sub: string; market: string; def: JourneyDef; step: JourneyStep; channel: GateChannel; reason: string; decision?: 'SKIP' | 'SEND' }) {
    return this.prisma.lifecycleMessageDecision.create({ data: { id: newId('kx_lmd'), sub: i.sub, market: i.market, journeyKey: i.def.key, step: i.step.step, messageClass: i.step.messageClass, channel: i.channel, templateKey: i.step.kind, decision: i.decision ?? 'SKIP', reason: i.reason } });
  }
}
