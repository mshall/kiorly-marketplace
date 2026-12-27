import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { payOwnerPort } from '@kiorly/platform/pay-owner-port';
import { BOOKING_INTENT_READS, type BookingIntentReads } from '@kiorly/platform/common/ports/owner-reads.port';
import { OwnerClientsModule } from '@kiorly/platform/service-ports/service-ports-public';
import { providerRemoteEnv, serviceExtras } from '../service-bootstrap';
import { MARKETPLACE_PAY_OWNER_PRODUCT, marketplacePayOwnerPortOptions, marketplacePayOwnerRoute } from './marketplace-pay-owner-route';

const SECRET = 's'.repeat(40);
const LOCAL_ENV: Record<string, string | undefined> = {
  SEPARATION_PEER_PROVIDER_URL: 'http://provider.invalid',
  SEPARATION_PORT_SECRET: SECRET,
};
const REMOTE_ENV: Record<string, string | undefined> = {
  ...LOCAL_ENV,
  PAY_OWNER_PORT_REMOTE: 'true',
  SEPARATION_PEER_SHARED_URL: 'http://owner.invalid',
};

const payOwnerModuleOf = (env: Record<string, string | undefined>) =>
  serviceExtras('marketplace', env).find((m) => (m as { module?: unknown })?.module === payOwnerPort.PayOwnerPortModule) as { providers?: unknown[]; imports?: unknown[]; exports?: unknown[] };

const providerKeys = (providers: readonly unknown[] | undefined) =>
  (providers ?? []).map((p) => {
    if (typeof p === 'function') return `class:${p.name}`;
    const o = p as { provide?: unknown; useClass?: { name?: string } };
    const k = typeof o.provide === 'symbol' ? `sym:${o.provide.description}` : String((o.provide as { name?: string } | undefined)?.name ?? o.provide);
    return `${k}${o.useClass ? `=${o.useClass.name}` : ''}`;
  }).sort();

describe('marketplacePayOwnerRoute (CP-11 route options, zero local Prisma)', () => {
  it('tenantOfBooking reads only clinicId through BOOKING_INTENT_READS and maps unknown to undefined', async () => {
    const findUnique = jest.fn(async ({ where }: { where: { id: string } }) => (where.id === 'bk_1' ? { clinicId: 'clinic_a' } : null));
    const port = { getPaymentTenant: jest.fn() } as unknown as payOwnerPort.PayOwnerPort;
    const r = marketplacePayOwnerRoute(port, { findUnique } as unknown as BookingIntentReads);
    expect(r.product).toBe(MARKETPLACE_PAY_OWNER_PRODUCT);
    expect(await r.tenantOfBooking('bk_1')).toBe('clinic_a');
    expect(await r.tenantOfBooking('bk_missing')).toBeUndefined();
    expect(findUnique).toHaveBeenNthCalledWith(1, { where: { id: 'bk_1' }, select: { clinicId: true } });
    expect(port.getPaymentTenant).not.toHaveBeenCalled();
  });

  it('tenantOfPayment asks the owner getPaymentTenant op and maps null to undefined', async () => {
    const getPaymentTenant = jest.fn(async (q: { paymentId: string }) => (q.paymentId === 'pay_1' ? { tenantRef: 'clinic_9', bookingId: 'bk_9' } : null));
    const port = { getPaymentTenant } as unknown as payOwnerPort.PayOwnerPort;
    const r = marketplacePayOwnerRoute(port, { findUnique: jest.fn() } as unknown as BookingIntentReads);
    expect(await r.tenantOfPayment('pay_1')).toBe('clinic_9');
    expect(await r.tenantOfPayment('pay_unknown')).toBeUndefined();
    expect(getPaymentTenant).toHaveBeenNthCalledWith(1, { product: MARKETPLACE_PAY_OWNER_PRODUCT, paymentId: 'pay_1' });
  });

  it('lookup errors propagate (fail closed) and are never replaced by a guessed tenant', async () => {
    const down = new Error('PAY_OWNER_UNAVAILABLE');
    const port = { getPaymentTenant: jest.fn(async () => { throw down; }) } as unknown as payOwnerPort.PayOwnerPort;
    const r = marketplacePayOwnerRoute(port, { findUnique: jest.fn(async () => { throw new Error('owner read down'); }) } as unknown as BookingIntentReads);
    await expect(r.tenantOfPayment('pay_1')).rejects.toBe(down);
    await expect(r.tenantOfBooking('bk_1')).rejects.toThrow('owner read down');
  });

  it('route factory injects ONLY PAY_OWNER_PORT and global BOOKING_INTENT_READS (never PrismaService)', () => {
    const opts = marketplacePayOwnerPortOptions(LOCAL_ENV);
    expect(opts.env).toBe(LOCAL_ENV);
    expect(opts.route.inject).toEqual([payOwnerPort.PAY_OWNER_PORT, BOOKING_INTENT_READS]);
    const src = readFileSync(join(__dirname, 'marketplace-pay-owner-route.ts'), 'utf8');
    expect(src).not.toContain('PrismaService');
  });
});

