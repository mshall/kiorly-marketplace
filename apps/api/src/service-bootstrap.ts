import 'reflect-metadata';
import type { DynamicModule } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { SwaggerModule } from '@nestjs/swagger';
import { buildOpenApi, setupApp } from './app.setup';
import { cfg } from '@kiorly/platform/common/config';
import { assertHostConfig } from '@kiorly/platform/common/hosts';
import { installProcessSafetyNet } from '@kiorly/platform/common/outbound-http';
import { installJobScheduler } from '@kiorly/platform/common/job-scheduler';
import { bootChannelConfig } from '@kiorly/platform/channel-config/channel-config-public';
import { logProviderStartup } from '@kiorly/platform/common/providers/startup';
import { verifyLeadSigningStartup } from './partner-leads/partner-leads-public';
import { applyHttpHardening, assertRxSecret, corsOptions, swaggerEnabled } from '@kiorly/platform/common/security';
import { assertMarketplaceProductionSecrets } from './production-secrets-scope';
import { AppModule } from './app.module';
import { createMarketplaceAppModule } from './marketplace-flags-root';
import { createServiceModule, ServiceHealthModule, useAppModule, type RootExclusion } from '@kiorly/platform/service-profile/service-profile-public';
import { payOwnerPort } from '@kiorly/platform/pay-owner-port';
import { payAdminOwnerPort } from '@kiorly/platform/pay-admin-owner-port';
import { BOOKING_INTENT_READS, type BookingIntentReads } from '@kiorly/platform/common/ports/owner-reads.port';
import { ServicePortsModule, OwnerClientsModule, assertPortTransportConfig, peerUrl, portSecrets, PORT_DEFS, type PortName } from '@kiorly/platform/service-ports/service-ports-public';
import { AuditDrainPortModule } from '@kiorly/platform/audit-outbox/audit-outbox-public';
import { ProviderRegistryClientModule } from './provider-registry-client/provider-registry-client-public';
import { MarketplaceSearchModule } from './marketplace-search/marketplace-search-public';
import { HelpSourcesModule } from './help/help-sources.module';
import { declaredView, excludeFromRole, EXCLUSION_SLOTS, type ExclusionSlot } from './service-exclusions/service-exclusions-public';
import { PspIngressGuardModule } from './psp-ingress-guard-root';
import { marketplacePspIngressOwnerImports } from './psp-ingress-owner-client';

/**
 * Entry point of one service of the separated deployment (stage 4). Same start-up sequence as main.ts (kept in step by service-bootstrap.unit.spec.ts),
 * different root module: only the zone's modules and the SHARED platform load, and the other zone's dependency-only controllers answer 404.
 * `main.ts` stays the monolith and is not touched.
 */
/** Ports whose callee is the provider zone: PORT_DEFS (callee) plus the owner ports served by the provider (zone-read, handle and token ports). */
const providerPorts = (): PortName[] => (Object.keys(PORT_DEFS) as PortName[]).filter((p) => PORT_DEFS[p].callee === 'PROVIDER');

/**
 * The provider zone is not in this deployable (it lives in kiorly-provider-services), so every provider-owned port is remote by construction: the flags default
 * ON here and an explicit `false` is refused. Shared-zone ports keep their own configuration. Returns the environment the client bindings read.
 */
export function providerRemoteEnv(env: Record<string, string | undefined> = process.env): Record<string, string | undefined> {
  const out = { ...env };
  for (const p of providerPorts()) {
    const key = `SEPARATION_PORT_${p.toUpperCase().replace(/-/g, '_')}_REMOTE`;
    if ((out[key] ?? '').trim().toLowerCase() === 'false') throw new Error(`${key}=false: the provider zone is not in this service, the port cannot be in process`);
    out[key] = 'true';
  }
  return out;
}

/** Fail closed: a missing provider peer URL or pair secret stops the start (assertPortTransportConfig names the missing settings, never their values). */
export function assertProviderPeerConfigured(env: Record<string, string | undefined> = process.env): void {
  const remote = assertPortTransportConfig(providerRemoteEnv(env));
  if (!providerPorts().every((p) => remote.includes(p))) throw new Error('the marketplace service has no provider zone in process: a provider port is not remote');
}

/** Calling-product envelope scope for Marketplace calls to the Pay owner (SAFE_ID). */
export const MARKETPLACE_PAY_OWNER_PRODUCT = 'marketplace';

