import { Global, Module } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { AdminOptionsController } from './admin-options.controller';
import { ApprovalsController } from './approvals.controller';
import { ApprovalsService } from './approvals.service';
import { ControlPlaneController } from './control-plane.controller';
import { FlagGuard } from './flag.guard';
import { FlagsService } from './flags.service';
import { ProductKeyGuard } from './product-key.guard';

@Global()
@Module({ controllers: [ControlPlaneController, ApprovalsController, AdminOptionsController], providers: [FlagsService, ApprovalsService, ProductKeyGuard, { provide: APP_GUARD, useClass: FlagGuard }], exports: [FlagsService] })
export class ControlPlaneModule {}
