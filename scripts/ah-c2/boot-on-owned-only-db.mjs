#!/usr/bin/env node
// AH-C2 Phase B, test T-A8: does the Marketplace API boot and serve its owned routes on a database that holds ONLY the Marketplace-owned tables?
// Offline-first: no network, no TEST, LIVE or AWS host. The only database is a SCRATCH local PostgreSQL container started here and removed on exit.
//
//   node scripts/ah-c2/boot-on-owned-only-db.mjs [--out <report.json>] [--widened] [--static-only] [--keep-container] [--settle-ms 20000] [--port 0] [--image postgres:18] [--pay-owner-remote] [--pay-admin-owner-remote]
//
// Steps (each one is recorded in the report):
//   1. owner manifest   apps/api/boundaries/table-database-map.json: owned = db MARKETPLACE or ALL (replicated kernel); non-owned = PLATFORM, PROVIDER, unmanaged EMPI tables
//   2. static reach     CODE-READ: every non-owned model that code loaded by the Marketplace service (MARKETPLACE and SHARED zone modules) names, with file hints
//   3. scratch database docker run postgres, bound to 127.0.0.1 only, unique name, random password, `--rm`, removed again in `finally` and on SIGINT/SIGTERM
//   4. owned-only schema `prisma7 migrate diff --from-empty` of the derived apps/api/prisma/split/marketplace/schema.prisma (tables, indexes, foreign keys; no triggers/CHECK supplement)
//   5. boot             `node dist/main-marketplace.js` with an ALLOW-LIST environment (the parent environment is never inherited) and a localhost DATABASE_URL
//   6. probe            a fixed list of owned health and public read routes; then a settle window so start-up jobs run their first ticks
//      --widened (V22.5 B-2, opt-in; the default 19-route run is byte-for-byte the old report shape) adds four bounded probe families beyond the 19 routes:
//        workers   POST run-now job entry points (growth fraud/evaluator/rewards/recommendations, continuity scan/recalls, rx-relay retention, passport sweeps, pay webhook-inbox drain)
//        webhooks  signed inbound outbox events on POST /api/v1/webhooks/kiorly (HMAC-SHA256 over `${ts}.${rawBody}` with a random per-run scratch secret) plus one unsigned control
//        queues    queue read/replay entry points (inbound webhook inbox + replay, pay webhook-inbox list, control-center queue board, continuity exceptions)
//        admin     every ops_admin GET of the existing scripts/ah-c2/probe-set.json (reused, not duplicated), tried through the least-privilege-first role ladder
//      Widened auth is synthetic and in memory only: an ES256 key pair and a 127.0.0.1 JWKS server per run, short-lived tokens minted per rung, never written to the report.
//      Widened runs boot the DECLARED view (SERVICE_EXCLUSIONS_DECLARED=true): every service-exclusion slot applies, so an owner-served module is not mounted on the marketplace role.
//      A widened probe otherwise has no expected status (a 403/404/500 is a measured answer); the 8 owner-served probes of groups 1 and 2 must answer 404 (WIDENED_OWNER_SERVED_PROBES), the
//      route moved to the owner-only audit-chain module by Marketplace 695 (`admin-audit-integrity-verify`) must answer 404 (WIDENED_MOVED_TO_OWNER_PROBES, Q-030) and the
//      2 remote-owner probes are accepted only as their typed 503 degrade answer (WIDENED_DEGRADED_OK_PROBES, separate degradedOk counter, never counted as a passing 5xx).
//      The criterion adds: every widened probe sent, all four families exercised, 0 no-answer, 0 widened 5xx, 0 expectation failures.
//      --pay-owner-remote (opt-in, widened runs only): passes PAY_OWNER_PORT_REMOTE=true and the caller's SEPARATION_PEER_SHARED_URL (a loopback http peer stub) into the allow-list childEnv;
//      without the flag neither variable reaches the child, even when the caller's environment carries them. Default childEnv is unchanged.
//      --pay-admin-owner-remote (opt-in, widened runs only, Q-335): passes KX_PAY_WEBHOOK_INBOX=true, SEPARATION_PORT_PAY_ADMIN_OWNER_REMOTE=true and a loopback SEPARATION_PEER_SHARED_URL
//      (the caller's, else the closed synthetic peer 127.0.0.1:9) into the allow-list childEnv; the pair secret is the existing per-run SEPARATION_PORT_SECRET. KX_PAY_WEBHOOK_INBOX=true is
//      required by the Q-768/Q-769 PSP ingress guard: a pay-admin-owner CALLER with the inbox off now refuses to boot (fail closed; PR 749). With the inbox on the guard installs on the
//      marketplace PayController seam and the four remote pay-admin seams still answer their typed 503 (owner unreachable). Only in this mode the 4 group 4/5 probes expect their typed 503
//      (WIDENED_PAY_ADMIN_OWNER_DEGRADED_OK_PROBES); without the flag nothing reaches the child (no KX_PAY_WEBHOOK_INBOX either) and those probes are evaluated exactly as before. Default childEnv is unchanged.
//   7. collect          missing objects at ANY HTTP status, whatever status the app maps the error to: `relation "X" does not exist` and SQLSTATE 42P01 (also unnamed/truncated 42P01 evidence,
//      e.g. Prisma P2010 mapped by the app to 400), Prisma P2021 and column (42703, P2022) errors from the application log, the PostgreSQL log and HTTP bodies
// Exit codes: 0 criterion met (0 missing relations, API served), 1 criterion not met (report written), 2 refused (non-local database, bad usage), 3 prerequisites missing (report written, UNVERIFIED).
import { execFileSync, spawn } from 'node:child_process';
import { createHmac, createSign, generateKeyPairSync, randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
export const REPO_ROOT = resolve(HERE, '..', '..');
export const API_ROOT = join(REPO_ROOT, 'apps', 'api');

/**
 * Fixed route list with the UNAUTHENTICATED expectation of each route (G2). `allow` is the exact set of statuses an anonymous request may get:
 * [200] a public read that must be served from the owned tables; [401, 403] a guarded route (the guard ran first: listed, not counted as served);
 * [400] a public route that needs query parameters the probe does not send (validation ran); [404] a route owner-served since W0 (#604). Any other status, and every 5xx, fails the criterion.
 */
export const ROUTE_EXPECTATIONS = {
  '/api/v1/health/live': { allow: [200], why: 'public health' },
  '/api/v1/health/ready': { allow: [200], why: 'public health' },
  '/api/v1/health/service': { allow: [200], why: 'public health' },
  '/api/v1/health/providers': { allow: [200], why: 'public health' },
  '/api/v1/markets': { allow: [200], why: 'public read of owned market data' },
  '/api/v1/bootstrap': { allow: [200], why: 'public client bootstrap' },
  '/api/v1/flags/effective': { allow: [200], why: 'public effective flags' },
  '/api/v1/control/v1/flags/snapshot': { allow: [404], why: 'owner-served since W0 (#604, e004775a): ControlPlaneModule is not mounted on the marketplace service role (service-bootstrap.ts:124, marketplace-flags-root.ts:10-21); the owner process serves the signed snapshot' },
  '/api/v1/reference/v1/catalogues': { allow: [401, 403], why: 'guarded reference read' },
  '/api/v1/discovery/providers': { allow: [200], why: 'public discovery read' },
  '/api/v1/public/leads/config': { allow: [200], why: 'public config' },
  '/api/v1/public/early-access/area-status': { allow: [401, 403], why: 'public route behind a gate (flag or market); the gate answers first' },
  '/api/v1/public/passport/waitlist/options': { allow: [401, 403], why: 'public route behind a gate (flag or market); the gate answers first' },
  '/api/v1/public/passport/launch/gate': { allow: [400], why: 'needs context, action and audience query parameters; 400 shows validation ran' },
  '/api/v1/public/passport-v2/service-concepts': { allow: [200], why: 'public read' },
  '/api/v1/public/passport-v2/geography/units': { allow: [401, 403], why: 'public route behind a gate (flag or market); the gate answers first' },
  '/api/v1/surgical-care/discovery/hospitals': { allow: [401, 403], why: 'guarded read' },
  '/api/v1/surgical-care/discovery/surgeons': { allow: [401, 403], why: 'guarded read' },
  '/api/v1/surgical-care/procedures': { allow: [401, 403], why: 'guarded read' },
};
export const ROUTES = Object.keys(ROUTE_EXPECTATIONS);

/**
 * Widened runs boot the declared view (SERVICE_EXCLUSIONS_DECLARED=true): every exclusion slot applies, so a baseline route whose module is excluded is absent on the marketplace role and must answer 404.
 * `/api/v1/reference/v1/catalogues` is served by ReferenceCatalogueModule (P12-06 S5), excluded under the declared view; it is the only baseline route that differs from the default 19-route table.
 */
export const WIDENED_ROUTE_EXPECTATIONS = {
  '/api/v1/reference/v1/catalogues': { allow: [404], why: 'owner-served under the declared view: ReferenceCatalogueModule is not mounted on the marketplace role when SERVICE_EXCLUSIONS_REFERENCE_CATALOGUE_OWNER is on (SERVICE_EXCLUSIONS_DECLARED=true); the kernel owner process serves reference/v1 (P12-06 S5)' },
};
/** The route table of a run: the fixed default 19-route table, or that table plus the declared-view overrides of a widened run. Never mutates the default table. */
export function routeExpectations(widened = false) {
  return widened ? { ...ROUTE_EXPECTATIONS, ...WIDENED_ROUTE_EXPECTATIONS } : ROUTE_EXPECTATIONS;
}

/** Per-route verdict against the expectation: 5xx count (the "0 of N routes with 5xx" check, independent of any relation error) and every status outside its allow-list. */
export function evaluateRouteExpectations(routes, expectations = ROUTE_EXPECTATIONS) {
  const status5xx = routes.filter((r) => typeof r.status === 'number' && r.status >= 500).map((r) => r.path);
  const mismatches = routes.filter((r) => !(expectations[r.path]?.allow ?? []).includes(r.status)).map((r) => ({ path: r.path, status: r.status, allow: expectations[r.path]?.allow ?? null }));
  return { total: routes.length, status5xx, status5xxCount: status5xx.length, mismatches, mismatchCount: mismatches.length };
}

// ------------------------------------------------------------------ V22.5 B-2 widened probe families (opt-in --widened)
/** The four families beyond the 19 baseline routes: job run-now entry points, signed inbound webhooks, queue reads/replay and authenticated admin reads. */
export const WIDENED_FAMILIES = ['workers', 'webhooks', 'queues', 'admin'];

/** Least-privilege-first staff ladder, the same shape as scripts/ah-c2/three-runs-authenticated.mjs OPS_ROLE_LADDER (step-up claims + super_admin assignments). */
export const WIDENED_ROLE_LADDER = [
  { id: 'ops_admin', roles: ['ops_admin'] },
  { id: 'finance', roles: ['ops_admin', 'finance'] },
  { id: 'support', roles: ['ops_admin', 'support'] },
  { id: 'marketplace_super_admin', roles: ['marketplace_super_admin'] },
  { id: 'super_admin', roles: ['super_admin', 'ops_admin'], assignments: true },
];
const WIDENED_SUPER_RUNG = WIDENED_ROLE_LADDER[WIDENED_ROLE_LADDER.length - 1];

/** The replay body names one synthetic nonexistent event id; replay only resets DEAD rows of that scope, so on an empty scratch database it touches no real row. */
export const WIDENED_REPLAY_BODY = { scope: 'kiorly', eventIds: ['b2-probe-nonexistent-event'], reason: 'AH-C2 B-2 scratch probe: replay a synthetic nonexistent event id' };

/**
 * Fixed widened catalogue (workers, webhooks, queues). The admin family is not repeated here: widenedAdminProbes() reads the existing probe-set.json ops_admin GETs.
 * Paths are read from the controllers at Marketplace main 1bff6e76 / @kiorly/platform 0.66.0. `auth`: none = public/signature, ops = walk WIDENED_ROLE_LADDER until not 403,
 * super = one super_admin rung token (role super_admin + ops_admin, fresh step-up, kx_role_assignments). No token, header or signing secret lives in this table.
 */
export const WIDENED_PROBES = [
  // workers: the same .run()/.runOnce()/sweep() entry points a scheduled timer calls, triggered over their admin run-now routes
  { id: 'worker-fraud-job', family: 'workers', method: 'POST', path: '/api/v1/admin/growth/fraud/jobs/run', auth: 'super', body: {}, why: 'growth fraud hourly job run-now (FraudAdminController jobs/run -> FraudJob.run)' },
  { id: 'worker-seo-automation-run', family: 'workers', method: 'POST', path: '/api/v1/admin/growth/seo-automation/run', auth: 'super', body: {}, why: 'growth quality-gate and link-builder run-now (SeoAutomationController run)' },
  { id: 'worker-experiments-evaluator', family: 'workers', method: 'POST', path: '/api/v1/admin/growth/experiments/evaluator/run', auth: 'super', body: {}, why: 'growth experiment evaluator run-now (ExperimentsAdminController evaluator/run -> ExperimentEvaluatorJob.runOnce)' },
  { id: 'worker-rewards-housekeeping', family: 'workers', method: 'POST', path: '/api/v1/admin/growth/rewards/housekeeping/run', auth: 'super', body: {}, why: 'growth reward expiry/release run-now (RewardsAdminController -> RewardExpiryJob.runOnce)' },
  { id: 'worker-rewards-reconcile', family: 'workers', method: 'POST', path: '/api/v1/admin/growth/credit/reconcile/run', auth: 'super', body: {}, why: 'growth credit reconciliation run-now (RewardsAdminController -> RewardReconcileJob.run)' },
  { id: 'worker-recommendations-run', family: 'workers', method: 'POST', path: '/api/v1/admin/growth/recommendations/run', auth: 'super', body: {}, why: 'growth recommendation job run-now (RecommendationsAdminController run)' },
  { id: 'worker-continuity-scan', family: 'workers', method: 'POST', path: '/api/v1/admin/continuity/scan', auth: 'ops', body: {}, why: 'continuity handoff scan job run-now (ContinuityOpsController scan -> HandoffService.scan)' },
  { id: 'worker-continuity-recalls', family: 'workers', method: 'POST', path: '/api/v1/admin/continuity/recalls/run', auth: 'ops', body: {}, why: 'continuity recall job run-now (ContinuityOpsController recalls/run -> RecallService.run)' },
  { id: 'worker-rx-relay-retention', family: 'workers', method: 'POST', path: '/api/v1/admin/rx-relay/retention/run', auth: 'ops', body: { dryRun: true }, why: 'rx-relay retention sweep in dry-run mode only (RxRelayController retention/run -> RxRelayRetentionService.run)' },
  { id: 'worker-passport-v2-transitions', family: 'workers', method: 'POST', path: '/api/v1/ops/passport-v2/transitions/sweep', auth: 'ops', body: {}, why: 'passport-v2 transition sweep job run-now (PassportV2G4Controller transitions/sweep)' },
  { id: 'worker-passport-care-sweep', family: 'workers', method: 'POST', path: '/api/v1/ops/passport-care/sweep', auth: 'ops', body: {}, why: 'passport-care hold/request expiry sweep run-now (PassportCareOpsController sweep)' },
  { id: 'worker-pay-webhook-inbox-drain', family: 'workers', method: 'POST', path: '/api/v1/admin/payments/webhook-inbox/drain', auth: 'ops', body: {}, why: 'platform pay PSP webhook-inbox retry job run-now (PayOpsController webhook-inbox/drain -> PayWebhookInboxService.drain)' },
  // queues: queue reads and the controlled inbound replay (the consumer runner path)
  { id: 'queue-webhooks-inbox', family: 'queues', method: 'GET', path: '/api/v1/webhooks/inbox', auth: 'ops', why: 'inbound webhook dead-letter queue read (WebhooksInboxAdminController inbox -> WebhooksService.inbox -> InboundEventInbox)' },
  { id: 'queue-webhooks-replay', family: 'queues', method: 'POST', path: '/api/v1/webhooks/inbox/replay', auth: 'super', body: WIDENED_REPLAY_BODY, why: 'controlled inbound queue replay through the shared InboxRunner (WebhooksService.replay -> runner.replayAndApply + audit)' },
  { id: 'queue-pay-webhook-inbox-list', family: 'queues', method: 'GET', path: '/api/v1/admin/payments/webhook-inbox', auth: 'ops', why: 'platform pay PSP webhook-inbox queue read (PayOpsController inboxList -> PayWebhookInboxService.list)' },
  { id: 'queue-board', family: 'queues', method: 'GET', path: '/api/v1/admin/internal/control-center/queue-board', auth: 'ops', why: 'operations queue board read across domain queues (OpsQueueBoardController board -> OpsQueueBoardService.board)' },
  { id: 'queue-continuity-exceptions', family: 'queues', method: 'GET', path: '/api/v1/admin/continuity/exceptions', auth: 'ops', why: 'recoverable continuity exception queue read (ContinuityOpsController queue -> HandoffService.queue)' },
  // Q-030: EMPI and identity queue reads that name unmanaged EMPI tables in raw SQL (no Prisma model, so the static model reach never lists them)
  { id: 'queue-empi-queue', family: 'queues', method: 'GET', path: '/api/v1/admin/empi/queue', auth: 'ops', why: 'EMPI resolution queue read (EmpiController queue -> empi-resolution.service raw SQL over EmpiMergeProposal, EmpiVerifierSource, EmpiMapping, EmpiMaster); owner-served under the declared view (P12-28-E empi slot, Marketplace 705)' },
  { id: 'queue-identity-governance-queues', family: 'queues', method: 'GET', path: '/api/v1/identity/governance/queues', auth: 'ops', why: 'identity governance queue counts (IdentityController queues -> identity-queues.service in the always-mounted OrganizationRegistryModule); since platform 0.83.0 patientConflicts asks the optional PATIENT_CONFLICT_COUNT port, bound only where EmpiModule is mounted, so under the declared view the marketplace role answers null and reaches no EMPI table' },
  // webhooks: public inbound receiver; signed events route to real zone handlers, unsigned control must stop at the signature gate
  { id: 'webhook-unsigned-kiorly', family: 'webhooks', method: 'POST', path: '/api/v1/webhooks/kiorly', auth: 'none', sign: false, rawBody: '{}', why: 'unsigned inbound control: the HMAC gate must answer 401 before any table is touched' },
  { id: 'webhook-kiorly-commission-charge', family: 'webhooks', method: 'POST', path: '/api/v1/webhooks/kiorly', auth: 'none', sign: true, event: { type: 'COMMISSION_CHARGE_CREATED', aggregateId: 'b2-probe-charge', tenantId: 'b2-probe-tenant', occurredAt: '2026-12-27T00:00:00.000Z', data: {} }, why: 'signed outbox event: WebhooksService receipt -> CommissionWebhookRoutes (audit, commission claim, growth revenue)' },
  { id: 'webhook-kiorly-referral-link', family: 'webhooks', method: 'POST', path: '/api/v1/webhooks/kiorly', auth: 'none', sign: true, event: { type: 'ReferralLinkCreated', aggregateId: 'b2-probe-referral', tenantId: 'b2-probe-tenant', occurredAt: '2026-12-27T00:00:00.000Z', data: { linkCode: 'B2PROBE', orgRef: 'b2-probe-org' } }, why: 'signed outbox event: growth referral-link registry route (GrowthWebhookRoutes -> linkRegistry.registerFromEvent)' },
  { id: 'webhook-kiorly-review-invitation', family: 'webhooks', method: 'POST', path: '/api/v1/webhooks/kiorly', auth: 'none', sign: true, event: { type: 'REVIEW_INVITATION_ELIGIBLE', aggregateId: 'b2-probe-review', tenantId: 'b2-probe-tenant', occurredAt: '2026-12-27T00:00:00.000Z', data: { externalReference: 'b2-probe-missing-booking' } }, why: 'signed outbox event: trust review-invitation route (TrustWebhookRoutes -> TrustService.onInvitationEligible -> booking lookup)' },
];

/** The admin family reuses the existing probe-set.json ops_admin GETs (never duplicated here); webhooks-inbox is reassigned to queues as queue-webhooks-inbox. */
export function widenedAdminProbes(probeSet) {
  const probes = Array.isArray(probeSet?.probes) ? probeSet.probes : [];
  return probes
    .filter((p) => p && p.auth === 'ops_admin' && p.method === 'GET' && p.id !== 'webhooks-inbox')
    .map((p) => ({ id: p.id, family: 'admin', method: 'GET', path: p.path, auth: 'ops', why: `existing probe-set admin read (${p.module ?? 'admin'})` }));
}

/** The complete widened catalogue: fixed workers/webhooks/queues probes + the admin probes from the existing probe-set. */
export function widenedCatalogue(probeSet) {
  return [...WIDENED_PROBES, ...widenedAdminProbes(probeSet)];
}

/**
 * Owner-served widened probes (ORDER 20261228T0110Z groups 1 and 2; group 8 EMPI): with the declared view (SERVICE_EXCLUSIONS_DECLARED=true) the slot unmounts the module on the marketplace business role,
 * so the route is absent and MUST answer 404. Any other answer (200, 401/403, 5xx) is an expectation failure; these probes never accept a 5xx. One entry per probe, naming its own slot flag.
 */
export const WIDENED_OWNER_SERVED_PROBES = Object.freeze({
  'admin-policy': Object.freeze({ status: 404, slot: 'policy', flag: 'SERVICE_EXCLUSIONS_POLICY_OWNER', why: 'group 1 / P12-04 S5: PolicyModule is excluded from the marketplace business role when its owner slot is on (PolicySetting is served by the kernel owner)' }),
  'admin-reference-catalogues': Object.freeze({ status: 404, slot: 'reference-catalogue', flag: 'SERVICE_EXCLUSIONS_REFERENCE_CATALOGUE_OWNER', why: 'group 1 / P12-06 S5: ReferenceCatalogueModule is excluded from the marketplace business role when its owner slot is on (reference catalogue admin + reference/v1 feed are served by the kernel owner)' }),
  'admin-help-catalogue': Object.freeze({ status: 404, slot: 'help-status', flag: 'SERVICE_EXCLUSIONS_HELP_STATUS_OWNER', why: 'group 1 / P12-07 S5: HelpModule is excluded from the marketplace business role when its owner slot is on (HelpArticleControl is served by the kernel owner)' }),
  'admin-status-events': Object.freeze({ status: 404, slot: 'help-status', flag: 'SERVICE_EXCLUSIONS_HELP_STATUS_OWNER', why: 'group 1 / P12-07 S5: StatusModule is excluded from the marketplace business role when its owner slot is on (StatusEvent/StatusProbe/SupportPolicy are served by the kernel owner)' }),
  'admin-qualification': Object.freeze({ status: 404, slot: 'qualification', flag: 'SERVICE_EXCLUSIONS_QUALIFICATION_OWNER', why: 'group 1 / P12-28-Q S5: QualificationModule is excluded from the marketplace business role when its owner slot is on (qualification admin routes are served by the kernel owner)' }),
  'admin-provider-adapters': Object.freeze({ status: 404, slot: 'providers', flag: 'SERVICE_EXCLUSIONS_PROVIDERS_ADMIN_OWNER', why: 'group 2 / P12-31 S5: ProvidersAdminModule is excluded from the marketplace business role when its owner slot is on; runtime ProvidersModule stays mounted' }),
  'queue-webhooks-inbox': Object.freeze({ status: 404, slot: 'webhooks', flag: 'SERVICE_EXCLUSIONS_WEBHOOKS_INBOX_ADMIN_OWNER', why: 'group 2 / P12-31 S5: WebhooksInboxAdminModule is excluded from the marketplace business role when its owner slot is on; WebhooksModule keeps the 5 public POST receivers' }),
  'queue-webhooks-replay': Object.freeze({ status: 404, slot: 'webhooks', flag: 'SERVICE_EXCLUSIONS_WEBHOOKS_INBOX_ADMIN_OWNER', why: 'group 2 / P12-31 S5: WebhooksInboxAdminModule is excluded from the marketplace business role when its owner slot is on; the replay admin route is owner-served' }),
  'admin-empi-sources': Object.freeze({ status: 404, slot: 'empi', flag: 'SERVICE_EXCLUSIONS_EMPI_OWNER', why: 'group 8 / P12-28-E S5: EmpiModule is excluded from the marketplace business role when its owner slot is on (EmpiVerifierSource and the other EMPI tables are served by the kernel owner on admin/empi)' }),
  'queue-empi-queue': Object.freeze({ status: 404, slot: 'empi', flag: 'SERVICE_EXCLUSIONS_EMPI_OWNER', why: 'group 8 / P12-28-E S5: EmpiModule is excluded from the marketplace business role when its owner slot is on; the EMPI resolution queue is owner-served on admin/empi' }),
});

/**
 * Widened probes whose route moved out of the Marketplace composition into an owner-only module (Q-030; Marketplace 695 `175acfad`, P12-30-C).
 * `AuditChainAdminModule` owns the chain handlers and the Marketplace composition root never mounts it, with no service-exclusion slot or flag (the handlers were removed from OpsModule outright).
 * The route is therefore absent on the marketplace business role and MUST answer 404 until an owner composition root serves it (P12-30-F1). Any other answer (200, 401/403, 5xx) is an
 * expectation failure; a 5xx is still counted in status5xx. The probe is the existing ops_admin GET of the digest-pinned probe-set.json, which is not edited.
 */
export const WIDENED_MOVED_TO_OWNER_PROBES = Object.freeze({
  'admin-audit-integrity-verify': Object.freeze({ status: 404, movedIn: '175acfad', why: 'Q-030 / P12-30-C: Marketplace 695 moved GET /api/v1/admin/audit-integrity/verify into owner-only AuditChainAdminModule, which the Marketplace composition never mounts; no service-exclusion slot/flag exists and no owner composition root serves it yet (P12-30-F1), so the route is absent on the marketplace role and must answer 404. A 200/401/403 means it is served again and needs the owner-app wiring plus a new expectation' }),
});

/**
 * Typed remote-owner degrade answers (ORDER 20261228T0110Z group 11, class d): the owner port exists, the peer is unreachable by design in the scratch run (provider peer 127.0.0.1:9, Clinic unreachable).
 * Only the exact typed 503 answers below are accepted, as a separate degradedOk counter (never a passing 5xx, never a missing relation). Any other status, or a 503 with another code/port/reason/retryable,
 * follows the normal rules (5xx fails; a non-503 answer fails the expectation).
 */
export const WIDENED_DEGRADED_OK_PROBES = Object.freeze({
  'worker-seo-automation-run': Object.freeze({ status: 503, code: 'OWNER_PORT_UNAVAILABLE', port: 'owner-provider-directory-reads', reasons: Object.freeze(['PORT_NETWORK', 'PORT_TIMEOUT']), why: 'group 11 / class d: the provider directory port owner-provider-directory-reads is remote and its peer 127.0.0.1:9 is unreachable by design in the scratch run; only the typed 503 OWNER_PORT_UNAVAILABLE with that port and reason PORT_NETWORK/PORT_TIMEOUT is degraded-ok' }),
  'admin-kiorly-markets': Object.freeze({ status: 503, code: 'CLINIC_UNAVAILABLE', retryable: true, why: 'group 11 / class d: KiorlyMarketsService.call proxies the Clinic Market admin link and the Clinic is unreachable by design in the scratch run; only the typed 503 CLINIC_UNAVAILABLE with retryable true is degraded-ok' }),
});

/**
 * Typed pay-admin-owner degrade answers of the 4 group 4/5 seams (Q-335, build plan T-37), applied ONLY with --pay-admin-owner-remote: the child runs SEPARATION_PORT_PAY_ADMIN_OWNER_REMOTE=true and the
 * owner is unreachable by design (closed loopback peer, or no client bound on the marketplace role), so platform 0.85.0+ answers the fixed 503 of toPayAdminOwnerApiError. Any other answer in that mode,
 * a 500 included, is an expectation failure (a 5xx is still counted). Without the opt-in these probes keep their old verdict: no expectation, a 5xx is a plain 5xx.
 */
const PAY_ADMIN_OWNER_TYPED_503 = { status: 503, code: 'PAY_ADMIN_OWNER_UNAVAILABLE', port: 'pay-admin-owner', reasons: Object.freeze(['PAY_ADMIN_OWNER_DOWN']), retryable: true };
export const WIDENED_PAY_ADMIN_OWNER_DEGRADED_OK_PROBES = Object.freeze({
  'worker-pay-webhook-inbox-drain': Object.freeze({ ...PAY_ADMIN_OWNER_TYPED_503, why: 'group 4 / Q-335: PayWebhookInboxService.drain in pay-admin-owner REMOTE mode never reads PayWebhookInbox locally; with the owner unreachable it answers only the typed 503 PAY_ADMIN_OWNER_UNAVAILABLE (port pay-admin-owner, reason PAY_ADMIN_OWNER_DOWN, retryable true)' }),
  'queue-pay-webhook-inbox-list': Object.freeze({ ...PAY_ADMIN_OWNER_TYPED_503, why: 'group 4 / Q-335: PayWebhookInboxService.list in pay-admin-owner REMOTE mode never reads PayWebhookInbox locally; with the owner unreachable it answers only the typed 503 PAY_ADMIN_OWNER_UNAVAILABLE' }),
  'admin-payments-settings': Object.freeze({ ...PAY_ADMIN_OWNER_TYPED_503, why: 'group 4 / Q-335: PspConfigService.view in pay-admin-owner REMOTE mode never reads PspSetting locally; with the owner unreachable it answers only the typed 503 PAY_ADMIN_OWNER_UNAVAILABLE' }),
  'admin-commissions-marketplace': Object.freeze({ ...PAY_ADMIN_OWNER_TYPED_503, why: 'group 5 / Q-335: MarketplaceCommissionService.list in pay-admin-owner REMOTE mode never reads MarketplaceCommissionRule locally; with the owner unreachable it answers only the typed 503 PAY_ADMIN_OWNER_UNAVAILABLE' }),
});

/** The degraded-ok table of a run: the always-on table, plus the pay-admin-owner table only with --pay-admin-owner-remote. Never mutates either table. */
export function widenedDegradedOkProbes({ payAdminOwnerRemote = false } = {}) {
  return payAdminOwnerRemote ? { ...WIDENED_DEGRADED_OK_PROBES, ...WIDENED_PAY_ADMIN_OWNER_DEGRADED_OK_PROBES } : WIDENED_DEGRADED_OK_PROBES;
}

/** True only when a probe result is exactly the typed degrade answer declared for it. Absent response fields never match. */
export function matchesDegradedOk(result, spec = WIDENED_DEGRADED_OK_PROBES[result?.id]) {
  if (!spec || result?.status !== spec.status) return false;
  const b = result.response && typeof result.response === 'object' ? result.response : {};
  if (b.code !== spec.code) return false;
  if (spec.port !== undefined && b.port !== spec.port) return false;
  if (spec.reasons !== undefined && !spec.reasons.includes(b.reason)) return false;
  if (spec.retryable !== undefined && b.retryable !== spec.retryable) return false;
  return true;
}

/** Problems of a widened catalogue. Empty list = usable. Never silently shrinks a family. */
export function validateWidenedProbes(probes) {
  if (!Array.isArray(probes) || probes.length === 0) return ['catalogue is empty', ...WIDENED_FAMILIES.map((f) => `family ${f} has no probe`)];
  const errors = []; const seen = new Set();
  for (const p of probes) {
    if (!p || typeof p !== 'object') { errors.push('probe is not an object'); continue; }
    if (!p.id || typeof p.id !== 'string') errors.push('probe without id');
    else if (seen.has(p.id)) errors.push(`duplicate probe id ${p.id}`); else seen.add(p.id);
    const label = p.id ?? '?';
    if (!WIDENED_FAMILIES.includes(p.family)) errors.push(`${label}: family ${p.family} is not one of ${WIDENED_FAMILIES.join(', ')}`);
    if (typeof p.path !== 'string' || !p.path.startsWith('/api/v1/')) errors.push(`${label}: path ${p.path} is not under /api/v1/`);
    if (!['GET', 'POST'].includes(p.method)) errors.push(`${label}: method ${p.method} is not GET or POST`);
    if (!['none', 'ops', 'super'].includes(p.auth)) errors.push(`${label}: auth ${p.auth} is not none, ops or super`);
    if (p.method === 'GET' && p.body !== undefined) errors.push(`${label}: GET probe carries a body`);
    if (!p.why) errors.push(`${label}: probe has no why`);
  }
  for (const fam of WIDENED_FAMILIES) if (!probes.some((p) => p && p.family === fam)) errors.push(`family ${fam} has no probe`);
  // every declared owner-served / moved-to-owner / degraded-ok expectation must still name a probe of the catalogue: an expectation can never silently disappear
  for (const id of Object.keys(WIDENED_OWNER_SERVED_PROBES)) if (!seen.has(id)) errors.push(`owner-served expectation names missing probe ${id}`);
  for (const id of Object.keys(WIDENED_MOVED_TO_OWNER_PROBES)) if (!seen.has(id)) errors.push(`moved-to-owner expectation names missing probe ${id}`);
  for (const id of Object.keys(WIDENED_DEGRADED_OK_PROBES)) if (!seen.has(id)) errors.push(`degraded-ok expectation names missing probe ${id}`);
  for (const id of Object.keys(WIDENED_PAY_ADMIN_OWNER_DEGRADED_OK_PROBES)) if (!seen.has(id)) errors.push(`pay-admin-owner degraded-ok expectation names missing probe ${id}`);
  for (const id of Object.keys(WIDENED_OWNER_SERVED_PROBES)) if (WIDENED_DEGRADED_OK_PROBES[id]) errors.push(`probe ${id} is both owner-served and degraded-ok`);
  for (const id of Object.keys(WIDENED_MOVED_TO_OWNER_PROBES)) if (WIDENED_OWNER_SERVED_PROBES[id] || WIDENED_DEGRADED_OK_PROBES[id]) errors.push(`probe ${id} is both moved-to-owner and owner-served or degraded-ok`);
  for (const id of Object.keys(WIDENED_PAY_ADMIN_OWNER_DEGRADED_OK_PROBES)) if (WIDENED_OWNER_SERVED_PROBES[id] || WIDENED_MOVED_TO_OWNER_PROBES[id] || WIDENED_DEGRADED_OK_PROBES[id]) errors.push(`probe ${id} is both pay-admin-owner degraded-ok and owner-served, moved-to-owner or always degraded-ok`);
  return errors;
}

/** Kiorly -> Kiorly webhook signature: sha256=hex(HMAC-SHA256(secret, `${timestampSeconds}.${rawBody}`)), same scheme as platform common/hmac verifyWebhook. */
export function webhookSignature(secret, timestampSeconds, rawBody) {
  return `sha256=${createHmac('sha256', String(secret)).update(`${timestampSeconds}.${rawBody}`).digest('hex')}`;
}

/** One ES256 key pair and a public JWKS per run, generated in memory only. */
export function newWidenedKeys() {
  const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const kid = `scratch-${randomBytes(6).toString('hex')}`;
  return { kid, jwks: { keys: [{ ...publicKey.export({ format: 'jwk' }), kid, alg: 'ES256', use: 'sig' }] }, privateKey, publicKey };
}

const b64u = (b) => Buffer.from(b).toString('base64url');

/** Compact ES256 synthetic token with the same claims the app's test-token helper mints; issuer is the local JWKS origin, never written to disk or printed. */
export function mintWidenedToken(keys, { issuer, cls, runIndex, roles, stepUp = false, assignments = false, nowSec = Math.floor(Date.now() / 1000) }) {
  const sub = `synthetic-${cls}-run${runIndex}-${randomBytes(4).toString('hex')}`;
  const header = { alg: 'ES256', typ: 'JWT', kid: keys.kid };
  const payload = { iss: issuer, aud: 'kiorly-api', sub, iat: nowSec, nbf: nowSec - 5, exp: nowSec + 600, jti: randomBytes(12).toString('hex'), azp: 'ah-c2-synthetic-harness', email: `${sub}@example.invalid`, email_verified: true, name: 'Synthetic TEST_ONLY', kx_roles: roles ?? [] };
  if (stepUp) Object.assign(payload, { acr: 'urn:kiorly:acr:mfa', amr: ['otp', 'totp', 'mfa'], auth_time: nowSec });
  if (roles) payload['cognito:groups'] = roles;
  if (assignments) payload.kx_role_assignments = [{ role: 'super_admin', productScope: '*', countries: ['*'], verticals: ['*'] }];
  const input = `${b64u(JSON.stringify(header))}.${b64u(JSON.stringify(payload))}`;
  const signature = createSign('SHA256').update(input).sign({ key: keys.privateKey, dsaEncoding: 'ieee-p1363' });
  return `${input}.${b64u(signature)}`;
}

/** Local JWKS endpoint (`/jwks`) on 127.0.0.1, ephemeral port; closed in the harness finally block. */
export function startWidenedJwks(jwks) {
  return new Promise((res, rej) => {
    const srv = createServer((req, rsp) => { if (req.url === '/jwks') { rsp.setHeader('content-type', 'application/json'); rsp.end(JSON.stringify(jwks)); } else { rsp.statusCode = 404; rsp.end('{}'); } });
    srv.on('error', rej);
    srv.listen(0, '127.0.0.1', () => res({ port: srv.address().port, origin: `http://127.0.0.1:${srv.address().port}`, close: () => new Promise((r) => srv.close(() => r())) }));
  });
}

/** Refuse any JWKS origin that is not a plain 127.0.0.1 http origin. */
export function assertLocalJwksOrigin(raw) {
  let u; try { u = new URL(String(raw)); } catch { throw new Error('refused: JWKS origin is not a parseable URL'); }
  if (u.protocol !== 'http:' || u.hostname !== '127.0.0.1') throw new Error(`refused: JWKS origin host "${u.hostname}" is not 127.0.0.1 over http`);
  return u;
}

/** Closed loopback peer (discard port): the same unreachable-by-design peer the scratch run already gives the provider zone. */
export const SYNTHETIC_CLOSED_PEER_URL = 'http://127.0.0.1:9';

/** Refuse any shared-peer URL that is not a plain loopback http URL: the opt-in Pay-owner remote run still talks only to a local stub, never to a remote host. */
export function assertLocalPeerUrl(raw) {
  let u; try { u = new URL(String(raw)); } catch { throw new Error('refused: SEPARATION_PEER_SHARED_URL is not a parseable URL'); }
  if (u.protocol !== 'http:' || !LOCAL_HOSTS.has(u.hostname.toLowerCase())) throw new Error(`refused: SEPARATION_PEER_SHARED_URL host "${u.hostname}" is not a loopback http peer`);
  return u;
}

/**
 * Per-family counts of the widened probes that were answered. A widened probe generally has no expected status: 2xx/3xx/4xx/5xx and no-answer are reported apart.
 * The declared exceptions are exact: WIDENED_OWNER_SERVED_PROBES and WIDENED_MOVED_TO_OWNER_PROBES must be 404 (else expectationFailures); WIDENED_DEGRADED_OK_PROBES are accepted only as their typed 503 and count in
 * degradedOk (apart from status5xx); a non-matching answer there is an expectation failure and, if 5xx, still counted in status5xx.
 * familiesCovered counts the families with at least one probe result; familiesMissing names the rest.
 * payAdminOwnerRemote (--pay-admin-owner-remote) adds WIDENED_PAY_ADMIN_OWNER_DEGRADED_OK_PROBES to the degraded-ok table; without it the verdict is exactly the old one.
 */
export function evaluateWidenedProbes(results, { payAdminOwnerRemote = false } = {}) {
  const degradedTable = widenedDegradedOkProbes({ payAdminOwnerRemote });
  const byFamily = Object.fromEntries(WIDENED_FAMILIES.map((f) => [f, { probes: 0, sent: 0, status2xx: 0, status3xx: 0, status4xx: 0, status5xx: 0, degradedOk: 0, noAnswer: 0 }]));
  const status5xxProbes = []; const noAnswerProbes = []; const degradedOkProbes = []; const expectationFailures = [];
  for (const r of results ?? []) {
    const f = byFamily[r.family]; if (!f) continue;
    f.probes++; f.sent++;
    const s = r.status;
    const ownerServed = WIDENED_OWNER_SERVED_PROBES[r.id];
    const movedToOwner = WIDENED_MOVED_TO_OWNER_PROBES[r.id];
    const degraded = degradedTable[r.id];
    if (degraded && matchesDegradedOk(r, degraded)) {
      f.degradedOk++;
      degradedOkProbes.push({ id: r.id, family: r.family, path: r.path, status: s, code: degraded.code });
      continue; // typed remote-owner degrade: counted apart, never as a passing 5xx
    }
    if (typeof s === 'number' && s >= 500) { f.status5xx++; status5xxProbes.push({ id: r.id, family: r.family, path: r.path, status: s, ...(degraded ? { expectedDegradedOk: `${degraded.status} ${degraded.code}` } : {}) }); }
    else if (typeof s === 'number' && s >= 400) f.status4xx++;
    else if (typeof s === 'number' && s >= 300) f.status3xx++;
    else if (typeof s === 'number' && s >= 200) f.status2xx++;
    else { f.noAnswer++; noAnswerProbes.push({ id: r.id, family: r.family, path: r.path, status: s }); }
    if (ownerServed) {
      if (s !== ownerServed.status) expectationFailures.push({ id: r.id, family: r.family, path: r.path, expectedStatus: ownerServed.status, status: s, why: ownerServed.why });
    } else if (movedToOwner) {
      if (s !== movedToOwner.status) expectationFailures.push({ id: r.id, family: r.family, path: r.path, expectedStatus: movedToOwner.status, status: s, why: movedToOwner.why });
    } else if (degraded) {
      expectationFailures.push({ id: r.id, family: r.family, path: r.path, expectedStatus: degraded.status, expectedCode: degraded.code, status: s, response: r.response ?? null, why: degraded.why });
    }
  }
  const sum = (k) => WIDENED_FAMILIES.reduce((n, f) => n + byFamily[f][k], 0);
  const familiesMissing = WIDENED_FAMILIES.filter((f) => byFamily[f].probes === 0);
  return { total: sum('probes'), sent: sum('sent'), status2xx: sum('status2xx'), status3xx: sum('status3xx'), status4xx: sum('status4xx'), status5xx: sum('status5xx'), degradedOk: sum('degradedOk'), noAnswer: sum('noAnswer'), status5xxProbes, noAnswerProbes, degradedOkProbes, expectationFailures, expectationFailureCount: expectationFailures.length, familiesCovered: WIDENED_FAMILIES.length - familiesMissing.length, familiesTotal: WIDENED_FAMILIES.length, familiesMissing, byFamily };
}

/** G3: a PostgreSQL log that could not be read (or came back empty) is UNVERIFIED, never "0 findings". */
export function readPostgresLog(read) {
  try {
    const text = String(read());
    if (text.trim() === '') return { read: false, text: '', error: 'postgres log empty' };
    return { read: true, text };
  } catch (e) { return { read: false, text: '', error: String(e?.message ?? e).slice(0, 200) }; }
}

// ------------------------------------------------------------------ guards
const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '::1', '[::1]']);

