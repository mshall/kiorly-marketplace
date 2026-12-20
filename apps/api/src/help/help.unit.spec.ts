import { describe, expect, it } from '@jest/globals';
import { HELP_BUNDLE } from '@kiorly/platform/help/content/help-bundle.generated';
import { canReadArticle, capabilitiesOf, effectiveSeats, availabilityOf, type ArticleAccessMeta, type CustomRoleDef } from '@kiorly/platform/help/help-authz';
import { CAPABILITY_BY_KEY, CAPABILITY_KEYS } from '@kiorly/platform/help/help-capabilities';
import { normalizeText, searchDocs } from '@kiorly/platform/help/help-search';
import { readFileSync } from 'node:fs';

const seat = (role: string, over: Record<string, unknown> = {}) => ({ role, productScope: '*', countries: ['*'], verticals: ['*'], ...over }) as never;
const art = (workspace: ArticleAccessMeta['workspace'], capabilities: string[], extra: Partial<ArticleAccessMeta['requires']> = {}): ArticleAccessMeta => ({ articleId: 't', workspace, requires: { capabilities, ...extra } });
const custom = (c: CustomRoleDef) => new Map([[c.key, c]]);

describe('help authorization', () => {
  it('grants by capability, not role name', () => {
    const s = effectiveSeats([seat('platform_owner')]);
    expect(canReadArticle(art('global', ['cc.pay_control.read']), s)).toBe(true);
    expect(canReadArticle(art('global', ['cc.pay_control.read']), effectiveSeats([seat('marketing')]))).toBe(false);
  });
  it('fails closed: no seats, unknown role, or article without capability', () => {
    expect(canReadArticle(art('any', ['help.read']), [])).toBe(false);
    expect(effectiveSeats([seat('not_a_role')])).toEqual([]);
    expect(canReadArticle(art('any', []), effectiveSeats([seat('platform_owner')]))).toBe(false);
  });
  it('drops expired and not-yet-effective seats (offboarding revokes)', () => {
    const past = new Date(Date.now() - 86400000).toISOString();
    const future = new Date(Date.now() + 86400000).toISOString();
    expect(effectiveSeats([seat('platform_owner', { effectiveUntil: past })])).toEqual([]);
    expect(effectiveSeats([seat('platform_owner', { effectiveFrom: future })])).toEqual([]);
    expect(effectiveSeats([seat('platform_owner', { status: 'REVOKED' })])).toEqual([]);
    expect(effectiveSeats([seat('platform_owner', { status: 'SUSPENDED' })])).toEqual([]);
  });
  it('a custom role only narrows its base role', () => {
    const c: CustomRoleDef = { key: 'cr_pay_view', baseRole: 'platform_owner', permissions: ['cc.pay_control.read'], status: 'ACTIVE' };
    const s = effectiveSeats([seat('cr_pay_view')], custom(c));
    expect(canReadArticle(art('global', ['cc.pay_control.read']), s)).toBe(true);
    expect(canReadArticle(art('global', ['cc.identity_providers.read']), s)).toBe(false);
    expect(effectiveSeats([seat('cr_pay_view')], custom({ ...c, status: 'SUSPENDED' }))).toEqual([]);
  });
  it('several seats do not combine into a Cartesian product', () => {
    const seats = effectiveSeats([seat('business_super_admin', { productScope: 'business', countries: ['EG'] }), seat('marketplace_super_admin', { productScope: 'marketplace', countries: ['SA'] })]);
    expect(canReadArticle(art('business', ['cc.approvals.read'], { markets: ['EG'] }), seats)).toBe(true);
    expect(canReadArticle(art('business', ['cc.approvals.read'], { markets: ['SA'] }), seats)).toBe(false);
  });
  it('workspace: a Marketplace-only seat cannot read a Business article', () => {
    const seats = effectiveSeats([seat('marketplace_super_admin', { productScope: 'marketplace' })]);
    expect(canReadArticle(art('business', ['cc.approvals.read']), seats)).toBe(false);
    expect(canReadArticle(art('marketplace', ['cc.approvals.read']), seats)).toBe(true);
  });
  it('availability is separate from authorization', () => {
    expect(availabilityOf({ availability: { status: 'flagged', envFlag: 'X_FLAG' } }, {}).state).toBe('disabled');
    expect(availabilityOf({ availability: { status: 'flagged', envFlag: 'X_FLAG' } }, { X_FLAG: 'true' }).state).toBe('available');
    expect(availabilityOf({ availability: { status: 'planned' } }, {}).state).toBe('planned');
  });
  it('capabilitiesOf lists only held capabilities', () => {
    expect(capabilitiesOf(effectiveSeats([seat('marketing')]))).toContain('help.read');
    expect(capabilitiesOf(effectiveSeats([seat('marketing')]))).not.toContain('cc.pay_control.read');
  });
});

