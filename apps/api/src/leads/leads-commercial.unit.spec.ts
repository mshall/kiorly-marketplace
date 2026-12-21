/** T17 at the service: a commercial mismatch has no side effect, a double submit makes one lead, the accepted lead keeps the recalculated selection and an audit record. */
process.env.RATE_LIMIT_STORE = 'memory';
process.env.FIELD_ENCRYPTION_KEY = Buffer.alloc(32, 7).toString('base64');
import { LeadsService, resetLeadSubmissionLimits } from './leads.service';
import { DEFAULT_LEAD_CONFIG } from './lead-config';
import { catalogRevision, CATALOG_TTL_MS, modulesAgree, resolveCommercial } from '@kiorly/platform/site-plans-lib/site-plans-lib-public';
import type { PublicPlansResponse } from '@kiorly/platform/site-plans-lib/site-plans-lib-public';

const price = (interval: 'MONTHLY' | 'ANNUAL', amount: string) => ({ interval, unit: 'PER_TENANT' as const, amount, currency: 'EGP', includedClinicians: 1, extraClinicianAmount: null });
const l = (s: string) => ({ en: s, ar: s });
let catalog: PublicPlansResponse;
const mk = (monthly: string): PublicPlansResponse => ({
  contract: 'kiorly.public-plans.v1', generatedAt: new Date().toISOString(), market: { code: 'EG', currency: 'EGP' },
  modules: [{ id: 'clinic', status: 'OK', plans: [{ id: 'lite', name: l('Lite'), summary: null, limits: { en: [], ar: [] }, features: { en: [], ar: [] }, priceStatus: 'SET', prices: [price('MONTHLY', monthly), price('ANNUAL', String(Number(monthly) * 10))] }] }],
});

function harness() {
  const leads: Array<Record<string, any>> = []; const events: any[] = []; const audits: any[] = [];
  const prisma: any = {
    lead: {
      findUnique: async ({ where }: any) => leads.find((x) => x.idempotencyKey === where.idempotencyKey) ?? null,
      findFirst: async () => null,
      create: async ({ data }: any) => { if (leads.some((x) => x.idempotencyKey === data.idempotencyKey)) throw Object.assign(new Error('dup'), { code: 'P2002' }); leads.push(data); return data; },
    },
    leadEvent: { create: async ({ data }: any) => { events.push(data); return data; } },
    auditLog: { create: async ({ data }: any) => { audits.push(data); return data; } },
  };
  const svc = new LeadsService(prisma, { current: async () => DEFAULT_LEAD_CONFIG } as any, { onNewLead: async () => undefined } as any, {} as any, { assignNew: async () => undefined } as any, { publicPlans: async () => catalog } as any, { modulesAgree, resolveCommercial } as any);
  return { svc, leads, events, audits };
}
const body = (c: unknown, over: Record<string, unknown> = {}) => ({ mode: 'STANDALONE', providerType: 'CLINIC', legalName: 'Nile Test Clinic', contactName: 'Test Person', phone: '+201001234567', modules: ['CLINIC'], consent: { accepted: true, textVersion: 'draft-2' }, locale: 'ar', commercial: c, ...over });
const chosen = (o: Record<string, unknown> = {}) => ({ country: 'EG', currency: 'EGP', product: 'clinic', plan: 'lite', cadence: 'annual', intent: 'subscription', catalogRevision: catalogRevision(catalog), expiresAt: new Date(Date.now() + CATALOG_TTL_MS).toISOString(), ...o });

