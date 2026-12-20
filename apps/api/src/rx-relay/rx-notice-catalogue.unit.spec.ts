import { RX_NOTICE_CATALOGUE, RX_NOTICE_TYPES, asNotifySources, authenticatedDeepLink, noticeViolations, rxNoticeCatalogueEnabled } from './rx-notice-catalogue';
import { buildDef } from '@kiorly/platform/messaging/whatsapp/wa-templates';

describe('WP6 rx notice catalogue (spec 35)', () => {
  it('covers all 16 spec notice types in Arabic and English', () => {
    expect(RX_NOTICE_TYPES).toHaveLength(16);
    for (const k of RX_NOTICE_TYPES) { const c = RX_NOTICE_CATALOGUE[k]; expect(c.type).toBe(k); expect(c.en.length).toBeGreaterThan(10); expect(c.ar).toMatch(/[؀-ۿ]/); }
  });
  it('no clinical content, no raw URL, only allowed placeholders, an authenticated deep link in every copy', () => {
    for (const k of RX_NOTICE_TYPES) expect({ k, v: noticeViolations(RX_NOTICE_CATALOGUE[k]) }).toEqual({ k, v: [] });
  });
  it('template ids stay NEEDS_HUMAN placeholders and every notice is a draft', () => {
    for (const k of RX_NOTICE_TYPES) { expect(RX_NOTICE_CATALOGUE[k].templateId).toMatch(/^TODO_NEEDS_HUMAN_/); expect(RX_NOTICE_CATALOGUE[k].status).toBe('DRAFT_NEEDS_HUMAN'); }
  });
  it('the linter really catches a drug name, a doctor, a raw URL, a stray placeholder and an approval claim', () => {
    const base = { ...RX_NOTICE_CATALOGUE.RX_ISSUED };
    expect(noticeViolations({ ...base, en: 'Take your prescription of Amoxicillin {link}' })).toContain('en: clinical wording');
    expect(noticeViolations({ ...base, en: 'See https://x.example/rx/abc {link}' })).toContain('en: raw URL in text');
    expect(noticeViolations({ ...base, en: 'Hello {patientName} {link}' })).toContain('en: placeholder {patientName} not allowed');
    expect(noticeViolations({ ...base, en: 'Government approved record {link}' })).toContain('en: approval claim');
    expect(noticeViolations({ ...base, ar: 'جرعة جديدة {link}' })).toContain('ar: clinical wording');
    expect(noticeViolations({ ...base, en: 'No link here' })).toContain('en: no authenticated deep link');
    expect(noticeViolations({ ...base, templateId: 'kx_real_v1' })).toHaveLength(1);
  });
  it('safety notices (revoked, replaced, recall, certificate expiry) bypass quiet hours; reminders do not', () => {
    for (const k of ['RX_REVOKED_NOTICE', 'RX_REPLACED_NOTICE', 'RX_RECALL_NOTICE', 'DOCTOR_CERTIFICATE_EXPIRING'] as const) expect(RX_NOTICE_CATALOGUE[k].bypassQuiet).toBe(true);
    expect(RX_NOTICE_CATALOGUE.RX_MEDICATION_REMINDER.bypassQuiet).toBe(false);
    expect(RX_NOTICE_CATALOGUE.RX_MEDICATION_REMINDER.en).toMatch(/never changes your instructions/);
  });
  it('recall notice never tells the patient to stop treatment by themselves', () => { expect(RX_NOTICE_CATALOGUE.RX_RECALL_NOTICE.en).toMatch(/Do not stop any treatment/); });
  it('doctor notices go to the business app, patient notices to the wallet', () => {
    expect(RX_NOTICE_CATALOGUE.RX_CLARIFICATION_REQUESTED.audience).toBe('DOCTOR'); expect(RX_NOTICE_CATALOGUE.RX_CLARIFICATION_REQUESTED.deepLink).toMatch(/^\/business/);
    expect(RX_NOTICE_CATALOGUE.RX_ISSUED.deepLink).toBe('/wallet');
  });
  it('deep link goes through sign-in and carries only the path', () => {
    const u = authenticatedDeepLink('https://app.example/', '/wallet', 'ar');
    expect(u).toBe('https://app.example/ar/sign-in?next=%2Fwallet'); expect(u).not.toMatch(/token|kxrx/);
  });
  it('the catalogue feeds the existing WhatsApp registry shape and is OFF by default', () => {
    for (const [k, s] of Object.entries(asNotifySources())) expect(buildDef(k, s, 'en').body).toMatch(/\{\{\d\}\}/);
    expect(rxNoticeCatalogueEnabled({})).toBe(false); expect(rxNoticeCatalogueEnabled({ RX_NOTICE_CATALOGUE_V2: 'true' })).toBe(true);
  });
});
