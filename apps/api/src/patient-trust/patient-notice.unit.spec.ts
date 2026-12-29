import { FORBIDDEN_NOTICE_PATTERNS, NOTICE_CATALOGUE, NOTICE_KINDS, NOTICE_PURPOSES, PURPOSE_DEFAULT_ON } from './patient-notice.catalogue';
import { NOTICE_LIMITS, capDecision, outerChannels, purposeEnabled } from './patient-notice.policy';
import { PATIENT_NOTICE_COPY, PATIENT_NOTICE_TEMPLATES } from './patient-notice.templates';
import { PatientNoticeService } from './patient-notice.service';

describe('patient notice catalogue (V7-I s14)', () => {
  it('has the nine required notices, each with ar en fr es text and no placeholder, name, date, amount or emoji', () => {
    expect(NOTICE_KINDS).toHaveLength(9);
    for (const k of NOTICE_KINDS) {
      const d = NOTICE_CATALOGUE[k];
      for (const l of ['en', 'ar', 'fr', 'es'] as const) {
        expect(d[l].length).toBeGreaterThan(10);
        expect(d[l]).not.toMatch(/[{}]|\d/); // no parameter, no digit: nothing private can ride in the text
        for (const re of FORBIDDEN_NOTICE_PATTERNS) expect({ k, l, hit: re.test(d[l]) }).toEqual({ k, l, hit: false });
      }
    }
  });
  it('every purpose is covered by a notice and AREA_AVAILABILITY is the only opt-in purpose', () => {
    const used = new Set(NOTICE_KINDS.map((k) => NOTICE_CATALOGUE[k].purpose));
    expect([...NOTICE_PURPOSES].every((p) => used.has(p))).toBe(true);
    expect(NOTICE_PURPOSES.filter((p) => !PURPOSE_DEFAULT_ON[p])).toEqual(['AREA_AVAILABILITY']);
  });
  it('the forbidden-word guard really catches guilt, urgency and diagnostic copy', () => {
    for (const bad of ['Urgent: your test result is positive', 'Last chance, act now', 'You forgot your visit', 'نتيجة التحليل عاجل', 'Your cancer test is ready', 'Hello 😀'])
      expect(FORBIDDEN_NOTICE_PATTERNS.some((re) => re.test(bad))).toBe(true);
  });
  it('registers as engagement templates with fr and es copy and no template parameters', () => {
    for (const k of NOTICE_KINDS) {
      expect(PATIENT_NOTICE_TEMPLATES[k].templateId).toBe(`TODO_NEEDS_HUMAN_${k.toLowerCase()}`);
      expect(PATIENT_NOTICE_COPY[k]).toEqual({ fr: NOTICE_CATALOGUE[k].fr, es: NOTICE_CATALOGUE[k].es });
    }
  });
});

describe('patient notice policy', () => {
  it('rate limits bursts for every purpose, caps day and week for non-account purposes only', () => {
    expect(capDecision({ day: 0, week: 0, burst: NOTICE_LIMITS.burstPer10Min }, 'ACCOUNT')).toBe('RATE_LIMIT');
    expect(capDecision({ day: 99, week: 99, burst: 0 }, 'ACCOUNT')).toBe('OK');
    expect(capDecision({ day: NOTICE_LIMITS.perDay, week: 0, burst: 0 }, 'RESULTS')).toBe('CAP_DAY');
    expect(capDecision({ day: 0, week: NOTICE_LIMITS.perWeek, burst: 0 }, 'BOOKINGS')).toBe('CAP_WEEK');
    expect(capDecision({ day: 1, week: 1, burst: 1 }, 'DOCUMENTS')).toBe('OK');
  });
  it('purpose defaults: on except area availability; account cannot be off even if a row says so', () => {
    expect(purposeEnabled('RESULTS', undefined)).toBe(true);
    expect(purposeEnabled('AREA_AVAILABILITY', undefined)).toBe(false);
    expect(purposeEnabled('AREA_AVAILABILITY', true)).toBe(true);
    expect(purposeEnabled('SHARING', false)).toBe(false);
    expect(purposeEnabled('ACCOUNT', false)).toBe(true);
  });
  it('picks push, else e-mail, else the in-app inbox only (an unavailable channel never invents another)', () => {
    expect(outerChannels({ hasPushDevice: true, hasEmail: true })).toEqual(['PUSH']);
    expect(outerChannels({ hasPushDevice: false, hasEmail: true })).toEqual(['EMAIL']);
    expect(outerChannels({ hasPushDevice: false, hasEmail: false })).toEqual([]);
  });
});

