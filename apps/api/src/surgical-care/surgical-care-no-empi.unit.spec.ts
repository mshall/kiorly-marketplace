import 'reflect-metadata';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Global, Module, type Type } from '@nestjs/common';
import { ApplicationConfig, MetadataScanner, NestContainer } from '@nestjs/core';
import { DependenciesScanner, NoopGraphInspector } from '@nestjs/core/internal';
import { Test, type TestingModule } from '@nestjs/testing';
import { SVC } from '@kiorly/platform/common/ports/service-handles';
import { PROVIDER_REGISTRY } from '@kiorly/platform/common/ports/provider-registry.port';
import { PROVIDER_OWNED_READS } from '@kiorly/platform/common/ports/owner-reads.port';
import { EmpiModule, EmpiService } from '@kiorly/platform/empi/empi-public';
import { PatientService } from '@kiorly/platform/patient/patient-public';
import { PrismaService } from '@kiorly/platform/prisma/prisma.service';
import { ZoneReads } from '@kiorly/platform/prisma/zone-reads';
import { CredentialsService, RelationshipsModule } from '@kiorly/platform/relationships/relationships-public';
import { IdentityReadinessOps } from '../common/ports/identity-readiness-ops';
import { PatientProfileOps } from '../common/ports/patient-profile-ops';
import { SurgicalCareController, SurgicalTravelController } from './surgical-care.controller';
import { SurgicalCareModule } from './surgical-care.module';
import { SurgicalCareService } from './surgical-care.service';
import { SurgicalCareZoneReads } from './surgical-care-zone-reads';

/**
 * Q-064 EMPI E-0 (coordinator ruling 20261228T0215Z D-3; design Clinic PR 850 test T1): SurgicalCareModule does not import EmpiModule, directly or
 * transitively, and still resolves every one of its providers and controllers. EmpiModule itself stays mounted by AppModule until E-1.
 * The import graph is read through Nest's own DependenciesScanner (no provider is instantiated). Synthetic stubs only; no database, no network.
 */
async function scanImportGraph(root: Type<unknown>) {
  const config = new ApplicationConfig();
  const container = new NestContainer(config);
  await new DependenciesScanner(container, new MetadataScanner(), NoopGraphInspector, config).scan(root);
  const wrappers = [...container.getModules().values()];
  const direct = (cls: Type<unknown>) => [...(wrappers.find((w) => w.metatype === cls)?.imports ?? [])].map((w) => w.metatype);
  return { reachable: new Set(wrappers.map((w) => w.metatype)), direct };
}

@Global()
@Module({
  providers: [
    { provide: PrismaService, useValue: { surgicalCase: {}, surgicalActorScope: {} } },
    { provide: ZoneReads, useValue: { provide: jest.fn() } },
    { provide: PatientService, useValue: {} },
    { provide: PROVIDER_REGISTRY, useValue: {} },
    { provide: PROVIDER_OWNED_READS, useValue: {} },
  ],
  exports: [PrismaService, ZoneReads, PatientService, PROVIDER_REGISTRY, PROVIDER_OWNED_READS],
})
class SyntheticGlobalsModule {}

@Module({ providers: [{ provide: CredentialsService, useValue: {} }], exports: [CredentialsService] })
class SyntheticRelationshipsModule {}

describe('SurgicalCareModule without EmpiModule (Q-064 EMPI E-0)', () => {
  it('SurgicalCareModule imports RelationshipsModule and not EmpiModule', async () => {
    const { direct } = await scanImportGraph(SurgicalCareModule);
    expect(direct(SurgicalCareModule)).toContain(RelationshipsModule);
    expect(direct(SurgicalCareModule)).not.toContain(EmpiModule);
  });

  it('EmpiModule is not reachable from SurgicalCareModule through any import chain', async () => {
    const { reachable } = await scanImportGraph(SurgicalCareModule);
    expect(reachable.has(SurgicalCareModule)).toBe(true);
    expect(reachable.has(RelationshipsModule)).toBe(true);
    expect(reachable.has(EmpiModule)).toBe(false);
  });

  describe('Nest DI compile of the real SurgicalCareModule (RelationshipsModule and global ports stubbed)', () => {
    let mod: TestingModule;
    beforeAll(async () => {
      mod = await Test.createTestingModule({ imports: [SyntheticGlobalsModule, SurgicalCareModule] })
        .overrideModule(RelationshipsModule).useModule(SyntheticRelationshipsModule)
        .compile();
      await mod.init();
    });
    afterAll(async () => { await mod?.close(); });

    it('resolves every SurgicalCare provider and controller; SVC.surgicalCare aliases SurgicalCareService', () => {
      for (const token of [SurgicalCareService, SurgicalCareZoneReads, PatientProfileOps, IdentityReadinessOps, SurgicalCareController, SurgicalTravelController]) {
        expect(mod.get(token as Type<unknown>, { strict: false })).toBeInstanceOf(token);
      }
      expect(mod.get(SVC.surgicalCare, { strict: false })).toBe(mod.get(SurgicalCareService, { strict: false }));
    });

    it('EmpiService is not part of the compiled SurgicalCare graph', () => {
      expect(() => mod.get(EmpiService, { strict: false })).toThrow();
    });
  });

  it('E-0 scope: AppModule still mounts EmpiModule directly (E-1 removes that later, behind a flag)', () => {
    const app = readFileSync(join(__dirname, '..', 'app.module.ts'), 'utf8');
    expect(app).toMatch(/import \{ EmpiModule \} from '@kiorly\/platform\/empi\/empi-public';/);
    expect(app).toMatch(/[\s,]EmpiModule,/);
  });
});
