import { Global, Module } from '@nestjs/common';
import { GuardianReads } from '../common/ports/guardian-reads';
import { DiagnosticsController } from './diagnostics.controller';
import { DiagnosticsService } from './diagnostics.service';
import { ExternalOrderGuard } from './external-order.guard';
import { LabOrdersService } from './lab-orders.service';
import { WalletService } from './wallet.service';
import { LabIdentityService } from './lab-identity.service';
import { LabIdentityController } from './lab-identity.controller';
import { DiagnosticsWebhookRoutes } from './diagnostics-webhook.routes';

@Global()
@Module({ controllers: [DiagnosticsController, LabIdentityController], providers: [GuardianReads, DiagnosticsService, WalletService, LabOrdersService, ExternalOrderGuard, LabIdentityService, DiagnosticsWebhookRoutes], exports: [WalletService, DiagnosticsService, LabOrdersService, LabIdentityService] })
export class DiagnosticsModule {}
