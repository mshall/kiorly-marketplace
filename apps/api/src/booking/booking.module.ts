import { OPS_BOOKINGS } from '../common/ports/ops-zone.port';
import { Global, Module } from '@nestjs/common';
import { BookingController } from './booking.controller';
import { BookingService } from './booking.service';
import { PassportScaleModule } from '../passport-scale/passport-scale-public';
import { BookingWebhookRoutes } from './booking-webhook.routes';

@Global()
@Module({ imports: [PassportScaleModule], controllers: [BookingController], providers: [{ provide: OPS_BOOKINGS, useExisting: BookingService }, BookingService, BookingWebhookRoutes], exports: [OPS_BOOKINGS, BookingService] })
export class BookingModule {}