describe('lead intake with a commercial selection (T17)', () => {
  beforeEach(async () => { catalog = mk('699'); await resetLeadSubmissionLimits(); });

  it('stores the recalculated selection and one audit record', async () => {
    const h = harness();
    const r = await h.svc.submit(body(chosen()), { idempotencyKey: 'key-00000001', ip: '1.1.1.1' });
    expect(r.status).toBe('RECEIVED'); expect(h.leads).toHaveLength(1);
    expect(h.leads[0]!.commercial.selection).toMatchObject({ product: 'clinic', plan: 'lite', cadence: 'annual', intent: 'subscription' });
    expect(h.leads[0]!.commercial.preview).toMatchObject({ mode: 'PREVIEW', charged: false, amountMinor: 699000, savingPercent: '16.7' });
    expect(h.audits).toEqual([expect.objectContaining({ action: 'leads.commercial_selection', resourceId: h.leads[0]!.id, metadata: expect.objectContaining({ plan: 'lite', previewAmountMinor: 699000 }) })]);
  });
  it('double submit with the same key makes one lead and answers the same reference', async () => {
    const h = harness();
    const same = body(chosen());
    const a = await h.svc.submit(same, { idempotencyKey: 'key-00000002', ip: '1.1.1.1' });
    const b = await h.svc.submit(structuredClone(same), { idempotencyKey: 'key-00000002', ip: '1.1.1.1' });
    expect(h.leads).toHaveLength(1); expect(b.reference).toBe(a.reference); expect(b.replayed).toBe(true); expect(h.audits).toHaveLength(1);
    // a replay after the catalogue changed is still the same answer, not a rejection
    catalog = mk('799');
    expect((await h.svc.submit(structuredClone(same), { idempotencyKey: 'key-00000002', ip: '1.1.1.1' })).replayed).toBe(true);
    // the same key with a different selection is a conflict, never a second lead
    await expect(h.svc.submit(body(chosen({ cadence: 'monthly' })), { idempotencyKey: 'key-00000002', ip: '1.1.1.1' })).rejects.toMatchObject({ code: 'IDEMPOTENCY_KEY_REUSED' });
    expect(h.leads).toHaveLength(1);
  });
  it('the same choice made in a second tab (a later expiry) is the same request: one lead', async () => {
    const h = harness();
    const a = await h.svc.submit(body(chosen()), { idempotencyKey: 'key-00000004', ip: '1.1.1.1' });
    const b = await h.svc.submit(body(chosen({ expiresAt: new Date(Date.now() + CATALOG_TTL_MS - 1000).toISOString() })), { idempotencyKey: 'key-00000004', ip: '1.1.1.1' });
    expect(b.reference).toBe(a.reference); expect(h.leads).toHaveLength(1);
  });
  it('a price that changed after the visitor chose is refused with 409 and nothing is stored, audited or counted', async () => {
    const h = harness(); const stale = chosen(); catalog = mk('799');
    await expect(h.svc.submit(body(stale), { idempotencyKey: 'key-00000003', ip: '1.1.1.1' })).rejects.toMatchObject({ status: 409, code: 'CATALOG_STALE' });
    expect(h.leads).toHaveLength(0); expect(h.events).toHaveLength(0); expect(h.audits).toHaveLength(0);
    // the same visitor retries with the fresh revision and the rate limits were not consumed by the refusal
    const ok = await h.svc.submit(body(chosen()), { idempotencyKey: 'key-00000003', ip: '1.1.1.1' });
    expect(ok.replayed).toBe(false); expect(h.leads).toHaveLength(1);
  });
  it('a tampered plan, a quote-only sector with a subscription, or a contradicting module is refused without a trace', async () => {
    const h = harness();
    const bad: Array<[Record<string, unknown>, Record<string, unknown>, string]> = [
      [chosen({ plan: 'enterprise' }), {}, 'PLAN_NOT_IN_PRODUCT'], [chosen({ product: 'nurse' }), { modules: ['NURSE'], providerType: 'NURSE' }, 'QUOTE_ONLY_PRODUCT'],
      [chosen({ country: 'SA' }), {}, 'COUNTRY_MISMATCH'], [chosen(), { modules: ['LAB'] }, 'SELECTION_MISMATCH'], [chosen({ expiresAt: new Date(Date.now() - 1000).toISOString() }), {}, 'SELECTION_EXPIRED'],
    ];
    let i = 10;
    for (const [c, over, code] of bad) await expect(h.svc.submit(body(c, over), { idempotencyKey: `key-000000${i++}`, ip: '2.2.2.2' })).rejects.toMatchObject({ status: 409, code });
    expect(h.leads).toHaveLength(0); expect(h.audits).toHaveLength(0);
  });
  it('a request with no selection still works as before', async () => {
    const h = harness();
    await h.svc.submit(body(undefined), { idempotencyKey: 'key-00000030', ip: '3.3.3.3' });
    expect(h.leads).toHaveLength(1); expect(h.leads[0]!.commercial).toBeUndefined(); expect(h.audits).toHaveLength(0);
  });
});
