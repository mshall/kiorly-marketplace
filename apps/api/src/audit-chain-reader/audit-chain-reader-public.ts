/**
 * Public façade of the P12-30-F1 / Q-040 Marketplace audit-chain reader binding (module `audit-chain-reader`): the ONLY entry AppModule and other
 * modules may import from this directory.
 */
export {
  MarketplaceAuditChainReaderModule, auditChainReaderEnabled, auditChainReaderImports,
  type AuditChainReaderEnv, type MarketplaceAuditChainReaderOptions,
} from './marketplace-audit-chain-reader';
