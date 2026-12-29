/**
 * P12-02-5a, step 1 of the red-first method (plan section 7): LOCAL golden tests.
 *
 * These pin, from the UNCHANGED source, the exact object each of the eight -5a sites hands to `hub.send` (and the numbers, events and
 * audit lines that depend on the answer). They are the parity oracle for the later swap to the owner port: whatever the swap does, with
 * the remote flag off the hub must still receive exactly these objects. Green against today's code; nothing here calls a port.
 *
 * Sites: link-notification (PUSH_PASSPORT_LINK), availability launch notices (AVAILABILITY_NOTICE), lead-notifier x4
 * (LEAD_ACK_AND_TEAM_NOTICE: ack, team, assignee, reminder/escalation), assistant cost alert x2 (AI_COST_ALERT: e-mail, SMS+WhatsApp).
 * Evidence label: FIXTURE_TESTED. Synthetic addresses only (example.com / reserved test numbers).
 */
import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';
import { encryptField } from '@kiorly/platform/common/crypto';
import { LinkNotificationService } from './passport-v3-g4/link-notification.service';
import { NotificationPreferenceReads } from './common/ports/notification-preference-reads';
import { refHash } from './passport-v3-g4/link-intent-core';
import { buildLockScreenPayload } from './passport-v3-g4/notification-policy-core';
import { AvailabilityService } from './availability/availability.service';
import { LAUNCH_NOTICE_PROPOSED } from './availability/launch-interest';
import {
  ACK_TEMPLATE_ID, ESCALATION_TEMPLATE_ID, LeadNotifier, ONBOARDING_ASSIGNED_TEMPLATE_ID, REMINDER_TEMPLATE_ID, TEAM_TEMPLATE_ID, ackMessage,
} from './leads/lead-notifier';
import { AssistantCostService } from './assistant/assistant.cost.service';
import { alertCopy } from './assistant/assistant.cost-alerts';
import { CommsDeviceRegistry } from './common/ports/comms-device-registry';

type Sent = Record<string, unknown>;
const hubOf = (answer: (m: Sent, i: number) => unknown = () => ({ ok: true })) => {
  const sent: Sent[] = [];
  const hub = { send: jest.fn(async (m: Sent) => { sent.push(m); return answer(m, sent.length - 1); }), channelMode: () => 'mock' };
  return { hub, sent };
};

/** The comms owner's answer for a subject without a stored PUSH row (enabled, no own quiet hours): the facts these specs had with the old `notificationPreference: null` stub. */
const DEFAULT_PREFS = new NotificationPreferenceReads({ getPreferences: async () => ({ items: [{ channel: 'PUSH', enabled: true, quietStart: null, quietEnd: null, source: 'DEFAULT' }], asOf: '2026-12-27T12:00:00.000Z' }) } as never);