/** Refuse anything that is not a plain local database URL. Throws; never prints the password. */
export function assertLocalDatabaseUrl(raw) {
  let u;
  try { u = new URL(String(raw)); } catch { throw new Error('refused: DATABASE_URL is not a parseable URL'); }
  if (!/^postgres(ql)?:$/.test(u.protocol)) throw new Error(`refused: DATABASE_URL protocol ${u.protocol} is not postgres`);
  if (!LOCAL_HOSTS.has(u.hostname.toLowerCase())) throw new Error(`refused: DATABASE_URL host "${u.hostname}" is not localhost (this harness only talks to a scratch container on 127.0.0.1)`);
  return u;
}

// ------------------------------------------------------------------ manifest
/** Owned and non-owned tables from the committed table-database-map.json (table name = model name: schema.prisma has no @@map). */
export function ownerManifest(map) {
  const owned = []; const nonOwned = {};
  for (const [model, v] of Object.entries(map.models ?? {})) {
    if (v.db === 'MARKETPLACE' || v.db === 'ALL') owned.push(model);
    else nonOwned[model] = v.db;
  }
  for (const t of map.unmanagedTables?.tables ?? []) if (!(t in nonOwned) && !owned.includes(t)) nonOwned[t] = map.unmanagedTables.db ?? 'PLATFORM';
  owned.sort();
  return { owned, nonOwned: Object.fromEntries(Object.entries(nonOwned).sort(([a], [b]) => a.localeCompare(b))) };
}