/**
 * Tenant lookups for the REMOTE PayOwnerPort route on the Marketplace business process (AH-C2 R2 / CP-11).
 * Neither lookup reads local Prisma: tenantOfBooking reads only clinicId through BOOKING_INTENT_READS (bound globally and remotely by
 * OwnerClientsModule since providerRemoteEnv forces owner-booking-intent-reads remote), and tenantOfPayment asks the owner port's
 * getPaymentTenant op (F4 Option A) so it returns the exact tenantRef stored on the owner's PaymentIntent row. Unknown maps to undefined
 * (route's existing 404 before money ops); lookup errors propagate (fail closed, never a guessed tenant). Used only in REMOTE mode.
 */
export function marketplacePayOwnerRoute(port: payOwnerPort.PayOwnerPort, bookingReads: BookingIntentReads): payOwnerPort.PayOwnerRouteOptions {
  const product = MARKETPLACE_PAY_OWNER_PRODUCT;
  return {
    product,
    tenantOfBooking: async (bookingId: string) =>
      (await bookingReads.findUnique({ where: { id: bookingId }, select: { clinicId: true } }))?.clinicId ?? undefined,
    tenantOfPayment: async (paymentId: string) =>
      (await port.getPaymentTenant({ product, paymentId }))?.tenantRef ?? undefined,
  };
}

/**
 * Options for PayOwnerPortModule.register in serviceExtras. Passes env through to assertPayOwnerPortConfig so LOCAL stays default OFF
 * (route ignored in LOCAL) and REMOTE fails closed at boot on missing peer URL or pair secret. The route factory injects only tokens
 * visible inside PayOwnerPortModule's own injector: PAY_OWNER_PORT (a provider of that module itself) and global BOOKING_INTENT_READS.
 */
export function marketplacePayOwnerPortOptions(env: Record<string, string | undefined> = process.env) {
  return {
    env,
    route: {
      inject: [payOwnerPort.PAY_OWNER_PORT, BOOKING_INTENT_READS],
      useFactory: (port: payOwnerPort.PayOwnerPort, bookingReads: BookingIntentReads) => marketplacePayOwnerRoute(port, bookingReads),
    },
  };
}

/** Start-up refusal of the `pay-admin-owner` client on the Marketplace business role. Names the settings only, never their values. */
export class PayAdminOwnerClientConfigError extends Error {
  override readonly name = 'PayAdminOwnerClientConfigError';
  constructor(message: string, readonly missing: readonly string[] = []) { super(message); }
}

/**
 * Q-334: the business role is a REMOTE caller of the `pay-admin-owner` port exactly when the platform seams are (`payAdminOwnerRemoteMode`: the explicit
 * `SEPARATION_PORT_PAY_ADMIN_OWNER_REMOTE`, else the global http mode). Fail closed: an invalid flag value, REMOTE together with SERVE, or REMOTE without the
 * SHARED peer URL or the pair secret refuses the start with PayAdminOwnerClientConfigError. Returns whether the client is needed.
 */
export function assertMarketplacePayAdminOwnerConfig(env: Record<string, string | undefined> = process.env): boolean {
  let remote: boolean;
  try {
    remote = payAdminOwnerPort.payAdminOwnerRemoteMode(env);
    if (remote) payAdminOwnerPort.assertPayAdminOwnerBootEnv(env);
  } catch (e) {
    throw new PayAdminOwnerClientConfigError((e as Error).message);
  }
  if (!remote) return false;
  const missing: string[] = [];
  if (!peerUrl('SHARED', env)) missing.push('SEPARATION_PEER_SHARED_URL');
  if (!portSecrets(env).length) missing.push('SEPARATION_PORT_SECRET (secret reference, 32+ characters)');
  if (missing.length) throw new PayAdminOwnerClientConfigError(`SEPARATION_PORT_PAY_ADMIN_OWNER_REMOTE=true is on but not configured: ${missing.join(', ')}`, missing);
  return true;
}

/**
 * The `@Global` PayAdminOwnerClientModule (platform 0.86.0, the pinned platform) bound to the composed env, so the `@Optional()` PAY_ADMIN_OWNER_CLIENT of PayWebhookInboxService,
 * PspConfigService and MarketplaceCommissionService calls the owner. None in LOCAL mode (the default): the service extras stay exactly as they were.
 */
export const marketplacePayAdminOwnerClientImports = (env: Record<string, string | undefined> = process.env): DynamicModule[] =>
  assertMarketplacePayAdminOwnerConfig(env) ? [{ module: payAdminOwnerPort.PayAdminOwnerClientModule, providers: [{ provide: payAdminOwnerPort.PAY_ADMIN_OWNER_ENV, useValue: env }] }] : [];

