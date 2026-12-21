/**
 * Dev seed: flag registry (full KX-08 §09 catalogue) + product keys (ff_<product>_dev / ff_dev_secret_change_me).
 * Deliberately seeds NO providers (they come from the Kiorly sync) and NO gate evidence (human-only, ADR-024).
 */
import 'reflect-metadata';
import { createPrismaClient } from '@kiorly/platform/prisma/client-factory';
import { FlagsService } from '@kiorly/platform/control-plane/flags.service';
import { OutboxService } from '@kiorly/platform/outbox/outbox.service';
import { PartnerRegistry } from '@kiorly/platform/partners/partners.service';
import { defaultsSeedEnabled, installCommissionDefaults } from '@kiorly/platform/commissions/commission-defaults';
import { installMarketplaceCommissionDrafts, marketplaceCommissionSeedEnabled } from '@kiorly/platform/commissions/marketplace-commission-seed';
import { markDemoRows } from '@kiorly/platform/common/demo-data';
import { checksumOf } from '../src/growth/config/growth-config.service';
import { MARKETPLACE_OWNED_ACCESS_OPS, PROVIDER_OWNED_ACCESS_OPS, buildAccess } from '@kiorly/platform/common/ports/owner-reads.port';

async function main() {
  process.env.JOBS_ENABLED = 'false';
  const prisma = createPrismaClient();
  const flags = new FlagsService(prisma as never, new OutboxService(prisma as never));
  await flags.seed({ devKeys: process.env.NODE_ENV !== 'production' });
  if (process.env.NODE_ENV !== 'production') {
    // ADR-101 brief A (dev only): the communications hub's per-product callback settings. Callback secret is the published dev value; no organisation is bound
    // (ops binds orgIds), so nothing can be sent until a person does, and kiorly.comms_ingress stays launch-locked OFF.
    const { encryptField } = await import('@kiorly/platform/common/crypto');
    const cb: Record<string, string> = { 'kiorly-clinic': 'http://localhost:3010', 'kiorly-pharmacy': 'http://localhost:3100', 'kiorly-lab': 'http://localhost:3200' };
    for (const [product, base] of Object.entries(cb)) await prisma.commsProductConfig.upsert({ where: { product }, create: { product, callbackUrl: `${base}/api/v1/webhooks/kiorly/communications`, callbackSecretEnc: encryptField('comms_dev_secret_change_me') }, update: {} });
    for (const product of ['kiorly-radiology', 'kiorly-dental']) await prisma.commsProductConfig.upsert({ where: { product }, create: { product }, update: {} }); // callback URL set by ops (their dev ports are not fixed here)
  }
  if (process.env.NODE_ENV !== 'production' && process.env.SEED_DEV_GATES !== 'false') {
    // DEV ONLY — NOT A REAL GATE. Lets local development and QA use Egypt. Real gate evidence is recorded by a human in the
    // super admin (ADR-024, NEEDS_HUMAN #10); this row is clearly labelled so it can never be mistaken for one, and the
    // seed refuses to run it against production.
    await flags.recordGate('DEV_SEED', 'market.eg.live', { gateId: 'DEV-ONLY-NOT-A-REAL-GATE', approver: 'DEV SEED (not a human approval)', approvedOn: new Date(), documentUrl: 'https://dev.invalid/dev-seed-not-evidence' });
  }
  if (process.env.NODE_ENV !== 'production' && process.env.SEED_DEV_GATES !== 'false') {
    // DEV ONLY — NOT A REAL GATE (Rev 2.3): lets local QA exercise home visits / physio / nursing. Labelled DEV-ONLY-NOT-A-REAL-GATE:<GATE>;
    // never accepted in production. GKN1 (care plans) and GKN2 (individual nurse listing) stay UNRECORDED so the P3 draft keeps its lock.
    for (const [gate, keys] of [['GHV1', ['clinic.home_visits', 'kiorly.home_visits']], ['GHV2', ['clinic.home_visits', 'kiorly.home_visits']], ['GPR1', ['kiorly.category.physiotherapy']]] as const) {
      for (const key of keys) await flags.recordGate('DEV_SEED', key, { gateId: `DEV-ONLY-NOT-A-REAL-GATE:${gate}`, approver: 'DEV SEED (not a human approval)', approvedOn: new Date(), documentUrl: `https://dev.invalid/dev-seed-not-evidence-${gate}` });
    }
  }
  if (process.env.NODE_ENV !== 'production' && process.env.SEED_DEV_GATES !== 'false') {
    // DEV ONLY — NOT A REAL GATE: lets local QA walk the patient Services tab end to end (pharmacy orders, lab bookings,
    // telemedicine). Labelled DEV-ONLY-NOT-A-REAL-GATE:<flag>; production never runs this seed with dev gates, and real
    // evidence (merchant-of-record memo Q5, counsel memo, clinical governance) is recorded by a human in the super admin.
    for (const key of ['kiorly.pharmacy_orders', 'kiorly.lab_bookings', 'kiorly.telemedicine']) {
      const gateId = `DEV-ONLY-NOT-A-REAL-GATE:${key}`;
      if (await prisma.flagGateEvidence.findFirst({ where: { flagKey: key, gateId } })) continue;
      await flags.recordGate('DEV_SEED', key, { gateId, approver: 'DEV SEED (not a human approval)', approvedOn: new Date(), documentUrl: `https://dev.invalid/dev-seed-not-evidence-${key}` });
    }
  }
  if (process.env.NODE_ENV !== 'production') {
    // DEV partner registrations (kiorly-contracts PARTNER_DEV_DEFAULTS; documented in INTEGRATION.md). Production registrations are made by ops in the super admin.
    const partners = new PartnerRegistry(prisma as never, buildAccess(prisma as never, PROVIDER_OWNED_ACCESS_OPS) as never, buildAccess(prisma as never, MARKETPLACE_OWNED_ACCESS_OPS) as never);
    await partners.seedDev('pharmacy');
    await partners.seedDev('lab');
    await partners.seedDev('lab_nurse'); // KNLAB01: second Lab registration with the KIORLY_NURSE client source
  }
  // COM-4: recommended commission defaults (rates per organisation type, market collection settings, AR/EN disclosure DRAFTS). Idempotent; never overwrites an operator row; never touches the counsel sign-off
  // (it stays NOT_REVIEWED, so real money stays blocked). Skip with COMMISSION_DEFAULTS_SEED=false. See Docs/COMMISSION_DEFAULTS.md.
  if (defaultsSeedEnabled()) console.log('commission defaults', JSON.stringify(await installCommissionDefaults(prisma as never, buildAccess(prisma as never, MARKETPLACE_OWNED_ACCESS_OPS).growthConfigVersion, checksumOf)));
  // Marketplace service rules (Egypt launch): unpublished DRAFTs only. Independent of COM-2 rates and Kiorly subscription prices. Skip with MARKETPLACE_COMMISSION_SEED=false.
  if (marketplaceCommissionSeedEnabled()) console.log('marketplace commission drafts', JSON.stringify(await installMarketplaceCommissionDrafts(prisma as never)));
  await markDemoRows(prisma as never, { batch: 'seed-base', only: ['FlagGateEvidence'] }); // the dev-only gate evidence above is dummy data: marked so it can be removed later
  console.log(`seeded ${await prisma.flagDefinition.count()} flag definitions, ${await prisma.productRegistration.count()} products`);
  await prisma.$disconnect();
}
void main();