describe('serviceExtras CP-11 wiring: default OFF byte-equivalent in LOCAL, route options in REMOTE', () => {
  it('LOCAL default (flag unset or false): PayOwnerPortModule providers/imports/exports match register({ env }) exactly and install no route', () => {
    for (const flag of [undefined, 'false']) {
      const env = { ...LOCAL_ENV, ...(flag !== undefined ? { PAY_OWNER_PORT_REMOTE: flag } : {}) };
      const mod = payOwnerModuleOf(env);
      expect(mod).toBeDefined();
      const direct = payOwnerPort.PayOwnerPortModule.register({ env }) as { providers?: unknown[]; imports?: unknown[]; exports?: unknown[] };
      expect(providerKeys(mod.providers)).toEqual(providerKeys(direct.providers));
      expect(mod.imports ?? []).toEqual(direct.imports ?? []);
      expect(mod.exports).toEqual(direct.exports);
      expect(providerKeys(mod.providers).some((k) => k.includes('Installer'))).toBe(false);
      const portProvider = (mod.providers ?? []).find((p) => typeof p === 'object' && (p as { provide?: unknown }).provide === payOwnerPort.PAY_OWNER_PORT) as { useClass?: unknown };
      expect(portProvider.useClass).toBe(payOwnerPort.LocalPayOwnerPort);
    }
  });

  it('REMOTE: serviceExtras passes route options and PayOwnerRouteInstaller, and OwnerClientsModule globally binds BOOKING_INTENT_READS', () => {
    const mod = payOwnerModuleOf(REMOTE_ENV);
    expect(mod).toBeDefined();
    const keys = providerKeys(mod.providers);
    expect(keys.some((k) => k.includes('PayOwnerRouteInstaller'))).toBe(true);
    const routeProvider = (mod.providers ?? []).find((p) => typeof p === 'object' && (p as { provide?: unknown }).provide === payOwnerPort.PAY_OWNER_ROUTE_OPTIONS) as { useFactory?: unknown; inject?: unknown[] };
    expect(typeof routeProvider.useFactory).toBe('function');
    expect(routeProvider.inject).toEqual([payOwnerPort.PAY_OWNER_PORT, BOOKING_INTENT_READS]);

    const ownerClients = OwnerClientsModule.register(providerRemoteEnv(REMOTE_ENV)) as { providers?: Array<{ provide?: unknown }> };
    expect(ownerClients.providers?.some((p) => p?.provide === BOOKING_INTENT_READS)).toBe(true);
    expect(serviceExtras('marketplace', REMOTE_ENV).some((m) => (m as { module?: unknown })?.module === OwnerClientsModule)).toBe(true);
  });

  it('fail closed: typo flag value and missing owner peer config still throw at module registration', () => {
    expect(() => serviceExtras('marketplace', { ...REMOTE_ENV, PAY_OWNER_PORT_REMOTE: 'yes' })).toThrow(/true or false/);
    expect(() => serviceExtras('marketplace', { ...LOCAL_ENV, PAY_OWNER_PORT_REMOTE: 'true' })).toThrow(/SEPARATION_PEER_SHARED_URL/);
    expect(() => serviceExtras('marketplace', { ...REMOTE_ENV, SEPARATION_PORT_SECRET: 'short' })).toThrow(/SEPARATION_PORT_SECRET/);
  });
});
