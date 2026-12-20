import { OPS_BOOKINGS } from '../common/ports/ops-zone.port';
import { Global, Module } from '@nestjs/common';
import { BookingController } from './booking.controller';
import { BookingService } from './booking.service';
import { PassportScaleModule } from '../passport-scale/passport-scale-public';
import { BookingWebhookRoutes } from './booking-webhook.routes';
import { OWNER_READ_PROVIDERS, OWNER_READ_TOKENS } from './owner-reads.providers';

@Global()
@Module({ imports: [PassportScaleModule], controllers: [BookingController], providers: [{ provide: OPS_BOOKINGS, useExisting: BookingService }, BookingService, BookingWebhookRoutes, ...OWNER_READ_PROVIDERS], exports: [OPS_BOOKINGS, BookingService, ...OWNER_READ_TOKENS] })
export class BookingModule {}
