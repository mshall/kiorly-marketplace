import { Controller, Headers, HttpCode, Post, Req } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { Public } from '@kiorly/platform/common/auth';
import { ApiError } from '@kiorly/platform/common/errors';
import { OwnerInboxWebhookReceiver } from './owner-inbox-receiver';

/**
 * Q-139 group 3: the five public signed receiver routes, served by the Marketplace-owned receiver while
 * `SEPARATION_WEBHOOK_RECEIVER_OWNER_INBOX=true` (default OFF: `WebhooksOwnerModule.register` adds no controller, so the platform
 * `WebhooksController` keeps serving them unchanged). Paths, headers, HMAC scheme, status codes and `{status}` answers are identical to
 * `WebhooksController`; only the persistence target changes (replicated-kernel `InboxEvent`, no PLATFORM table).
 */
@ApiTags('webhooks')
@Controller('webhooks')
export class OwnerInboxWebhookController {
  constructor(private readonly svc: OwnerInboxWebhookReceiver) {}

  private raw(req: { rawBody?: Buffer }): string {
    const raw: Buffer | undefined = req.rawBody;
    if (!raw) throw new ApiError(400, 'RAW_BODY_REQUIRED', 'raw body unavailable');
    return raw.toString('utf8');
  }

  @Public() @Post('kiorly') @HttpCode(200)
  @ApiOperation({ summary: 'Kiorly outbox webhook (owner-inbox receiver): X-Kiorly-Signature sha256=HMAC(ts.rawBody), de-duplicated on eventId in InboxEvent' })
  async kiorly(@Req() req: any, @Headers('x-kiorly-signature') sig?: string, @Headers('x-kiorly-timestamp') ts?: string, @Headers('x-kiorly-event-id') hdrId?: string) {
    return this.svc.receive(this.raw(req), { signature: sig, timestamp: ts, eventIdHeader: hdrId });
  }

  @Public() @Post('pharmacy') @HttpCode(200)
  @ApiOperation({ summary: 'Kiorly Pharmacy outbox webhook (owner-inbox receiver): same signature scheme, per-partner secret by X-Kiorly-Client-Key' })
  async pharmacy(@Req() req: any, @Headers('x-kiorly-signature') sig?: string, @Headers('x-kiorly-timestamp') ts?: string, @Headers('x-kiorly-event-id') hdrId?: string, @Headers('x-kiorly-client-key') clientKey?: string) {
    return this.svc.receive(this.raw(req), { signature: sig, timestamp: ts, eventIdHeader: hdrId, clientKey }, 'pharmacy');
  }

  @Public() @Post('lab') @HttpCode(200)
  @ApiOperation({ summary: 'Kiorly Lab outbox webhook (owner-inbox receiver): same signature scheme, per-partner secret by X-Kiorly-Client-Key' })
  async lab(@Req() req: any, @Headers('x-kiorly-signature') sig?: string, @Headers('x-kiorly-timestamp') ts?: string, @Headers('x-kiorly-event-id') hdrId?: string, @Headers('x-kiorly-client-key') clientKey?: string) {
    return this.svc.receive(this.raw(req), { signature: sig, timestamp: ts, eventIdHeader: hdrId, clientKey }, 'lab');
  }

  @Public() @Post('radiology') @HttpCode(200)
  @ApiOperation({ summary: 'Kiorly Radiology outbox webhook (owner-inbox receiver): restricted event types, per-registration secret' })
  async radiology(@Req() req: any, @Headers('x-kiorly-signature') sig?: string, @Headers('x-kiorly-timestamp') ts?: string, @Headers('x-kiorly-event-id') hdrId?: string, @Headers('x-kiorly-client-key') clientKey?: string) {
    return this.svc.receive(this.raw(req), { signature: sig, timestamp: ts, eventIdHeader: hdrId, clientKey }, 'radiology');
  }

  @Public() @Post('dental') @HttpCode(200)
  @ApiOperation({ summary: 'Kiorly Dental outbox webhook (owner-inbox receiver): restricted vertical event types, per-registration secret' })
  async dental(@Req() req: any, @Headers('x-kiorly-signature') sig?: string, @Headers('x-kiorly-timestamp') ts?: string, @Headers('x-kiorly-event-id') hdrId?: string, @Headers('x-kiorly-client-key') clientKey?: string) {
    return this.svc.receive(this.raw(req), { signature: sig, timestamp: ts, eventIdHeader: hdrId, clientKey }, 'dental');
  }
}
