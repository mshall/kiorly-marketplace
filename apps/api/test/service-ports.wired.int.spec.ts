import 'reflect-metadata';
import { Test } from '@nestjs/testing';
import { INestApplication } from '@nestjs/common';
import { AppModule } from '../src/app.module';
import { createServiceModule, useAppModule } from '../src/service-profile/service-profile-public';
import { serviceExtras } from '../src/service-bootstrap';
import { setupApp } from '../src/app.setup';
import { PortClients, PORT_NAMES } from '../src/service-ports/service-ports-public';

/** The read-only handlers that ARE wired to real services, called over signed HTTP against the provider service (flags ON for this suite only). */
useAppModule(AppModule);
let app: INestApplication; let clients: PortClients;
beforeAll(async () => {
  const mod = await Test.createTestingModule({ imports: [createServiceModule('provider', serviceExtras('provider'))] }).compile();
  app = mod.createNestApplication({ rawBody: true, logger: false }); setupApp(app); await app.init(); await app.listen(0);
  const url = `http://127.0.0.1:${(app.getHttpServer().address() as { port: number }).port}`;
  Object.assign(process.env, { SEPARATION_PORT_SECRET: 'wired-test-pair-secret-0123456789abcdef', SEPARATION_PORT_CALLER: 'marketplace', SEPARATION_PEER_PROVIDER_URL: url, SEPARATION_PEER_SHARED_URL: url });
  for (const p of PORT_NAMES) { const n = p.toUpperCase().replace(/-/g, '_'); process.env[`SEPARATION_PORT_${n}_REMOTE`] = 'true'; process.env[`SEPARATION_PORT_${n}_SERVE`] = 'true'; }
  clients = app.get(PortClients);
}, 180_000);
afterAll(async () => { for (const p of PORT_NAMES) { const n = p.toUpperCase().replace(/-/g, '_'); delete process.env[`SEPARATION_PORT_${n}_REMOTE`]; delete process.env[`SEPARATION_PORT_${n}_SERVE`]; } await app?.close(); });

it('provider-directory.search answers through the signed port from the real catalogue service', async () => {
  const r = await clients.get('provider-directory').search({ q: 'dentist', pageSize: 5 });
  expect(r).toBeDefined(); expect(typeof r).toBe('object');
});
it('provider-directory.getProvider answers 404 PROVIDER_NOT_FOUND-style for an unknown id (definitive, not unavailable)', async () => {
  await expect(clients.get('provider-directory').getProvider({ id: 'prov_does_not_exist' })).rejects.toMatchObject({ status: 404 });
});
it('booking.statusByReference, patient-identity.resolveSubject and pay.intentForBooking answer for unknown references without error', async () => {
  expect(await clients.get('booking').statusByReference({ reference: 'kx_bk_none' })).toBeNull();
  expect(await clients.get('patient-identity').resolveSubject({ sub: 'sub_none' })).toEqual({ exists: false });
  expect(await clients.get('pay').intentForBooking({ bookingId: 'kx_bk_none' })).toBeNull();
});
it('the money commands and the booking commands are contract-only: 501, never executed', async () => {
  await expect(clients.get('pay').createDeposit({}, { idempotencyKey: 'deposit:x' })).rejects.toMatchObject({ status: 501, code: 'PORT_OP_NOT_WIRED' });
  await expect(clients.get('booking').confirm({}, { idempotencyKey: 'confirm:x' })).rejects.toMatchObject({ status: 501, code: 'PORT_OP_NOT_WIRED' });
});
