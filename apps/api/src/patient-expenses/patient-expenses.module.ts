import { Module } from '@nestjs/common';
import { PassportFinanceModule } from '../passport-finance/passport-finance-public';
import { PrismaModule } from '@kiorly/platform/prisma/prisma.module';
import { STORAGE, storageAdapter } from '../records/records-public';
import { GuardianReads } from '../common/ports/guardian-reads';
import { PatientExpensesController } from './patient-expenses.controller';
import { PatientExpensesService } from './patient-expenses.service';

/** V7-E (Patient First 07, section 07): private manual expense ledger beside the Passport financial center. Reads settled payments, moves no money, adds one table. */
@Module({ imports: [PrismaModule, PassportFinanceModule], controllers: [PatientExpensesController], providers: [GuardianReads, PatientExpensesService, { provide: STORAGE, useFactory: storageAdapter }] })
export class PatientExpensesModule {}
