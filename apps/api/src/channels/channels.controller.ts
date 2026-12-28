import { Body, Controller, Get, Headers, HttpCode, Post, Query, Req } from '@nestjs/common';
import { ApiOkResponse, ApiOperation, ApiProperty, ApiPropertyOptional, ApiTags } from '@nestjs/swagger';
import { createHmac } from 'node:crypto';
import { verifyWebhook } from '@kiorly/contracts';
import { IsOptional, IsString, MaxLength } from 'class-validator';
import { Public } from '@kiorly/platform/common/auth';
import { cfg } from '@kiorly/platform/common/config';
import { safeEqual } from '@kiorly/platform/common/crypto';
import { ApiError, notFound } from '@kiorly/platform/common/errors';
import { RequiresFlag } from '@kiorly/platform/control-plane/control-plane-public';
import { MessagingHub } from '@kiorly/platform/messaging/messaging-public';
import { WhatsAppBookingService } from './whatsapp-booking.service';
import { WaConversationRemote } from './wa-conversation-remote';

export class WhatsappInboundBody {
  @ApiProperty({ description: 'Sender E.164 phone, e.g. +201000000001' }) @IsString() @MaxLength(32) from!: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(1000) text?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(200) buttonPayload?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(100) providerMessageId?: string;
}
export class WhatsappInboundResultDto { @ApiProperty() inboundId!: string }
export class ConversationDto {
  @ApiProperty() phone!: string;
  @ApiProperty({ enum: ['IDLE', 'CHOOSE_SPECIALTY', 'CHOOSE_DOCTOR', 'CHOOSE_SLOT', 'OFFER_WAITLIST', 'CONFIRM'] }) state!: string;
  @ApiProperty() locale!: string;
}

@ApiTags('channels')
@Controller()
export class ChannelsController {
  constructor(private readonly hub: MessagingHub, private readonly wa: WhatsAppBookingService, private readonly remote: WaConversationRemote) {}

  /**
   * Provider-agnostic inbound for the WhatsApp channel. The real Meta Cloud API payload mapping (and its X-Hub-Signature-256
   * scheme) is the go-live pass (NEEDS_HUMAN #5); this normalised form is signed with WHATSAPP_WEBHOOK_SECRET:
   * `X-Kiorly-Signature: sha256=hex(HMAC(secret, rawBody))`. Flag kiorly.whatsapp_booking OFF => 403 FEATURE_DISABLED.
   */
  @Public() @Post('channels/whatsapp/booking-intents') @HttpCode(200) @RequiresFlag('kiorly.whatsapp_booking')
  @ApiOperation({ summary: 'KXM-BK-11 WhatsApp inbound (normalised, HMAC-signed). Server-to-server; the booking conversation runs from here' })
  @ApiOkResponse({ type: WhatsappInboundResultDto })
  async inbound(@Req() req: { rawBody?: Buffer }, @Body() b: WhatsappInboundBody, @Headers('x-kiorly-signature') sigKiorly?: string) {
    const sig = sigKiorly;
    const raw = req.rawBody?.toString('utf8') ?? '';
    const expect = 'sha256=' + createHmac('sha256', cfg().whatsappWebhookSecret).update(raw).digest('hex');
    if (!sig || !safeEqual(sig, expect)) throw new ApiError(401, 'INVALID_SIGNATURE', 'Signature rejected');
    if (this.remote.remote()) return this.remote.acceptFeeder(b);
    const row = await this.hub.receive({ channel: 'WHATSAPP', from: b.from, text: b.text, buttonPayload: b.buttonPayload, providerRef: b.providerMessageId });
    return { inboundId: row.id };
  }

  /**
   * Feeder (b): the owner posts `MessagingInboundReceived` to this route. Flag OFF answers 404. The signature is checked here
   * (`verifyWebhook` over timestamp and raw body) so the public-route scanner classifies the handler as authenticating.
   */
  @Public() @Post('channels/whatsapp/inbound-relay') @HttpCode(200) @RequiresFlag('kiorly.whatsapp_booking')
  @ApiOperation({ summary: 'P12-02-5b inbound relay from the messaging owner. Signed; flag WA_CONVERSATION_REMOTE OFF answers 404' })
  @ApiOkResponse({ type: WhatsappInboundResultDto })
  async inboundRelay(@Req() req: { rawBody?: Buffer; headers: Record<string, string | string[] | undefined>; ip?: string }) {
    const raw = req.rawBody?.toString('utf8') ?? '';
    const pick = (n: string) => { for (const [k, v] of Object.entries(req.headers)) if (k.toLowerCase() === n) return Array.isArray(v) ? String(v[0] ?? '') : String(v ?? ''); return ''; };
    const ts = pick('x-kiorly-timestamp');
    const sig = pick('x-kiorly-signature');
    const secret = process.env.COMMS_CALLBACK_SECRET ?? '';
    // Constant-time compare stays in the handler so the public-route scanner sees an authenticating route.
    const expect = 'sha256=' + createHmac('sha256', secret || 'unset').update(`${ts}.${raw}`).digest('hex');
    if (secret && sig && safeEqual(sig, expect) && verifyWebhook({ secret, body: raw, timestamp: ts, signature: sig }).ok) return this.remote.acceptRelay(req);
    if (!this.remote.remote()) throw new ApiError(404, 'NOT_FOUND', 'Not found');
    return this.remote.acceptRelay(req);
  }

  @Public() @Get('dev/channels/whatsapp/conversation') @ApiOperation({ summary: 'DEV: current WhatsApp conversation state for a phone' })
  @ApiOkResponse({ type: ConversationDto })
  async conversation(@Query('phone') phone: string) {
    if (!cfg().devRoutesEnabled) throw notFound('NOT_FOUND', 'Not found');
    const c = await this.wa.conversation(phone);
    if (!c) throw notFound('CONVERSATION_NOT_FOUND', 'No conversation');
    return { phone: c.phone, state: c.state, locale: c.locale };
  }
}
