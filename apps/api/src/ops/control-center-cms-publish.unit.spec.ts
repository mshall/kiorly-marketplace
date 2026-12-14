import {
  canTransition, cmsCapabilities, cmsPublishDenial, cmsPublishEnabled, comparePayloads, CMS_PIPELINE,
  CMS_PUBLISH_ENABLE_ENV, defaultSurfaceFor, sanitizeConstrainedHtml, validateCmsPayload,
} from './control-center-cms-publish';

describe('ENT-02 CMS publish pure rules', () => {
  it('is OFF by default and names the env key on denial', () => {
    expect(cmsPublishEnabled({})).toBe(false);
    expect(cmsPublishDenial({})).toEqual(expect.objectContaining({ code: 'FEATURE_DISABLED', key: CMS_PUBLISH_ENABLE_ENV, scope: 'env' }));
    expect(cmsPublishEnabled({ [CMS_PUBLISH_ENABLE_ENV]: 'true' })).toBe(true);
    expect(cmsPublishDenial({ [CMS_PUBLISH_ENABLE_ENV]: '1' })).toBeNull();
  });

  it('exposes the full Draft→Verify pipeline', () => {
    expect(CMS_PIPELINE).toEqual(['DRAFT', 'VALIDATED', 'PREVIEWED', 'IN_REVIEW', 'APPROVED', 'SCHEDULED', 'PUBLISHED', 'VERIFIED']);
    expect(canTransition('DRAFT', 'validate')?.to).toBe('VALIDATED');
    expect(canTransition('VALIDATED', 'preview')?.to).toBe('PREVIEWED');
    expect(canTransition('PREVIEWED', 'submit')?.to).toBe('IN_REVIEW');
    expect(canTransition('IN_REVIEW', 'approve')?.needsApprove).toBe(true);
    expect(canTransition('APPROVED', 'schedule')?.to).toBe('SCHEDULED');
    expect(canTransition('SCHEDULED', 'publish')?.to).toBe('PUBLISHED');
    expect(canTransition('APPROVED', 'publish')?.to).toBe('PUBLISHED');
    expect(canTransition('PUBLISHED', 'verify')?.to).toBe('VERIFIED');
    expect(canTransition('DRAFT', 'publish')).toBeNull();
  });

  it('assigns default surfaces without inventing a second CMS product', () => {
    expect(defaultSurfaceFor('MARKETPLACE_PAGE')).toBe('marketplace');
    expect(defaultSurfaceFor('BUSINESS_PAGE')).toBe('business');
    expect(defaultSurfaceFor('LEGAL')).toBe('shared');
  });

  it('strips scripts, tracking and disallowed tags; keeps constrained HTML', () => {
    const bad = sanitizeConstrainedHtml('<p>Hi</p><script>alert(1)</script><img src=x onerror=alert(1)><a href="javascript:alert(1)">x</a>', 'body');
    expect(bad.issues.some((i) => i.code === 'UNSAFE_HTML')).toBe(true);
    const ok = sanitizeConstrainedHtml('<p>Hello <strong>world</strong></p><ul><li>one</li></ul><a href="https://kiorly.com/help">link</a>', 'body');
    expect(ok.issues.filter((i) => i.code === 'UNSAFE_HTML' || i.code === 'UNSAFE_HREF')).toEqual([]);
    expect(ok.html).toContain('<strong>world</strong>');
    expect(ok.html).toContain('https://kiorly.com/help');
  });

  it('validates FAQ and page payloads against constrained templates (EN+AR)', () => {
    const faq = validateCmsPayload('FAQ', {
      locales: {
        en: { question: 'How do I book?', answerHtml: '<p>Open the app and search.</p>', category: 'booking', title: 'ignored' },
        ar: { question: 'كيف أحجز؟', answerHtml: '<p>افتح التطبيق.</p>' },
      },
    });
    expect(faq.ok).toBe(false);
    expect(faq.issues.some((i) => i.code === 'FIELD_NOT_IN_TEMPLATE')).toBe(true);

    const faqOk = validateCmsPayload('FAQ', {
      locales: {
        en: { question: 'How do I book?', answerHtml: '<p>Open the app and search.</p>', category: 'booking' },
        ar: { question: 'كيف أحجز؟', answerHtml: '<p>افتح التطبيق.</p>' },
      },
    });
    expect(faqOk.ok).toBe(true);
    expect(faqOk.payload.locales.en?.question).toBe('How do I book?');
    expect(faqOk.payload.locales.ar?.question).toBe('كيف أحجز؟');

    const page = validateCmsPayload('MARKETPLACE_PAGE', {
      locales: { en: { title: 'Cardiology in Cairo', summary: 'Find care', bodyHtml: '<p>Safe</p><script>x</script>', ctaHref: '/en/eg/cardiology' } },
    });
    expect(page.ok).toBe(false);
    expect(page.issues.some((i) => i.code === 'UNSAFE_HTML')).toBe(true);
  });

  it('compares locale payloads for review', () => {
    const diffs = comparePayloads(
      { locales: { en: { title: 'A' }, ar: { title: 'أ' } } },
      { locales: { en: { title: 'B' }, ar: { title: 'أ' } } },
    );
    expect(diffs).toEqual([{ path: 'locales.en.title', before: 'A', after: 'B' }]);
  });

  it('capability splits: marketing can write but not approve; legal can approve', () => {
    expect(cmsCapabilities(['marketing'])).toEqual({ read: true, write: true, approve: false });
    expect(cmsCapabilities(['growth_admin'])).toEqual({ read: true, write: true, approve: false });
    expect(cmsCapabilities(['legal'])).toEqual({ read: true, write: true, approve: true });
    expect(cmsCapabilities(['marketplace_super_admin']).approve).toBe(true);
    expect(cmsCapabilities(['support'])).toEqual({ read: false, write: false, approve: false });
  });
});