// ------------------------------------------------------------------ log parsing
export const stripAnsi = (s) => String(s).replace(/\x1b\[[0-9;]*m/g, '');
const NEST_HEADER = /^\[Nest\] \d+\s+- .*?\s(LOG|WARN|ERROR|DEBUG|VERBOSE)\s+\[([^\]]+)\]/;
/**
 * SQLSTATE 42P01 (undefined_table) in the forms a raw-query failure reaches the app log or an HTTP body: Prisma `Raw query failed. Code: \`42P01\`. Message: ...`, SQLSTATE text, or a
 * JSON/text `code: "42P01"` field. It is matched regardless of the HTTP status the app maps the error to (Prisma P2010 is mapped to 400 "client fault" by the exception filter).
 */
const SQLSTATE_42P01 = /Raw query failed\. Code: `42P01`|SQLSTATE[:\s]+42P01|["']?code["']?\s*[:=]\s*["'`]?42P01\b/i;
const PATTERNS = [
  { kind: 'column', re: /column "(\w+)" of relation "(\w+)" does not exist/, cols: 'colRel' }, // 42703 with relation
  { kind: 'column', re: /The column `(?:(\w+)\.)?(\w+)` does not exist/, cols: 'prismaCol' }, // Prisma P2022
  { kind: 'relation', re: /relation "(?:\w+"?\."?)?(\w+)" does not exist/ }, // SQLSTATE 42P01 (PostgreSQL log, pg driver message)
  { kind: 'relation', re: /The table `(?:\w+\.)?(\w+)` does not exist/ }, // Prisma P2021
  { kind: 'column', re: /column "(?:\w+"\."|\w+\.)?(\w+)" does not exist/, cols: 'colOnly' }, // 42703
  // any remaining SQLSTATE 42P01 evidence (relation name truncated away or absent in a 400 warning body): still one missing relation, never dropped because the status was mapped to 400
  { kind: 'relation', re: SQLSTATE_42P01, fixedName: '42P01' },
];
const FILE_HINT = /((?:[\w@.\-/]*\/)?(?:dist|src|vendor)\/[\w@.\-/]*\.(?:js|ts)):(\d+)(?::\d+)?/;

/** Repo-relative file hint from an absolute stack path (worktree or build directory prefixes are dropped). */
export function normaliseHint(p, line) {
  let s = p.replace(/\\/g, '/');
  const v = s.indexOf('/vendor/'); const d = s.lastIndexOf('/dist/'); const a = s.indexOf('/apps/api/');
  if (v >= 0) s = s.slice(v + 1); else if (a >= 0) s = s.slice(a + 1); else if (d >= 0) s = s.slice(d + 1);
  return `${s}:${line}`;
}

/**
 * Missing relations and columns found in a text (application log, PostgreSQL log or HTTP body).
 * @returns {{ kind: 'relation'|'column', name: string, relation?: string, source: string, context?: string, hints: string[], sample: string }[]}
 */
export function parseMissingObjects(text, source) {
  const lines = stripAnsi(text).split(/\r?\n/);
  const out = [];
  let ctx;
  // A `[Nest] ... LEVEL [context]` header starts a new log record. File hints belong to the record that carries them, so a finding inside a later
  // record must not inherit hints from the previous one (Q-030: EmpiVerifierSource carried the AuditChainCheckpoint stack hints in the widened report).
  let recordStart = 0;
  for (let i = 0; i < lines.length; i++) {
    const rawLine = lines[i];
    // a JSON error body escapes its double quotes (`relation \"X\" does not exist`); unescape them for matching, the sample keeps the original line
    const line = rawLine.replace(/\\"/g, '"');
    const h = rawLine.match(NEST_HEADER);
    if (h) { ctx = h[2]; recordStart = i; }
    for (const pat of PATTERNS) {
      const m = line.match(pat.re);
      if (!m) continue;
      let name; let relation;
      if (pat.kind === 'relation') name = pat.fixedName ?? m[1];
      else if (pat.cols === 'colRel') { name = m[1]; relation = m[2]; } else if (pat.cols === 'prismaCol') { name = m[2]; relation = m[1]; } else name = m[1];
      const hints = [];
      for (let j = Math.max(recordStart, i - 14); j <= i; j++) {
        const f = lines[j].match(FILE_HINT);
        if (f && !f[1].includes('node_modules')) hints.push(normaliseHint(f[1], f[2]));
      }
      out.push({ kind: pat.kind, name, ...(relation ? { relation } : {}), ...(pat.kind === 'relation' && /42P01/.test(line) ? { sqlState: '42P01' } : {}), source, ...(ctx ? { context: ctx } : {}), hints: [...new Set(hints)].slice(-3), sample: rawLine.trim().slice(0, 200) });
      break; // one finding per line
    }
  }
  return out;
}

