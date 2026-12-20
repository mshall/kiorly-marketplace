import { Global, Module } from '@nestjs/common';
import { KiorlyModule } from '../kiorly/kiorly-public';
import { WaitlistController } from './waitlist.controller';
import { WaitlistService } from './waitlist.service';
import { WaitlistWebhookRoutes } from './waitlist-webhook.routes';

@Global()
@Module({ imports: [KiorlyModule], controllers: [WaitlistController], providers: [WaitlistService, WaitlistWebhookRoutes], exports: [WaitlistService] })
export class WaitlistModule {}
