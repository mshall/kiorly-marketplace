import { GROWTH_DEFAULT_PAYLOADS } from './config/growth-defaults';

/** Cross-repository contract: the provider service (kiorly-provider-services) keeps a fallback copy of WIDGET_POLICY and asserts the same fixture in its widget-policy spec. */
const WIDGET_POLICY_CONTRACT = { maxOriginsPerOrg: 10, allowLocalhostOrigins: false, sessionTokenTtlSeconds: 900, maxActiveHoldsPerPhone: 3, maxActiveHoldsPerIpHash: 5, sdkCacheSeconds: 31536000 };

describe('WIDGET_POLICY growth default (contract with the provider service)', () => {
  it('matches the fixture the provider fallback is pinned to', () => {
    expect((GROWTH_DEFAULT_PAYLOADS as Record<string, unknown>).WIDGET_POLICY).toMatchObject(WIDGET_POLICY_CONTRACT);
  });
});