/** Small non-secret fields of a JSON error body, used by the declared degraded-ok expectations (never the whole body, message or headers). */
export function responseFacts(body) {
  try {
    const j = JSON.parse(body);
    if (!j || typeof j !== 'object' || Array.isArray(j)) return undefined;
    const out = {};
    for (const k of ['code', 'port', 'reason', 'retryable', 'kind']) if (typeof j[k] === 'string' || typeof j[k] === 'boolean') out[k] = j[k];
    return Object.keys(out).length ? out : undefined;
  } catch { return undefined; }
}

/** Group findings per relation: occurrences, sources, Nest contexts (the modules that failed), runtime file hints. */
export function groupRelations(findings, nonOwned, owned) {
  const by = new Map();
  for (const f of findings.filter((x) => x.kind === 'relation')) {
    const e = by.get(f.name) ?? { relation: f.name, occurrences: 0, sources: new Set(), contexts: new Set(), runtimeFileHints: new Set(), sample: f.sample };
    e.occurrences++; e.sources.add(f.source); if (f.context) e.contexts.add(f.context); for (const h of f.hints) e.runtimeFileHints.add(h);
    by.set(f.name, e);
  }
  const ownedSet = new Set(owned);
  return [...by.values()].map((e) => ({
    relation: e.relation,
    classification: e.relation in nonOwned ? `non-owned (${nonOwned[e.relation]})` : ownedSet.has(e.relation) ? 'OWNED but absent (schema apply problem)' : 'unknown to the manifest (raw SQL name or typo)',
    owner: nonOwned[e.relation] ?? null,
    occurrences: e.occurrences,
    sources: [...e.sources].sort(),
    modules: [...e.contexts].sort(),
    runtimeFileHints: [...e.runtimeFileHints].sort(),
    sample: e.sample,
  })).sort((a, b) => a.relation.localeCompare(b.relation));
}

