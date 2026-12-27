/**
 * G01 S12 R007 (lane W416), Marketplace half: Marketplace campaigns use opaque references, have no bulk patient or clinic list method and are tenant (market) scoped.
 * Synthetic data only, no database, no network. The Clinic half (recall-campaign code has no Kiorly egress, invitation claims carry opaque references) is Clinic PR 621; the campaign
 * eligibility allow-list (marketplace PR 540) and the lifecycle segment allow-list already have their own specs and are not repeated.
 *
 * The campaign surfaces are: growth/campaigns (the plan), growth/lifecycle (journeys that message ONE person per decision) and the recall service of continuity (clinician-approved
 * reminders for ONE person). Each rule has a red-first self-test.
 *  1. the campaign plan reads no table that holds a person, a household, a booking or a provider list, and has no send path of its own;
 *  2. every read of a person table in a surface is classified (one person, aggregate, internal batch, hashed admin list), bounded, and classified by what it selects and filters on;
 *  3. no method or route of a surface offers a bulk patient or clinic list; the routes of each surface are a closed register;
 *  4. every send hands ONE opaque subject reference to the single messaging path, never a list and never an address;
 *  5. seeded behaviour: the campaign list is market scoped and capped; the recall instruction resolves a person only through the opaque reference and the link this clinic already has;
 *     the lifecycle funnel withholds small counts.
 */
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { CampaignService } from './growth/campaigns/campaign.service';
import { LifecycleStateService } from './growth/lifecycle/lifecycle-state.service';
import { RecallService } from './continuity/recall.service';