/**
 * Modules the marketplace service adds to the AppModule roots: health first (its route guard must run before auth), the signed ports, marketplace search, the provider client bindings, and the HELP_ARTICLE translation-source registration (HelpSourcesModule, independent of the HelpModule slot).
 * P12-30-C: `AuditDrainPortModule` (P12-30-B, from the pinned platform) registers the producer-side `audit-drain.state` handler on this app's ONE PortRegistry so the
 * audit-chain owner's drain gate can ask the Marketplace producer for its unbounded non-SENT audit-event state. Default OFF: the port is served only with
 * `SEPARATION_PORT_AUDIT_DRAIN_SERVE=true` (PortServerController answers 404 PORT_NOT_SERVED otherwise). It adds no route, no schema and no write, and is added
 * to the service extras only (not to the monolith AppModule: like every signed port it exists on the service entry points, which mount ServicePortsModule).
 * Q-334: the pay-admin-owner client follows PayOwnerPortModule only when the seams are REMOTE (marketplacePayAdminOwnerClientImports); its typed refusal runs first.
 */
export const serviceExtras = (_role: 'marketplace', env: Record<string, string | undefined> = process.env): unknown[] => {
  const payAdminOwnerClient = marketplacePayAdminOwnerClientImports(env);
  assertProviderPeerConfigured(env);
  // Q-770: the owner binding of the PSP ingress guard (PSP_INGRESS_OWNER) follows only when the existing pay-admin-owner caller mode is on AND the
  // durable inbox is on; otherwise the extras are exactly today's list and the guard stays unbound (typed 503) / local (non-caller).
  const pspIngressOwner = marketplacePspIngressOwnerImports(env);
  return [ServiceHealthModule, ServicePortsModule, AuditDrainPortModule, MarketplaceSearchModule, OwnerClientsModule.register(providerRemoteEnv(env)), ProviderRegistryClientModule, payOwnerPort.PayOwnerPortModule.register(marketplacePayOwnerPortOptions(env)), ...payAdminOwnerClient, HelpSourcesModule, ...pspIngressOwner, PspIngressGuardModule];
};

/** Root exclusions of the marketplace service: one slot file per P12 relation under ./service-exclusions (all empty in H0, so the composition is unchanged). */
export const serviceRootExclusions = (role: 'marketplace', env: Record<string, string | undefined> = process.env, slots?: readonly { readonly name: string; readonly slot: ExclusionSlot }[]): RootExclusion[] => excludeFromRole(role, env, slots);

type SlotSet = readonly { readonly name: string; readonly slot: ExclusionSlot }[];

/** Id of the one slot set that production composes: the frozen EXCLUSION_SLOTS of the facade. */
export const PRODUCTION_SLOT_SET = 'production';
/** F-RT: the REVIEWED slot sets, by id. A Map (not an object), so no key is ever read through Object.prototype. Only 'production' exists outside a test process. */
const reviewedSlotSets = new Map<string, SlotSet>([[PRODUCTION_SLOT_SET, EXCLUSION_SLOTS]]);

/**
 * Test-only: registers a reviewed slot set under a new id so a spec can compose a fixture. Refused outside NODE_ENV=test, for an id already registered (production included), and for a set that is not an array of
 * { name, slot } (the stored copy is frozen). A production process never calls it: composeServiceModule keeps refusing every id it does not know.
 */
export function registerReviewedSlotSet(id: string, slots: SlotSet): void {
  if (process.env.NODE_ENV !== 'test') throw new Error('registerReviewedSlotSet is only available in a test process');
  if (typeof id !== 'string' || id === '' || reviewedSlotSets.has(id)) throw new Error(`slot set id "${String(id)}" is empty or already registered`);
  if (!Array.isArray(slots) || !slots.every((s) => typeof s?.name === 'string' && typeof s?.slot === 'function')) throw new Error('a slot set is an array of { name, slot }');
  reviewedSlotSets.set(id, Object.freeze(slots.map((s) => Object.freeze({ name: s.name, slot: s.slot }))));
}

const OPTION_KEYS: readonly string[] = ['declared', 'deps', 'slotSet'];

/**
 * F-RT, the run-time boundary of composeServiceModule (a static scan cannot prove this, see test/compose-guard.ts). Options are read from OWN data properties only: an inherited value (Object.prototype.slots,
 * a polluted prototype, an object created with a prototype) is never read, an own key outside declared / deps / slotSet (`slots` included, symbols too) or a wrong type is refused, and the slot set is chosen by
 * the id of a reviewed set, never by passing slots. The production set must still be the frozen one of the facade. Not closed here: code that runs from a string (Worker, execFileSync, vm) can alter the
 * module itself in its own realm; that needs the review and the hash pins of the loader routes, not this check.
 */
