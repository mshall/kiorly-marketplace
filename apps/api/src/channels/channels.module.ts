import { Module } from '@nestjs/common';
import { DirectSendService } from '../common/ports/direct-send.service';
import { NotificationPreferenceWrites } from '../common/ports/notification-preference-writes';
import { ChannelsController } from './channels.controller';
import { WaConversationRemote } from './wa-conversation-remote';
import { WhatsAppBookingService } from './whatsapp-booking.service';

@Module({ controllers: [ChannelsController], providers: [WhatsAppBookingService, DirectSendService, WaConversationRemote, NotificationPreferenceWrites], exports: [WhatsAppBookingService] })
export class ChannelsModule {}
