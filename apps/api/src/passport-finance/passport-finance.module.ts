import { Module } from '@nestjs/common';
import { ControlPlaneModule } from '../control-plane/control-plane-public';
import { PrismaModule } from '../prisma/prisma.module';
import { PassportCoverageService } from './passport-coverage.service';
import { PassportFinanceController } from './passport-finance.controller';
import { PassportFinanceService } from './passport-finance.service';

/** PASSPORT_SCALE_01 s15 + s16 (ps-06): patient financial center over the Kiorly Pay journal, and insurance readiness. Adds no money movement. */
@Module({ imports: [PrismaModule, ControlPlaneModule], controllers: [PassportFinanceController], providers: [PassportFinanceService, PassportCoverageService], exports: [PassportFinanceService, PassportCoverageService] })
export class PassportFinanceModule {}
