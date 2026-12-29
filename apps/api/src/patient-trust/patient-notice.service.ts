import { Inject, Injectable, OnModuleInit } from '@nestjs/common';
import { forbidden, notFound, unprocessable } from '@kiorly/platform/common/errors';
import { newId } from '@kiorly/platform/common/ids';
import { EngagementService } from '@kiorly/platform/engagement/engagement-public';
import { PatientProfileOps } from '../common/ports/patient-profile-ops';
import { CommsMessageReads } from '../common/ports/comms-message-reads';
import { PrismaService } from '@kiorly/platform/prisma/prisma.service';
import { NOTICE_CATALOGUE, NOTICE_PURPOSES, PURPOSE_LOCKED_ON, isNoticeKind, type NoticePurpose, type NoticeRefType, type PatientNoticeKind } from './patient-notice.catalogue';
import { PATIENT_NOTICE_TEMPLATES } from './patient-notice.templates';
import { capDecision, outerChannels, purposeEnabled, type CapDecision } from './patient-notice.policy';

export type NoticeResult =
  | { status: 'DUPLICATE'; kind: PatientNoticeKind }
  | { status: 'SKIPPED_PREFERENCE'; kind: PatientNoticeKind; purpose: NoticePurpose }
  | { status: 'SKIPPED_PERMISSION'; kind: PatientNoticeKind; reason: string }
  | { status: 'QUEUED'; kind: PatientNoticeKind; channels: string[]; outerSkipped: CapDecision | 'NO_CHANNEL' | null; messageIds: string[] };

/** Whether the thing a notice points at is still allowed for this person right now. Another lane (family hub) can add its own probe; unknown types are allowed (nothing to withdraw). */
export type RefProbe = (sub: string, refId: string) => Promise<boolean>;

const TEMPLATE_IDS: Set<string> = new Set(Object.values(PATIENT_NOTICE_TEMPLATES).map((t) => t.templateId));
const kindOfTemplate = new Map(Object.entries(PATIENT_NOTICE_TEMPLATES).map(([k, t]) => [t.templateId, k as PatientNoticeKind]));

/**
 * V7-I section 14: patient service notices on the ONE sender. This class never sends anything itself: it decides, then queues through EngagementService.notify (notify layer ->
 * Messaging Hub -> channel adapters, test sinks in TEST). Rules: private generic text, per-purpose preference, caps and rate limit on outer channels, duplicate prevention by
 * event key, and a final withdrawal check immediately before delivery (registered as an engagement delivery guard, fail closed).
 */
@Injectable()
export class PatientNoticeService implements OnModuleInit {
  private readonly probes = new Map<NoticeRefType, RefProbe>();
  constructor(private readonly prisma: PrismaService, private readonly engagement: EngagementService, private readonly profiles: PatientProfileOps, private readonly messages: CommsMessageReads) {
    this.probes.set('SHARE_GRANT', (sub, id) => this.shareGrantActive(sub, id));
    this.probes.set('FAMILY_GRANT', (sub, id) => this.familyGrantActive(sub, id));
  }
  onModuleInit() { this.engagement.registerDeliveryGuard((m) => this.guard(m)); }

  /** Another lane (family hub) registers a stricter probe for a reference type; the newest wins. */
  registerProbe(t: NoticeRefType, p: RefProbe) { this.probes.set(t, p); }

  private async shareGrantActive(sub: string, id: string): Promise<boolean> {
    const g = await this.prisma.recordShareGrant.findUnique({ where: { id } });
    return !!g && !g.revokedAt && g.expiresAt > new Date() && (g.ownerSub === sub || (g.recipientKind === 'PERSON' && g.recipientRef === sub));
  }
  private async familyGrantActive(sub: string, id: string): Promise<boolean> {
    const g = await this.prisma.careFamilyGrant.findUnique({ where: { id } });
    return !!g && g.status === 'ACTIVE' && g.expiresAt > new Date() && (g.ownerSub === sub || g.memberSub === sub);
  }
  private async refAllowed(sub: string, t: NoticeRefType, id: string): Promise<boolean> { const p = this.probes.get(t); return p ? p(sub, id) : true; }

  async preferenceMap(sub: string): Promise<Record<NoticePurpose, boolean>> {
    const rows = await this.prisma.patientNoticePreference.findMany({ where: { sub } });
    const stored = new Map(rows.map((r) => [r.purpose, r.enabled]));
    return Object.fromEntries(NOTICE_PURPOSES.map((p) => [p, purposeEnabled(p, stored.get(p))])) as Record<NoticePurpose, boolean>;
  }
  async preferences(sub: string) {
    const map = await this.preferenceMap(sub);
    return NOTICE_PURPOSES.map((purpose) => ({ purpose, enabled: map[purpose], locked: PURPOSE_LOCKED_ON.has(purpose), optIn: purpose === 'AREA_AVAILABILITY' }));
  }
  async setPreference(sub: string, purpose: string, enabled: boolean, source = 'APP') {
    if (!(NOTICE_PURPOSES as readonly string[]).includes(purpose)) throw unprocessable('UNKNOWN_PURPOSE', 'Unknown notice purpose');
    if (PURPOSE_LOCKED_ON.has(purpose as NoticePurpose) && !enabled) throw unprocessable('PURPOSE_REQUIRED', 'Account notices cannot be turned off');
    await this.prisma.patientNoticePreference.upsert({ where: { sub_purpose: { sub, purpose } }, create: { sub, purpose, enabled }, update: { enabled } });
    await this.prisma.patientNoticePreferenceEvent.create({ data: { id: newId('pn'), sub, purpose, enabled, source } });
    return this.preferences(sub);
  }