const SRC = __dirname;
/** Prisma delegate names (a model `FooBar` is `fooBar`): a `p.x.` or `prisma.x.` call counts only when `x` is a model (a local named `p` is not a table access). */
const DELEGATES = new Set([...readFileSync(join(SRC, '../prisma/schema.prisma'), 'utf8').matchAll(/^model\s+(\w+)\s*\{/gm)].map((m) => m[1][0].toLowerCase() + m[1].slice(1)));
const strip = (t: string) => t.replace(/\/\*[\s\S]*?\*\/|(^|[^:])\/\/.*$/gm, '$1');
type Src = { file: string; text: string };
const dirSources = (dir: string): Src[] => {
  const out: Src[] = [];
  const walk = (d: string) => { for (const n of readdirSync(d)) { const p = join(d, n); if (statSync(p).isDirectory()) walk(p); else if (n.endsWith('.ts') && !/\.(unit|int)\.spec\.ts$/.test(n)) out.push({ file: relative(SRC, p), text: strip(readFileSync(p, 'utf8')) }); } };
  walk(join(SRC, dir));
  return out.sort((a, b) => a.file.localeCompare(b.file));
};
const one = (file: string): Src => ({ file, text: strip(readFileSync(join(SRC, file), 'utf8')) });
/** The three campaign surfaces. Recall is the reminder part of continuity only (not the record-sharing part). */
const CAMPAIGN_PLAN = dirSources('growth/campaigns');
const LIFECYCLE = dirSources('growth/lifecycle');
const RECALL = [one('continuity/recall.service.ts'), one('continuity/recall.core.ts'), one('continuity/continuity-webhook.routes.ts')];
const SURFACES = [...CAMPAIGN_PLAN, ...LIFECYCLE, ...RECALL];

// ---------------------------------------------------------------------------------------------------------------------------------------------------------
// scanners
// ---------------------------------------------------------------------------------------------------------------------------------------------------------
const WRITE = /^(?:create|createMany|createManyAndReturn|update|updateMany|upsert|delete|deleteMany)$/;
export function tableAccess(files: Src[]): { read: string[]; write: string[] } {
  const r = new Set<string>(); const w = new Set<string>();
  for (const f of files) for (const m of f.text.matchAll(/(?:\b(?:prisma|tx|db|p)|\((?:this\.)?(?:prisma|tx|db|p)(?:\s+as\s+[\w<>, ]+)?\))\s*\.([a-zA-Z]+)\.([a-zA-Z]+)\(/g)) if (DELEGATES.has(m[1])) (WRITE.test(m[2]) ? w : r).add(m[1]);
  return { read: [...r].filter((t) => !w.has(t)).sort(), write: [...w].sort() };
}
/** Tables that hold a person, a household, a booking, a record share or a provider list. */
export const PERSON_TABLES = ['patientProfile', 'patientLifecycle', 'lifecycleEnrollment', 'lifecycleMessageDecision', 'communicationSuppression', 'recallItem', 'followUpReminder', 'dependant', 'deviceToken', 'notificationPreference', 'kiorlyPatientLink', 'careFamilyGrant', 'recordShareGrant', 'sharedRecord', 'message', 'bookingIntent', 'provider', 'registryFacility', 'registryPractitioner', 'patientAcquisitionLink'];

const balanced = (t: string, start: number, open: string, close: string): string => {
  let d = 0;
  for (let i = start; i < t.length; i++) { if (t[i] === open) d += 1; else if (t[i] === close) { d -= 1; if (d === 0) return t.slice(start, i + 1); } }
  return t.slice(start);
};
/** Top-level keys of an object literal text (`{ a: 1, b, ...(c ? {} : {}) }` gives a, b, ...). */
export function topKeys(obj: string): string[] {
  const keys: string[] = []; let d = 0;
  for (let i = 0; i < obj.length; i++) {
    const c = obj[i];
    if ('{[('.includes(c)) d += 1; else if ('}])'.includes(c)) d -= 1;
    else if (d === 1) {
      if (obj.startsWith('...', i)) { keys.push('...'); i += 2; continue; }
      const m = /^([A-Za-z_]\w*)\s*(:|(?=\s*[,}]))/.exec(obj.slice(i));
      const prev = obj.slice(0, i).trimEnd().slice(-1);
      if (m && !/[\w.]/.test(obj[i - 1] ?? '') && (m[2] === ':' ? true : prev === '{' || prev === ',')) { keys.push(m[1]); i += m[0].length - 1; }
    }
  }
  return keys;
}
/** One row per list read (`findMany`, `groupBy`) of a person table: `file|table.op|where:k,k|take|select:k,k`. */
export function listReads(files: Src[], tables: readonly string[] = PERSON_TABLES): string[] {
  const out: string[] = [];
  for (const f of files) {
    for (const m of f.text.matchAll(new RegExp(`(?:\\b(?:prisma|tx|db|p)|\\((?:this\\.)?(?:prisma|tx|db|p)(?:\\s+as\\s+[\\w<>, ]+)?\\))\\s*\\.(${tables.join('|')})\\.(findMany|groupBy)\\(`, 'g'))) {
      const call = balanced(f.text, m.index! + m[0].length - 1, '(', ')');
      const w = /\bwhere:\s*\{/.exec(call); const s = /\bselect:\s*\{/.exec(call); const take = /\btake:\s*([\w.]+(?:\(\s*\d+)?)/.exec(call);
      out.push(`${f.file}|${m[1]}.${m[2]}|where:${w ? topKeys(balanced(call, w.index + w[0].length - 1, '{', '}')).join(',') : ''}|${m[2] === 'groupBy' ? 'agg' : take ? `take:${take[1]}` : 'UNBOUNDED'}|select:${s ? topKeys(balanced(call, s.index + s[0].length - 1, '{', '}')).join(',') : '-'}`);
    }
  }
  return out.sort();
}
/** Public method names of the classes in a source (`async x(`, `x(` with an indent, not private). */
export const methodNames = (text: string): string[] => [...new Set([...text.matchAll(/^\s{2}(?:async\s+)?(?!private\b|protected\b|constructor\b|get\s|set\s|static\s|if\b|for\b|return\b|await\b|const\b|let\b)([a-zA-Z]\w*)\s*(?:<[^>]*>)?\s*\(/gm)].map((m) => m[1]))].sort();
/** A method whose name offers a list of patients, recipients, an audience, clinics or contacts. */
export const BULK_LIST_NAME = /^(?:list|all|get|find|fetch|export|download|dump|bulk|build|load|search|query)\w*(?:Patients?|Recipients?|Audiences?|Clinics?|Providers?|Subscribers?|Contacts?|Members?|Users?|Customers?|Persons?|People|Segments?Members?|Cohort\w*Members?)$|^(?:patients|recipients|audience|clinics|subscribers|contacts)$/i;
/** `METHOD base/path` per route, one controller at a time. */
export function routes(file: string, text: string): string[] {
  const out: string[] = [];
  for (const p of text.split(/(?=@Controller\()/).filter((x) => x.startsWith('@Controller('))) {
    const base = p.match(/^@Controller\(\s*'([^']*)'/)?.[1] ?? '';
    for (const m of p.matchAll(/@(Get|Post|Put|Patch|Delete)\(\s*(?:'([^']*)')?\s*\)/g)) out.push(`${m[1].toUpperCase()} ${base}${m[2] ? `/${m[2]}` : ''}`);
  }
  return out.map((r) => `${file}: ${r}`).sort();
}
/** First argument of every `.notify(` call. */
export const notifyTargets = (text: string): string[] => [...text.matchAll(/\.notify\(\s*([^,)]*)/g)].map((m) => m[1].trim());

// ---------------------------------------------------------------------------------------------------------------------------------------------------------
describe('S12-R007 (Marketplace) the campaign plan holds no person list and has no send path of its own', () => {
  it('growth/campaigns reads and writes exactly its registered tables, none of them a person, household, booking or provider table', () => {
    const a = tableAccess(CAMPAIGN_PLAN);
    expect(a).toEqual({
      read: ['growthExternalMetricDaily', 'growthLandingPage', 'growthMetricDaily', 'growthSpendEntry'],
      write: ['auditLog', 'growthCampaign', 'growthCampaignApproval', 'growthCampaignBudgetDaily', 'growthCampaignCreative', 'growthCampaignStatusHistory', 'growthJobRun'],
    });
    expect([...a.read, ...a.write].filter((t) => PERSON_TABLES.includes(t))).toEqual([]);
    expect(CAMPAIGN_PLAN.length).toBeGreaterThan(10);
  });
  it('the campaign plan never sends: no messaging, engagement or send-gate reference in growth/campaigns', () => {
    expect(CAMPAIGN_PLAN.filter((s) => /EngagementService|MessagingHub|SendGate|\.notify\(|NotifyKind/.test(s.text)).map((s) => s.file)).toEqual([]);
  });
  it('red-first: a person-table read and a send in the plan are reported', () => {
    expect(tableAccess([{ file: 'x.ts', text: 'this.prisma.patientProfile.findMany({}); (this.prisma as any).growthCampaign.update({})' }])).toEqual({ read: ['patientProfile'], write: ['growthCampaign'] });
    expect(/EngagementService|\.notify\(/.test('await this.engagement.notify(sub, {})')).toBe(true);
  });
});

describe('S12-R007 (Marketplace) every list read of a person table is classified, bounded and field limited', () => {
  type Class = 'ONE_PERSON' | 'AGGREGATE' | 'INTERNAL_BATCH' | 'HASHED_ADMIN_LIST';
  /** The complete register of list reads of person tables in the campaign surfaces. Anything new fails until classified. */
  const REGISTER: ReadonlyArray<{ row: string; cls: Class }> = [
    { row: 'growth/lifecycle/journey-runner.service.ts|lifecycleEnrollment.findMany|where:state,nextRunAt|take:limit|select:-', cls: 'INTERNAL_BATCH' },
    { row: 'growth/lifecycle/journey-runner.service.ts|lifecycleMessageDecision.findMany|where:sub,journeyKey,decision,at|UNBOUNDED|select:at', cls: 'ONE_PERSON' },
    { row: 'growth/lifecycle/lifecycle-admin.controller.ts|lifecycleEnrollment.findMany|where:state,market|UNBOUNDED|select:journeyKey', cls: 'AGGREGATE' },
    { row: 'growth/lifecycle/lifecycle-admin.controller.ts|lifecycleMessageDecision.groupBy|where:market,at|agg|select:-', cls: 'AGGREGATE' },
    { row: 'growth/lifecycle/lifecycle-admin.controller.ts|communicationSuppression.findMany|where:|take:Math.min(200|select:-', cls: 'HASHED_ADMIN_LIST' },
    { row: 'growth/lifecycle/lifecycle-admin.controller.ts|lifecycleMessageDecision.findMany|where:sub|take:100|select:journeyKey,step,messageClass,channel,templateKey,decision,reason,at', cls: 'ONE_PERSON' },
    { row: 'growth/lifecycle/lifecycle-state.service.ts|patientProfile.findMany|where:deletedAt,...|take:size|select:sub', cls: 'INTERNAL_BATCH' },
    { row: 'growth/lifecycle/lifecycle-state.service.ts|patientLifecycle.groupBy|where:market|agg|select:-', cls: 'AGGREGATE' },
    { row: 'growth/lifecycle/lifecycle-triggers.service.ts|patientProfile.findMany|where:deletedAt,createdAt|take:500|select:sub,createdAt', cls: 'INTERNAL_BATCH' },
    { row: 'growth/lifecycle/lifecycle-triggers.service.ts|patientLifecycle.findMany|where:stage,stageAt|take:500|select:sub,stageAt', cls: 'INTERNAL_BATCH' },
    { row: 'growth/lifecycle/lifecycle.job.ts|lifecycleMessageDecision.groupBy|where:at|agg|select:-', cls: 'AGGREGATE' },
    { row: 'continuity/recall.service.ts|recallItem.findMany|where:sub,stepState|take:50|select:-', cls: 'ONE_PERSON' },
    { row: 'continuity/recall.service.ts|followUpReminder.findMany|where:status,dueAt|take:500|select:-', cls: 'INTERNAL_BATCH' },
    { row: 'continuity/recall.service.ts|recallItem.findMany|where:stepState,dueAt|take:500|select:-', cls: 'INTERNAL_BATCH' },
  ];
  const found = () => listReads([...LIFECYCLE, ...CAMPAIGN_PLAN, ...RECALL]);

  it('the list reads found in the surfaces are exactly the registered ones', () => {
    expect(found()).toEqual(REGISTER.map((r) => r.row).sort());
  });
  it('each class keeps its meaning: one person is keyed by the subject, an aggregate selects no identifier, a batch is bounded and never in a controller, the admin list is capped and hashed', () => {
    const files = new Map([...LIFECYCLE, ...CAMPAIGN_PLAN, ...RECALL].map((s) => [s.file, s.text]));
    for (const { row, cls } of REGISTER) {
      const [file, tableOp, where, bound, select] = row.split('|');
      const keys = where.slice(6).split(',').filter(Boolean); const sel = select.slice(7);
      if (cls === 'ONE_PERSON') expect({ row, keyedBySub: keys.includes('sub') }).toEqual({ row, keyedBySub: true });
      if (cls === 'AGGREGATE') expect({ row, ok: bound === 'agg' || !/sub|userId|patientId/.test(sel) }).toEqual({ row, ok: true });
      if (cls === 'INTERNAL_BATCH') expect({ row, ok: bound.startsWith('take:') && !/\.controller\.ts$/.test(file) }).toEqual({ row, ok: true });
      if (cls === 'HASHED_ADMIN_LIST') {
        expect(bound).toMatch(/^take:Math\.min\(200/);
        expect(tableOp).toBe('communicationSuppression.findMany');
        const text = files.get(file)!;
        expect(text).toContain('hashTail: r.addressHash.slice(-6)'); // the response keeps the tail of a hash and never the address
        expect(text).not.toMatch(/\baddress:\s*r\.|\baddressHash:\s*r\.addressHash\s*[,}]/);
      }
    }
  });
  it('no person-table list read is left unbounded unless it is keyed by one subject or selects non-identifying fields only', () => {
    for (const { row } of REGISTER) {
      const [, , where, bound, select] = row.split('|');
      if (bound === 'UNBOUNDED') expect({ row, ok: where.includes('sub') || /^select:(journeyKey|at)$/.test(select) }).toEqual({ row, ok: true });
    }
  });
  it('red-first: a new list read, an unbounded patient scan and a wide select are reported', () => {
    const synth = (code: string) => listReads([{ file: 'growth/x/x.service.ts', text: code }]);
    expect(synth('await this.prisma.patientProfile.findMany({ where: { market }, select: { sub: true, phone: true } })')).toEqual(['growth/x/x.service.ts|patientProfile.findMany|where:market|UNBOUNDED|select:sub,phone']);
    expect(synth('await this.prisma.dependant.findMany({ where: { ownerSub }, take: 20 })')).toEqual(['growth/x/x.service.ts|dependant.findMany|where:ownerSub|take:20|select:-']);
    expect(synth('await this.prisma.growthCampaign.findMany({})')).toEqual([]);
    expect(synth('await this.prisma.patientProfile.findMany({ where: { market, ...(c ? { sub: { gt: c } } : {}) }, take: size })')).toEqual(['growth/x/x.service.ts|patientProfile.findMany|where:market,...|take:size|select:-']);
    expect(synth('await this.prisma.patientProfile.findMany({})').some((r) => !REGISTER.some((g) => g.row === r))).toBe(true);
  });
});

describe('S12-R007 (Marketplace) no method or route offers a bulk patient or clinic list; the routes are a closed register', () => {
  it('no method of a campaign surface is named like a list of patients, recipients, an audience, clinics or contacts', () => {
    const names = SURFACES.flatMap((s) => methodNames(s.text).filter((n) => BULK_LIST_NAME.test(n)).map((n) => `${s.file}:${n}`));
    expect(names).toEqual([]);
    expect(SURFACES.flatMap((s) => methodNames(s.text)).length).toBeGreaterThan(80); // the scan is not vacuous
  });
  it('red-first: the name rule fires on synthetic bulk methods and passes the real ones', () => {
    for (const n of ['listPatients', 'exportRecipients', 'getAudience', 'buildAudiences', 'fetchClinics', 'allSubscribers', 'findContacts', 'downloadMembers']) expect({ n, hit: BULK_LIST_NAME.test(n) }).toEqual({ n, hit: true });
    for (const n of ['list', 'mine', 'funnel', 'decisions', 'suppressions', 'lookup', 'refresh', 'reconcileBatch', 'resolve', 'instruct', 'onRecallInstruction']) expect({ n, hit: BULK_LIST_NAME.test(n) }).toEqual({ n, hit: false });
    expect(methodNames('  async listPatients() {}\n  private async hidden() {}\n  mine(sub: string) {}\n    inner(x) {}')).toEqual(['listPatients', 'mine']);
  });

  /** Every HTTP route of the three surfaces. Each is a campaign plan operation, an aggregate, an own-subject action (`me/...`), or the audited one-subject lookup. */
  const ROUTE_REGISTER = [
    'growth/campaigns/campaigns-admin.controller.ts: GET admin/growth/campaigns',
    'growth/campaigns/campaigns-admin.controller.ts: GET admin/growth/campaigns/:id',
    'growth/campaigns/campaigns-admin.controller.ts: GET admin/growth/campaigns/:id/creatives',
    'growth/campaigns/campaigns-admin.controller.ts: GET admin/growth/campaigns/:id/history',
    'growth/campaigns/campaigns-admin.controller.ts: GET admin/growth/campaigns/:id/report',
    'growth/campaigns/campaigns-admin.controller.ts: GET admin/growth/campaigns/:id/spend',
    'growth/campaigns/campaigns-admin.controller.ts: GET admin/growth/campaigns/approvals',
    'growth/campaigns/campaigns-admin.controller.ts: GET admin/growth/campaigns/approvals/:id',
    'growth/campaigns/campaigns-admin.controller.ts: PATCH admin/growth/campaigns/:id',
    'growth/campaigns/campaigns-admin.controller.ts: POST admin/growth/campaigns',
    'growth/campaigns/campaigns-admin.controller.ts: POST admin/growth/campaigns/:id/approvals',
    'growth/campaigns/campaigns-admin.controller.ts: POST admin/growth/campaigns/:id/creatives',
    'growth/campaigns/campaigns-admin.controller.ts: POST admin/growth/campaigns/:id/spend',
    'growth/campaigns/campaigns-admin.controller.ts: POST admin/growth/campaigns/:id/transition',
    'growth/campaigns/campaigns-admin.controller.ts: POST admin/growth/campaigns/approvals/:id/decide',
    'growth/campaigns/campaigns-admin.controller.ts: POST admin/growth/campaigns/scheduler/run',
    'growth/campaigns/campaigns-public.controller.ts: GET growth/v1/campaign/resolve',
    'growth/lifecycle/lifecycle-admin.controller.ts: GET admin/growth/lifecycle',
    'growth/lifecycle/lifecycle-admin.controller.ts: GET admin/growth/lifecycle/decisions',
    'growth/lifecycle/lifecycle-admin.controller.ts: GET admin/growth/lifecycle/funnel',
    'growth/lifecycle/lifecycle-admin.controller.ts: GET admin/growth/lifecycle/lookup',
    'growth/lifecycle/lifecycle-admin.controller.ts: GET admin/growth/lifecycle/suppressions',
    'growth/lifecycle/lifecycle-admin.controller.ts: GET admin/growth/lifecycle/templates',
    'growth/lifecycle/lifecycle-admin.controller.ts: POST admin/growth/lifecycle/run',
    'growth/lifecycle/lifecycle-admin.controller.ts: POST admin/growth/lifecycle/suppressions',
    'growth/lifecycle/lifecycle-admin.controller.ts: POST admin/growth/lifecycle/suppressions/:id/lift-approve',
    'growth/lifecycle/lifecycle-admin.controller.ts: POST admin/growth/lifecycle/suppressions/:id/lift-request',
    'growth/lifecycle/lifecycle-admin.controller.ts: POST admin/growth/lifecycle/test-send',
    'growth/lifecycle/lifecycle-preferences.controller.ts: GET me/preferences/classes',
  ].sort();
  it('the routes of the campaign plan and lifecycle controllers are exactly the registered ones', () => {
    const found = [...CAMPAIGN_PLAN, ...LIFECYCLE].filter((s) => /\.controller\.ts$/.test(s.file)).flatMap((s) => routes(s.file, s.text)).sort();
    expect(found).toEqual(ROUTE_REGISTER);
  });
  it('the recall routes of the continuity controller are the own-subject routes plus the operator routes, nothing that lists people', () => {
    const t = one('continuity/continuity.controller.ts').text;
    const recallRoutes = routes('c', t).filter((r) => /recall/i.test(r)).map((r) => r.slice(3)).sort();
    expect(recallRoutes).toEqual(['GET me/continuity/recall-preferences', 'GET me/continuity/recalls', 'POST admin/continuity/recall-instructions', 'POST admin/continuity/recalls/run', 'POST me/continuity/recalls/:id/step', 'PUT me/continuity/recall-preferences']);
    // the own-subject handlers pass the authenticated subject only
    for (const h of ['this.recalls.prefs(u.sub', 'this.recalls.mine(u.sub']) expect(t).toContain(h);
  });
  it('red-first: a new route is reported', () => {
    expect(routes('x.controller.ts', "@Controller('a') class C { @Get('patients') l() {} @Post() c() {} }")).toEqual(['x.controller.ts: GET a/patients', 'x.controller.ts: POST a']);
  });
});

describe('S12-R007 (Marketplace) every send hands one opaque subject reference to the single messaging path', () => {
  it('every `.notify(` call in a surface passes a single subject value, never a list, a map over people or an address', () => {
    const targets = SURFACES.flatMap((s) => notifyTargets(s.text).map((t) => `${s.file}:${t}`));
    expect(targets.sort()).toEqual(['continuity/recall.service.ts:it.sub', 'growth/lifecycle/lifecycle-admin.controller.ts:sub', 'growth/lifecycle/send-gate.service.ts:r.sub']);
    for (const t of targets) expect({ t, ok: /:(?:it|r)?\.?sub$/.test(t) && !/[[\]]|\.map|\.\.\./.test(t) }).toEqual({ t, ok: true });
  });
  it('the test send of the admin controller targets one subject and is audited', () => {
    const t = one('growth/lifecycle/lifecycle-admin.controller.ts').text;
    const i = t.indexOf("@Post('test-send')"); const body = t.slice(i, i + 1400);
    expect(body).toMatch(/auditLog\.create/);
  });
  it('red-first: a list target and an address target are reported', () => {
    expect(notifyTargets('await this.engagement.notify(subs, {}); x.notify(a.phone, {}); y.notify(r.sub, {})')).toEqual(['subs', 'a.phone', 'r.sub']);
    expect(/[[\]]|\.map|\.\.\./.test('subs.map((s) => s.sub)')).toBe(true);
  });
});

describe('S12-R007 (Marketplace) seeded behaviour of the campaign surfaces', () => {
  it('the campaign list is scoped to one market (the default when none is given) and capped at 200 rows', async () => {
    const calls: Array<{ where: Record<string, unknown>; take: number }> = [];
    const prisma = { growthCampaign: { findMany: async (a: { where: Record<string, unknown>; take: number }) => { calls.push(a); return []; } }, growthSpendEntry: { groupBy: async () => [] } };
    const svc = new CampaignService(prisma as never, {} as never, {} as never, {} as never);
    await svc.list({});
    await svc.list({ market: 'SA', take: 100000 });
    await svc.list({ market: 'EG', take: -5 });
    expect(calls.map((c) => c.where.market)).toEqual(['EG', 'SA', 'EG']);
    expect(calls.map((c) => c.take)).toEqual([100, 200, 1]);
  });
  it('red-first: the harness records the arguments it is given (a different market shows up in the where)', async () => {
    const calls: Array<{ where: Record<string, unknown> }> = [];
    const prisma = { growthCampaign: { findMany: async (a: { where: Record<string, unknown> }) => { calls.push(a); return []; } }, growthSpendEntry: { groupBy: async () => [] } };
    await new CampaignService(prisma as never, {} as never, {} as never, {} as never).list({ market: 'AE' });
    expect(calls[0].where.market).toBe('AE');
  });

  const recallHarness = (link: { sub: string; dependantId: string | null } | null) => {
    const seen: Array<{ op: string; args: unknown }> = [];
    const rec = (op: string, ret: unknown) => async (args: unknown) => { seen.push({ op, args }); return ret; };
    const prisma = {
      recallItem: { upsert: rec('recallItem.upsert', { id: 'kx_rc_synth' }) },
      auditLog: { create: rec('auditLog.create', {}) },
    };
    const providerOwned = { kiorlyPatientLink: { findFirst: rec('kiorlyPatientLink.findFirst', link) } };
    const svc = new RecallService(prisma as never, { assertEnabled: async () => undefined } as never, {} as never, {} as never, providerOwned as never, { exists: rec('profiles.exists', true) } as never); // P12-11a: the profile existence check goes through the ZoneReads helper
    return { svc, seen };
  };
  const DATA = { clinicId: 'clinic-synth', patientRef: 'ref-synth-1', approvalRef: 'appr:synth-123456', kind: 'FOLLOW_UP', dueAt: '2027-01-20T09:00:00.000Z' };
  it('a clinic recall instruction resolves a person only through the opaque reference and the existing link, and nothing else of the event is used', async () => {
    const h = recallHarness({ sub: 'sub-synth-1', dependantId: null });
    const extra = { ...DATA, patientName: 'Synthetic Person', phone: '+201000000001', nationalId: 'SYNTH-ID', notes: 'synthetic note' };
    expect(await h.svc.onRecallInstruction({ data: extra })).toBe('APPLIED');
    expect(h.seen[0]).toEqual({ op: 'kiorlyPatientLink.findFirst', args: { where: { clinicId: 'clinic-synth', kiorlyPatientId: 'ref-synth-1', status: 'LINKED' }, select: { sub: true, dependantId: true } } });
    const text = JSON.stringify(h.seen);
    for (const v of ['Synthetic Person', '+201000000001', 'SYNTH-ID', 'synthetic note']) expect({ v, leaked: text.includes(v) }).toEqual({ v, leaked: false });
    const stored = h.seen.find((s) => s.op === 'recallItem.upsert')!.args as { create: Record<string, unknown> };
    expect(Object.keys(stored.create).sort()).toEqual(['approvalRef', 'dependantId', 'dueAt', 'id', 'kind', 'providerApproved', 'sourceRef', 'sub']);
  });
  it('an instruction for a person with no link is acknowledged and ignored, with no write', async () => {
    const h = recallHarness(null);
    expect(await h.svc.onRecallInstruction({ data: DATA })).toBe('IGNORED');
    expect(h.seen.map((s) => s.op)).toEqual(['kiorlyPatientLink.findFirst']);
  });
  it('a malformed instruction (no reference, wrong kind, bad approval) is ignored before any lookup', async () => {
    for (const bad of [{ ...DATA, patientRef: '' }, { ...DATA, kind: 'MISSED_VISIT' }, { ...DATA, approvalRef: 'x' }, { ...DATA, dueAt: 'not-a-date' }, { ...DATA, patientRef: undefined }]) {
      const h = recallHarness({ sub: 'sub-synth-1', dependantId: null });
      expect(await h.svc.onRecallInstruction({ data: bad as never })).toBe('IGNORED');
      expect(h.seen).toEqual([]);
    }
  });
  it('the lifecycle funnel withholds a stage with fewer than ten people', async () => {
    const prisma = { patientLifecycle: { groupBy: async () => [{ stage: 'REGISTERED', _count: { _all: 9 } }, { stage: 'BOOKED', _count: { _all: 10 } }, { stage: 'ATTENDED', _count: { _all: 250 } }] } };
    const rows = await new LifecycleStateService(prisma as never, {} as never, {} as never).funnel('EG');
    expect(rows.find((r) => r.stage === 'REGISTERED')?.count).toBeNull();
    expect(rows.find((r) => r.stage === 'BOOKED')?.count).toBe(10);
    expect(rows.find((r) => r.stage === 'ATTENDED')?.count).toBe(250);
    expect(rows.find((r) => r.stage === 'DORMANT')?.count).toBeNull(); // no row at all is zero, which is also under ten
  });
});
