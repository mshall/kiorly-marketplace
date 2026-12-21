import { ALL_SEVEN, SIX_PRODUCTS } from '@kiorly/platform/passport-v2-g1/certification/registry';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { MemoryLocal } from '@kiorly/platform/passport-v2-g1/sdk/adopters/local-memory';
import { defineProductAdapter } from '@kiorly/platform/passport-v2-g1/starter/starter-adapter';
import { certify, compatReport, excludeRequired, removeIntegration, removeOperation, toMarkdown } from '@kiorly/platform/passport-v2-g1/certification/runner';

describe('Passport SDK certification runner (sandbox fixtures)', () => {
  for (const [name, f] of Object.entries(ALL_SEVEN)) {
    it(`${name} passes certification`, async () => {
      const r = await certify(f);
      const bad = r.checks.filter((c) => c.status === 'FAIL');
      expect(bad).toEqual([]);
      expect(r.result).toBe('PASS');
    }, 30000);
  }
  it('pharmacy and nursing exclude documents with a reason, evidence and a pending review; lab does not', async () => {
    const ph = await certify(SIX_PRODUCTS.PHARMACY); const lab = await certify(SIX_PRODUCTS.LAB);
    expect(ph.exclusions.map((e) => e.capability).sort()).toEqual(['releaseDocument', 'requestDocument']);
    expect(ph.exclusions[0].reviewedBy).toContain('REVIEW_PENDING');
    expect(ph.checks.find((c) => c.id === 'S09-consent-and-role')?.status).toBe('NOT_APPLICABLE');
    expect(lab.exclusions).toEqual([]);
    expect(lab.checks.find((c) => c.id === 'S09-consent-and-role')?.status).toBe('PASS');
  });
  it('removing a required SDK operation from a fixture fails certification', async () => {
    const r = await certify(SIX_PRODUCTS.LAB, { mutate: removeOperation('requestConsent') });
    expect(r.result).toBe('FAIL');
    expect(r.checks.filter((c) => c.status === 'FAIL').map((c) => c.id)).toEqual(expect.arrayContaining(['S02-declarations', 'I-endToEnd']));
  });
  it('excluding a required (non-conditional) operation fails certification', async () => {
    const r = await certify(SIX_PRODUCTS.CLINIC, { mutate: excludeRequired('verifyIdentity') });
    expect(r.result).toBe('FAIL');
    expect(r.checks.find((c) => c.id === 'S02-declarations')?.detail).toMatch(/cannot be excluded/);
  });
  it('removing a required integration capability (consent) fails certification', async () => {
    const r = await certify(SIX_PRODUCTS.PHARMACY, { mutate: removeIntegration('consent') });
    expect(r.result).toBe('FAIL');
    expect(r.checks.find((c) => c.id === 'I-consent')?.status).toBe('FAIL');
  });
  it('a product that skips the tenant boundary is caught', async () => {
    const r = await certify(SIX_PRODUCTS.DENTAL, { mutate: (a) => { const orig = a.handlers.lookupPatient!; a.handlers.lookupPatient = (ctx, i) => orig({ ...ctx, orgRef: 'org_sandbox_a' } as typeof ctx, i); } });
    expect(r.checks.find((c) => c.id === 'S08-tenant')?.status).toBe('FAIL');
  });
  it('an unsupported exclusion without a reviewer fails', async () => {
    const r = await certify(SIX_PRODUCTS.PHARMACY, { mutate: (a) => { (a.capabilities.requestDocument as { reviewedBy: string }).reviewedBy = ''; } });
    expect(r.result).toBe('FAIL');
  });
  it('compat report covers six products plus the disposable seventh and renders markdown', async () => {
    const rep = await compatReport(ALL_SEVEN, () => new Date('2026-12-18T00:00:00Z'));
    expect(rep.products).toHaveLength(7); expect(rep.overall).toBe('PASS'); expect(rep.label).toBe('FIXTURE_TESTED');
    expect(toMarkdown(rep)).toContain('OPTICAL_DISPOSABLE');
  }, 60000);
  it('the starter adapter certifies a brand-new vertical with no authentication, tenant, consent, idempotency or audit code of its own', async () => {
    class Hearing extends MemoryLocal { readonly namespace = 'hearing.client'; constructor() { super('HC'); this.addRef('org_sandbox_a', 'FIT-1'); this.addInvoice('org_sandbox_a', 'INV-1'); this.addDoc('org_sandbox_a', 'sub_sandbox_001', 'doc-1', 'SUMMARY', true); } }
    const r = await certify((pp) => { const local = new Hearing(); return { local, adapter: defineProductAdapter({ product: 'HEARING', local, passport: pp, owner: 'o', evidenceBase: 'docs/h', fixtures: { arrivalReference: 'FIT-1', invoiceRef: 'INV-1', registerContext: 'VISIT', documentId: 'doc-1', documentSubject: 'sub_sandbox_001', documentKind: 'SUMMARY' } }) }; });
    expect(r.checks.filter((c) => c.status === 'FAIL')).toEqual([]);
  });
  it('the committed compatibility report (Docs/PASSPORT_SDK) matches the current code: drift fails CI', async () => {
    const committed = JSON.parse(readFileSync(join(__dirname, '../../../../../Docs/PASSPORT_SDK/COMPAT_REPORT.json'), 'utf8'));
    const now = await compatReport(ALL_SEVEN, () => new Date(committed.generatedAt));
    expect(now).toEqual(committed);
  }, 60000);
});
