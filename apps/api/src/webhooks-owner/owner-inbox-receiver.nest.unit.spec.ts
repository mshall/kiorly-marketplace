/**
 * Q-139 review B3 / N1 (red-first, written before the constructor tokens were fixed): the owner-inbox receiver must be
 * resolvable by real Nest DI when the flag is ON, and the owner controller — registered before the platform
 * `WebhooksController` for the same `webhooks/*` paths — must be the one that serves the route.
 *
 * Red at the commit before the `@Inject(PrismaService)` / `@Inject(PartnerRegistry)` fix:
 *   Nest can't resolve dependencies of the OwnerInboxWebhookReceiver (?, Object, WebhookRouteRegistry, ...).
 */
import 'reflect-metadata';
import { Module } from '@nestjs/common';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { WebhookRouteRegistry } from '@kiorly/platform/common/ports/webhook-routes';
import { signWebhook } from '@kiorly/platform/common/hmac';
import { PartnerRegistry } from '@kiorly/platform/partners/partners-public';
import { PrismaService } from '@kiorly/platform/prisma/prisma.service';
import { WebhooksController } from '@kiorly/platform/webhooks/webhooks.controller';
import { WebhooksService } from '@kiorly/platform/webhooks/webhooks.service';
import { setupApp } from '../app.setup';
import { OWNER_INBOX_RECEIVER_CONSUMER, OwnerInboxWebhookReceiver } from './owner-inbox-receiver';
import { OwnerInboxWebhookController } from './owner-inbox-webhook.controller';
import { OWNER_INBOX_RECEIVER_FLAG, WebhooksOwnerModule } from './webhooks-owner-public';

// Synthetic test-only signing fixture, assembled from parts at run time (never a credential).
const SIGNING_FIXTURE = ['q139', 'nest', 'fixture'].join('-');
const ON = { [OWNER_INBOX_RECEIVER_FLAG]: 'true' };
const saved: Record<string, string | undefined> = {};
beforeAll(() => {
  for (const k of ['KIORLY_WEBHOOK_SECRET', 'NODE_ENV', 'KX_INBOUND_DLQ_ENABLED']) saved[k] = process.env[k];
  process.env.KIORLY_WEBHOOK_SECRET = SIGNING_FIXTURE;
  process.env.NODE_ENV = 'test';
  delete process.env.KX_INBOUND_DLQ_ENABLED;
});
afterAll(() => {
  for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
});

/** Prisma stub: only the replicated-kernel inboxEvent delegate exists; a PLATFORM delegate is a hard failure. */
function fakePrisma() {
  const rows = new Map<string, Record<string, any>>();
  const inboxEvent = {
    createMany: jest.fn(async (args: { data: Array<Record<string, any>> }) => {
      let count = 0;
      for (const row of args.data) {
        const k = `${row.consumer}:${row.eventId}`;
        if (rows.has(k)) continue;
        rows.set(k, { ...row });
        count++;
      }
      return { count };
    }),
    update: jest.fn(async (args: { where: { consumer_eventId: { consumer: string; eventId: string } }; data: Record<string, any> }) => {
      const k = `${args.where.consumer_eventId.consumer}:${args.where.consumer_eventId.eventId}`;
      rows.set(k, { ...rows.get(k), ...args.data });
      return rows.get(k);
    }),
    deleteMany: jest.fn(async (args: { where: { consumer: string; eventId: string } }) => {
      const had = rows.delete(`${args.where.consumer}:${args.where.eventId}`);
      return { count: had ? 1 : 0 };
    }),
  };
  const platform = ['webhookReceipt', 'inboundEventInbox', 'auditLog', 'payWebhookInbox'];
  // Nest probes injected values for lifecycle hooks (onModuleInit, ...) and awaits them; those are not delegate accesses.
  const nestProbes = new Set(['then', 'onModuleInit', 'onApplicationBootstrap', 'onModuleDestroy', 'beforeApplicationShutdown', 'onApplicationShutdown', 'onConfigChange']);
  const prisma: any = new Proxy({ inboxEvent }, {
    get(target: any, prop: string | symbol) {
      if (prop in target) return target[prop];
      if (typeof prop === 'symbol' || nestProbes.has(String(prop))) return undefined;
      if (typeof prop === 'string' && platform.includes(prop)) throw new Error(`PLATFORM delegate touched by the owner-inbox receiver: ${prop}`);
      throw new Error(`unexpected Prisma delegate touched by the owner-inbox receiver: ${String(prop)}`);
    },
  });
  return { prisma, rows, inboxEvent };
}

@Module({})
class FakeGlobalsModule {}
@Module({})
class LatePlatformWebhooksModule {}

function fakeGlobals(prisma: unknown, partners: unknown, registry: unknown) {
  return {
    module: FakeGlobalsModule,
    global: true,
    providers: [
      { provide: PrismaService, useValue: prisma },
      { provide: PartnerRegistry, useValue: partners },
      { provide: WebhookRouteRegistry, useValue: registry },
    ],
    exports: [PrismaService, PartnerRegistry, WebhookRouteRegistry],
  };
}

