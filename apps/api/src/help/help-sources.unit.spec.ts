import 'reflect-metadata';
import { HelpSourcesModule } from './help-sources.module';
import { serviceExtras } from '../service-bootstrap';

/**
 * P12-07 C1: HELP_ARTICLE translation sources must not depend on HelpModule being mounted. Isolated per test with jest.isolateModules, because the registry
 * is process-global.
 */
const peerEnv: Record<string, string | undefined> = { SEPARATION_PEER_PROVIDER_URL: 'http://provider.invalid', SEPARATION_PORT_SECRET: 'p'.repeat(40) }; // test fixture values only

const idsOf = (items: Array<{ entity: string; entityKey: string; field: string }>) => items.map((i) => `${i.entity}|${i.entityKey}|${i.field}`).sort();

describe('HELP_ARTICLE translation-source registration (HelpSourcesModule)', () => {
  it('registers every help-article source without HelpModule, and the set equals what HelpModule registers (parity, no duplicates)', () => {
    let alone: string[] = [];
    let viaHelp: string[] = [];
    let both: string[] = [];
    jest.isolateModules(() => {
      const reg = require('@kiorly/platform/content-i18n/content-i18n-public') as typeof import('@kiorly/platform/content-i18n/content-i18n-public');
      const { HelpSourcesModule: S } = require('./help-sources.module') as typeof import('./help-sources.module');
      expect(reg.staticSources('HELP_ARTICLE')).toEqual([]);
      new S().onModuleInit();
      alone = idsOf(reg.staticSources('HELP_ARTICLE'));
    });
    jest.isolateModules(() => {
      const reg = require('@kiorly/platform/content-i18n/content-i18n-public') as typeof import('@kiorly/platform/content-i18n/content-i18n-public');
      const { HelpModule: H } = require('@kiorly/platform/help/help-public') as typeof import('@kiorly/platform/help/help-public');
      new H().onModuleInit();
      viaHelp = idsOf(reg.staticSources('HELP_ARTICLE'));
    });
    jest.isolateModules(() => {
      const reg = require('@kiorly/platform/content-i18n/content-i18n-public') as typeof import('@kiorly/platform/content-i18n/content-i18n-public');
      const { HelpModule: H } = require('@kiorly/platform/help/help-public') as typeof import('@kiorly/platform/help/help-public');
      const { HelpSourcesModule: S } = require('./help-sources.module') as typeof import('./help-sources.module');
      new H().onModuleInit();
      new S().onModuleInit();
      both = idsOf(reg.staticSources('HELP_ARTICLE'));
    });
    expect(alone).toHaveLength(75);
    expect(alone).toEqual(viaHelp);
    expect(both).toEqual(viaHelp);
    expect(new Set(both).size).toBe(both.length);
  });

  it('pins the registration key: HelpSourcesModule and the platform HelpModule both register under exactly HELP_ARTICLE, so the two replace each other (keyed Map set)', () => {
    // The parity test above cannot catch a key change (staticSources(entity) filters by item.entity and dedupes by id), so spy on the registry call itself.
    const keysOf = (load: () => void): unknown[] => {
      const calls: unknown[] = [];
      jest.isolateModules(() => {
        jest.doMock('@kiorly/platform/content-i18n/content-i18n-sources-public', () => {
          const actual = jest.requireActual('@kiorly/platform/content-i18n/content-i18n-sources-public');
          return { ...actual, registerContentSources: jest.fn((...args: unknown[]) => { calls.push(args[0]); return actual.registerContentSources(...args); }) };
        });
        load();
      });
      jest.dontMock('@kiorly/platform/content-i18n/content-i18n-sources-public');
      return calls;
    };
    const viaSources = keysOf(() => { const { HelpSourcesModule: S } = require('./help-sources.module') as typeof import('./help-sources.module'); new S().onModuleInit(); });
    const viaHelp = keysOf(() => { const { HelpModule: H } = require('@kiorly/platform/help/help-public') as typeof import('@kiorly/platform/help/help-public'); new H().onModuleInit(); });
    expect(viaSources).toEqual(['HELP_ARTICLE']);
    expect(viaHelp).toEqual(['HELP_ARTICLE']);
    expect(viaSources[0]).toBe(viaHelp[0]);
  });

  it('is part of the marketplace service extras, independent of every slot flag (always mounted)', () => {
    expect(serviceExtras('marketplace', peerEnv)).toContain(HelpSourcesModule);
    expect(serviceExtras('marketplace', { ...peerEnv, SERVICE_EXCLUSIONS_HELP_STATUS_OWNER: 'true' })).toContain(HelpSourcesModule);
  });
});