describe('LOCAL golden: link-notification (PUSH_PASSPORT_LINK, site 1)', () => {
  const REF = 'li_AAAAAAAAAAAAAAAAAAAAAA';
  const at = new Date('2026-12-27T12:00:00Z');
  const intent = (kind: string) => ({ id: 'int1', refHash: refHash(REF), state: 'ISSUED', kind, objectRef: 'obj1', subjectSub: 'sub-1', expiresAt: new Date('2027-01-20T00:00:00Z') });
  const registryFor = (devices: { id: string; token: string }[]) => new CommsDeviceRegistry({
    devicesByIds: async ({ sub, ids }: { sub: string; ids: string[] }) => ({ items: devices.filter((d) => ids.includes(d.id)).map((d) => ({ id: d.id, platform: 'IOS', token: d.token, appVersion: null, locale: null, createdAt: new Date().toISOString(), lastSeenAt: '2027-03-10T11:00:00.000Z' })), asOf: 'x' }),
    revokeDevice: async () => ({ revoked: true, asOf: 'x' }),
  } as never);
  const build = (kind: string, devices: { id: string; token: string }[]) => {
    const dedupe = { findUnique: jest.fn(async () => null), create: jest.fn(async () => ({})), upsert: jest.fn(async () => ({})), updateMany: jest.fn(async () => ({ count: 1 })) };
    const prisma = {
      passportV3LinkIntent: { findUnique: async () => intent(kind) },
      notificationPreference: { findUnique: async () => null },
      passportV3PushBinding: { findMany: async () => devices.map((d) => ({ deviceTokenId: d.id })) },
      passportV3NotifyDedupe: dedupe,
    };
    const { hub, sent } = hubOf();
    return { svc: new LinkNotificationService(prisma as never, hub as never, DEFAULT_PREFS, undefined, registryFor(devices) as never), hub, sent };
  };
  const prev = process.env.KX_PASSPORT_V3_G4_PUSH_DISPATCH;
  beforeEach(() => { process.env.KX_PASSPORT_V3_G4_PUSH_DISPATCH = 'true'; });
  afterEach(() => { if (prev === undefined) delete process.env.KX_PASSPORT_V3_G4_PUSH_DISPATCH; else process.env.KX_PASSPORT_V3_G4_PUSH_DISPATCH = prev; });

  it('hands the hub one PUSH object per device: neutral payload, collapseId in data, TRANSACTIONAL for an UPDATE kind, no market', async () => {
    const { svc, sent } = build('PHARMACY_RECEIPT', [{ id: 'd1', token: 'tok-1' }, { id: 'd2', token: 'tok-2' }]);
    const r = await svc.plan({ sub: 'sub-1', ref: REF, locale: 'en', at }, at);
    const p = buildLockScreenPayload('PHARMACY_RECEIPT', 'en', REF);
    expect(r.deliveries).toBe(2);
    expect(sent).toEqual(['tok-1', 'tok-2'].map((to) => ({
      channel: 'PUSH', sub: 'sub-1', to, templateId: p.templateId, locale: 'en', body: p.body, subject: p.title,
      data: { i: REF, v: 1, collapseId: p.collapseId }, messageClass: 'TRANSACTIONAL',
    })));
    expect(Object.keys(sent[0]!)).not.toContain('market');
  });

  it('uses REMINDER for a REMINDER kind and maps an unreviewed locale (fr) to en', async () => {
    const { svc, sent } = build('CLINIC_APPOINTMENT', [{ id: 'd1', token: 'tok-1' }]);
    await svc.plan({ sub: 'sub-1', ref: REF, locale: 'fr', at }, at);
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ channel: 'PUSH', locale: 'en', messageClass: 'REMINDER' });
  });

  it('G2: counts every device as a delivery even when the hub refuses (today\'s behaviour, to stay identical)', async () => {
    const dedupe = { findUnique: async () => null, create: async () => ({}), upsert: async () => ({}), updateMany: async () => ({ count: 1 }) };
    const prisma = {
      passportV3LinkIntent: { findUnique: async () => intent('PHARMACY_RECEIPT') }, notificationPreference: { findUnique: async () => null },
      passportV3PushBinding: { findMany: async () => [{ deviceTokenId: 'd1' }, { deviceTokenId: 'd2' }] }, passportV3NotifyDedupe: dedupe,
      deviceToken: { findMany: async () => [{ id: 'd1', token: 'tok-1' }, { id: 'd2', token: 'tok-2' }] },
    };
    const { hub, sent } = hubOf(() => ({ ok: false }));
    const r = await new LinkNotificationService(prisma as never, hub as never, DEFAULT_PREFS, undefined, registryFor([{ id: 'd1', token: 'tok-1' }, { id: 'd2', token: 'tok-2' }]) as never).plan({ sub: 'sub-1', ref: REF, locale: 'en', at }, at);
    expect(sent).toHaveLength(2);
    expect(r.deliveries).toBe(2);
  });

  it('sends nothing while dispatch is off (the default)', async () => {
    process.env.KX_PASSPORT_V3_G4_PUSH_DISPATCH = 'false';
    const { svc, hub } = build('PHARMACY_RECEIPT', [{ id: 'd1', token: 'tok-1' }]);
    const r = await svc.plan({ sub: 'sub-1', ref: REF, locale: 'en', at }, at);
    expect(r.deliveries).toBe(0);
    expect(hub.send).not.toHaveBeenCalled();
  });
});

