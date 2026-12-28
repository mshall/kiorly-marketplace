import 'reflect-metadata';
import { Test } from '@nestjs/testing';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { auditOutbox } from '@kiorly/platform/audit-outbox';
import { appRoots, useAppModule } from '@kiorly/platform/service-profile/service-profile-public';
import { AppModule } from '../app.module';
import {
  MarketplaceAuditChainReaderModule, auditChainReaderEnabled, auditChainReaderImports,
} from './marketplace-audit-chain-reader';

const SECRET = Array.from({ length: 48 }, (_, i) => '0123456789abcdef'[(i * 5 + 1) % 16]).join(''); // synthetic test-only pair secret
const remoteEnv = (extra: Record<string, string | undefined> = {}) => ({
  SEPARATION_PORT_AUDIT_CHAIN_READER_REMOTE: 'true',
  SEPARATION_PEER_SHARED_URL: 'http://shared.invalid',
  SEPARATION_PORT_SECRET: SECRET,
  SEPARATION_PORT_CALLER: 'marketplace',
  KIORLY_SERVICE_ROLE: 'marketplace',
  ...extra,
});
const at = new Date('2027-01-01T00:00:00.000Z');
const kiorly = { orgId: 'kiorly' as const, seq: 4, upToAt: at, rowCount: 40 };
const readerOf = (impl: (input: { chain: 'kiorly' | 'comms' }) => Promise<unknown> = async () => kiorly) => ({ latest: jest.fn(impl) });

/**
 * P12-30-F1 / Q-040: Marketplace binding of the owner `auditChain.latest` reader for the legal dashboard `auditSeal` card.
 *  - GATED: AppModule imports `MarketplaceAuditChainReaderModule.forRoot(...)` ONLY when `SEPARATION_PORT_AUDIT_CHAIN_READER_REMOTE` is explicitly `true` (audit-chain-reader
 *    port flag, default OFF); unset/false/global-http keeps the fail-closed `unavailable` card and binds NO `AUDIT_CHAIN_READER` (`KIORLY_AUDIT_CHAIN_READER`).
 *  - ENABLED: the dynamic module is @Global and provides+exports `AUDIT_CHAIN_READER` as a `RemoteAuditChainReader` over the signed `audit-chain-reader.latest` port
 *    (`new RemoteAuditChainReader({ env })`), or an injected `reader` in tests/in-process compositions.
 *  - fail closed: missing SEPARATION_PEER_SHARED_URL / 32+ char SEPARATION_PORT_SECRET refuses at module creation, naming variables only; an invalid flag value throws.
 */
