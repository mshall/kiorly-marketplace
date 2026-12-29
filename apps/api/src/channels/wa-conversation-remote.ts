/**
 * P12-02-5b: Marketplace WhatsApp conversation remote path. Flag `WA_CONVERSATION_REMOTE` default OFF.
 * Feeder (a) records the IN row at the owner (`notify.receiveInbound`) and runs the booking handler here.
 * Feeder (b) accepts the owner's signed `MessagingInboundReceived` relay. Owner down is 503: no local `hub.receive`, no local send fallback.
 * The body, phone and text are never logged.
 */
import { randomUUID } from 'node:crypto';
import { Injectable, Logger, OnModuleInit, Optional } from '@nestjs/common';
import { ModuleRef } from '@nestjs/core';
import { verifyWebhook } from '@kiorly/contracts';
import { ApiError } from '@kiorly/platform/common/errors';
import { PrismaService } from '@kiorly/platform/prisma/prisma.service';
import { assertReceiveInboundInput, receiveInboundKey, toReceiveInboundAnswer } from '@kiorly/platform/common/ports/direct-send-port';
import {
  KvInboundMarkerStore, PortClients, PortUnavailableError, assertWaConversationRemote,
} from '@kiorly/platform/service-ports/service-ports-public';
import { WhatsAppBookingService } from './whatsapp-booking.service';

export const WA_RELAY_SECRET_ENV = 'COMMS_CALLBACK_SECRET';
export const MESSAGING_INBOUND_RECEIVED = 'MessagingInboundReceived';
const RELAY_SKEW_SEC = 300;
const RELAY_RATE_PER_MIN = 60;

export interface FeederBody { from: string; text?: string; buttonPayload?: string; providerMessageId?: string }

@Injectable()
export class WaConversationRemote implements OnModuleInit {
  private readonly log = new Logger('wa-conversation-remote');
  private readonly hits = new Map<string, { n: number; reset: number }>();
  env: NodeJS.ProcessEnv = process.env;
  now: () => number = Date.now;
  markers?: KvInboundMarkerStore;
  ports?: PortClients;

  constructor(
    private readonly prisma: PrismaService,
    private readonly wa: WhatsAppBookingService,
    @Optional() private readonly ref?: ModuleRef,
  ) {}

  onModuleInit() { assertWaConversationRemote(this.env); }

  remote(): boolean { return assertWaConversationRemote(this.env); }

  private clients(): PortClients | undefined {
    if (this.ports) return this.ports;
    try { return this.ref?.get(PortClients, { strict: false }); } catch { return undefined; }
  }

  private store(): KvInboundMarkerStore {
    return this.markers ?? new KvInboundMarkerStore(this.prisma);
  }

  /** Feeder (a): claim, owner receiveInbound (no caller time), handler unless STOP, DONE. */
  async acceptFeeder(b: FeederBody): Promise<{ inboundId: string }> {
    const input = assertReceiveInboundInput({
      channel: 'WHATSAPP', from: b.from,
      ...(b.text ? { text: b.text } : {}),
      ...(b.buttonPayload ? { buttonPayload: b.buttonPayload } : {}),
      ...(b.providerMessageId ? { providerRef: b.providerMessageId } : {}),
    });
    const markerKey = input.providerRef ?? `req:${randomUUID()}`;
    return this.runClaimed(markerKey, async () => {
      const ports = this.clients();
      if (!ports) throw new ApiError(503, 'OWNER_UNAVAILABLE', 'Owner unavailable');
      const idem = receiveInboundKey(input) ?? `wa-in:${markerKey}`;
      let raw: unknown;
      try { raw = await ports.get('notify').receiveInbound(input, { idempotencyKey: idem, queue: false }); }
      catch (e) {
        if (e instanceof PortUnavailableError) throw e;
        throw e;
      }
      const answer = toReceiveInboundAnswer(raw);
      if (!answer.stopHandled) {
        await this.wa.handle({ channel: 'WHATSAPP', from: input.from, text: input.text, buttonPayload: input.buttonPayload, providerRef: input.providerRef, logId: answer.logId });
      }
      return answer.logId;
    });
  }

