import { Module } from '@nestjs/common';
import { ServicePortsModule } from '@kiorly/platform/service-ports/service-ports-public';
import { PatientIdentityMarketHandler } from './patient-identity-market.handler';

/** Not in AppModule (the monolith has no remote ports): added by the marketplace service entry point only, next to ServicePortsModule. */
@Module({ imports: [ServicePortsModule], providers: [PatientIdentityMarketHandler] })
export class PatientIdentityMarketModule {}
