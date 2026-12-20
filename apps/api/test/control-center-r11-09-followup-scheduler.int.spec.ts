import { createCtx, TestCtx } from './harness';
import { ProviderFollowupSchedulerService } from '@kiorly/platform/ops/provider-followup-scheduler.service';
import { newId } from '@kiorly/platform/common/ids';

/**
 * R11-09 — durable automatic follow-up scheduler.
 * Idempotent double-run, cooldown, unavailable facts, flag OFF.
 * Synthetic orgs only. JOBS_ENABLED stays false; tests call the tick directly.
 */
const ENV = 'CONTROL_CENTER_PROVIDER_FOLLOWUP_AUTOMATION_ENABLED';

describe('R11-09 provider follow-up durable scheduler', () => {
  let c: TestCtx;
  const prev = {
    flag: process.env[ENV],
    markets: process.env.CONTROL_CENTER_MARKETS,
  };

  beforeAll(async () => {
    process.env.CONTROL_CENTER_MARKETS = 'EG,SA,AE';
    c = await createCtx();
  });

  afterAll(async () => {
    for (const [k, v] of [
      [ENV, prev.flag],
      ['CONTROL_CENTER_MARKETS', prev.markets],
    ] as const) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    await c.close();
  });

  beforeEach(async () => {
    await c.reset();
    process.env[ENV] = 'true';
    const now = Date.now();
    await c.prisma.partnerConnection.create({
      data: {
        id: 'pc_r11_09_eg',
        kind: 'CLINIC',
        orgRef: 'fu_r11_09_eg',
        name: 'Synthetic FU R11-09',
        nameAr: 'عيادة',
        market: 'EG',
        statusTokenHash: 'h',
        status: 'LIVE',
        liveAt: new Date(now - 10 * 86_400_000),
        readiness: { steps: [{ key: 'a', status: 'done' }] },
      },
    });
  });

  const scheduler = () => c.get(ProviderFollowupSchedulerService);

  async function enableRule(over: Record<string, unknown> = {}) {
    return c.prisma.growthProviderFollowUpRule.create({
      data: {
        id: newId('kx_gpf'),
        key: String(over.key ?? 'r11-09-reg'),
        triggerKind: String(over.triggerKind ?? 'REGISTRATION_INCOMPLETE'),
        title: String(over.title ?? 'Complete registration'),
        enabled: over.enabled !== false,
        paused: false,
        scope: {},
        conditions: (over.conditions as object) ?? {},
        cooldownHours: Number(over.cooldownHours ?? 168),
        dedupeKeyTemplate: String(over.dedupeKeyTemplate ?? '{triggerKind}:{targetRef}'),
        requiresApproval: over.requiresApproval === true,
        actionKind: 'INTERNAL_TASK',
        allowFinancialMutation: false,
        allowExternalMessaging: false,
        createdBy: 'test',
        updatedBy: 'test',
      },
    });
  }

  it('flag OFF does nothing', async () => {
    delete process.env[ENV];
    await enableRule();
    const beforeRuns = await c.prisma.growthProviderFollowUpRun.count();
    const beforeTasks = await c.prisma.customerSuccessTask.count();
    const out = await scheduler().runDue('test-instance', new Date());
    expect(out.skipped).toBe('FEATURE_DISABLED');
    expect(await c.prisma.growthProviderFollowUpRun.count()).toBe(beforeRuns);
    expect(await c.prisma.customerSuccessTask.count()).toBe(beforeTasks);
  });

  it('double-run is idempotent (one run, one internal task)', async () => {
    await enableRule({ requiresApproval: false });
    const now = new Date('2026-12-18T08:00:00Z');
    const first = await scheduler().runDue('inst-a', now);
    const second = await scheduler().runDue('inst-b', now);
    expect(first.skipped).toBeUndefined();
    expect(second.skipped).toBeUndefined();
    const runs = await c.prisma.growthProviderFollowUpRun.findMany({ where: { targetRef: 'fu_r11_09_eg' } });
    expect(runs).toHaveLength(1);
    expect(runs[0]?.status).toBe('EXECUTED');
    expect(runs[0]?.taskId).toBeTruthy();
    expect(await c.prisma.customerSuccessTask.count({ where: { orgRef: 'fu_r11_09_eg' } })).toBe(1);
  });

  it('cooldown skips a second fire inside the window', async () => {
    const rule = await enableRule({
      requiresApproval: false,
      cooldownHours: 48,
      dedupeKeyTemplate: '{triggerKind}:{targetRef}:{day}',
    });
    const day1 = new Date();
    await scheduler().runDue('inst-a', day1);
    expect(await c.prisma.customerSuccessTask.count({ where: { orgRef: 'fu_r11_09_eg' } })).toBe(1);

    const day2 = new Date(day1.getTime() + 25 * 3_600_000);
    await scheduler().runDue('inst-a', day2);
    const runs = await c.prisma.growthProviderFollowUpRun.findMany({
      where: { ruleId: rule.id, targetRef: 'fu_r11_09_eg' },
      orderBy: { createdAt: 'asc' },
    });
    expect(runs).toHaveLength(1);
    expect(await c.prisma.customerSuccessTask.count({ where: { orgRef: 'fu_r11_09_eg' } })).toBe(1);
  });

  it('manual run-due stays inside the caller assignment and does not execute another market', async () => {
    await enableRule({ requiresApproval: false });
    await c.prisma.partnerConnection.create({
      data: {
        id: 'pc_r11_09_sa',
        kind: 'CLINIC',
        orgRef: 'fu_r11_09_sa',
        name: 'Synthetic FU R11-09 SA',
        nameAr: 'عيادة',
        market: 'SA',
        statusTokenHash: 'h',
        status: 'LIVE',
        liveAt: new Date(Date.now() - 10 * 86_400_000),
        readiness: { steps: [{ key: 'a', status: 'done' }] },
      },
    });
    const saSeat = {
      Authorization: `Bearer ${await c.token({
        sub: 'fu_r11_09_sa_ops',
        roles: ['business_super_admin'],
        claims: {
          kx_role_assignments: [{
            role: 'business_super_admin',
            productScope: 'business',
            countries: ['SA'],
            verticals: ['*'],
            status: 'ACTIVE',
          }],
        },
      })}`,
    };
    const manual = await c.http()
      .post('/api/v1/admin/internal/control-center/provider-followups/run-due')
      .set({ ...saSeat, 'x-kiorly-market': 'SA' });
    expect([manual.status, manual.body?.code ?? null]).toEqual([201, null]);
    expect(await c.prisma.growthProviderFollowUpRun.count({ where: { targetRef: 'fu_r11_09_eg' } })).toBe(0);
    expect(await c.prisma.customerSuccessTask.count({ where: { orgRef: 'fu_r11_09_eg' } })).toBe(0);
    expect(await c.prisma.growthProviderFollowUpRun.count({ where: { targetRef: 'fu_r11_09_sa' } })).toBe(1);

    await scheduler().runDue('inst-system', new Date());
    expect(await c.prisma.growthProviderFollowUpRun.count({ where: { targetRef: 'fu_r11_09_eg' } })).toBe(1);
  });

  it('unavailable credential facts do not create tasks', async () => {
    await enableRule({
      key: 'r11-09-cred',
      triggerKind: 'CREDENTIAL_EXPIRING',
      title: 'Credential expiring',
      requiresApproval: false,
    });
    await scheduler().runDue('inst-a', new Date('2026-12-18T08:00:00Z'));
    expect(await c.prisma.growthProviderFollowUpRun.count({ where: { targetRef: 'fu_r11_09_eg' } })).toBe(0);
    expect(await c.prisma.customerSuccessTask.count({ where: { orgRef: 'fu_r11_09_eg' } })).toBe(0);
  });
});