/** Minimal in-memory stand-ins: the notice service talks to Prisma and the engagement queue only through these calls. */
function harness() {
  const msgs: Array<{ id: string; sub: string; channel: string; templateId: string; dedupeKey: string; status: string; params: Record<string, unknown>; createdAt: Date }> = [];
  const prefs = new Map<string, boolean>(); const events: unknown[] = [];
  const share = { revoked: false, expires: new Date(Date.now() + 86400_000) };
  const family = { status: 'ACTIVE' };
  let devices: unknown[] = []; let email: string | null = null;
  const prisma: any = {
    patientNoticePreference: {
      findMany: async ({ where }: any) => [...prefs].filter(([k]) => k.startsWith(`${where.sub}|`)).map(([k, enabled]) => ({ purpose: k.split('|')[1], enabled })),
      upsert: async ({ create }: any) => { prefs.set(`${create.sub}|${create.purpose}`, create.enabled); },
    },
    patientNoticePreferenceEvent: { create: async ({ data }: any) => { events.push(data); } },
    recordShareGrant: { findUnique: async () => ({ id: 'g1', ownerSub: 'owner', recipientKind: 'PERSON', recipientRef: 'rcpt', revokedAt: share.revoked ? new Date() : null, expiresAt: share.expires }) },
    careFamilyGrant: { findUnique: async () => ({ id: 'f1', ownerSub: 'owner', memberSub: 'member', status: family.status, expiresAt: new Date(Date.now() + 86400_000) }) },
  };
  const guards: Array<(m: any) => Promise<string | null>> = [];
  const engagement: any = {
    registerDeliveryGuard: (g: any) => guards.push(g),
    listDevices: async () => devices,
    notify: async (sub: string, o: any) => {
      const ids: string[] = [];
      for (const channel of o.channels) {
        const dedupeKey = `${o.dedupeKey}:${channel}`;
        if (msgs.some((m) => m.dedupeKey === dedupeKey)) continue; // the real notify() dedupes the same way
        const id = `m${msgs.length + 1}`;
        msgs.push({ id, sub, channel, templateId: PATIENT_NOTICE_TEMPLATES[o.kind as keyof typeof PATIENT_NOTICE_TEMPLATES].templateId, dedupeKey, status: 'SCHEDULED', params: { kind: o.kind, ...o.params }, createdAt: new Date() });
        ids.push(id);
      }
      return ids;
    },
  };
  const profiles: any = { profileFacts: async () => ({ exists: true, live: true, hasPhone: false, hasEmail: !!email }) }; // P12-11b-mp: N1 hasEmail, the address never reaches this service
  // W1 slice 3: Message rows are read/written through the comms owner port wrapper, backed here by the same in-memory rows.
  const viewOf = (m: (typeof msgs)[number] | undefined) => m ? { id: m.id, status: m.status, channel: m.channel, templateId: m.templateId, createdAt: new Date(m.createdAt).toISOString(), sentAt: null, noticeParams: m.params } : null;
  const messages: any = {
    counts: jest.fn(async (sub: string, o: { windowsMs: number[]; templateIds: string[] }) => o.windowsMs.map((w) => msgs.filter((m) => m.sub === sub && m.channel !== 'INAPP' && o.templateIds.includes(m.templateId) && ['SENT', 'SCHEDULED'].includes(m.status) && new Date(m.createdAt).getTime() >= Date.now() - w).length)),
    byDedupeKey: jest.fn(async (sub: string, dedupeKey: string) => viewOf(msgs.find((m) => m.sub === sub && m.dedupeKey === dedupeKey))),
    byId: jest.fn(async (sub: string, id: string) => viewOf(msgs.find((m) => m.sub === sub && m.id === id))),
    byPrefix: jest.fn(async () => []),
    markRead: jest.fn(async (sub: string, id: string) => { const m = msgs.find((x) => x.sub === sub && x.id === id); if (m) (m as { readAt?: Date }).readAt = new Date(); }),
    requeueFailed: jest.fn(async () => ({ retried: 0, delivered: 0 })),
  };
  const svc = new PatientNoticeService(prisma, engagement, profiles, messages);
  svc.onModuleInit();
  /** what EngagementService.deliver() does first: run every guard on the queued row */
  const deliver = async (id: string) => { const m = msgs.find((x) => x.id === id)!; for (const g of guards) { const why = await g(m); if (why) { m.status = 'SKIPPED_WITHDRAWN'; return why; } } m.status = 'SENT'; return null; };
  return { svc, msgs, prefs, events, share, family, messages, deliver, setDevices: (d: unknown[]) => { devices = d; }, setEmail: (e: string | null) => { email = e; } };
}