async function compileWith(imports: unknown[]) {
  const mod = await Test.createTestingModule({ imports: imports as any[] }).compile();
  return mod;
}

describe('Q-139 B3/N1: flag-ON Nest DI compiles and the owner controller serves /api/v1/webhooks/kiorly', () => {
  it('flag OFF: the compiled module exposes neither OwnerInboxWebhookController nor OwnerInboxWebhookReceiver', async () => {
    const mod = await compileWith([WebhooksOwnerModule.register({})]);
    expect(() => mod.get(OwnerInboxWebhookController, { strict: false })).toThrow();
    expect(() => mod.get(OwnerInboxWebhookReceiver, { strict: false })).toThrow();
    await mod.close();
  });

  it('flag ON: real Nest DI resolves the receiver and the owner controller; first delivery 200 APPLIED, replay 200 DUPLICATE, platform controller never invoked', async () => {
    const { prisma, rows } = fakePrisma();
    const registry = new WebhookRouteRegistry();
    const handler = jest.fn(async () => 'APPLIED');
    registry.on('ReferralLinkCreated', handler as any);
    const partners = { webhookAuth: jest.fn(async () => null) };
    const platformReceive = jest.fn(async () => ({ status: 'PLATFORM_RECEIVER' }));
    const imports: unknown[] = [
      fakeGlobals(prisma, partners, registry),
      WebhooksOwnerModule.register(ON),
      { module: LatePlatformWebhooksModule, controllers: [WebhooksController], providers: [{ provide: WebhooksService, useValue: { receive: platformReceive } }] },
    ];
    const mod = await compileWith(imports);
    expect(mod.get(OwnerInboxWebhookController)).toBeInstanceOf(OwnerInboxWebhookController);
    expect(mod.get(OwnerInboxWebhookReceiver)).toBeInstanceOf(OwnerInboxWebhookReceiver);

    const app: INestApplication = mod.createNestApplication({ rawBody: true, logger: false });
    setupApp(app);
    await app.init();
    try {
      const raw = JSON.stringify({ eventId: 'ev-q139-nest-1', type: 'ReferralLinkCreated', aggregateId: 'agg-nest', data: { linkCode: 'NEST' } });
      const timestamp = String(Math.floor(Date.now() / 1000));
      const signature = signWebhook(SIGNING_FIXTURE, timestamp, raw);
      const send = () => request(app.getHttpServer()).post('/api/v1/webhooks/kiorly')
        .set('content-type', 'application/json')
        .set('x-kiorly-signature', signature)
        .set('x-kiorly-timestamp', timestamp)
        .send(raw);

      const first = await send();
      expect(first.status).toBe(200);
      expect(first.body).toEqual({ status: 'APPLIED' });
      expect(handler).toHaveBeenCalledTimes(1);
      expect(platformReceive).not.toHaveBeenCalled();
      expect(rows.get(`${OWNER_INBOX_RECEIVER_CONSUMER}:ev-q139-nest-1`)!.status).toBe('PROCESSED');

      const replay = await send();
      expect(replay.status).toBe(200);
      expect(replay.body).toEqual({ status: 'DUPLICATE' });
      expect(handler).toHaveBeenCalledTimes(1);
      expect(platformReceive).not.toHaveBeenCalled();
    } finally {
      await app.close();
    }
  });

  it('flag ON over HTTP: an unsigned delivery is 401 INVALID_SIGNATURE from the owner controller and writes nothing (platform controller not reached)', async () => {
    const { prisma, inboxEvent } = fakePrisma();
    const registry = new WebhookRouteRegistry();
    const partners = { webhookAuth: jest.fn(async () => null) };
    const platformReceive = jest.fn(async () => ({ status: 'PLATFORM_RECEIVER' }));
    const mod = await compileWith([
      fakeGlobals(prisma, partners, registry),
      WebhooksOwnerModule.register(ON),
      { module: LatePlatformWebhooksModule, controllers: [WebhooksController], providers: [{ provide: WebhooksService, useValue: { receive: platformReceive } }] },
    ]);
    const app: INestApplication = mod.createNestApplication({ rawBody: true, logger: false });
    setupApp(app);
    await app.init();
    try {
      const res = await request(app.getHttpServer()).post('/api/v1/webhooks/kiorly')
        .set('content-type', 'application/json')
        .set('x-kiorly-signature', 'sha256=00')
        .set('x-kiorly-timestamp', String(Math.floor(Date.now() / 1000)))
        .send(JSON.stringify({ eventId: 'ev-q139-nest-unsigned', type: 'ReferralLinkCreated', data: {} }));
      expect(res.status).toBe(401);
      expect(res.body).toMatchObject({ code: 'INVALID_SIGNATURE' });
      expect(inboxEvent.createMany).not.toHaveBeenCalled();
      expect(platformReceive).not.toHaveBeenCalled();
    } finally {
      await app.close();
    }
  });
});
