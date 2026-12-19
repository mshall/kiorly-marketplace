import { Module } from '@nestjs/common';
import { PrismaModule } from '../prisma/prisma.module';
import { PrismaService } from '../prisma/prisma.service';
import { ProviderDomainsModule, ProviderDomainsRepoToken, ProviderDomainsService, type RegistryRepo } from '../provider-domains/provider-domains-public';
import { ProviderSitesService, type AccessPort, type ContextPort } from './provider-sites.service';
import { PrismaSitesRepo } from './prisma-sites-repo';
import { ProviderDomainsRegistryGateway } from './registry-gateway';
import { previewSecrets } from './provider-sites.config';
import { SitesAccessToken, SitesContextToken, SitesRepoToken } from './provider-sites.tokens';
import { AdapterGateway } from './adapter-contract';

/**
 * Safe defaults until the product lanes bind real ports: no module is entitled, no media has consent, every membership is "revoked". The engine therefore cannot publish anything
 * by accident in a deployed environment; lanes V6-C..I replace SitesContextToken and SitesAccessToken with product-backed providers.
 */
const denyContext: ContextPort = { publishContext: async () => ({ entitledModules: new Set(), consentedMedia: new Set(), prerequisites: [{ code: 'CONTEXT_PORT_NOT_BOUND', fixLink: 'platform' }] }) };
const denyAccess: AccessPort = { currentRoles: async () => null };

@Module({
  imports: [PrismaModule, ProviderDomainsModule],
  providers: [
    { provide: SitesRepoToken, inject: [PrismaService], useFactory: (db: PrismaService) => new PrismaSitesRepo(db) },
    { provide: SitesContextToken, useValue: denyContext },
    { provide: SitesAccessToken, useValue: denyAccess },
    { provide: AdapterGateway, useFactory: () => new AdapterGateway() },
    {
      provide: ProviderSitesService, inject: [SitesRepoToken, ProviderDomainsService, ProviderDomainsRepoToken, SitesContextToken, SitesAccessToken],
      useFactory: (repo: PrismaSitesRepo, domains: ProviderDomainsService, reg: RegistryRepo, ctx: ContextPort, access: AccessPort) => new ProviderSitesService(repo, new ProviderDomainsRegistryGateway(domains, reg), ctx, access, { previewSecrets: previewSecrets() }),
    },
  ],
  exports: [ProviderSitesService, AdapterGateway, SitesRepoToken],
})
export class ProviderSitesModule {}
