import { Module } from '@nestjs/common';
import { PassportModule } from '@kiorly/platform/passport/passport-public';
import { PassportCareModule } from '../passport-care/passport-care-public';
import { PrismaModule } from '@kiorly/platform/prisma/prisma.module';
import { PlatformScopedLocalReadsAdapter } from '@kiorly/platform/service-ports/service-ports-public';
import { OffboardingRelationshipRevoker } from './offboarding-relationship-revoke';
import { PassportV2G4Guard } from './passport-v2-g4-flags';
import { PassportV2G4MeController, PassportV2G4OpsController, PassportV2G4PartnerController, PassportV2G4PublicController } from './passport-v2-g4.controller';
import { PersonaService } from './persona.service';
import { ProviderIdentityService } from './provider-identity.service';
import { ProviderTransitionService } from './provider-transition.service';
import { ServiceCatalogService } from './service-catalog.service';

/** PASSPORT V2 group g4: master service catalogue (s09), global provider identity (s10), personas (s11), provider transitions (s12). New tables only (Pv2*). */
@Module({
  imports: [PrismaModule, PassportModule, PassportCareModule],
  controllers: [PassportV2G4MeController, PassportV2G4PublicController, PassportV2G4PartnerController, PassportV2G4OpsController],
  providers: [PassportV2G4Guard, ServiceCatalogService, ProviderIdentityService, PersonaService, ProviderTransitionService, OffboardingRelationshipRevoker, PlatformScopedLocalReadsAdapter],
  exports: [ServiceCatalogService, ProviderIdentityService, PersonaService, ProviderTransitionService],
})
export class PassportV2G4Module {}
