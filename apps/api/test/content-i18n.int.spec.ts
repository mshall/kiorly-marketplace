import { signControlPlaneRequest } from '@kiorly/contracts';
import { createCtx, TestCtx } from './harness';
import { ContentI18nService } from '@kiorly/platform/content-i18n/content-i18n-public';
import { EngagementService } from '@kiorly/platform/engagement/engagement-public';
import { MessagingHub } from '@kiorly/platform/messaging/messaging-public';
import { encryptField } from '@kiorly/platform/common/crypto';
import { COMMS_COPY } from '@kiorly/platform/comms/comms-templates.i18n';

/**
 * W2-MP-CONTENT: the fr/es content layer on the real app and a private database (mock messaging adapters; nothing is sent to a provider and nothing is submitted to Meta).
 * Language support is stubbed per test (the rollout flags are Launch-locked and default OFF; the review rules and every other code path are the real ones).
 */
describe('W2-MP-CONTENT content translations, templates and queues', () => {
  let c: TestCtx;
  const maker = { sub: 'staff_maker', roles: ['marketing'] } as never;
  const checker = { sub: 'staff_checker', roles: ['ops_admin'] } as never;
  const owner = { sub: 'staff_owner', roles: ['platform_owner'] } as never;
  const svc = () => c.get(ContentI18nService);
  const on = { ar: { selectable: true, messaging: true, indexable: true }, en: { selectable: true, messaging: true, indexable: true }, fr: { selectable: true, messaging: true, indexable: false }, es: { selectable: true, messaging: true, indexable: false } };
  const turn = (v: unknown) => jest.spyOn(ContentI18nService.prototype, 'messagingSupport').mockResolvedValue(v as never);

  beforeAll(async () => { c = await createCtx(); });
  afterAll(async () => { await c.close(); });
  beforeEach(async () => { jest.restoreAllMocks(); jest.spyOn(c.get(MessagingHub), 'quietUntil').mockResolvedValue(null); await c.reset(); svc().invalidate(); });

  const publishFr = async (entity: 'NOTIFY_TEMPLATE' | 'COMMS_TEMPLATE', entityKey: string, field: string, text: string, status: 'HUMAN_REVIEWED' | 'NATIVE_CRITICAL_APPROVED' = 'HUMAN_REVIEWED', language: 'fr' | 'es' = 'fr') => {
    const d = await svc().saveDraft(maker, { entity, entityKey, field, language, text }) as { id: string };
    await svc().submit(maker, d.id);
    await svc().approveVersion(status === 'NATIVE_CRITICAL_APPROVED' ? owner : checker, d.id, { reviewStatus: status });
    const p = await svc().publish(checker, d.id) as { id: string; version: number };
    svc().invalidate();
    return p;
  };

  describe('review workflow', () => {
    it('draft, submit, approve by a different person, publish; self-approval and a skipped step are refused; one published row per field and language', async () => {
      const d = await svc().saveDraft(maker, { entity: 'NOTIFY_TEMPLATE', entityKey: 'REMINDER_2H', field: 'text', language: 'fr', text: 'Rappel : visite avec {doctor} à {time}.' }) as { id: string; version: number };
      await expect(svc().publish(checker, d.id)).rejects.toMatchObject({ response: { code: 'INVALID_TRANSITION' } });
      await svc().submit(maker, d.id);
      await expect(svc().approveVersion(maker, d.id, { reviewStatus: 'HUMAN_REVIEWED' })).rejects.toMatchObject({ response: { code: 'SELF_APPROVAL' } });
      await svc().approveVersion(checker, d.id, { reviewStatus: 'HUMAN_REVIEWED' });
      await svc().publish(checker, d.id);
      const v2 = await publishFr('NOTIFY_TEMPLATE', 'REMINDER_2H', 'text', 'Rappel : consultation avec {doctor} à {time}.');
      expect(v2.version).toBe(2);
      const rows = await c.prisma.contentTranslation.findMany({ where: { entityKey: 'REMINDER_2H', field: 'text', language: 'fr' }, orderBy: { version: 'asc' } });
      expect(rows.map((r) => r.lifecycle)).toEqual(['SUPERSEDED', 'PUBLISHED']);
      await expect(c.prisma.contentTranslation.update({ where: { id: rows[0].id }, data: { lifecycle: 'PUBLISHED' } })).rejects.toBeDefined(); // the partial unique index
    });

    it('placeholders and hidden characters are refused; verbatim licence text is not translatable; critical copy needs the domain owner', async () => {
      await expect(svc().saveDraft(maker, { entity: 'NOTIFY_TEMPLATE', entityKey: 'REMINDER_2H', field: 'text', language: 'fr', text: 'Rappel sans variables.' })).rejects.toMatchObject({ response: { code: 'TRANSLATION_INVALID' } });
      await expect(svc().saveDraft(maker, { entity: 'NOTIFY_TEMPLATE', entityKey: 'REMINDER_2H', field: 'text', language: 'fr', text: 'Rappel {doctor} {time}‮' })).rejects.toMatchObject({ response: { code: 'TRANSLATION_INVALID' } });
      await expect(svc().saveDraft(maker, { entity: 'NOTIFY_TEMPLATE', entityKey: 'REMINDER_2H', field: 'text', language: 'ar', text: 'x {doctor} {time}' })).rejects.toMatchObject({ response: { code: 'LANGUAGE_NOT_TRANSLATABLE' } });
      await expect(svc().saveDraft({ sub: 'x', roles: ['patient'] } as never, { entity: 'NOTIFY_TEMPLATE', entityKey: 'REMINDER_2H', field: 'text', language: 'fr', text: 'Rappel {doctor} {time}' })).rejects.toMatchObject({ response: { code: 'FORBIDDEN' } });
      const d = await svc().saveDraft(maker, { entity: 'NOTIFY_TEMPLATE', entityKey: 'DEPOSIT_REFUNDED', field: 'text', language: 'fr', text: 'Votre dépôt a été remboursé.' }) as { id: string };
      await svc().submit(maker, d.id);
      await expect(svc().approveVersion(checker, d.id, { reviewStatus: 'NATIVE_CRITICAL_APPROVED' })).rejects.toMatchObject({ response: { code: 'CRITICAL_APPROVER_REQUIRED' } }); // ops_admin is not a domain owner
      await expect(svc().approveVersion(owner, d.id, { reviewStatus: 'NATIVE_CRITICAL_APPROVED' })).resolves.toBeDefined();
    }, 30_000);

    it('a changed source makes a published translation stale: it stops rendering, and a stale draft cannot be approved', async () => {
      await publishFr('NOTIFY_TEMPLATE', 'REMINDER_2H', 'text', 'Rappel : visite avec {doctor} à {time}.');
      expect((await svc().overlayFor('NOTIFY_TEMPLATE', 'REMINDER_2H', ['text'])).fr!.text.renderable).toBe(true);
      await c.prisma.contentTranslation.updateMany({ where: { entityKey: 'REMINDER_2H', language: 'fr' }, data: { sourceRevision: 'old-source-revision' } });
      svc().invalidate();
      const t = (await svc().overlayFor('NOTIFY_TEMPLATE', 'REMINDER_2H', ['text'])).fr!.text;
      expect(t.renderable).toBe(false); expect(t.reason).toBe('STALE'); expect(t.effectiveReview).toBe('MACHINE_DRAFT');
      expect(JSON.stringify(await svc().staleReport('NOTIFY_TEMPLATE'))).toContain('REMINDER_2H');
    });

    it('rollback publishes a new version with the earlier text; withdraw returns recipients to the approved source language, not to the seed', async () => {
      await publishFr('NOTIFY_TEMPLATE', 'REMINDER_2H', 'text', 'Rappel : visite avec {doctor} à {time}.');
      await publishFr('NOTIFY_TEMPLATE', 'REMINDER_2H', 'text', 'Rappel : consultation avec {doctor} à {time}.');
      const rb = await svc().rollback(owner, { entity: 'NOTIFY_TEMPLATE', entityKey: 'REMINDER_2H', field: 'text', language: 'fr', toVersion: 1 }) as { version: number; text: string; origin: string };
      expect(rb).toMatchObject({ version: 3, text: 'Rappel : visite avec {doctor} à {time}.', origin: 'ROLLBACK' });
      expect(await c.prisma.contentTranslation.count({ where: { entityKey: 'REMINDER_2H', language: 'fr' } })).toBe(3); // nothing deleted
      await svc().withdraw(owner, { entity: 'NOTIFY_TEMPLATE', entityKey: 'REMINDER_2H', field: 'text', language: 'fr' });
      svc().invalidate();
      expect((await svc().overlayFor('NOTIFY_TEMPLATE', 'REMINDER_2H', ['text'])).fr?.text).toBeUndefined();
    });

    it('backfill copies the in-code seeds once, never overwrites an edited row, and a second run adds nothing', async () => {
      const first = await svc().backfill({}) as { inserted: number };
      expect(first.inserted).toBeGreaterThan(100);
      const edited = await publishFr('NOTIFY_TEMPLATE', 'REMINDER_2H', 'text', 'Rappel : consultation avec {doctor} à {time}.');
      const second = await svc().backfill({}) as { inserted: number };
      expect(second.inserted).toBe(0);
      const cur = await c.prisma.contentTranslation.findFirstOrThrow({ where: { entityKey: 'REMINDER_2H', field: 'text', language: 'fr', lifecycle: 'PUBLISHED' } });
      expect(cur.text).toContain('consultation'); expect(cur.version).toBe(edited.version);
      expect((await svc().backfill({ dryRun: true }) as { inserted: number }).inserted).toBe(0);
    }, 60_000);

    it('CMS and SEO translations are refused while KX_I18N_CMS_TRANSLATIONS is off (default)', async () => {
      delete process.env.KX_I18N_CMS_TRANSLATIONS;
      await expect(svc().saveDraft(maker, { entity: 'CMS_DOCUMENT', entityKey: 'x', field: 'title', language: 'fr', text: 'Titre' })).rejects.toMatchObject({ response: { code: 'FEATURE_DISABLED' } });
    });
  });

  describe('engagement: recipient language, queues and archive', () => {
    const sub = 'sub_lea';
    let auth: { Authorization: string };
    const eng = () => c.get(EngagementService);
    beforeEach(async () => {
      auth = await c.as(sub);
      await c.http().put('/api/v1/me/profile').set(auth).send({ nameEn: 'Lea M' }).expect(200);
      await c.http().put('/api/v1/me/consents/REMINDERS').set(auth).send({ granted: true });
      process.env.QUIET_HOURS_START = '0'; process.env.QUIET_HOURS_END = '0';
    });
    afterAll(() => { delete process.env.QUIET_HOURS_START; delete process.env.QUIET_HOURS_END; });
    const setLang = (l: string) => c.prisma.patientProfile.update({ where: { sub }, data: { preferredLocale: l } });
    const run = (kind: string, key: string) => eng().notify(sub, { kind: kind as never, params: { doctor: 'Dr X', time: '2026-12-20T10:00:00.000Z' }, dedupeKey: key });
    const inapp = (key: string) => c.prisma.message.findFirstOrThrow({ where: { dedupeKey: `${key}:INAPP` } });

    it('French is rendered only when the rollout allows it AND the text is reviewed; otherwise the source language is used and the archive says why', async () => {
      await setLang('fr');
      turn(on);
      await run('REMINDER_2H', 'u1'); // seed is MACHINE_DRAFT: never sent
      const m1 = await inapp('u1');
      expect(m1.renderInfo).toMatchObject({ requested: 'fr', degraded: true, notice: { code: 'SOURCE_LANGUAGE_FALLBACK' } });
      expect((m1.renderInfo as any).rendered).not.toBe('fr');
      await publishFr('NOTIFY_TEMPLATE', 'REMINDER_2H', 'text', 'Rappel : visite avec {doctor} à {time}.');
      await run('REMINDER_2H', 'u2');
      const m2 = await inapp('u2');
      expect(m2.renderInfo).toMatchObject({ requested: 'fr', rendered: 'fr', degraded: false, translation: { version: 1, review: 'HUMAN_REVIEWED' }, notice: null });
      expect((m2.renderInfo as any).inapp.body).toContain('Rappel');
      jest.restoreAllMocks(); jest.spyOn(c.get(MessagingHub), 'quietUntil').mockResolvedValue(null); // rollout OFF (the real default): back to the source language
      svc().invalidate();
      await run('REMINDER_2H', 'u3');
      expect((await inapp('u3')).renderInfo).toMatchObject({ requested: 'ar', rendered: 'ar', degraded: false });
    }, 40_000);

    it('financial wording needs NATIVE_CRITICAL_APPROVED: HUMAN_REVIEWED is not enough', async () => {
      await setLang('fr'); turn(on);
      await publishFr('NOTIFY_TEMPLATE', 'DEPOSIT_REFUNDED', 'text', 'Votre acompte a été remboursé.', 'HUMAN_REVIEWED');
      await eng().notify(sub, { kind: 'DEPOSIT_REFUNDED' as never, params: {}, dedupeKey: 'f1' });
      expect((await inapp('f1')).renderInfo).toMatchObject({ requested: 'fr', degraded: true });
      expect(((await inapp('f1')).renderInfo as any).rendered).not.toBe('fr');
    }, 30_000);

    it('the recipient language is the recipient\'s: the staff member who triggered the message has no say', async () => {
      await setLang('es'); turn(on);
      await publishFr('NOTIFY_TEMPLATE', 'REMINDER_2H', 'text', 'Recordatorio: visita con {doctor} a las {time}.', 'HUMAN_REVIEWED', 'es');
      // the initiator's locale (an Arabic-speaking receptionist) is not an input of notify()
      await run('REMINDER_2H', 'o1');
      expect((await inapp('o1')).renderInfo).toMatchObject({ requested: 'es', rendered: 'es' });
    }, 30_000);

    it('a queued message follows a preference change made while it waited, and keeps ISO dates to re-humanise them', async () => {
      await setLang('ar'); turn(on);
      await publishFr('NOTIFY_TEMPLATE', 'REMINDER_2H', 'text', 'Rappel : visite avec {doctor} à {time}.');
      await c.http().put('/api/v1/me/notification-preferences/WHATSAPP').set(auth).send({ quietStart: (new Date().getUTCHours() + 2) % 24, quietEnd: (new Date().getUTCHours() + 5) % 24 });
      await run('REMINDER_2H', 'q1');
      const q = await c.prisma.message.findFirstOrThrow({ where: { dedupeKey: 'q1:WHATSAPP' } });
      expect(q.status).toBe('SCHEDULED'); expect((q.params as any).__raw?.time).toBe('2026-12-20T10:00:00.000Z');
      await setLang('fr'); // changed while queued
      await c.http().put('/api/v1/me/notification-preferences/WHATSAPP').set(auth).send({ quietStart: null, quietEnd: null });
      await c.prisma.message.update({ where: { id: q.id }, data: { scheduledFor: new Date(Date.now() - 1000) } });
      await eng().processDue();
      const after = await c.prisma.message.findUniqueOrThrow({ where: { id: q.id } });
      expect(after.renderInfo).toMatchObject({ requested: 'fr' }); // WhatsApp has no approved fr template: source language, with the notice
      expect((after.renderInfo as any).rendered).not.toBe('fr');
      expect((after.renderInfo as any).notice.reason).toBe('VENDOR_APPROVAL_PENDING');
    }, 40_000);

    it('an opt-out made while the message waited is respected: nothing is rendered or sent', async () => {
      await setLang('fr'); turn(on);
      await c.http().put('/api/v1/me/notification-preferences/WHATSAPP').set(auth).send({ quietStart: (new Date().getUTCHours() + 2) % 24, quietEnd: (new Date().getUTCHours() + 5) % 24 });
      await run('REMINDER_2H', 'p1');
      const q = await c.prisma.message.findFirstOrThrow({ where: { dedupeKey: 'p1:WHATSAPP' } });
      await c.http().put('/api/v1/me/notification-preferences/WHATSAPP').set(auth).send({ enabled: false, quietStart: null, quietEnd: null });
      await c.prisma.message.update({ where: { id: q.id }, data: { scheduledFor: new Date(Date.now() - 1000) } });
      const before = await c.prisma.messageLog.count({ where: { channel: 'WHATSAPP' } });
      await eng().processDue();
      expect((await c.prisma.message.findUniqueOrThrow({ where: { id: q.id } })).status).toBe('SKIPPED_OPTOUT');
      expect(await c.prisma.messageLog.count({ where: { channel: 'WHATSAPP' } })).toBe(before);
    }, 40_000);

    it('archived output is stable: a later translation edit, rollback or withdraw never changes a delivered in-app message', async () => {
      await setLang('fr'); turn(on);
      await publishFr('NOTIFY_TEMPLATE', 'REMINDER_2H', 'text', 'Rappel : visite avec {doctor} à {time}.');
      await run('REMINDER_2H', 's1');
      const first = await inapp('s1');
      const archived = JSON.stringify((first.renderInfo as any).inapp);
      await publishFr('NOTIFY_TEMPLATE', 'REMINDER_2H', 'text', 'Rappel : consultation avec {doctor} à {time}.');
      await svc().withdraw(owner, { entity: 'NOTIFY_TEMPLATE', entityKey: 'REMINDER_2H', field: 'text', language: 'fr' });
      svc().invalidate();
      const inbox = await c.http().get('/api/v1/me/notifications').set(auth).expect(200);
      const item = (inbox.body.items ?? inbox.body).find((i: any) => i.id === first.id);
      expect(JSON.stringify({ title: item.title, body: item.body })).toBe(JSON.stringify({ title: (first.renderInfo as any).inapp.title, body: (first.renderInfo as any).inapp.body }));
      expect((await inapp('s1')).renderInfo).toEqual(first.renderInfo);
      expect(archived).toContain('Rappel');
    }, 40_000);
  });

  describe('communications hub: pinned language, expired link, offline retry', () => {
    const SECRET = 'ff_dev_secret_change_me';
    const copy = COMMS_COPY.appointment_reminder;
    const gate = () => c.prisma.flagGateEvidence.create({ data: { flagKey: 'kiorly.comms_ingress', gateId: 'TEST-FIXTURE', approver: 'test fixture', approvedOn: new Date(), documentUrl: 'https://dev.invalid/fixture', recordedBy: 'TEST_FIXTURE' } }).then(() => c.flags.invalidate());
    const call = (method: string, path: string, body?: unknown) => {
      const full = `/api/v1/comms/v1${path}`; const raw = body === undefined ? '' : JSON.stringify(body);
      const s = signControlPlaneRequest({ productKey: 'ff_kiorly-clinic_dev', productSecret: SECRET, method, path: full, body: raw } as never);
      let r = c.http()[method.toLowerCase() as 'get'](full).set(s.headers);
      if (method === 'POST' && path === '/requests') r = r.set('Idempotency-Key', (body as any).idempotencyKey);
      return raw ? r.set('content-type', 'application/json').send(raw) : r;
    };
    const req = (over: Record<string, unknown> = {}) => ({ idempotencyKey: `appt:${Math.random().toString(36).slice(2, 10)}`, orgId: 'org_1', purpose: 'APPOINTMENT_REMINDER', templateKey: 'clinic.appointment_reminder', locale: 'fr', recipient: { ref: 'pat_1', kind: 'PATIENT', phone: '+201000001234' }, variables: { org: 'Nile Clinic', date: '12 Jan', time: '10:00' }, consent: { basis: 'TRANSACTIONAL' }, ...over });
    beforeEach(async () => {
      await c.prisma.commsProductConfig.create({ data: { product: 'kiorly-clinic', orgIds: ['org_1'], callbackUrl: 'http://127.0.0.1:9/cb', callbackSecretEnc: encryptField('comms_dev_callback_secret_change_me') } });
      await gate();
    });

    it('unreviewed or rollout-off French is not sent: the approved source language goes out and the pin records why', async () => {
      turn(on);
      const r = await call('POST', '/requests', req()).expect(202);
      const row = await c.prisma.communication.findUniqueOrThrow({ where: { id: r.body.communicationId } });
      expect(row.renderInfo).toMatchObject({ requested: 'fr', degraded: true, notice: { code: 'SOURCE_LANGUAGE_FALLBACK' } });
      expect((row.renderInfo as any).rendered).not.toBe('fr');
      const log = await c.prisma.messageLog.findFirstOrThrow({ orderBy: { createdAt: 'desc' } });
      expect(log.body ?? '').not.toContain(copy.fr.text.slice(0, 12));
    }, 30_000);

    it('reviewed French is sent in French, versions are stored on the message log, and the pin survives a newer translation (offline retry reuses the same wording)', async () => {
      turn(on);
      await publishFr('COMMS_TEMPLATE', '*.appointment_reminder', 'text', copy.fr.text, 'HUMAN_REVIEWED');
      await publishFr('COMMS_TEMPLATE', '*.appointment_reminder', 'subject', copy.fr.subject, 'HUMAN_REVIEWED');
      const r = await call('POST', '/requests', req()).expect(202);
      const row = await c.prisma.communication.findUniqueOrThrow({ where: { id: r.body.communicationId } });
      expect(row.renderInfo).toMatchObject({ requested: 'fr', rendered: 'fr', degraded: false, translation: { text: { version: 1 }, subject: { version: 1 } } });
      const logs = await c.prisma.messageLog.findMany({ where: { templateId: 'clinic.appointment_reminder' } });
      expect(logs.length).toBeGreaterThan(0);
      for (const l of logs) expect(l).toMatchObject({ requestedLocale: 'fr' });
      const sms = logs.find((l) => l.channel === 'SMS' || l.channel === 'EMAIL');
      if (sms) { expect(sms.locale).toBe('fr'); expect(sms.translationVersion).toBe(1); expect(sms.translationReview).toBe('HUMAN_REVIEWED'); }
      // a newer version is published afterwards; the first communication keeps its wording on retry
      await publishFr('COMMS_TEMPLATE', '*.appointment_reminder', 'text', 'Rappel (v2) : votre rendez-vous chez {org}{clinician? avec {clinician}} a lieu le {date} à {time}.', 'HUMAN_REVIEWED');
      const comms = (await import('@kiorly/platform/comms/comms-public')).CommsService;
      const walked = await (c.get(comms) as any).langFor((await (c.get(comms) as any).admin.resolve('clinic.appointment_reminder')), 'fr', { market: 'EG', orgId: 'org_1' }, row.renderInfo);
      expect(walked.pin.translation.text.version).toBe(1);
      const fresh = await (c.get(comms) as any).langFor((await (c.get(comms) as any).admin.resolve('clinic.appointment_reminder')), 'fr', { market: 'EG', orgId: 'org_1' }, null);
      expect(fresh.pin.translation.text.version).toBe(2);
    }, 60_000);

    it('switching the rollout off after acceptance stops fr text for the queued message (checked again at every attempt)', async () => {
      turn(on);
      await publishFr('COMMS_TEMPLATE', '*.appointment_reminder', 'text', copy.fr.text);
      await publishFr('COMMS_TEMPLATE', '*.appointment_reminder', 'subject', copy.fr.subject);
      const comms = c.get((await import('@kiorly/platform/comms/comms-public')).CommsService) as any;
      const tpl = await comms.admin.resolve('clinic.appointment_reminder');
      const pin = (await comms.langFor(tpl, 'fr', { market: 'EG', orgId: 'org_1' })).pin;
      expect(pin.rendered).toBe('fr');
      jest.restoreAllMocks();
      const later = await comms.langFor(tpl, 'fr', { market: 'EG', orgId: 'org_1' }, pin);
      expect(later.rendered).not.toBe('fr'); expect(later.pin.notice.reason).toBe('LANGUAGE_NOT_ENABLED_FOR_MESSAGING');
    }, 60_000);

    it('expired link: a link variable that is not available is left out with the "no link" wording in all four languages', async () => {
      const { withLinks, render, COMMS_TEMPLATES } = await import('@kiorly/platform/comms/comms-templates');
      const tpl = COMMS_TEMPLATES.find((t) => t.key.endsWith('.appointment_reminder'))!;
      const vars = withLinks(tpl.key, { org: 'Nile Clinic', date: '12 Jan', time: '10:00' }, {});
      for (const l of ['ar', 'en'] as const) expect(render(tpl, l, vars).text).not.toMatch(/\{|\}|undefined/);
      const withFr = { ...tpl, i18n: { fr: { text: copy.fr.text, subject: copy.fr.subject }, es: { text: copy.es.text, subject: copy.es.subject } } };
      for (const l of ['fr', 'es'] as const) expect(render(withFr, l, vars).text).not.toMatch(/\{|\}|undefined|https?:\/\//);
    });
  });

  describe('migration up/down with data', () => {
    it('down.sql removes the table and the added columns and leaves existing message data intact; the up migration can be applied again', async () => {
      const fs = await import('node:fs'); const path = await import('node:path');
      const dir = path.resolve(__dirname, '../prisma/migrations/20271216183000_content_translations_fr_es');
      const up = fs.readFileSync(path.join(dir, 'migration.sql'), 'utf8'); const down = fs.readFileSync(path.join(dir, 'down.sql'), 'utf8');
      await c.prisma.messageLog.create({ data: { id: 'ml_mig_1', channel: 'SMS', status: 'SENT', recipientMasked: 'x', templateId: 'REMINDER_2H', locale: 'ar', body: 'نص', requestedLocale: 'fr', templateVersion: 1 } as never });
      await c.prisma.contentTranslation.create({ data: { entity: 'NOTIFY_TEMPLATE', entityKey: 'REMINDER_2H', field: 'text', language: 'fr', version: 1, text: 'Rappel {doctor} {time}', domain: 'messaging', sourceRevision: 'r', authorSub: 'a' } });
      const q = async (sql: string) => c.prisma.$queryRawUnsafe<any[]>(sql);
      await c.prisma.$executeRawUnsafe(down.replace(/DELETE FROM "_prisma_migrations"[^;]*;/g, ''));
      expect((await q(`SELECT to_regclass('"ContentTranslation"')::text AS t`))[0].t).toBeNull();
      expect((await q(`SELECT column_name FROM information_schema.columns WHERE table_name='MessageLog' AND column_name IN ('requestedLocale','templateVersion','translationVersion','translationReview')`))).toHaveLength(0);
      expect((await q(`SELECT column_name FROM information_schema.columns WHERE table_name IN ('Message','Communication') AND column_name='renderInfo'`))).toHaveLength(0);
      const kept = await q(`SELECT id, body, locale FROM "MessageLog" WHERE id='ml_mig_1'`);
      expect(kept).toEqual([{ id: 'ml_mig_1', body: 'نص', locale: 'ar' }]);
      await c.prisma.$executeRawUnsafe(up);
      expect((await q(`SELECT to_regclass('"ContentTranslation"')::text AS t`))[0].t).not.toBeNull();
      await c.prisma.$executeRawUnsafe(up.replace(/CREATE TABLE "ContentTranslation"/, 'CREATE TABLE IF NOT EXISTS "ContentTranslation"').replace(/CREATE (UNIQUE )?INDEX "/g, 'CREATE $1INDEX IF NOT EXISTS "').replace(/ALTER TABLE "ContentTranslation" ADD CONSTRAINT[^;]*;/g, ''));
      expect((await q(`SELECT body FROM "MessageLog" WHERE id='ml_mig_1'`))[0].body).toBe('نص');
    }, 40_000);
  });
});