describe('P12-30-F1 Marketplace audit-chain reader binding: flag default OFF, token bound only when REMOTE', () => {
  const source = readFileSync(join(__dirname, '..', 'app.module.ts'), 'utf8');

  it('flag helper: unset/false/global-http is OFF, explicit true (trimmed, any case) is ON, any other value throws', () => {
    expect(auditChainReaderEnabled({})).toBe(false);
    expect(auditChainReaderEnabled({ SEPARATION_PORT_AUDIT_CHAIN_READER_REMOTE: 'false' })).toBe(false);
    expect(auditChainReaderEnabled({ KIORLY_PORT_TRANSPORT: 'http', SEPARATION_PEER_SHARED_URL: 'http://shared.invalid', SEPARATION_PORT_SECRET: SECRET })).toBe(false);
    expect(auditChainReaderEnabled(remoteEnv())).toBe(true);
    expect(auditChainReaderEnabled({ SEPARATION_PORT_AUDIT_CHAIN_READER_REMOTE: ' TRUE ' })).toBe(true);
    for (const bad of ['1', 'yes', 'on', 'remote']) expect(() => auditChainReaderEnabled({ SEPARATION_PORT_AUDIT_CHAIN_READER_REMOTE: bad })).toThrow(/SEPARATION_PORT_AUDIT_CHAIN_READER_REMOTE/);
  });

  it('default imports: OFF yields no module (no AUDIT_CHAIN_READER bound; the dashboard card stays fail-closed unavailable)', () => {
    expect(auditChainReaderImports({})).toEqual([]);
    expect(auditChainReaderImports({ SEPARATION_PORT_AUDIT_CHAIN_READER_REMOTE: 'false' })).toEqual([]);
    expect(auditChainReaderImports({ KIORLY_PORT_TRANSPORT: 'http', SEPARATION_PEER_SHARED_URL: 'http://shared.invalid', SEPARATION_PORT_SECRET: SECRET })).toEqual([]);
  });

  it('REMOTE imports: exactly one global dynamic module exporting AUDIT_CHAIN_READER (KIORLY_AUDIT_CHAIN_READER) as a RemoteAuditChainReader', () => {
    const on = auditChainReaderImports(remoteEnv());
    expect(on).toHaveLength(1);
    expect(on[0].module).toBe(MarketplaceAuditChainReaderModule);
    expect(on[0].global).toBe(true);
    expect(on[0].exports).toContain(auditOutbox.AUDIT_CHAIN_READER);
    const provider = (on[0].providers as Array<{ provide?: unknown; useValue?: unknown }>).find((p) => p.provide === auditOutbox.AUDIT_CHAIN_READER);
    expect(provider).toBeDefined();
    expect(provider?.useValue).toBeInstanceOf(auditOutbox.RemoteAuditChainReader);
    expect(auditOutbox.AUDIT_CHAIN_READER).toBe('KIORLY_AUDIT_CHAIN_READER');
    expect(typeof auditOutbox.RemoteAuditChainReader).toBe('function');
    expect(typeof auditOutbox.assertAuditChainReaderPortConfig).toBe('function');
  });

  it('REMOTE fails closed at module creation when the peer URL or 32+ char secret is missing, naming variables only; an invalid flag value throws', () => {
    expect(() => auditChainReaderImports(remoteEnv({ SEPARATION_PEER_SHARED_URL: undefined }))).toThrow(/SEPARATION_PEER_SHARED_URL/);
    expect(() => auditChainReaderImports(remoteEnv({ SEPARATION_PORT_SECRET: 'short' }))).toThrow(/SEPARATION_PORT_SECRET/);
    // Assembled from parts at run time (never a credential, never a secret-shaped literal in the source): the short value must not be echoed by the error.
    const sentinel = ['SENTINEL', 'SHORT', '991'].join('_');
    try {
      auditChainReaderImports(remoteEnv({ SEPARATION_PORT_SECRET: sentinel }));
      throw new Error('expected throw');
    } catch (e) {
      expect(String((e as Error).message)).toContain('SEPARATION_PORT_SECRET');
      expect(String((e as Error).message)).not.toContain(sentinel);
    }
    expect(() => auditChainReaderImports({ SEPARATION_PORT_AUDIT_CHAIN_READER_REMOTE: 'yes' })).toThrow(/must be/);
  });

  it('LOCAL forRoot is inert (no AUDIT_CHAIN_READER provider, no export) and REMOTE forRoot with an injected reader binds exactly that reader', () => {
    const local = MarketplaceAuditChainReaderModule.forRoot({ env: {} });
    expect(local.providers ?? []).toEqual([]);
    expect(local.exports ?? []).toEqual([]);
    const reader = readerOf();
    const remote = MarketplaceAuditChainReaderModule.forRoot({ env: remoteEnv(), reader: reader as never });
    const provider = (remote.providers as Array<{ provide?: unknown; useValue?: unknown }>).find((p) => p.provide === auditOutbox.AUDIT_CHAIN_READER);
    expect(provider?.useValue).toBe(reader);
  });

  it('the @Global module resolves AUDIT_CHAIN_READER through real Nest DI and delegates latest({chain}) to the bound reader', async () => {
    const reader = readerOf();
    const mod = await Test.createTestingModule({ imports: [MarketplaceAuditChainReaderModule.forRoot({ env: remoteEnv(), reader: reader as never })] }).compile();
    const bound = mod.get<auditOutbox.AuditChainReader>(auditOutbox.AUDIT_CHAIN_READER);
    expect(bound).toBe(reader);
    await expect(bound.latest({ chain: 'kiorly' })).resolves.toEqual(kiorly);
    expect(reader.latest).toHaveBeenCalledWith({ chain: 'kiorly' });
    await mod.close();
  });

  it('app.module.ts spreads ...auditChainReaderImports() in the imports list (before OpsModule/CommsModule); default env binds nothing', () => {
    expect(source).toContain("import { MarketplaceAuditChainReaderModule, auditChainReaderImports } from './audit-chain-reader/audit-chain-reader-public';");
    expect(source).not.toContain('./audit-chain-reader/marketplace-audit-chain-reader'); // root imports the public facade only
    expect(source).toContain('...auditChainReaderImports(),');
    const atSpread = source.indexOf('...auditChainReaderImports(),');
    expect(atSpread).toBeGreaterThan(0);
    expect(atSpread).toBeLessThan(source.indexOf('OpsModule,'));
    expect(auditChainReaderEnabled()).toBe(false);
    useAppModule(AppModule);
    const names = appRoots().map((r) => ((r as { module?: Function }).module ?? (r as Function)).name);
    expect(names).not.toContain('MarketplaceAuditChainReaderModule'); // default OFF: no reader bound in the default graph
  });
});
