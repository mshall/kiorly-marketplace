import { Module } from '@nestjs/common';
import { DirectSendService } from '../common/ports/direct-send.service';
import { ChannelsController } from './channels.controller';
import { WaConversationRemote } from './wa-conversation-remote';
import { WhatsAppBookingService } from './whatsapp-booking.service';

@Module({ controllers: [ChannelsController], providers: [WhatsAppBookingService, DirectSendService, WaConversationRemote], exports: [WhatsAppBookingService] })
export class ChannelsModule {}
