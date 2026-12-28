/**
 * Q-139 red-first wiring pins: the owner-inbox receiver is DEFAULT OFF (flag unset/false -> no controller, no provider, the
 * AppModule imports list is unchanged and the platform WebhooksModule keeps serving the 5 public receivers). It fails
 * closed when the DLQ store (InboundEventInbox, PLATFORM) is enabled, and it is imported before WebhooksModule so its
 * controller owns the receiver routes when the flag is on. Written before the module exists.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { OWNER_INBOX_RECEIVER_FLAG, ownerInboxReceiverEnabled, webhooksOwnerInboxImports, WebhooksOwnerModule } from './webhooks-owner-public';
import { OwnerInboxWebhookReceiver } from './owner-inbox-receiver';

const ON = { [OWNER_INBOX_RECEIVER_FLAG]: 'true' };

describe('Q-139 wiring: default OFF, fail-closed flag', () => {
  it('the flag is OFF unless it is explicitly true (unset, empty, false, 1, yes are all OFF)', () => {
    expect(OWNER_INBOX_RECEIVER_FLAG).toBe('SEPARATION_WEBHOOK_RECEIVER_OWNER_INBOX');
    for (const env of [{}, { [OWNER_INBOX_RECEIVER_FLAG]: '' }, { [OWNER_INBOX_RECEIVER_FLAG]: 'false' }, { [OWNER_INBOX_RECEIVER_FLAG]: '1' }, { [OWNER_INBOX_RECEIVER_FLAG]: 'yes' }]) {
      expect(ownerInboxReceiverEnabled(env)).toBe(false);
    }
    expect(ownerInboxReceiverEnabled(ON)).toBe(true);
    expect(ownerInboxReceiverEnabled({ [OWNER_INBOX_RECEIVER_FLAG]: ' TRUE ' })).toBe(true);
  });

  it('flag OFF: no dynamic import and the module registers no controller and no provider', () => {
    expect(webhooksOwnerInboxImports({})).toEqual([]);
    const off = WebhooksOwnerModule.register({});
    expect(off.controllers ?? []).toEqual([]);
    expect(off.providers ?? []).toEqual([]);
  });

  it('flag ON: the module registers the receiver controller and provider, and AppModule adds it before the platform WebhooksModule', () => {
    const imports = webhooksOwnerInboxImports(ON);
    expect(imports).toHaveLength(1);
    expect(imports[0].controllers).toEqual([expect.any(Function)]);
    expect(imports[0].providers).toEqual([OwnerInboxWebhookReceiver]);
  });

  it('flag ON + KX_INBOUND_DLQ_ENABLED=true fails closed at registration (the DLQ store InboundEventInbox is PLATFORM and not moved by this slice)', () => {
    expect(() => WebhooksOwnerModule.register({ ...ON, KX_INBOUND_DLQ_ENABLED: 'true' })).toThrow(/DLQ/);
    expect(() => webhooksOwnerInboxImports({ ...ON, KX_INBOUND_DLQ_ENABLED: 'true' }).length).toThrow(/DLQ/);
  });

  it('app.module.ts spreads webhooksOwnerInboxImports() as the FIRST import (before PrismaModule and WebhooksModule) and imports the module statically', () => {
    const src = readFileSync(join(__dirname, '..', 'app.module.ts'), 'utf8');
    const importsAt = src.indexOf('imports: [');
    const spreadAt = src.indexOf('...webhooksOwnerInboxImports()', importsAt);
    const prismaAt = src.indexOf('PrismaModule,', importsAt);
    const webhooksAt = src.indexOf('WebhooksModule,', importsAt);
    expect(importsAt).toBeGreaterThan(-1);
    expect(spreadAt).toBe(importsAt + 'imports: ['.length);
    expect(spreadAt).toBeLessThan(prismaAt);
    expect(prismaAt).toBeLessThan(webhooksAt);
    expect(src).toMatch(/import\s*\{[^}]*webhooksOwnerInboxImports[^}]*\}\s*from\s*'\.\/webhooks-owner\/webhooks-owner-public'/);
  });
});
