import { createCtx, TestCtx } from './harness';

/** Depth Master 03.3 / T20: measured component health with freshness, honest UNKNOWN, market closure kept apart from outage, and the guest support path. */
describe('status freshness and guest support (T20)', () => {
  let c: TestCtx; let ops: { Authorization: string }; let admin: { Authorization: string }; let admin2: { Authorization: string };
  const KEY = ['probe', 'fixture', String(process.pid).padStart(8, '0'), 'abcdefgh'].join('-'); // >=24 chars (assertProbeKey)
  beforeAll(async () => { process.env.STATUS_PROBE_KEY = KEY; c = await createCtx(); });
  afterAll(async () => { delete process.env.STATUS_PROBE_KEY; await c.close(); });
  beforeEach(async () => { await c.reset(); ops = await c.as('ops_a', { roles: ['ops_admin'] }); admin = await c.as('adm_a', { roles: ['super_admin', 'ops_admin'] }); admin2 = await c.as('adm_b', { roles: ['super_admin', 'ops_admin'] }); });
  const status = async () => (await c.http().get('/api/v1/status/components').expect(200)).body;
  const probe = (b: object, key = KEY) => c.http().post('/api/v1/status/probes').set('X-Status-Probe-Key', key).send(b);

  describe('component health', () => {
    it('nothing measured: every component is UNKNOWN, no number, and the overall line is UNKNOWN', async () => {
      const s = await status();
      expect(s.components.map((x: { component: string }) => x.component)).toEqual(['identity', 'bookings', 'payments', 'notifications', 'business_services', 'results']);
      for (const x of s.components) expect(x).toMatchObject({ state: 'UNKNOWN', lastMeasuredAt: null, sampledAvailability: null });
      expect(s.overall).toBe('UNKNOWN');
      expect(JSON.stringify(s)).not.toMatch(/uptime|99\./);
    });

    it('a probe makes one component operational with its age; the rest stay UNKNOWN; a stale probe returns to UNKNOWN', async () => {
      await probe({ component: 'identity', state: 'UP', latencyMs: 120 }).expect(201);
      const s = await status();
      expect(s.components.find((x: { component: string }) => x.component === 'identity')).toMatchObject({ state: 'OPERATIONAL', fresh: true });
      expect(s.components.find((x: { component: string }) => x.component === 'payments').state).toBe('UNKNOWN');
      expect(s.overall).toBe('UNKNOWN');
      await c.prisma.statusProbe.updateMany({ data: { measuredAt: new Date(Date.now() - 3_600_000) } });
      const later = (await status()).components.find((x: { component: string }) => x.component === 'identity');
      expect(later).toMatchObject({ state: 'UNKNOWN', fresh: false });
      expect(later.lastMeasuredAt).not.toBeNull();
    });

    it('ingestion needs the key (404 when none is configured), a known component and a past time', async () => {
      await probe({ component: 'identity', state: 'UP' }, 'wrong-wrong-wrong-wrong-wrong').expect(401);
      await probe({ component: 'nope', state: 'UP' }).expect(400);
      await probe({ component: 'identity', state: 'FINE' }).expect(400);
      await probe({ component: 'identity', state: 'UP', measuredAt: new Date(Date.now() + 3_600_000).toISOString() }).expect(400);
      delete process.env.STATUS_PROBE_KEY;
      await probe({ component: 'identity', state: 'UP' }).expect(404);
      process.env.STATUS_PROBE_KEY = KEY;
      expect(await c.prisma.statusProbe.count()).toBe(0);
    });

    it('a closed market is reported separately and is not an outage', async () => {
      await c.flags.revokeGate('t', 'market.eg.live', 'test');
      for (const comp of ['identity', 'bookings', 'payments', 'notifications', 'business_services', 'results']) await probe({ component: comp, state: 'UP' }).expect(201);
      const s = await status();
      expect(s.market).toMatchObject({ market: 'EG', state: 'PRELAUNCH', bookingOpen: false, isOutage: false });
      expect(s.overall).toBe('OPERATIONAL');
    });

    it('incidents and maintenance are written by operations, appear only when published, and carry history', async () => {
      const ev = { component: 'payments', kind: 'INCIDENT', impact: 'DEGRADED', titleAr: 'تأخر في تأكيد الدفع', titleEn: 'Payment confirmation delays' };
      await c.http().post('/api/v1/admin/status/events').send(ev).expect(401);
      await c.http().post('/api/v1/admin/status/events').set(ops).send({ ...ev, kind: 'MAINTENANCE' }).expect(400);
      const made = (await c.http().post('/api/v1/admin/status/events').set(ops).send(ev).expect(201)).body;
      expect((await status()).history).toEqual([]);
      await c.http().patch(`/api/v1/admin/status/events/${made.id}`).set(ops).send({ published: true }).expect(200);
      let s = await status();
      expect(s.components.find((x: { component: string }) => x.component === 'payments')).toMatchObject({ state: 'DEGRADED', activeEvent: { id: made.id } });
      expect(s.history).toHaveLength(1);
      await c.http().patch(`/api/v1/admin/status/events/${made.id}`).set(ops).send({ resolve: true }).expect(200);
      s = await status();
      expect(s.components.find((x: { component: string }) => x.component === 'payments')).toMatchObject({ state: 'UNKNOWN', activeEvent: null });
      expect(s.history[0]).toMatchObject({ id: made.id, status: 'RESOLVED' });
      expect(await c.prisma.auditLog.count({ where: { resource: 'StatusEvent' } })).toBe(3);
    });
  });

  describe('guest locked-out support path', () => {
    const open = (b: object) => c.http().post('/api/v1/support/guest-tickets').send(b);
    const body = { category: 'LOCKED_OUT', contact: '01012345678', consent: true, locale: 'ar' };

    it('gives a reference, owner and escalation structure; approved hours stay null until a second administrator approves', async () => {
      const r = (await open(body).expect(201)).body;
      expect(r.ref).toMatch(/^KS-[A-Z2-9]{4}-[A-Z2-9]{4}$/);
      expect(r.policy).toMatchObject({ approved: false, hoursAr: null, firstResponseHours: null, refundDays: null, ownerRole: 'support_agent', escalation: ['support_agent', 'support_lead', 'operations_lead'] });
      await c.http().put('/api/v1/admin/support/policy/EG').set(admin).send({ hoursEn: 'Sat to Thu, 9 to 17', hoursAr: 'السبت إلى الخميس، ٩ إلى ٥', firstResponseHours: 24, complaintDays: 7, refundDays: 14 }).expect(200);
      expect((await c.http().get('/api/v1/support/policy').expect(200)).body).toMatchObject({ approved: false, firstResponseHours: null });
      await c.http().post('/api/v1/admin/support/policy/EG/approve').set(admin).expect(403); // the author cannot approve
      await c.http().post('/api/v1/admin/support/policy/EG/approve').set(admin2).expect(200);
      expect((await c.http().get('/api/v1/support/policy').expect(200)).body).toMatchObject({ approved: true, firstResponseHours: 24, complaintDays: 7, refundDays: 14, hoursEn: 'Sat to Thu, 9 to 17' });
    });

    it('refuses without consent, with an unknown category or an invalid contact', async () => {
      await open({ ...body, consent: false }).expect(400);
      await open({ ...body, category: 'HEALTH_QUESTION' }).expect(400);
      await open({ ...body, contact: 'nope' }).expect(400);
      expect(await c.prisma.guestSupportTicket.count()).toBe(0);
    });

    it('a repeat gets its own reference but shows the status of the one being worked; the reply never reveals the repeat', async () => {
      const a = (await open(body).expect(201)).body; const b = (await open({ ...body, contact: '+201012345678' }).expect(201)).body;
      expect(b.ref).not.toBe(a.ref);
      expect(Object.keys(b).sort()).toEqual(Object.keys(a).sort());
      const q = (await c.http().get('/api/v1/admin/support/guest-tickets').set(ops).expect(200)).body;
      expect(q).toHaveLength(1);
      const t = await c.prisma.guestSupportTicket.findFirstOrThrow({ where: { ref: q[0].ref } });
      await c.http().patch(`/api/v1/admin/support/guest-tickets/${t.id}`).set(ops).send({ status: 'IN_PROGRESS', contacted: true }).expect(200);
      const viaRepeat = (await c.http().post('/api/v1/support/guest-tickets/lookup').send({ ref: b.ref, contact: '01012345678' }).expect(200)).body;
      expect(viaRepeat).toMatchObject({ ref: b.ref, status: 'IN_PROGRESS', owner: 'support_agent' });
    });

    it('lookup needs the reference AND the contact; every miss answers the same and carries no personal data', async () => {
      const a = (await open(body).expect(201)).body;
      const miss = [{ ref: a.ref, contact: '01099999999' }, { ref: 'KS-AAAA-BBBB', contact: '01012345678' }, { ref: 'nonsense', contact: '01012345678' }];
      const answers = [];
      for (const m of miss) answers.push((await c.http().post('/api/v1/support/guest-tickets/lookup').send(m).expect(404)).body);
      expect(new Set(answers.map((x) => JSON.stringify(x))).size).toBe(1);
      const hit = (await c.http().post('/api/v1/support/guest-tickets/lookup').send({ ref: a.ref.toLowerCase(), contact: '+20 101 234 5678' }).expect(200)).body;
      expect(hit).toMatchObject({ ref: a.ref, category: 'LOCKED_OUT', status: 'OPEN', owner: 'support_agent', escalationLevel: 0, complaintStatus: null, refundStatus: null });
      expect(JSON.stringify(hit)).not.toMatch(/1012345678|contact/i);
    });

    it('complaint and refund requests show their status and the refund timeline only once approved; escalation climbs the ladder and is audited', async () => {
      const comp = (await open({ ...body, category: 'COMPLAINT', contact: 'sara@example.com' }).expect(201)).body;
      const ref = (await open({ ...body, category: 'REFUND', contact: 'sara@example.com' }).expect(201)).body;
      const look = (r: { ref: string }) => c.http().post('/api/v1/support/guest-tickets/lookup').send({ ref: r.ref, contact: 'Sara@Example.com' }).expect(200).then((x) => x.body);
      expect(await look(comp)).toMatchObject({ complaintStatus: 'RECEIVED', refundStatus: null });
      expect(await look(ref)).toMatchObject({ refundStatus: 'REQUESTED', refundTimelineDays: null });
      await c.http().put('/api/v1/admin/support/policy/EG').set(admin).send({ firstResponseHours: 24, refundDays: 14 }).expect(200);
      await c.http().post('/api/v1/admin/support/policy/EG/approve').set(admin2).expect(200);
      expect(await look(ref)).toMatchObject({ refundTimelineDays: 14, firstResponseHours: 24 });
      const row = await c.prisma.guestSupportTicket.findUniqueOrThrow({ where: { ref: comp.ref } });
      await c.http().patch(`/api/v1/admin/support/guest-tickets/${row.id}`).set(ops).send({ complaintStatus: 'UNDER_REVIEW' }).expect(200);
      await c.http().patch(`/api/v1/admin/support/guest-tickets/${row.id}`).set(ops).send({ escalate: true }).expect(200);
      await c.http().patch(`/api/v1/admin/support/guest-tickets/${row.id}`).set(ops).send({ escalate: true }).expect(200);
      await c.http().patch(`/api/v1/admin/support/guest-tickets/${row.id}`).set(ops).send({ escalate: true }).expect(409);
      expect(await look(comp)).toMatchObject({ complaintStatus: 'UNDER_REVIEW', escalationLevel: 2, owner: 'operations_lead' });
      await c.http().patch(`/api/v1/admin/support/guest-tickets/${row.id}`).set(ops).send({ status: 'CLOSED' }).expect(200);
      await c.http().patch(`/api/v1/admin/support/guest-tickets/${row.id}`).set(ops).send({ status: 'OPEN' }).expect(400);
      const detail = (await c.http().get(`/api/v1/admin/support/guest-tickets/${row.id}`).set(ops).expect(200)).body;
      expect(detail.contact).toBe('sara@example.com');
      expect(await c.prisma.auditLog.count({ where: { action: 'support.guest_contact_read' } })).toBe(1);
      await c.http().get('/api/v1/admin/support/guest-tickets').expect(401);
    });

    it('is rate limited per address', async () => {
      process.env.RATE_LIMIT_STORE = process.env.RATE_LIMIT_STORE ?? 'memory';
      let last = 0;
      for (let i = 0; i < 8; i++) last = (await open({ ...body, contact: `0101234500${i}` })).status;
      expect(last).toBe(429);
    });
  });
});
