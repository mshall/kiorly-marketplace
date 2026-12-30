import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import { cfg } from '@kiorly/platform/common/config';
import { assertHostConfig } from '@kiorly/platform/common/hosts';
import { applyHttpHardening, assertProductionSecrets } from '@kiorly/platform/common/security';
import { setupApp } from './app.setup';
import { assertControlPlaneEntryEnv, ControlPlaneRoot } from './control-plane-root';

/**
 * CONTROL-PLANE service entry point (Q-794, REG-FC-SNAPSHOT-CONTAINER-DB, Option 1 item 2): the snapshot-only owner process, shaped like main-marketplace.ts.
 * Minimal on purpose: no job scheduler, channel config, provider startup, signed ports, CORS or swagger; the composition is the four-module ControlPlaneRoot.
 * Fail closed before the server starts: the read-mostly settings (JOBS_ENABLED=false, never PRISMA_MIGRATE_ON_BOOT=true), the host configuration and the
 * production secrets (the route decrypts ProductRegistration.secretEnc with FIELD_ENCRYPTION_KEY, so a dev default is refused in production).
 */
async function runControlPlane(): Promise<void> {
  assertControlPlaneEntryEnv(process.env);
  assertHostConfig();
  assertProductionSecrets();
  const app = await NestFactory.create(ControlPlaneRoot, { rawBody: true });
  setupApp(app);
  applyHttpHardening(app);
  await app.listen(cfg().port);
  console.log(`Kiorly control-plane service listening on :${cfg().port}/api/v1`);
}

runControlPlane().catch((e) => { console.error(`FATAL: the control-plane service failed to start: ${(e as Error)?.message ?? e}`); process.exit(1); });