  /** Feeder (b): signed relay. The owner already recorded the IN row, so this path never calls receiveInbound and never calls hub.receive. */
  async acceptRelay(req: { rawBody?: Buffer; headers: Record<string, string | string[] | undefined>; ip?: string }): Promise<{ inboundId: string }> {
    if (!this.remote()) throw new ApiError(404, 'NOT_FOUND', 'Not found');
    const secret = (this.env[WA_RELAY_SECRET_ENV] ?? '').trim();
    if (!secret) throw new ApiError(503, 'RELAY_NOT_CONFIGURED', 'Relay secret is not configured');
    const raw = req.rawBody?.toString('utf8') ?? '';
    const header = (n: string) => {
      const want = n.toLowerCase();
      let found: string | undefined;
      for (const [k, v] of Object.entries(req.headers)) if (k.toLowerCase() === want) found = Array.isArray(v) ? v[0] : v;
      return found;
    };
    const ts = String(header('x-kiorly-timestamp') ?? '');
    const sig = String(header('x-kiorly-signature') ?? '');
    const eventId = String(header('x-kiorly-event-id') ?? '');
    const nowSec = Math.floor(this.now() / 1000);
    if (!/^\d+$/.test(ts) || Math.abs(nowSec - Number(ts)) > RELAY_SKEW_SEC) throw new ApiError(401, 'HMAC_STALE_TIMESTAMP', 'Request signature rejected');
    if (!verifyWebhook({ secret, body: raw, timestamp: ts, signature: sig }).ok) throw new ApiError(401, 'INVALID_SIGNATURE', 'Signature rejected');
    if (!eventId || eventId.length > 200) throw new ApiError(401, 'INVALID_SIGNATURE', 'Signature rejected');
    this.limit(String(req.ip ?? 'unknown'));
    let parsed: { type?: string; eventId?: string; data?: { logId?: string; channel?: string; from?: string; text?: string; buttonPayload?: string; providerRef?: string } };
    try { parsed = JSON.parse(raw) as typeof parsed; } catch { throw new ApiError(400, 'BAD_RELAY', 'Relay body rejected'); }
    if (parsed.type !== MESSAGING_INBOUND_RECEIVED || parsed.eventId !== eventId) throw new ApiError(400, 'BAD_RELAY', 'Relay body rejected');
    const data = parsed.data ?? {};
    if (typeof data.logId !== 'string' || typeof data.from !== 'string') throw new ApiError(400, 'BAD_RELAY', 'Relay body rejected');
    if (data.channel !== undefined && data.channel !== 'WHATSAPP') throw new ApiError(400, 'BAD_RELAY', 'Relay body rejected');
    // Dedup by event id only after a successful handle. A row written before the handler would
    // acknowledge a retry with 200 and drop the message. In-flight duplicates use the marker lease.
    const seen = await this.eventSeen(eventId);
    if (seen) return { inboundId: seen };
    const markerKey = data.providerRef ?? `evt:${eventId}`;
    const result = await this.runClaimed(markerKey, async () => {
      await this.wa.handle({ channel: 'WHATSAPP', from: data.from!, text: data.text, buttonPayload: data.buttonPayload, providerRef: data.providerRef, logId: data.logId! });
      return data.logId!;
    });
    await this.recordEvent(eventId, result.inboundId);
    return result;
  }

  private async runClaimed(markerKey: string, work: () => Promise<string>): Promise<{ inboundId: string }> {
    const markers = this.store();
    const claim = await markers.claim(markerKey);
    if (claim.state === 'IN_PROGRESS') throw new ApiError(503, 'INBOUND_IN_PROGRESS', 'Inbound already in progress');
    if (claim.state === 'DONE') return { inboundId: claim.logId };
    try {
      const logId = await work();
      await markers.done(markerKey, logId);
      return { inboundId: logId };
    } catch (e) {
      await markers.release(markerKey).catch(() => undefined);
      if (e instanceof ApiError) throw e;
      if (e instanceof PortUnavailableError) throw new ApiError(503, 'OWNER_UNAVAILABLE', 'Owner unavailable');
      this.log.warn(`inbound refused code=${(e as Error).constructor.name}`);
      throw new ApiError(503, 'OWNER_UNAVAILABLE', 'Owner unavailable');
    }
  }

  private async eventSeen(eventId: string): Promise<string | null> {
    const row = await this.prisma.kvState.findUnique({ where: { key: `inbound-relay-event:${eventId}` } });
    const logId = (row?.value as { logId?: unknown } | null)?.logId;
    return typeof logId === 'string' && logId ? logId : null;
  }

  private async recordEvent(eventId: string, logId: string): Promise<void> {
    const key = `inbound-relay-event:${eventId}`;
    try {
      await this.prisma.kvState.create({ data: { key, value: { seenAt: this.now(), logId } } });
    } catch (e) {
      if ((e as { code?: string }).code !== 'P2002') throw e;
    }
  }

  private limit(ip: string) {
    const now = this.now();
    if (this.hits.size > 1000) {
      for (const [k, v] of this.hits) if (v.reset <= now) this.hits.delete(k);
    }
    const cur = this.hits.get(ip);
    if (!cur || cur.reset <= now) { this.hits.set(ip, { n: 1, reset: now + 60_000 }); return; }
    cur.n += 1;
    if (cur.n > RELAY_RATE_PER_MIN) throw new ApiError(429, 'RATE_LIMITED', 'Relay rate exceeded');
  }
}