/** The T-A8 criterion as numbers. Met only if the owned-only schema is exact, the service booted, health answered 200, 0 relations are missing, 0 routes answered 5xx, every route met its unauthenticated expectation and the PostgreSQL log was read. A field that is absent counts as not met. */
export function evaluateCriterion({ missingRelationCount, booted, healthOk, ownedTablesMissing, ownedTablesExtra, routes5xx, routeExpectationMismatches, postgresLogRead, routeTotal, widened }) {
  const checks = {
    missingRelationCount: { value: missingRelationCount, threshold: 0, ok: missingRelationCount === 0 },
    booted: { value: booted, threshold: true, ok: booted === true },
    healthLive200: { value: healthOk, threshold: true, ok: healthOk === true },
    ownedTablesMissing: { value: ownedTablesMissing, threshold: 0, ok: ownedTablesMissing === 0 },
    nonOwnedTablesPresent: { value: ownedTablesExtra, threshold: 0, ok: ownedTablesExtra === 0 },
    routesWith5xx: { value: routes5xx, threshold: 0, of: routeTotal ?? null, ok: routes5xx === 0 },
    routeExpectationMismatches: { value: routeExpectationMismatches, threshold: 0, ok: routeExpectationMismatches === 0 },
    postgresLogRead: { value: postgresLogRead, threshold: true, ok: postgresLogRead === true },
  };
  // V22.5 B-2: only supplied by --widened runs; the default 19-route criterion keeps exactly its old checks.
  if (widened !== undefined) {
    const w = widened ?? {};
    checks.widenedProbesSent = { value: w.sent, threshold: w.total ?? null, ok: Number.isFinite(w.sent) && Number.isFinite(w.total) && w.total > 0 && w.sent === w.total };
    checks.widenedFamiliesExercised = { value: w.familiesCovered, threshold: w.familiesTotal ?? null, ok: Number.isFinite(w.familiesTotal) && w.familiesTotal > 0 && w.familiesCovered === w.familiesTotal };
    checks.widenedProbesWith5xx = { value: w.status5xx, threshold: 0, of: w.total ?? null, ok: Number.isFinite(w.total) && w.total > 0 && w.status5xx === 0 };
    checks.widenedProbesNoAnswer = { value: w.noAnswer, threshold: 0, of: w.total ?? null, ok: w.noAnswer === 0 };
    checks.widenedProbeExpectations = { value: w.expectationFailures, threshold: 0, of: w.total ?? null, ok: Number.isFinite(w.expectationFailures) && w.expectationFailures === 0 };
  }
  return { met: Object.values(checks).every((c) => c.ok), checks };
}

// ------------------------------------------------------------------ static reach (CODE-READ)
/** Non-owned models named by code that the Marketplace service loads (MARKETPLACE and SHARED zone modules), with module and file hints. */
export async function staticReach(nonOwned) {
  const lib = await import(pathToFileURL(join(API_ROOT, 'scripts', 'data-split-lib.mjs')).href);
  const p = lib.buildPlacement();
  const { access } = lib.collectAccess(p.sc.models);
  const per = {};
  for (const a of access) {
    if (!(a.model in nonOwned)) continue;
    const zone = p.zoneOf(a.module);
    if (zone === 'PROVIDER') continue; // the provider zone is not part of this service
    const e = (per[a.model] ??= { model: a.model, owner: nonOwned[a.model], zones: new Set(), modules: new Set(), reads: 0, writes: 0, files: [] });
    e.zones.add(zone); e.modules.add(a.module); e.reads += a.read; e.writes += a.write;
    e.files.push({ file: a.file, module: a.module, zone, read: a.read, write: a.write });
  }
  const models = Object.values(per).map((e) => ({
    model: e.model, owner: e.owner, zones: [...e.zones].sort(), modules: [...e.modules].sort(), reads: e.reads, writes: e.writes,
    fileHints: e.files.sort((x, y) => (y.read + y.write) - (x.read + x.write) || x.file.localeCompare(y.file)).slice(0, 8),
    fileCount: e.files.length,
  })).sort((a, b) => a.model.localeCompare(b.model));
  const byModule = {};
  for (const m of models) for (const mod of m.modules) (byModule[mod] ??= []).push(m.model);
  return { label: 'CODE-READ', scope: 'non-owned models named by MARKETPLACE and SHARED zone modules (static, a lower bound: dynamic delegates and raw SQL naming a table in a variable are not seen)', modelCount: models.length, models, modulesReachingNonOwned: Object.fromEntries(Object.entries(byModule).sort(([a], [b]) => a.localeCompare(b))) };
}