describe('LOCAL golden: availability launch notices (AVAILABILITY_NOTICE, site 2)', () => {
  const rows = [
    { id: 'l1', contactKind: 'EMAIL', contactEnc: encryptField('a@example.com'), locale: 'en' },
    { id: 'l2', contactKind: 'PHONE', contactEnc: encryptField('+201000000001'), locale: 'ar' },
    { id: 'l3', contactKind: 'EMAIL', contactEnc: encryptField('c@example.com'), locale: 'ar' },
  ];
  const build = (answer: (m: Sent, i: number) => unknown) => {
    const updates: { where: unknown; data: { notifiedAt: Date } }[] = [];
    const prisma = { launchInterest: { findMany: async () => rows, update: async (a: never) => { updates.push(a); return {}; } } };
    const { hub, sent } = hubOf(answer);
    const svc = new AvailabilityService(prisma as never, {} as never, {} as never, {} as never, hub as never);
    jest.spyOn(svc, 'decide').mockResolvedValue({ bookingOpen: true, state: 'LIVE' } as never);
    const audits: unknown[][] = [];
    (svc as unknown as { audit: (...a: unknown[]) => Promise<void> }).audit = async (...a) => { audits.push(a); };
    return { svc, sent, updates, audits };
  };

  it('hands the hub exactly the message built today, marks notifiedAt only for accepted sends, counts failures', async () => {
    const { svc, sent, updates, audits } = build((_m, i) => (i === 1 ? { ok: false } : { ok: true }));
    const r = await svc.sendLaunchNotices('actor-1', 'eg', { dryRun: false });
    expect(sent).toEqual([
      { channel: 'EMAIL', to: 'a@example.com', templateId: 'launch_notice_v1_proposed', locale: 'en', body: LAUNCH_NOTICE_PROPOSED.en, subject: 'Kiorly', market: 'EG', messageClass: 'TRANSACTIONAL' },
      { channel: 'SMS', to: '+201000000001', templateId: 'launch_notice_v1_proposed', locale: 'ar', body: LAUNCH_NOTICE_PROPOSED.ar, subject: 'Kiorly', market: 'EG', messageClass: 'TRANSACTIONAL' },
      { channel: 'EMAIL', to: 'c@example.com', templateId: 'launch_notice_v1_proposed', locale: 'ar', body: LAUNCH_NOTICE_PROPOSED.ar, subject: 'Kiorly', market: 'EG', messageClass: 'TRANSACTIONAL' },
    ]);
    expect(r).toEqual({ dryRun: false, sent: 2, failed: 1, messageClass: 'TRANSACTIONAL', wording: 'PROPOSED' });
    expect(updates.map((u) => (u.where as { id: string }).id)).toEqual(['l1', 'l3']);
    expect(audits).toEqual([['actor-1', 'availability.launch_notices', 'EG', { service: 'any', messageClass: 'TRANSACTIONAL', sent: 2, failed: 1 }]]);
  });

  it('treats a throwing hub as failed (no notifiedAt) and passes MARKETING through unchanged', async () => {
    const { svc, sent, updates } = build(() => { throw new Error('boom'); });
    const r = await svc.sendLaunchNotices('actor-1', 'EG', { dryRun: false, messageClass: 'MARKETING' });
    expect(r).toMatchObject({ sent: 0, failed: 3, messageClass: 'MARKETING' });
    expect(updates).toHaveLength(0);
    expect(sent.every((m) => m.messageClass === 'MARKETING')).toBe(true);
  });

  it('G3: only an explicit ok:false is a failure; a reply without ok (or a queued-style reply) counts as sent and sets notifiedAt', async () => {
    const { svc, updates } = build((_m, i) => (i === 0 ? {} : i === 1 ? { status: 'QUEUED' } : { ok: false }));
    const r = await svc.sendLaunchNotices('actor-1', 'EG', { dryRun: false });
    expect(r).toMatchObject({ sent: 2, failed: 1 });
    expect(updates.map((u) => (u.where as { id: string }).id)).toEqual(['l1', 'l2']);
  });

  it('a dry run (the default) never calls the hub', async () => {
    const { svc, sent } = build(() => ({ ok: true }));
    expect(await svc.sendLaunchNotices('actor-1', 'EG')).toMatchObject({ dryRun: true, wouldSend: 3 });
    expect(sent).toHaveLength(0);
  });
});

