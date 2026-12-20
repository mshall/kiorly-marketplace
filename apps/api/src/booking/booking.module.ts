import { OPS_BOOKINGS } from '../common/ports/ops-zone.port';
import { PROVIDER_OWNED_ACCESS } from '../common/ports/owner-reads.port';
import { Global, Module } from '@nestjs/common';
import { BookingController } from './booking.controller';
import { BookingService } from './booking.service';
import { PassportScaleModule } from '../passport-scale/passport-scale-public';
import { BookingWebhookRoutes } from './booking-webhook.routes';
import { BookingZoneReads } from './booking-zone-reads';
import { OWNER_READ_PROVIDERS, OWNER_READ_PROVIDERS_2, OWNER_ACCESS_PROVIDERS, OWNER_READ_TOKENS, OWNER_READ_TOKENS_2 } from './owner-reads.providers';

@Global()
@Module({ imports: [PassportScaleModule], controllers: [BookingController], providers: [BookingZoneReads, { provide: OPS_BOOKINGS, useExisting: BookingService }, BookingService, BookingWebhookRoutes, ...OWNER_READ_PROVIDERS, ...OWNER_READ_PROVIDERS_2, ...OWNER_ACCESS_PROVIDERS], exports: [OPS_BOOKINGS, BookingService, ...OWNER_READ_TOKENS, ...OWNER_READ_TOKENS_2, PROVIDER_OWNED_ACCESS] })
export class BookingModule {}
