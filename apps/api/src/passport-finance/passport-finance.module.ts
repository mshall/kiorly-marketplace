import { Module } from '@nestjs/common';
import { ControlPlaneModule } from '@kiorly/platform/control-plane/control-plane-public';
import { PrismaModule } from '@kiorly/platform/prisma/prisma.module';
import { payOwnerIsRemoteProvider, payReadsProvider } from '../common/pay-reads-provider';
import { PassportCoverageService } from './passport-coverage.service';
import { PassportFinanceController } from './passport-finance.controller';
import { PassportFinanceIssueService } from './passport-finance-issue.service';
import { PassportFinancePartnerController } from './passport-finance-partner.controller';
import { PassportFinanceService } from './passport-finance.service';

/** PASSPORT_SCALE_01 s15 + s16 (ps-06): patient financial center over the Kiorly Pay journal, and insurance readiness. Adds no money movement. */
@Module({ imports: [PrismaModule, ControlPlaneModule], controllers: [PassportFinanceController, PassportFinancePartnerController], providers: [payReadsProvider, payOwnerIsRemoteProvider, PassportFinanceService, PassportFinanceIssueService, PassportCoverageService], exports: [PassportFinanceService, PassportFinanceIssueService, PassportCoverageService] })
export class PassportFinanceModule {}