describe('LOCAL golden: lead-notifier (LEAD_ACK_AND_TEAM_NOTICE, sites 3 to 6)', () => {
  const cfg = { notifications: { applicantAck: true, teamAlert: true } } as never;
  const build = (staff: unknown[], answer?: (m: Sent, i: number) => unknown) => {
    const events: { data: { leadId: string; kind: string; actor: string; data: unknown } }[] = [];
    const prisma = {
      opsStaffContact: { findMany: async () => staff, findFirst: async () => staff[0] ?? null },
      leadEvent: { create: async (a: never) => { events.push(a); return {}; } },
    };
    const { hub, sent } = hubOf(answer);
    return { n: new LeadNotifier(hub as never, prisma as never), sent, events };
  };
  const notice = { id: 'lead1', ref: 'KL-0001', providerType: 'CLINIC', mode: 'SELF', locale: 'ar' as const, email: 'applicant@example.com' };
  const staffEn = { sub: 'sub-en', email: 'en@example.com', locale: 'en' };
  const staffAr = { sub: 'sub-ar', email: 'ar@example.com', locale: 'ar' };

  it('site 3: applicant acknowledgement', async () => {
    const { n, sent, events } = build([]);
    const r = await n.onNewLead(notice, cfg);
    const m = ackMessage(notice);
    expect(sent[0]).toEqual({ channel: 'EMAIL', to: 'applicant@example.com', templateId: ACK_TEMPLATE_ID, locale: 'ar', subject: m.subject, body: m.body, messageClass: 'TRANSACTIONAL' });
    expect(r).toEqual({ ack: true, team: 0 });
    expect(events[0]!.data.data).toEqual({ to: 'applicant', channel: 'EMAIL', ok: true });
  });

  it('N1/G1 site 3: a refused acknowledgement gives ack false and an audit line with ok false', async () => {
    const { n, events } = build([], () => ({ ok: false }));
    expect(await n.onNewLead(notice, cfg)).toEqual({ ack: false, team: 0 });
    expect(events[0]!.data.data).toEqual({ to: 'applicant', channel: 'EMAIL', ok: false });
  });

  it('site 4: team alert, one message per opted-in staff member, counted only when ok', async () => {
    const { n, sent, events } = build([staffEn, staffAr], (_m, i) => (i === 1 ? { ok: false } : { ok: true }));
    const r = await n.onNewLead({ ...notice, email: undefined }, cfg);
    expect(sent).toEqual([
      { channel: 'EMAIL', to: 'en@example.com', sub: 'sub-en', templateId: TEAM_TEMPLATE_ID, locale: 'en', messageClass: 'TRANSACTIONAL', subject: 'New join request KL-0001', body: 'New join request KL-0001 (CLINIC, SELF). Open the admin console, Join requests.' },
      { channel: 'EMAIL', to: 'ar@example.com', sub: 'sub-ar', templateId: TEAM_TEMPLATE_ID, locale: 'ar', messageClass: 'TRANSACTIONAL', subject: 'طلب انضمام جديد KL-0001', body: 'طلب انضمام جديد KL-0001 (CLINIC، SELF). افتح لوحة الإدارة، طلبات الانضمام.' },
    ]);
    expect(r).toEqual({ ack: false, team: 1 });
    expect(events.map((e) => e.data.data)).toEqual([{ to: 'team', channel: 'EMAIL', sent: 1 }]);
  });

  it('never throws and returns zero when the hub throws', async () => {
    const { n } = build([staffEn], () => { throw new Error('hub down'); });
    await expect(n.onNewLead(notice, cfg)).resolves.toEqual({ ack: false, team: 0 });
  });

  it('site 5: onboarding assignee, English and Arabic wording', async () => {
    const a = { leadId: 'lead1', requestId: 'req1', ref: 'KL-0001', assigneeSub: 'sub-en', providerType: 'CLINIC', mode: 'SELF' };
    const en = build([staffEn]);
    expect(await en.n.onOnboardingAssigned(a)).toEqual({ sent: true });
    expect(en.sent).toEqual([{ channel: 'EMAIL', to: 'en@example.com', sub: 'sub-en', templateId: ONBOARDING_ASSIGNED_TEMPLATE_ID, locale: 'en', messageClass: 'TRANSACTIONAL', subject: 'Onboarding request assigned to you KL-0001', body: 'Join request KL-0001 (CLINIC, SELF) has an onboarding draft assigned to you. Open the admin console, Join requests.' }]);
    expect(en.events[0]!.data.data).toEqual({ to: 'assignee', channel: 'EMAIL', sent: 1, requestId: 'req1' });
    const ar = build([staffAr]);
    await ar.n.onOnboardingAssigned(a);
    expect(ar.sent[0]).toMatchObject({ locale: 'ar', subject: 'طلب انضمام مسند إليك KL-0001' });
  });

  it('G1 site 5: a refused assignee e-mail gives sent false and an audit line with sent 0', async () => {
    const { n, events } = build([staffEn], () => ({ ok: false }));
    expect(await n.onOnboardingAssigned({ leadId: 'lead1', requestId: 'req1', ref: 'KL-0001', assigneeSub: 'sub-en', providerType: 'CLINIC', mode: 'SELF' })).toEqual({ sent: false });
    expect(events[0]!.data.data).toEqual({ to: 'assignee', channel: 'EMAIL', sent: 0, requestId: 'req1' });
  });

  it('site 5: no opted-in staff means no send and a no_opt_in event', async () => {
    const { n, sent, events } = build([]);
    expect(await n.onOnboardingAssigned({ leadId: 'lead1', requestId: 'req1', ref: 'KL-0001', assigneeSub: 'x', providerType: 'CLINIC', mode: 'SELF' })).toEqual({ sent: false });
    expect(sent).toHaveLength(0);
    expect(events[0]!.data.data).toEqual({ to: 'assignee', channel: 'EMAIL', sent: 0, reason: 'no_opt_in' });
  });

  it('site 6: reminder and escalation, skips recipients without an address, always writes the REMINDER line', async () => {
    const since = new Date('2026-12-26T00:00:00Z');
    const base = { leadId: 'lead1', ref: 'KL-0001', providerType: 'CLINIC', mode: 'SELF', since };
    const rem = build([]);
    const to = [{ sub: 'sub-en', email: 'en@example.com', locale: 'en' }, { sub: 'sub-none', email: null, locale: 'en' }];
    expect(await rem.n.onLeadReminder({ ...base, level: 'REMIND', target: 'owner' }, to)).toEqual({ sent: 1 });
    expect(rem.sent).toEqual([{ channel: 'EMAIL', to: 'en@example.com', sub: 'sub-en', templateId: REMINDER_TEMPLATE_ID, locale: 'en', messageClass: 'TRANSACTIONAL', subject: 'Reminder: new join request KL-0001', body: 'Join request KL-0001 (CLINIC, SELF) is still new and untouched. Open the admin console, Join requests.' }]);
    expect(rem.events[0]!.data).toMatchObject({ kind: 'REMINDER', data: { level: 'REMIND', target: 'owner', recipients: 2, sent: 1, since: since.toISOString() } });
    const esc = build([]);
    await esc.n.onLeadReminder({ ...base, level: 'ESCALATE', target: 'super_admins' }, [{ sub: 'sub-ar', email: 'ar@example.com', locale: 'ar' }]);
    const arBody = 'طلب الانضمام KL-0001 (CLINIC، SELF) ما زال جديدا دون أي إجراء. افتح لوحة الإدارة، طلبات الانضمام.';
    expect(esc.sent).toEqual([{ channel: 'EMAIL', to: 'ar@example.com', sub: 'sub-ar', templateId: ESCALATION_TEMPLATE_ID, locale: 'ar', messageClass: 'TRANSACTIONAL', subject: 'طلب انضمام لم يُعالج KL-0001', body: arBody }]);
    const escEn = build([]);
    await escEn.n.onLeadReminder({ ...base, level: 'ESCALATE', target: 'super_admins_unassigned' }, [{ sub: 'sub-en', email: 'en@example.com', locale: 'en' }]);
    expect(escEn.sent).toEqual([{ channel: 'EMAIL', to: 'en@example.com', sub: 'sub-en', templateId: ESCALATION_TEMPLATE_ID, locale: 'en', messageClass: 'TRANSACTIONAL', subject: 'Join request still untouched KL-0001', body: 'Join request KL-0001 (CLINIC, SELF) is still new and nobody has touched it. Open the admin console, Join requests.' }]);
    const remAr = build([]);
    await remAr.n.onLeadReminder({ ...base, level: 'REMIND', target: 'owner' }, [{ sub: 'sub-ar', email: 'ar@example.com', locale: 'ar' }]);
    expect(remAr.sent).toEqual([{ channel: 'EMAIL', to: 'ar@example.com', sub: 'sub-ar', templateId: REMINDER_TEMPLATE_ID, locale: 'ar', messageClass: 'TRANSACTIONAL', subject: 'تذكير: طلب انضمام جديد KL-0001', body: arBody }]);
    const refused = build([], () => ({ ok: false }));
    expect(await refused.n.onLeadReminder({ ...base, level: 'REMIND', target: 'owner' }, to)).toEqual({ sent: 0 });
    expect(refused.events[0]!.data.data).toMatchObject({ recipients: 2, sent: 0 });
    const none = build([]);
    expect(await none.n.onLeadReminder({ ...base, level: 'REMIND', target: 'owner' }, [])).toEqual({ sent: 0 });
    expect(none.events).toHaveLength(1);
  });
});