// ------------------------------------------------------------------ raw-SQL reach on unmanaged tables (CODE-READ, Q-030)
const RAW_SQL_CALL = /\$(?:queryRaw|executeRaw)(?:Unsafe)?\b|\bPrisma\.sql\b|\bsql`/;
/**
 * Count raw-SQL mentions of unmanaged (no Prisma model) tables. A mention is a whole-word table name (quoted or bare) in a file that also contains a raw-query call.
 * Pure: `files` = [{ file, text }]. A lower bound (a table named only through a variable is not seen); files without a raw-query call are ignored.
 * @returns {{ table: string, mentions: number, files: { file: string, mentions: number }[] }[]} one row per unmanaged table, zero rows included, sorted by name
 */
export function scanUnmanagedRawReach(unmanagedTables, files) {
  const rows = unmanagedTables.map((t) => ({ table: t, mentions: 0, files: [] }));
  for (const { file, text } of files) {
    if (!RAW_SQL_CALL.test(text)) continue;
    for (const r of rows) {
      const n = (text.match(new RegExp(`(?<![A-Za-z0-9_])${r.table}(?![A-Za-z0-9_])`, 'g')) ?? []).length;
      if (n) { r.mentions += n; r.files.push({ file, mentions: n }); }
    }
  }
  for (const r of rows) r.files.sort((a, b) => b.mentions - a.mentions || a.file.localeCompare(b.file));
  return rows.sort((a, b) => a.table.localeCompare(b.table));
}

const PLATFORM_ROOT_RE = /(?:^|[\\/])(?:vendor[\\/]kiorly-platform|node_modules[\\/]@kiorly[\\/]platform)(?:[\\/]|$)/;
/**
 * Roots read by the raw-SQL scan: the Marketplace API source plus ONE copy of the platform package (where the EMPI services live).
 * The platform package ships `src` and its compiled `dist`, and node_modules/@kiorly/platform is a symlink to vendor/kiorly-platform, so scanning more than one root counts the same query several times.
 * Prefer `src`; fall back to `dist` (then the installed link) only when `src` is absent. When nothing exists the vendor `src` path is returned so it is reported as absent, never invented.
 */
export function rawReachRoots(exists = existsSync) {
  const platform = [join(REPO_ROOT, 'vendor', 'kiorly-platform', 'src'), join(REPO_ROOT, 'vendor', 'kiorly-platform', 'dist'), join(REPO_ROOT, 'node_modules', '@kiorly', 'platform', 'dist')];
  return [join(API_ROOT, 'src'), platform.find((r) => exists(r)) ?? platform[0]];
}

export function collectUnmanagedRawReach(unmanagedTables, roots, fs = { existsSync, readFileSync, readdirSync, realpathSync }) {
  roots ??= rawReachRoots(fs.existsSync);
  const files = []; const scanned = []; const absent = []; const seen = new Set(); let platformFiles = 0; let distOnlyFiles = 0;
  const stem = (rel) => rel.replace(/\.(ts|tsx|js|mjs|cjs)$/, '');
  const srcStems = new Set(); // Q-051: relative path (no extension) of every vendored platform `src` file read, so a compiled `dist` twin is not counted again
  const real = (p) => { try { return fs.realpathSync ? fs.realpathSync(p) : p; } catch { return p; } };
  const walk = (dir, isPlatform, base, mode) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      if (e.name === 'node_modules' || e.name.startsWith('.')) continue;
      const p = join(dir, e.name);
      if (e.isDirectory()) walk(p, isPlatform, base, mode);
      else if (/\.(ts|js|mjs|cjs)$/.test(e.name) && !/\.(spec|test|d)\.(ts|js)$|\.d\.ts$/.test(e.name)) {
        const rel = stem(p.slice(base.length + 1));
        if (mode === 'dist' && srcStems.has(rel)) continue; // compiled twin of a src file already read
        const rp = real(p); if (seen.has(rp)) continue; seen.add(rp);
        files.push({ file: p.slice(REPO_ROOT.length + 1), text: fs.readFileSync(p, 'utf8') });
        if (isPlatform) platformFiles++;
        if (mode === 'src') srcStems.add(rel); else if (mode === 'dist') distOnlyFiles++;
      }
    }
  };
  for (const r of roots) {
    if (!fs.existsSync(r)) { absent.push(r.slice(REPO_ROOT.length + 1)); continue; }
    const isPlatform = PLATFORM_ROOT_RE.test(r);
    const isPlatformSrc = isPlatform && /[\\/]src$/.test(r);
    walk(r, isPlatform, r, isPlatformSrc ? 'src' : 'plain'); scanned.push(r.slice(REPO_ROOT.length + 1));
    // Q-051: the vendored platform package ships `src` and compiled `dist`; read `dist` too, but only files with no `src` counterpart (a dist-only hit), each physical file once
    if (isPlatformSrc) { const d = join(r, '..', 'dist'); if (fs.existsSync(d)) { walk(d, true, d, 'dist'); scanned.push(d.slice(REPO_ROOT.length + 1)); } }
  }
  const tables = scanUnmanagedRawReach(unmanagedTables, files);
  const platformScanned = platformFiles > 0;
  return {
    label: platformScanned ? 'CODE-READ' : 'UNVERIFIED',
    scope: 'whole-word mentions of unmanaged (raw-SQL, no Prisma model) tables in files that call $queryRaw/$executeRaw/Prisma.sql; the vendored platform package is read from `src`, plus any `dist` file that has no `src` counterpart (a dist-only hit; a dist twin of a src file is never counted twice), each physical file once; a lower bound, not zone-filtered (a mention in a module the Marketplace process does not mount still counts)',
    rootsScanned: scanned, rootsAbsent: absent, distOnlyFiles,
    ...(platformScanned ? {} : { note: 'no platform package source files were read, so the EMPI services were not scanned (run scripts/bootstrap.mjs first)' }),
    tables, totalMentions: tables.reduce((n, t) => n + t.mentions, 0), tablesWithMentions: tables.filter((t) => t.mentions > 0).length,
  };
}

// ------------------------------------------------------------------ docker
const sh = (cmd, args, opts = {}) => execFileSync(cmd, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], ...opts });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export function containerName() { return `kx-w655-bootowned-${process.pid}-${randomBytes(3).toString('hex')}`; }

async function startScratchDatabase({ image, hostPort }) {
  const name = containerName();
  const password = randomBytes(18).toString('hex');
  sh('docker', ['run', '-d', '--rm', '--pull', 'never', '--name', name, '--label', 'kiorly.scratch=w655-boot-owned-only', '-p', `127.0.0.1:${hostPort}:5432`, '-e', `POSTGRES_PASSWORD=${password}`, '-e', 'POSTGRES_DB=owned', image]);
  let up = false;
  for (let i = 0; i < 60 && !up; i++) {
    try { sh('docker', ['exec', name, 'pg_isready', '-U', 'postgres', '-d', 'owned']); sh('docker', ['exec', name, 'psql', '-U', 'postgres', '-d', 'owned', '-tAc', 'select 1']); up = true; } catch { await sleep(1000); }
  }
  if (!up) throw new Error('scratch PostgreSQL did not become ready in 60 s');
  const mapping = sh('docker', ['port', name, '5432/tcp']).split('\n')[0];
  const port = Number(mapping.slice(mapping.lastIndexOf(':') + 1));
  const url = `postgresql://postgres:${password}@127.0.0.1:${port}/owned?schema=public`;
  assertLocalDatabaseUrl(url);
  return { name, port, url };
}

const removeContainer = (name, run = sh) => { try { run('docker', ['rm', '-f', name]); } catch { /* already gone (--rm) */ } };
const psql = (run, name, sql) => run('docker', ['exec', name, 'psql', '-U', 'postgres', '-d', 'owned', '-tAF', '|', '-c', sql]).trim();

// ------------------------------------------------------------------ main
function parseArgs(argv) {
  const o = { out: undefined, staticOnly: false, widened: false, keep: false, settleMs: 20000, port: 0, image: 'postgres:18', appPort: 0, payOwnerRemote: false, payAdminOwnerRemote: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--out') o.out = argv[++i]; else if (a === '--static-only') o.staticOnly = true; else if (a === '--widened') o.widened = true; else if (a === '--keep-container') o.keep = true;
    else if (a === '--pay-owner-remote') o.payOwnerRemote = true;
    else if (a === '--pay-admin-owner-remote') o.payAdminOwnerRemote = true;
    else if (a === '--settle-ms') o.settleMs = Number(argv[++i]); else if (a === '--port') o.port = Number(argv[++i]); else if (a === '--image') o.image = argv[++i];
    else if (a === '--app-port') o.appPort = Number(argv[++i]); else throw new Error(`unknown argument ${a}`);
  }
  if (o.payOwnerRemote && !o.widened) throw new Error('--pay-owner-remote requires --widened');
  if (o.payAdminOwnerRemote && !o.widened) throw new Error('--pay-admin-owner-remote requires --widened');
  return o;
}

const gitHead = () => { try { return sh('git', ['-C', REPO_ROOT, 'rev-parse', 'HEAD']).trim(); } catch { return 'unknown'; } };
const freePort = () => new Promise((res, rej) => { import('node:net').then(({ createServer }) => { const s = createServer(); s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => res(port)); }); s.on('error', rej); }); });

async function waitHealth(port, child, timeoutMs, { fetchFn = fetch, sleepFn = sleep } = {}) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    if (child.exitCode !== null) return { ok: false, exited: true, ms: Date.now() - t0 };
    try { const r = await fetchFn(`http://127.0.0.1:${port}/api/v1/health/live`, { signal: AbortSignal.timeout(2000) }); if (r.status === 200) return { ok: true, ms: Date.now() - t0 }; } catch { /* not yet */ }
    await sleepFn(500);
  }
  return { ok: false, exited: false, ms: Date.now() - t0 };
}

/** Everything main() touches outside the process: replaced by fakes in the offline wiring test (G4), real by default. */
export const defaultDeps = () => ({ sh, spawn, fetch: (...a) => fetch(...a), sleep, freePort, startScratchDatabase, startJwks: startWidenedJwks, readPgLog: spawnSyncLogs, exists: existsSync, staticReach, log: (m) => console.log(m) });

/** The fixed widened catalogue plus the existing probe-set admin GETs, validated; throws on a malformed, duplicated or family-missing catalogue. */
function buildWidenedCatalogue() {
  const probeSet = JSON.parse(readFileSync(join(HERE, 'probe-set.json'), 'utf8'));
  const probes = widenedCatalogue(probeSet);
  const errors = validateWidenedProbes(probes);
  if (errors.length) throw new Error(`widened catalogue invalid: ${errors.join('; ')}`);
  return probes;
}

