import { Global, Module } from '@nestjs/common';
import { BookingController } from './booking.controller';
import { BookingService } from './booking.service';
import { PassportScaleModule } from '../passport-scale/passport-scale-public';
import { BookingWebhookRoutes } from './booking-webhook.routes';

@Global()
@Module({ imports: [PassportScaleModule], controllers: [BookingController], providers: [BookingService, BookingWebhookRoutes], exports: [BookingService] })
export class BookingModule {}
