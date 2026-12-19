import { Module } from '@nestjs/common';
import { PrismaModule } from '../prisma/prisma.module';
import { RelationshipsModule } from '../relationships/relationships-public';
import { ProviderDomainsSelfController } from './provider-domains-self.controller';
import { PrismaService } from '../prisma/prisma.service';
import { ProviderDomainsAdminController } from './provider-domains.controller';
import { ProviderDomainsGuard, loadProviderDomainsConfig } from './provider-domains.config';
import { ProviderDomainsService, noopNotifier, noopPurger, type DnsProbe } from './provider-domains.service';
import { NodeDnsProbe } from './node-dns-probe';
import { PrismaRegistry } from './prisma-registry';
import { ProviderDomainsRepoToken } from './provider-domains.tokens';

/**
 * PROVIDER DOMAINS V5-A: authoritative domain registry, verified host resolver, ingress contract. New tables only (Provider*).
 * Cache purging, TLS issuance and owner notification are ports with no-op defaults; lanes V5-D (TLS, CDN) and V5-F (entitlements, notices) bind them.
 */
@Module({
  imports: [PrismaModule, RelationshipsModule],
  controllers: [ProviderDomainsAdminController, ProviderDomainsSelfController],
  providers: [
    ProviderDomainsGuard,
    { provide: ProviderDomainsRepoToken, inject: [PrismaService], useFactory: (db: PrismaService) => new PrismaRegistry(db) },
    { provide: ProviderDomainsService, inject: [ProviderDomainsRepoToken], useFactory: (repo: PrismaRegistry) => new ProviderDomainsService(repo, loadProviderDomainsConfig(), new NodeDnsProbe() as DnsProbe, noopPurger, noopNotifier) },
  ],
  exports: [ProviderDomainsService, ProviderDomainsRepoToken],
})
export class ProviderDomainsModule {}