export async function main(argv = process.argv.slice(2), env = process.env, depsOverride = {}) {
  const deps = { ...defaultDeps(), ...depsOverride };
  const opts = parseArgs(argv);
  const widened = opts.widened ? buildWidenedCatalogue() : null;
  const degradedTable = widenedDegradedOkProbes({ payAdminOwnerRemote: opts.payAdminOwnerRemote });
  if (opts.payOwnerRemote) {
    if (!env.SEPARATION_PEER_SHARED_URL) throw new Error('--pay-owner-remote requires SEPARATION_PEER_SHARED_URL in the calling environment (a loopback http peer stub)');
    assertLocalPeerUrl(env.SEPARATION_PEER_SHARED_URL);
  }
  // --pay-admin-owner-remote: the caller's loopback peer if set (refused otherwise), else the closed synthetic peer, so the owner stays unreachable by design
  let payAdminOwnerPeer = null;
  if (opts.payAdminOwnerRemote) {
    if (env.SEPARATION_PEER_SHARED_URL) {
      assertLocalPeerUrl(env.SEPARATION_PEER_SHARED_URL);
      payAdminOwnerPeer = { url: String(env.SEPARATION_PEER_SHARED_URL), source: 'caller loopback SEPARATION_PEER_SHARED_URL' };
    } else payAdminOwnerPeer = { url: SYNTHETIC_CLOSED_PEER_URL, source: `synthetic closed loopback ${SYNTHETIC_CLOSED_PEER_URL}` };
  }
  // Refuse a non-local DATABASE_URL in the caller's environment even though it is never forwarded: a mistaken run against a remote host must stop here.
  for (const k of Object.keys(env)) if (/^DATABASE_URL/.test(k) && env[k]) assertLocalDatabaseUrl(env[k]);
  const outFile = resolve(opts.out ?? join(REPO_ROOT, 'ah-c2-t-a8-boot-owned-only-report.json'));
  const mapFile = join(API_ROOT, 'boundaries', 'table-database-map.json');
  const map = JSON.parse(readFileSync(mapFile, 'utf8'));
  const manifest = ownerManifest(map);
  const report = {
    schema: 'ah-c2-t-a8-boot-owned-only/1',
    test: 'T-A8',
    generatedBy: 'scripts/ah-c2/boot-on-owned-only-db.mjs',
    repoHead: gitHead(),
    safety: 'scratch local PostgreSQL container on 127.0.0.1 only, allow-list child environment, no TEST/LIVE/AWS host, no secret, no real data',
    labels: [],
    manifest: { source: 'apps/api/boundaries/table-database-map.json', ownedCount: manifest.owned.length, nonOwnedCount: Object.keys(manifest.nonOwned).length, owned: manifest.owned, nonOwnedByDatabase: Object.entries(manifest.nonOwned).reduce((a, [, d]) => ({ ...a, [d]: (a[d] ?? 0) + 1 }), {}) },
    steps: [],
    ...(widened ? { widened: { enabled: true, families: [...WIDENED_FAMILIES], composition: 'declared view: SERVICE_EXCLUSIONS_DECLARED=true', payOwnerRemote: opts.payOwnerRemote === true, payAdminOwnerRemote: opts.payAdminOwnerRemote === true, ...(payAdminOwnerPeer ? { payAdminOwnerPeer: payAdminOwnerPeer.source } : {}), probes: [] } } : {}),
  };
  const step = (name, ok, detail) => report.steps.push({ name, ok, ...(detail ? { detail } : {}) });
  const write = () => { mkdirSync(dirname(outFile), { recursive: true }); writeFileSync(outFile, `${JSON.stringify(report, null, 2)}\n`); };

  try { report.staticReach = await deps.staticReach(manifest.nonOwned); step('static reach', true, `${report.staticReach.modelCount} non-owned models named by loaded code`); } catch (e) { report.staticReach = { label: 'UNVERIFIED', error: String(e.message).slice(0, 300) }; step('static reach', false, report.staticReach.error); }
  try { report.unmanagedRawReach = (deps.unmanagedRawReach ?? collectUnmanagedRawReach)(map.unmanagedTables?.tables ?? []); step('unmanaged raw-SQL reach', true, `${report.unmanagedRawReach.totalMentions} mentions over ${report.unmanagedRawReach.tablesWithMentions} unmanaged tables (${report.unmanagedRawReach.label})`); } catch (e) { report.unmanagedRawReach = { label: 'UNVERIFIED', error: String(e.message).slice(0, 300) }; step('unmanaged raw-SQL reach', false, report.unmanagedRawReach.error); }

  const missing = [];
  if (!deps.exists(join(API_ROOT, 'dist', 'main-marketplace.js'))) missing.push('apps/api/dist/main-marketplace.js (run: npx prisma7 generate && npx nest build in apps/api, with node_modules and vendor/kiorly-platform from scripts/bootstrap.mjs)');
  if (!deps.exists(join(API_ROOT, 'node_modules')) && !deps.exists(join(REPO_ROOT, 'node_modules'))) missing.push('node_modules');
  try { deps.sh('docker', ['info', '--format', '{{.ServerVersion}}']); } catch { missing.push('a running docker daemon'); }
  if (opts.staticOnly || missing.length) {
    report.labels = opts.staticOnly ? ['CODE-READ'] : ['CODE-READ', 'UNVERIFIED'];
    report.boot = { ran: false, reason: opts.staticOnly ? '--static-only' : `prerequisites missing: ${missing.join('; ')}` };
    if (report.widened) { report.widened.enabled = false; report.widened.reason = `boot not run: ${report.boot.reason}`; }
    report.criterion = { id: 'T-A8', met: false, reason: 'boot not run', thresholds: { missingRelationCount: 0 } };
    write();
    deps.log(`T-A8: boot not run (${report.boot.reason}); static reach written to ${outFile}`);
    return opts.staticOnly ? 0 : 3;
  }

  let db; let child; let jwks; let widenedKeys; let widenedSecret; const logs = { app: '', pg: '' };
  const cleanup = () => { try { child?.kill('SIGKILL'); } catch { /* gone */ } if (db && !opts.keep) removeContainer(db.name, deps.sh); };
  const onSignal = () => { cleanup(); if (jwks) { try { Promise.resolve(jwks.close()).catch(() => {}); } catch { /* already closed */ } } process.exit(130); };
  for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, onSignal);
  process.on('exit', cleanup);
  try {
    const hostPort = opts.port || await deps.freePort();
    db = await deps.startScratchDatabase({ image: opts.image, hostPort });
    step('scratch database', true, `container ${db.name}, 127.0.0.1:${db.port}`);

    deps.sh('node', ['scripts/data-split.mjs', 'schemas'], { cwd: API_ROOT });
    const ddl = deps.sh('npx', ['--no-install', 'prisma7', 'migrate', 'diff', '--from-empty', '--to-schema', 'prisma/split/marketplace/schema.prisma', '--script'], { cwd: API_ROOT, env: { PATH: env.PATH, HOME: env.HOME, DATABASE_URL: db.url }, maxBuffer: 64 * 1024 * 1024 });
    deps.sh('docker', ['exec', '-i', db.name, 'psql', '-U', 'postgres', '-d', 'owned', '-v', 'ON_ERROR_STOP=1', '-q'], { input: ddl, stdio: ['pipe', 'pipe', 'pipe'] });
    const present = psql(deps.sh, db.name, "select table_name from information_schema.tables where table_schema='public' and table_type='BASE TABLE' order by 1").split('\n').filter(Boolean);
    const presentSet = new Set(present); const ownedSet = new Set(manifest.owned);
    const ownedMissing = manifest.owned.filter((t) => !presentSet.has(t));
    const extra = present.filter((t) => !ownedSet.has(t));
    report.database = { image: opts.image, schemaSource: 'prisma7 migrate diff --from-empty of prisma/split/marketplace/schema.prisma (tables, indexes, foreign keys; triggers and CHECK supplement NOT applied)', tablesPresent: present.length, ownedMissing, nonOwnedPresent: extra.filter((t) => t in manifest.nonOwned), otherPresent: extra.filter((t) => !(t in manifest.nonOwned)) };
    step('owned-only schema', ownedMissing.length === 0 && extra.length === 0, `${present.length} tables present, ${ownedMissing.length} owned missing, ${extra.length} extra`);

    const appPort = opts.appPort || await deps.freePort();
    const secret = randomBytes(24).toString('hex'); // 48 chars, scratch only, never printed
    let widenedEnv = {};
    let payOwnerEnv = {};
    let payAdminOwnerEnv = {};
    if (widened) {
      widenedKeys = newWidenedKeys();
      jwks = await deps.startJwks(widenedKeys.jwks);
      assertLocalJwksOrigin(jwks.origin);
      widenedSecret = randomBytes(24).toString('hex'); // 48 hex chars, scratch only, never printed or written to the report
      widenedEnv = { OIDC_ISSUER: jwks.origin, OIDC_AUDIENCE: 'kiorly-api', KIORLY_WEBHOOK_SECRET: widenedSecret, SERVICE_EXCLUSIONS_DECLARED: 'true' };
      // opt-in only (--pay-owner-remote): the default allow-list childEnv never carries these two variables
      if (opts.payOwnerRemote) payOwnerEnv = { PAY_OWNER_PORT_REMOTE: 'true', SEPARATION_PEER_SHARED_URL: String(env.SEPARATION_PEER_SHARED_URL) };
      // opt-in only (--pay-admin-owner-remote): widens the allow-list by these two keys; the pair secret is SEPARATION_PORT_SECRET above (48 chars, satisfies the 32+ boot check)
      // Q-768/Q-769: the PSP ingress guard refuses caller + inbox-off at boot, and caller + inbox-on needs the PayController seam (mounted on the marketplace role).
      if (payAdminOwnerPeer) payAdminOwnerEnv = { KX_PAY_WEBHOOK_INBOX: 'true', SEPARATION_PORT_PAY_ADMIN_OWNER_REMOTE: 'true', SEPARATION_PEER_SHARED_URL: payAdminOwnerPeer.url };
    }
    const childEnv = { PATH: env.PATH, HOME: env.HOME, NODE_ENV: 'development', DATABASE_URL: db.url, PORT: String(appPort), KIORLY_SERVICE_ROLE: 'marketplace', SEPARATION_PEER_PROVIDER_URL: 'http://127.0.0.1:9', SEPARATION_PORT_SECRET: secret, ...widenedEnv, ...payOwnerEnv, ...payAdminOwnerEnv };
    assertLocalDatabaseUrl(childEnv.DATABASE_URL);
    child = deps.spawn('node', ['dist/main-marketplace.js'], { cwd: API_ROOT, env: childEnv, stdio: ['ignore', 'pipe', 'pipe'] });
    child.stdout.on('data', (d) => { logs.app += d; }); child.stderr.on('data', (d) => { logs.app += d; });
    const t0 = Date.now();
    const ready = await waitHealth(appPort, child, 120000, { fetchFn: deps.fetch, sleepFn: deps.sleep });
    report.boot = { ran: true, started: ready.ok, msToHealthLive200: ready.ok ? ready.ms : null, exitedEarly: !!ready.exited, exitCode: child.exitCode, fatal: (stripAnsi(logs.app).match(/FATAL: .*/) ?? [])[0]?.slice(0, 300) ?? null, listenLine: /listening on :\d+/.test(stripAnsi(logs.app)) };
    step('boot', ready.ok, ready.ok ? `health/live 200 after ${ready.ms} ms` : 'service did not answer health/live');

    report.routes = [];
    if (ready.ok) {
      for (const path of ROUTES) {
        const r0 = Date.now(); let status = null; let body = '';
        try { const r = await deps.fetch(`http://127.0.0.1:${appPort}${path}`, { signal: AbortSignal.timeout(15000), headers: { accept: 'application/json' } }); status = r.status; body = (await r.text()).slice(0, 2000); } catch (e) { status = `ERR ${e.name}`; }
        const http = parseMissingObjects(body, `http:${path}`);
        report.routes.push({ path, status, ms: Date.now() - r0, missingObjectInBody: http.length > 0, ...(typeof status === 'number' && status >= 500 ? { bodyHead: body.slice(0, 160) } : {}) });
        logs.app += `\n[http ${path}] ${body}\n`;
      }
      if (widened) {
        // Synthetic credentials live only in this block: tokens per ladder rung, a random scratch HMAC secret for the signed webhook probes. Never written to the report.
        const rungs = WIDENED_ROLE_LADDER.map((r) => ({ ...r, token: mintWidenedToken(widenedKeys, { issuer: jwks.origin, cls: r.id, runIndex: 0, roles: r.roles, stepUp: true, assignments: !!r.assignments }) }));
        const superRung = rungs[rungs.length - 1];
        for (const probe of widened) {
          const r0 = Date.now();
          const baseHeaders = { accept: 'application/json' };
          const signedHeaders = {};
          let body;
          if (probe.sign === true) {
            const ts = Math.floor(Date.now() / 1000);
            const eventId = `b2-probe-${probe.id}`;
            body = JSON.stringify({ eventId, ...probe.event });
            Object.assign(signedHeaders, { 'content-type': 'application/json', 'x-kiorly-timestamp': String(ts), 'x-kiorly-signature': webhookSignature(widenedSecret, ts, body), 'x-kiorly-event-id': eventId });
          } else if (probe.sign === false) {
            body = probe.rawBody ?? '{}';
            baseHeaders['content-type'] = 'application/json';
          } else if (probe.method === 'POST') {
            body = JSON.stringify(probe.body ?? {});
            baseHeaders['content-type'] = 'application/json';
          }
          const attemptRungs = probe.auth === 'ops' ? rungs : probe.auth === 'super' ? [superRung] : [{ id: 'none', token: null }];
          let status = null; let respBody = ''; let rung = attemptRungs[0].id; const attempts = [];
          for (const r of attemptRungs) {
            rung = r.id;
            const headers = { ...baseHeaders, ...signedHeaders };
            if (r.token) headers.authorization = `Bearer ${r.token}`;
            status = null; respBody = '';
            try {
              const res = await deps.fetch(`http://127.0.0.1:${appPort}${probe.path}`, { method: probe.method, headers, ...(body !== undefined ? { body } : {}), signal: AbortSignal.timeout(15000) });
              status = res.status; respBody = (await res.text()).slice(0, 2000);
            } catch (e) { status = `ERR ${e.name}`; }
            attempts.push(status);
            if (probe.auth !== 'ops' || status !== 403) break; // first non-403 ends the ladder; a 5xx is an answer, never retried
          }
          const httpFindings = parseMissingObjects(respBody, `widened-http:${probe.id}`);
          const facts = responseFacts(respBody);
          const entry = { id: probe.id, family: probe.family, method: probe.method, path: probe.path, auth: probe.auth, status, ms: Date.now() - r0, rung, attempts, missingObjectInBody: httpFindings.length > 0, ...(facts ? { response: facts } : {}), ...(typeof status === 'number' && status >= 500 ? { bodyHead: respBody.slice(0, 160) } : {}) };
          if (matchesDegradedOk(entry, degradedTable[entry.id])) entry.degradedOk = true;
          report.widened.probes.push(entry);
          logs.app += `\n[http ${probe.path}] ${respBody}\n`;
          await deps.sleep(25); // let the child's piped log lines and the PostgreSQL log lines of this probe arrive before the next window
        }
      }
      const wait = Math.max(0, opts.settleMs - (Date.now() - t0));
      await deps.sleep(wait); // start-up jobs: policy 15 s, market profile 15 s, flag definition sync, outbox 5 s
    }
    report.routesSummary = { total: ROUTES.length, answered200: report.routes.filter((r) => r.status === 200).length, status4xx: report.routes.filter((r) => typeof r.status === 'number' && r.status >= 400 && r.status < 500).length, status5xx: report.routes.filter((r) => typeof r.status === 'number' && r.status >= 500).length, noAnswer: report.routes.filter((r) => typeof r.status !== 'number').length };
    const widenedVerdict = widened ? evaluateWidenedProbes(report.widened.probes, { payAdminOwnerRemote: opts.payAdminOwnerRemote }) : null;
    if (widenedVerdict) report.widenedSummary = widenedVerdict;
    const pgRead = readPostgresLog(() => deps.readPgLog(db.name)); // the server log goes to stderr of docker logs
    logs.pg = pgRead.text;
    report.postgresLog = pgRead.read ? { read: true, lines: logs.pg.split('\n').length, errorLines: (logs.pg.match(/\bERROR:/g) ?? []).length } : { read: false, label: 'UNVERIFIED', error: pgRead.error };
    const findings = [...parseMissingObjects(logs.app, 'app-log'), ...parseMissingObjects(logs.pg, 'postgres-log')];
    const relations = groupRelations(findings, manifest.nonOwned, manifest.owned);
    const columns = [...new Map(findings.filter((f) => f.kind === 'column').map((f) => [`${f.relation ?? ''}.${f.name}`, { relation: f.relation ?? null, column: f.name, sources: [f.source], sample: f.sample }])).values()];
    const staticByModel = new Map((report.staticReach.models ?? []).map((m) => [m.model, m]));
    for (const r of relations) { const s = staticByModel.get(r.relation); r.staticFileHints = s ? s.fileHints.slice(0, 5).map((f) => f.file) : []; }
    const settledMs = Math.max(0, opts.settleMs);
    report.missingRelations = {
      label: pgRead.read ? 'MEASURED-SCRATCH' : 'UNVERIFIED',
      count: relations.length, relations,
      scope: 'FLOOR, not a total',
      note: widened
        ? `a floor: only the ${ROUTES.length} baseline unauthenticated routes plus ${widened.length} widened probes (${WIDENED_FAMILIES.join(', ')}) of the fixed probe set and a bounded settle window of ${settledMs} ms were exercised; other authenticated routes, later scheduled jobs and unprobed paths may reach more missing relations`
        : `a floor: only the ${ROUTES.length} unauthenticated routes of the fixed probe set and a bounded settle window of ${settledMs} ms were exercised; authenticated routes, later scheduled jobs and unprobed paths may reach more missing relations`,
      ...(pgRead.read ? {} : { warning: 'the PostgreSQL log was not read: queries that failed only there are not counted, so this count is UNVERIFIED' }),
    };
    report.missingColumns = { count: columns.length, columns };
    report.modulesFailing = [...new Set(relations.flatMap((r) => r.modules))].sort();
    const verdict = evaluateRouteExpectations(report.routes, routeExpectations(!!widened));
    report.routesSummary.expectationMismatches = verdict.mismatches;
    report.routesSummary.routesWith5xx = verdict.status5xx;
    const crit = evaluateCriterion({
      missingRelationCount: relations.length, booted: ready.ok, healthOk: report.routes.find((r) => r.path === '/api/v1/health/live')?.status === 200,
      ownedTablesMissing: ownedMissing.length, ownedTablesExtra: extra.length, routes5xx: verdict.status5xxCount, routeExpectationMismatches: verdict.mismatchCount, postgresLogRead: pgRead.read, routeTotal: ROUTES.length,
      widened: widenedVerdict ? { total: widened.length, sent: widenedVerdict.sent, status5xx: widenedVerdict.status5xx, noAnswer: widenedVerdict.noAnswer, familiesCovered: widenedVerdict.familiesCovered, familiesTotal: WIDENED_FAMILIES.length, expectationFailures: widenedVerdict.expectationFailureCount } : undefined,
    });
    report.criterion = {
      id: 'T-A8', met: crit.met, checks: crit.checks,
      statement: `the Marketplace boots on a database with only its owned tables, 0 of ${ROUTES.length} unauthenticated routes answer 5xx, every route meets its expectation${widened ? `, 0 of ${widened.length} widened probes across ${WIDENED_FAMILIES.join(', ')} answer 5xx apart from the typed degraded-ok counter, every widened probe meets its declared expectation (owner-served or moved-to-owner 404, or typed degraded-ok 503), every widened probe is sent and every family is exercised` : ''} and 0 queries reach a missing relation (count is a floor: ${ROUTES.length} unauthenticated routes${widened ? ` + ${widened.length} widened probes (${WIDENED_FAMILIES.join(', ')})` : ''}, ${settledMs} ms settle window)`,
      ...(pgRead.read ? {} : { reason: 'UNVERIFIED: the PostgreSQL log could not be read' }),
    };
    report.labels = [pgRead.read ? 'MEASURED-SCRATCH' : 'UNVERIFIED', ...(report.staticReach.label === 'CODE-READ' ? ['CODE-READ'] : [])];
    step('collect', true, `${relations.length} missing relation(s), ${columns.length} missing column(s), ${report.modulesFailing.length} module context(s)`);
    report.cleanup = { appStopped: true, containerRemoved: !opts.keep };
  } catch (e) {
    report.error = String(e.message ?? e).slice(0, 400);
    report.labels = ['UNVERIFIED']; report.criterion = { id: 'T-A8', met: false, reason: 'harness error' };
    step('harness', false, report.error);
  } finally {
    for (const sig of ['SIGINT', 'SIGTERM']) process.removeListener(sig, onSignal);
    process.removeListener('exit', cleanup);
    cleanup();
    if (jwks) { try { await Promise.resolve(jwks.close()).catch(() => {}); } catch { /* already closed */ } jwks = undefined; }
    if (db && !opts.keep) { let gone = false; try { gone = deps.sh('docker', ['ps', '-aq', '--filter', `name=${db.name}`]).trim() === ''; } catch { /* unknown */ } report.cleanup = { ...(report.cleanup ?? {}), containerRemoved: gone, containerName: db.name }; }
    write();
  }
  deps.log(`T-A8 report: ${outFile}`);
  const mr = report.missingRelations;
  deps.log(`criterion met: ${report.criterion?.met === true}; missing relations: ${mr ? `${mr.count} (a FLOOR, not a total: ${ROUTES.length} unauthenticated routes, settle window ${Math.max(0, opts.settleMs)} ms)` : 'n/a'}; routes with 5xx: ${report.routesSummary?.status5xx ?? 'n/a'} of ${ROUTES.length}`);
  if (report.widenedSummary) deps.log(`widened probes: ${report.widenedSummary.sent} of ${widened.length} sent, ${report.widenedSummary.status5xx} with 5xx, ${report.widenedSummary.degradedOk} degraded-ok, ${report.widenedSummary.expectationFailureCount} expectation failure(s), ${report.widenedSummary.noAnswer} without an answer, families ${report.widenedSummary.familiesCovered}/${WIDENED_FAMILIES.length}`);
  if (report.postgresLog?.read === false) deps.log(`UNVERIFIED: PostgreSQL log not read (${report.postgresLog.error})`);
  return report.criterion?.met ? 0 : (report.error || report.postgresLog?.read === false) ? 3 : 1;
}

function spawnSyncLogs(name) {
  // docker logs puts the server log on stderr; capture both streams together
  return execFileSync('sh', ['-c', `docker logs ${name} 2>&1`], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  main().then((c) => { process.exitCode = c; }, (e) => { console.error(String(e.message ?? e)); process.exitCode = 2; });
}