  private async counts(sub: string) {
    const ids = [...TEMPLATE_IDS];
    // W1 slice 3 (P12-02-2): outer-channel SENT/SCHEDULED counts over the notice templates come from the comms owner port (countRecent),
    // fail closed: an owner that does not answer is a 503, never a count of 0 (which would let a cap through).
    const [day, week, burst] = await this.messages.counts(sub, { windowsMs: [24 * 3600_000, 7 * 24 * 3600_000, 10 * 60_000], templateIds: ids });
    return { day, week, burst };
  }

  /**
   * Queue one notice. `eventKey` identifies the real-world event (booking id, share id, result id plus version): the same event twice is ONE notice. `scheduledFor` is for
   * upcoming-appointment and expiry notices; the guard re-checks everything when it is finally delivered.
   */
  async send(sub: string, kind: PatientNoticeKind, o: { refId: string; eventKey: string; scheduledFor?: Date }): Promise<NoticeResult> {
    const def = NOTICE_CATALOGUE[kind];
    if (!def) throw unprocessable('UNKNOWN_NOTICE', 'Unknown notice kind');
    const dedupeKey = `pn:${kind}:${sub}:${o.eventKey}`;
    if (await this.messages.byDedupeKey(sub, `${dedupeKey}:INAPP`)) return { status: 'DUPLICATE', kind };
    const prefs = await this.preferenceMap(sub);
    if (!prefs[def.purpose]) return { status: 'SKIPPED_PREFERENCE', kind, purpose: def.purpose };
    if (!(await this.refAllowed(sub, def.refType, o.refId))) return { status: 'SKIPPED_PERMISSION', kind, reason: 'PERMISSION_NOT_ACTIVE' };
    const cap = await this.counts(sub);
    const decision = capDecision(cap, def.purpose);
    let outer: string[] = [];
    let outerSkipped: CapDecision | 'NO_CHANNEL' | null = decision === 'OK' ? null : decision;
    if (decision === 'OK') {
      const [devices, profile] = await Promise.all([this.engagement.listDevices(sub).catch(() => []), this.profiles.profileFacts(sub).catch(() => null)]); // P12-11b-mp: N1 `hasEmail` (the address never leaves the owner); an owner that cannot answer is the same restrictive default as before (no outer channel)
      outer = outerChannels({ hasPushDevice: devices.length > 0, hasEmail: profile?.hasEmail === true });
      if (!outer.length) outerSkipped = 'NO_CHANNEL';
    }
    const channels = ['INAPP', ...outer];
    // the reference is an opaque id (never text); it opens only through resolve(), after sign-in and a fresh permission check
    const messageIds = await this.engagement.notify(sub, { kind, params: { ref: o.refId, refType: def.refType }, dedupeKey, channels, exact: true, ...(o.scheduledFor ? { scheduledFor: o.scheduledFor } : {}) });
    return { status: 'QUEUED', kind, channels, outerSkipped, messageIds };
  }

  /** Runs immediately before a queued notice is delivered. Returns a veto reason or null. Withdrawn purpose, revoked or expired grant, changed family permission: all stop it. */
  async guard(m: { sub: string; channel: string; templateId: string; params: Record<string, unknown> }): Promise<string | null> {
    if (!TEMPLATE_IDS.has(m.templateId)) return null;
    const kind = (m.params.kind as string) ?? kindOfTemplate.get(m.templateId);
    if (!kind || !isNoticeKind(kind)) return 'UNKNOWN_NOTICE';
    const def = NOTICE_CATALOGUE[kind];
    const prefs = await this.preferenceMap(m.sub);
    if (!prefs[def.purpose]) return 'PURPOSE_WITHDRAWN';
    const ref = typeof m.params.ref === 'string' ? m.params.ref : null;
    if (ref && !(await this.refAllowed(m.sub, def.refType, ref))) return 'PERMISSION_CHANGED';
    return null;
  }

  /** "Open the authorised record after verification": the app calls this with the notice id once the person is signed in. A revoked or changed permission answers 403 and nothing is revealed. */
  async resolve(sub: string, messageId: string) {
    // IR 1425Z follow-up: an id that cannot be a stored message id (the comms owner's safe-id shape) is a plain 404, not a 503 from the port validator.
    if (typeof messageId !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9:_.\-@]{0,119}$/.test(messageId)) throw notFound('NOTICE_NOT_FOUND', 'Unknown notice');
    const m = await this.messages.byId(sub, messageId);
    if (!m || !TEMPLATE_IDS.has(m.templateId)) throw notFound('NOTICE_NOT_FOUND', 'Unknown notice');
    const p = (m.noticeParams ?? {}) as { kind?: string; ref?: string; refType?: string };
    const kind = p.kind as string;
    if (!isNoticeKind(kind)) throw notFound('NOTICE_NOT_FOUND', 'Unknown notice');
    const def = NOTICE_CATALOGUE[kind];
    const ref = typeof p.ref === 'string' ? p.ref : null;
    if (ref && !(await this.refAllowed(sub, def.refType, ref))) throw forbidden('NOTICE_PERMISSION_CHANGED', 'This is no longer available to you');
    await this.messages.markRead(sub, messageId);
    return { kind, route: def.route, refType: def.refType, ref };
  }
}