function readComposeOptions(opts: unknown): { declared: boolean; deps: readonly string[] | undefined; slots: SlotSet } {
  if (opts === undefined) opts = {};
  if (typeof opts !== 'object' || opts === null || Array.isArray(opts)) throw new Error('service compose: options must be a plain object');
  const o = opts as object;
  if (Object.getOwnPropertySymbols(o).length > 0) throw new Error('service compose: symbol options are not accepted');
  const ownKeys = Object.keys(o); // own enumerable string keys only: nothing is read through the prototype chain
  for (const key of ownKeys) if (!OPTION_KEYS.includes(key)) throw new Error(`service compose: option "${key}" is not accepted (slots are chosen by a reviewed slotSet id)`);
  /** Each option is read at most once, and only when it is an own key (a getter is read once and its single value is what is validated and used). */
  const read = (key: string): unknown => (ownKeys.includes(key) ? (o as Record<string, unknown>)[key] : undefined);
  const declared = read('declared');
  const deps = read('deps');
  const slotSet = read('slotSet');
  if (declared !== undefined && typeof declared !== 'boolean') throw new Error('service compose: declared must be a boolean');
  if (deps !== undefined && !(Array.isArray(deps) && deps.every((d) => typeof d === 'string'))) throw new Error('service compose: deps must be an array of strings');
  if (slotSet !== undefined && typeof slotSet !== 'string') throw new Error('service compose: slotSet must be a string id');
  const id = slotSet ?? PRODUCTION_SLOT_SET;
  const slots = reviewedSlotSets.get(id);
  if (!slots) throw new Error(`service compose: slot set "${id}" is not a registered, reviewed set`);
  if (id === PRODUCTION_SLOT_SET && (slots !== EXCLUSION_SLOTS || !Object.isFrozen(EXCLUSION_SLOTS) || !EXCLUSION_SLOTS.every((s) => Object.isFrozen(s)))) throw new Error('service compose: the production slot set is not the frozen registered set');
  return { declared: declared === true, deps: deps as readonly string[] | undefined, slots };
}

/**
 * THE composition of the marketplace service, used by bootstrapService (served module, slot flags as configured) and by openapi-export.ts (`declared: true`: every slot applies, flags forced ON, so the
 * document equals what TEST serves and never depends on the exporting shell). The only place createServiceModule is called. Fails closed at run time (F-RT): see readComposeOptions.
 */
export function composeServiceModule(role: 'marketplace', env: Record<string, string | undefined> = process.env, options: { declared?: boolean; deps?: readonly string[]; slotSet?: string } = {}) {
  const opts = readComposeOptions(options);
  return createServiceModule(role, serviceExtras(role, env), opts.deps, serviceRootExclusions(role, opts.declared ? declaredView(env) : env, opts.slots));
}

export async function bootstrapService(role: 'marketplace') {
  process.env.KIORLY_SERVICE_ROLE = role;
  Object.assign(process.env, providerRemoteEnv()); // the provider zone is remote by construction (see providerRemoteEnv)
  useAppModule(createMarketplaceAppModule(AppModule)); // W0: flags from the signed snapshot, ControlPlaneModule only on the owner process (see marketplace-flags-root.ts)
  installProcessSafetyNet();
  installJobScheduler();
  await bootChannelConfig();
  logProviderStartup();
  assertHostConfig();
  assertMarketplacePayAdminOwnerConfig(); // typed refusal of a misconfigured pay-admin-owner client before the generic peer check names the same settings
  assertProviderPeerConfigured(); // fail closed: http transport without a peer URL or signing secret stops the start
  assertRxSecret();
  assertMarketplaceProductionSecrets();
  const lead = verifyLeadSigningStartup();
  console.log(`lead signing: ${lead.status}`);
  const app = await NestFactory.create(composeServiceModule(role), { rawBody: true });
  setupApp(app);
  console.log(`service role ${role}: other-zone controllers that are only dependencies answer 404 ROUTE_NOT_SERVED_HERE`);
  applyHttpHardening(app);
  app.enableCors(corsOptions());
  if (swaggerEnabled()) SwaggerModule.setup('api/docs', app, buildOpenApi(app));
  await app.listen(cfg().port);
  (app.getHttpServer() as import('http').Server).on('clientError', (err, socket) => {
    if (socket.writable && !socket.destroyed) socket.end('HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n'); else socket.destroy();
  });
  console.log(`Kiorly ${role} service listening on :${cfg().port}/api/v1`);
  return app;
}

export function runService(role: 'marketplace') {
  bootstrapService(role).catch((e) => { console.error(`FATAL: the ${role} service failed to start: ${(e as Error)?.message ?? e}`); process.exit(1); });
}
