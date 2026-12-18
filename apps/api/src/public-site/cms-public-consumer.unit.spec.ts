import { describe, expect, it } from '@jest/globals';
import {
  asCmsPublicPayload,
  cmsContentKey,
  isCmsStagingLive,
  parseCmsContentKey,
  renderCmsBlocksHtml,
  renderCmsPublicHtml,
  sanitizePublicCmsHtml,
} from './cms-public-consumer';

describe('CMS public consumer helpers (WS5)', () => {
  it('builds and parses contentKey like the publish path', () => {
    const key = cmsContentKey({
      surface: 'shared',
      type: 'faq',
      market: 'EG',
      slug: 'booking-help',
      locale: 'ar',
    });
    expect(key).toBe('shared/faq/EG/booking-help/ar');
    expect(parseCmsContentKey(key)).toEqual({
      surface: 'shared',
      type: 'faq',
      market: 'EG',
      slug: 'booking-help',
      locale: 'ar',
    });
    expect(parseCmsContentKey('bad')).toBeNull();
  });

  it('isCmsStagingLive respects expiry', () => {
    const now = new Date('2026-12-14T12:00:00.000Z');
    expect(isCmsStagingLive({ expiresAt: null }, now)).toBe(true);
    expect(isCmsStagingLive({ expiresAt: new Date('2026-12-14T13:00:00.000Z') }, now)).toBe(true);
    expect(isCmsStagingLive({ expiresAt: new Date('2026-12-14T11:00:00.000Z') }, now)).toBe(false);
  });

  it('sanitizePublicCmsHtml strips scripts and tracking', () => {
    expect(sanitizePublicCmsHtml('<p>ok</p><script>alert(1)</script>')).toBe('<p>ok</p>');
    expect(sanitizePublicCmsHtml('<p onclick="x">x</p>')).toBe('<p>x</p>');
    expect(sanitizePublicCmsHtml('<p>gtag(</p>')).toBe('');
  });

  it('renderCmsPublicHtml emits EN and AR documents with dir', () => {
    const en = renderCmsPublicHtml({
      locale: 'en',
      market: 'EG',
      type: 'HELP',
      slug: 'desk',
      payload: { title: 'Desk help', bodyHtml: '<p>Hello</p>', seoDescription: 'Help page' },
      publishedAt: '2026-12-14T00:00:00.000Z',
      version: 2,
    });
    expect(en).toContain('lang="en"');
    expect(en).toContain('dir="ltr"');
    expect(en).toContain('Kiorly');
    expect(en).toContain('<p>Hello</p>');
    expect(en).toContain('Desk help');

    const ar = renderCmsPublicHtml({
      locale: 'ar',
      market: 'EG',
      type: 'FAQ',
      slug: 'pay',
      payload: { question: 'كيف أدفع؟', answerHtml: '<p>بطاقة</p>' },
      publishedAt: '2026-12-14T00:00:00.000Z',
      version: 1,
    });
    expect(ar).toContain('lang="ar"');
    expect(ar).toContain('dir="rtl"');
    expect(ar).toContain('كيورلي');
    expect(ar).toContain('كيف أدفع؟');
    expect(ar).toContain('<p>بطاقة</p>');
  });

  it('asCmsPublicPayload keeps template fields only and sanitizes HTML', () => {
    const p = asCmsPublicPayload({
      title: 'T',
      bodyHtml: '<p>ok</p><script>x</script>',
      evil: 'nope',
    });
    expect(p.title).toBe('T');
    expect(p.bodyHtml).toBe('<p>ok</p>');
    expect((p as { evil?: string }).evil).toBeUndefined();
  });

  it('renders constrained page-builder blocks into public HTML (R10-08)', () => {
    const html = renderCmsBlocksHtml(
      [
        { type: 'heading', props: { text: { en: 'Hello', ar: 'مرحبا' }, level: 2 } },
        { type: 'cta', props: { label: 'Book', href: '/en/eg' } },
        { type: 'image', props: { assetId: 'cmsa_x', alt: 'Hero' } },
      ],
      'en',
    );
    expect(html).toContain('<h2>Hello</h2>');
    expect(html).toContain('href="/en/eg"');
    expect(html).toContain('data-asset="cmsa_x"');
    expect(html).not.toContain('<img ');
    expect(html).not.toMatch(/<script/i);

    const withSrc = renderCmsBlocksHtml(
      [{ type: 'image', props: { assetId: 'cmsa_x', alt: 'Hero', src: '/api/v1/public/cms-dam/cmsa_x/v/1' } }],
      'en',
    );
    expect(withSrc).toContain('<img src="/api/v1/public/cms-dam/cmsa_x/v/1" alt="Hero"/>');

    const page = renderCmsPublicHtml({
      locale: 'en',
      market: 'EG',
      type: 'MARKETPLACE_PAGE',
      slug: 'home',
      payload: {
        title: 'Home',
        blocks: [{ type: 'hero', props: { heading: 'Welcome', ctaLabel: 'Go', ctaHref: '/en/eg' } }],
      },
      publishedAt: '2026-12-14T00:00:00.000Z',
      version: 1,
    });
    expect(page).toContain('cms-hero');
    expect(page).toContain('Welcome');
  });
});
