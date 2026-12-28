import { Module, type DynamicModule } from '@nestjs/common';
import { auditOutbox } from '@kiorly/platform/audit-outbox';

/**
 * P12-30-F1 / Q-040: bind the owner `auditChain.latest` reader in the Marketplace legal dashboard.
 *
 * `InternalDashboardsService.legal()` already injects the optional `AUDIT_CHAIN_READER` (`KIORLY_AUDIT_CHAIN_READER`) token provided by
 * `@kiorly/platform/audit-outbox`; unbound or failing, the `auditSeal` card is the explicit `{ id: 'auditSeal', state: 'unavailable', figures: [] }`. This module
 * binds that token to a `RemoteAuditChainReader` over the signed `audit-chain-reader.latest` port (`@kiorly/platform` 0.84.0 P12-30-F1) so the card shows the OWNER
 * `kiorly` checkpoint (seq / upToAt) and never the local `AuditChainCheckpoint` table.
 *
 * Default OFF, like every port: the AppModule spread `...auditChainReaderImports()` yields NO module unless `SEPARATION_PORT_AUDIT_CHAIN_READER_REMOTE` is
 * explicitly `true`; unset/false (and the global-http mode alone) keeps today's fail-closed `unavailable` card and binds no reader. With the flag ON the module is
 * `@Global` and provides+exports `AUDIT_CHAIN_READER` as one `RemoteAuditChainReader({ env })`; a missing `SEPARATION_PEER_SHARED_URL` or 32+ character
 * `SEPARATION_PORT_SECRET` refuses at module creation (start-up) naming variables only; any other flag value throws. `reader` is the test/in-process override.
 * Nothing here reads Prisma or `AuditChainCheckpoint`, writes, adds a controller or route, or changes a flag value/gate.
 */
export type AuditChainReaderEnv = Record<string, string | undefined>;

export interface MarketplaceAuditChainReaderOptions {
  env?: AuditChainReaderEnv;
  /** Test/in-process reader override. Default: `new RemoteAuditChainReader({ env })` over the signed `audit-chain-reader.latest` port. */
  reader?: auditOutbox.AuditChainReader;
}

/** True only when the caller-side port flag `SEPARATION_PORT_AUDIT_CHAIN_READER_REMOTE` is explicitly `true`; any other non-false value throws. */
export const auditChainReaderEnabled = (env: AuditChainReaderEnv = process.env): boolean =>
  auditOutbox.auditChainReaderPortMode(env) === 'REMOTE';

/**
 * Modules the AppModule roots add for the owner `auditChain.latest` reader: none by default (flag OFF -> the dashboard card stays `unavailable`), one `@Global`
 * `MarketplaceAuditChainReaderModule.forRoot({ env })` when the remote flag is on (fail closed on missing peer URL / secret at module creation).
 */
export const auditChainReaderImports = (env: AuditChainReaderEnv = process.env): DynamicModule[] =>
  auditChainReaderEnabled(env) ? [MarketplaceAuditChainReaderModule.forRoot({ env })] : [];

@Module({})
export class MarketplaceAuditChainReaderModule {
  static forRoot(options: MarketplaceAuditChainReaderOptions = {}): DynamicModule {
    const env = options.env ?? process.env;
    const mode = auditOutbox.assertAuditChainReaderPortConfig(env); // throws on an invalid flag value or REMOTE without shared peer URL + 32+ char secret (names only)
    if (mode !== 'REMOTE') return { module: MarketplaceAuditChainReaderModule, global: true, providers: [], exports: [] };
    const reader = options.reader ?? new auditOutbox.RemoteAuditChainReader({ env });
    return {
      module: MarketplaceAuditChainReaderModule,
      global: true,
      providers: [{ provide: auditOutbox.AUDIT_CHAIN_READER, useValue: reader }],
      exports: [auditOutbox.AUDIT_CHAIN_READER],
    };
  }
}