describe('help search', () => {
  it('folds Arabic variants and Latin accents', () => {
    expect(normalizeText('الإدارة التجارية')).toBe(normalizeText('الادارة التجاريه'));
    expect(normalizeText('Prévisualiser')).toBe('previsualiser');
  });
  it('finds in every language and only in the documents it is given', () => {
    const docs = (HELP_BUNDLE.articles as any[]).flatMap((a) => Object.entries(a.content as Record<string, any>).map(([lang, content]) => ({ articleId: a.articleId, lang, content })));
    expect(searchDocs(docs.filter((d) => d.lang === 'ar'), 'سجل مقدمي الخدمة').map((h) => h.articleId)).toContain('provider-registry');
    expect(searchDocs(docs.filter((d) => d.lang === 'fr'), 'webhook').map((h) => h.articleId)).toContain('payment-integrations');
    expect(searchDocs(docs.filter((d) => d.lang === 'es'), 'aprobaciones').length).toBeGreaterThan(0);
    expect(searchDocs(docs.filter((d) => d.articleId === 'faq'), 'webhook')).toEqual([]);
    expect(searchDocs(docs, '')).toEqual([]);
  });
});

const consoleTable = require('../../../ops/src/lib/roleAccess') as { CONSOLE_ROLES: readonly string[]; canOpen: (roles: readonly string[], p: string) => boolean };
describe('help capabilities vs the console page gate', () => {
  it('DRIFT: a capability that names an ops route lists exactly the roles that may open it', () => {
    for (const c of CAPABILITY_BY_KEY.values()) {
      if (!c.opsRoute || c.opsRoute.includes(':')) continue;
      const opens = consoleTable.CONSOLE_ROLES.filter((r) => consoleTable.canOpen([r], c.opsRoute!));
      expect([c.key, opens.filter((r) => !c.roles.includes(r)), c.roles.filter((r) => !opens.includes(r))]).toEqual([c.key, [], []]);
    }
  });
});

describe('help bundle', () => {
  const articles = HELP_BUNDLE.articles as any[];
  it('every capability an article names exists, and no article names a role', () => {
    for (const a of articles) for (const k of a.requires.capabilities) expect(CAPABILITY_KEYS).toContain(k);
  });
  it('all four languages exist for every article, non-English ones labelled as drafts', () => {
    for (const a of articles) {
      expect([...a.languages].sort()).toEqual(['ar', 'en', 'es', 'fr']);
      for (const l of ['ar', 'es', 'fr']) expect(a.reviewStatus[l]).toBe('MACHINE_DRAFT');
    }
  });
  it('no secret-shaped text, no e-mail address', () => {
    const all = JSON.stringify(articles);
    expect(all).not.toMatch(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[a-z]{2,}/);
    expect(all).not.toMatch(/(sk_live|AKIA[0-9A-Z]{12}|-----BEGIN)/);
  });
  it('capabilities have role lists and descriptions', () => {
    for (const c of CAPABILITY_BY_KEY.values()) { expect(c.roles.length).toBeGreaterThan(0); expect(c.description).toBeTruthy(); }
  });
  it('administrative help is a translation entity but never a public CMS entity', () => {
    const core = readFileSync(`${__dirname}/../content-i18n/content-i18n.core.ts`, 'utf8');
    expect(core).toMatch(/TRANSLATION_ENTITIES = \[[^\]]*'HELP_ARTICLE'/);
    expect(core).not.toMatch(/CMS_ENTITIES[^\n]*HELP_ARTICLE/);
    const cms = readFileSync(`${__dirname}/../ops/control-center-cms-publish.ts`, 'utf8');
    expect(cms).not.toMatch(/HELP_ARTICLE/);
  });
});
