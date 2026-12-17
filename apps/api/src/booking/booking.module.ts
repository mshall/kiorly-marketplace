import { Global, Module } from '@nestjs/common';
import { BookingController } from './booking.controller';
import { BookingService } from './booking.service';
import { PassportScaleModule } from '../passport-scale/passport-scale-public';

@Global()
@Module({ imports: [PassportScaleModule], controllers: [BookingController], providers: [BookingService], exports: [BookingService] })
export class BookingModule {}