describe('PatientNoticeService (V7-I s14)', () => {
  it('a duplicate event is one notice', async () => {
    const h = harness();
    expect((await h.svc.send('p1', 'PN_BOOKING_CONFIRMATION', { refId: 'b1', eventKey: 'booking:b1:v1' })).status).toBe('QUEUED');
    expect((await h.svc.send('p1', 'PN_BOOKING_CONFIRMATION', { refId: 'b1', eventKey: 'booking:b1:v1' })).status).toBe('DUPLICATE');
    expect(h.msgs.filter((m) => m.channel === 'INAPP')).toHaveLength(1);
    // a genuinely new event (another version) is a new notice
    expect((await h.svc.send('p1', 'PN_BOOKING_CONFIRMATION', { refId: 'b1', eventKey: 'booking:b1:v2' })).status).toBe('QUEUED');
  });
  it('an unavailable channel never loses the notice: the in-app item is still created and the reason is reported', async () => {
    const h = harness(); // no device, no e-mail
    const r = await h.svc.send('p1', 'PN_RESULT_AVAILABLE', { refId: 'r1', eventKey: 'res:r1' });
    expect(r).toMatchObject({ status: 'QUEUED', channels: ['INAPP'], outerSkipped: 'NO_CHANNEL' });
    h.setDevices([{ id: 'd1' }]);
    const r2 = await h.svc.send('p1', 'PN_RESULT_AVAILABLE', { refId: 'r2', eventKey: 'res:r2' });
    expect(r2).toMatchObject({ channels: ['INAPP', 'PUSH'], outerSkipped: null });
  });
  it('a purpose turned off sends nothing at all, and opt-in area availability sends only after opt-in', async () => {
    const h = harness();
    expect((await h.svc.send('p1', 'PN_AREA_AVAILABLE', { refId: 'a1', eventKey: 'area:1' })).status).toBe('SKIPPED_PREFERENCE');
    await h.svc.setPreference('p1', 'AREA_AVAILABILITY', true);
    expect((await h.svc.send('p1', 'PN_AREA_AVAILABLE', { refId: 'a1', eventKey: 'area:1' })).status).toBe('QUEUED');
    await h.svc.setPreference('p1', 'DOCUMENTS', false);
    expect((await h.svc.send('p1', 'PN_DOCUMENT_SAVED', { refId: 'd1', eventKey: 'doc:1' })).status).toBe('SKIPPED_PREFERENCE');
    expect(h.events).toHaveLength(2); // every change is recorded
  });
  it('account notices cannot be turned off and unknown purposes are refused', async () => {
    const h = harness();
    await expect(h.svc.setPreference('p1', 'ACCOUNT', false)).rejects.toMatchObject({ status: 422 });
    await expect(h.svc.setPreference('p1', 'NOPE', true)).rejects.toMatchObject({ status: 422 });
  });
  it('caps outer channels after the day limit but keeps the in-app item', async () => {
    const h = harness(); h.setDevices([{ id: 'd' }]);
    for (let i = 0; i < NOTICE_LIMITS.perDay; i++) {
      await h.svc.send('p1', 'PN_DOCUMENT_SAVED', { refId: `d${i}`, eventKey: `doc:${i}` });
      for (const m of h.msgs) m.createdAt = new Date(Date.now() - 20 * 60_000); // outside the 10-minute burst window, inside the day
    }
    const r = await h.svc.send('p1', 'PN_DOCUMENT_SAVED', { refId: 'dx', eventKey: 'doc:x' });
    expect(r).toMatchObject({ status: 'QUEUED', channels: ['INAPP'], outerSkipped: 'CAP_DAY' });
  });
  it('rate limits a burst', async () => {
    const h = harness(); h.setDevices([{ id: 'd' }]);
    for (let i = 0; i < NOTICE_LIMITS.burstPer10Min; i++) await h.svc.send('p1', 'PN_BOOKING_CONFIRMATION', { refId: `b${i}`, eventKey: `b:${i}` });
    expect(await h.svc.send('p1', 'PN_BOOKING_CONFIRMATION', { refId: 'bz', eventKey: 'b:z' })).toMatchObject({ outerSkipped: 'RATE_LIMIT', channels: ['INAPP'] });
  });
  it('withdrawal is checked again immediately before delivery: a preference turned off while the message waited stops it', async () => {
    const h = harness(); h.setDevices([{ id: 'd' }]);
    const r = await h.svc.send('p1', 'PN_UPCOMING_APPOINTMENT', { refId: 'b1', eventKey: 'rem:b1', scheduledFor: new Date(Date.now() + 3600_000) });
    expect(r.status).toBe('QUEUED');
    await h.svc.setPreference('p1', 'REMINDERS', false);
    for (const m of h.msgs) expect(await h.deliver(m.id)).toBe('PURPOSE_WITHDRAWN');
    expect(h.msgs.every((m) => m.status === 'SKIPPED_WITHDRAWN')).toBe(true);
  });
  it('a share revoked or expired before delivery stops the share-request notice and the record no longer opens', async () => {
    const h = harness(); h.setDevices([{ id: 'd' }]);
    const r = await h.svc.send('rcpt', 'PN_SHARE_REQUEST', { refId: 'g1', eventKey: 'share:g1' });
    expect(r.status).toBe('QUEUED');
    const first = h.msgs[0];
    expect(await h.svc.resolve('rcpt', first.id)).toMatchObject({ route: '/sharing/requests', ref: 'g1' });
    h.share.revoked = true;
    for (const m of h.msgs) expect(await h.deliver(m.id)).toBe('PERMISSION_CHANGED');
    await expect(h.svc.resolve('rcpt', first.id)).rejects.toMatchObject({ status: 403 });
    // and a new event for the same grant is refused up front
    expect((await h.svc.send('rcpt', 'PN_SHARE_REQUEST', { refId: 'g1', eventKey: 'share:g1:again' })).status).toBe('SKIPPED_PERMISSION');
  });
  it('a share that expires while the message waits is stopped', async () => {
    const h = harness(); h.setDevices([{ id: 'd' }]);
    await h.svc.send('owner', 'PN_EXPIRY', { refId: 'g1', eventKey: 'exp:g1' });
    h.share.expires = new Date(Date.now() - 1000);
    expect(await h.deliver(h.msgs[0].id)).toBe('PERMISSION_CHANGED');
  });
  it('changed family permissions: a revoked family grant stops the notice for the member and the owner', async () => {
    const h = harness();
    // family grants ride the SHARE_GRANT-like path through a probe a notice lane registers; the default family probe reads careFamilyGrant
    h.svc.registerProbe('SHARE_GRANT', (sub, id) => (h.svc as any).familyGrantActive(sub, id));
    expect((await h.svc.send('member', 'PN_SHARE_REQUEST', { refId: 'f1', eventKey: 'fam:1' })).status).toBe('QUEUED');
    h.family.status = 'REVOKED';
    expect(await h.deliver(h.msgs[0].id)).toBe('PERMISSION_CHANGED');
    expect((await h.svc.send('stranger', 'PN_SHARE_REQUEST', { refId: 'f1', eventKey: 'fam:2' })).status).toBe('SKIPPED_PERMISSION');
  });
  it('IR 1425Z follow-up: an id that cannot be a safe message id is a plain 404, never a port 503 (byId not called)', async () => {
    const h = harness(); await h.svc.send('p1', 'PN_DOCUMENT_SAVED', { refId: 'd1', eventKey: 'doc:bad' });
    for (const bad of ['bad id!', 'x'.repeat(121), '', '@bad']) {
      await expect(h.svc.resolve('p1', bad)).rejects.toMatchObject({ status: 404, code: 'NOTICE_NOT_FOUND' });
    }
    expect(h.messages.byId).not.toHaveBeenCalled();
  });
  it('a notice of another person cannot be opened', async () => {
    const h = harness(); await h.svc.send('p1', 'PN_DOCUMENT_SAVED', { refId: 'd1', eventKey: 'doc:1' });
    await expect(h.svc.resolve('p2', h.msgs[0].id)).rejects.toMatchObject({ status: 404 });
  });
  it('reads and writes every Message row through the comms owner port (W1 slice 3): counts, dedupe, resolve by id, readAt', async () => {
    const h = harness(); h.setDevices([{ id: 'd' }]);
    const r = await h.svc.send('p1', 'PN_BOOKING_CONFIRMATION', { refId: 'b1', eventKey: 'bk:1' });
    expect(r.status).toBe('QUEUED');
    expect(h.messages.counts).toHaveBeenCalledWith('p1', { windowsMs: [24 * 3600_000, 7 * 24 * 3600_000, 10 * 60_000], templateIds: expect.any(Array) });
    expect(h.messages.byDedupeKey).toHaveBeenCalledWith('p1', 'pn:PN_BOOKING_CONFIRMATION:p1:bk:1:INAPP');
    const first = h.msgs[0]!;
    await h.svc.resolve('p1', first.id);
    expect(h.messages.byId).toHaveBeenCalledWith('p1', first.id);
    expect(h.messages.markRead).toHaveBeenCalledWith('p1', first.id);
    expect((first as { readAt?: Date }).readAt).toBeInstanceOf(Date);
  });
  it('ignores messages that are not patient notices (the guard never touches other templates)', async () => {
    const h = harness();
    expect(await (h.svc as any).guard({ sub: 'p', channel: 'SMS', templateId: 'TODO_NEEDS_HUMAN_booking_confirmed', params: { kind: 'BOOKING_CONFIRMED' } })).toBeNull();
  });
});
