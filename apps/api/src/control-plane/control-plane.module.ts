import { Global, Module } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { ControlPlaneController } from './control-plane.controller';
import { FlagGuard } from './flag.guard';
import { FlagDefinitionSyncService } from './flag-definition-sync.service';
import { FlagsService } from './flags.service';
import { ProductKeyGuard } from './product-key.guard';

@Global()
@Module({ controllers: [ControlPlaneController], providers: [FlagsService, FlagDefinitionSyncService, ProductKeyGuard, { provide: APP_GUARD, useClass: FlagGuard }], exports: [FlagsService, FlagDefinitionSyncService] })
export class ControlPlaneModule {}