describe('LOCAL golden: assistant cost alert (AI_COST_ALERT, sites 7 and 8)', () => {
  const prevE = process.env.COST_CAP_ALERT_EMAILS; const prevP = process.env.COST_CAP_ALERT_PHONES;
  afterEach(() => {
    if (prevE === undefined) delete process.env.COST_CAP_ALERT_EMAILS; else process.env.COST_CAP_ALERT_EMAILS = prevE;
    if (prevP === undefined) delete process.env.COST_CAP_ALERT_PHONES; else process.env.COST_CAP_ALERT_PHONES = prevP;
  });
  const run = async (answer?: (m: Sent, i: number) => unknown, market = 'EG') => {
    const { hub, sent } = hubOf(answer);
    const svc = new AssistantCostService({} as never, { record: async () => undefined } as never, hub as never);
    await (svc as unknown as { notify: (o: unknown) => Promise<void> }).notify({ kind: 'WARN', market, costMinor: 800_000, capMinor: 1_000_000 });
    return sent;
  };
  const copy = (market = 'EG') => {
    const o = { kind: 'WARN' as const, market, costMinor: 800_000, capMinor: 1_000_000 };
    const en = alertCopy({ ...o, locale: 'en' }); const ar = alertCopy({ ...o, locale: 'ar' });
    const body = `${en.body}\n\n---\n${ar.body}`;
    return { en, body, subject: `${en.subject} | ${ar.subject}` };
  };

  it('site 7: one SECURITY e-mail per address with the bilingual subject and body', async () => {
    process.env.COST_CAP_ALERT_EMAILS = 'ops@example.com, cfo@example.com'; delete process.env.COST_CAP_ALERT_PHONES;
    const sent = await run(); const c = copy();
    expect(sent).toEqual(['ops@example.com', 'cfo@example.com'].map((to) => ({ channel: 'EMAIL', to, templateId: c.en.templateId, locale: 'en', subject: c.subject, body: c.body, market: 'EG', messageClass: 'SECURITY' })));
  });

  it('site 8: SMS then WhatsApp per phone, body cut to 900, no subject, SECURITY', async () => {
    delete process.env.COST_CAP_ALERT_EMAILS; process.env.COST_CAP_ALERT_PHONES = '+201000000001,+971500000002';
    const sent = await run(); const c = copy();
    const expected = ['+201000000001', '+971500000002'].flatMap((to) => ['SMS', 'WHATSAPP'].map((channel) => ({ channel, to, templateId: c.en.templateId, locale: 'en', body: c.body.slice(0, 900), market: 'EG', messageClass: 'SECURITY' })));
    expect(sent).toEqual(expected);
  });

  it('N3 site 8: a body over 900 characters is cut to exactly 900 for SMS and WhatsApp, the e-mail body stays whole', async () => {
    const market = `EG${'X'.repeat(600)}`;
    process.env.COST_CAP_ALERT_EMAILS = 'ops@example.com'; process.env.COST_CAP_ALERT_PHONES = '+201000000001';
    const sent = await run(undefined, market); const c = copy(market);
    expect(c.body.length).toBeGreaterThan(900);
    expect(sent[0]).toMatchObject({ channel: 'EMAIL', body: c.body });
    expect(sent.slice(1).map((m) => [m.channel, (m.body as string).length, m.body])).toEqual([['SMS', 900, c.body.slice(0, 900)], ['WHATSAPP', 900, c.body.slice(0, 900)]]);
  });

  it('a failing send is logged and never rejects; with no recipients nothing is sent', async () => {
    process.env.COST_CAP_ALERT_EMAILS = 'ops@example.com'; process.env.COST_CAP_ALERT_PHONES = '+201000000001';
    await expect(run(() => { throw new Error('provider down'); })).resolves.toHaveLength(3);
    delete process.env.COST_CAP_ALERT_EMAILS; delete process.env.COST_CAP_ALERT_PHONES;
    expect(await run()).toHaveLength(0);
  });
});
