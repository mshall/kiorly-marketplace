import { Module } from '@nestjs/common';
import { PrismaModule } from '@kiorly/platform/prisma/prisma.module';
import { STORAGE, storageAdapter } from '../records/records-public';
import { PatientOrganizerController } from './patient-organizer.controller';
import { PatientOrganizerService } from './patient-organizer.service';

/** V7-B Personal Health Organizer + My Doctors. Additive tables; environment switch only (PATIENT_ORGANIZER_ENABLED). Exports the service so the provider-link flow can confirm a connection. */
@Module({ imports: [PrismaModule], controllers: [PatientOrganizerController], providers: [PatientOrganizerService, { provide: STORAGE, useFactory: storageAdapter }], exports: [PatientOrganizerService] })
export class PatientOrganizerModule {}
