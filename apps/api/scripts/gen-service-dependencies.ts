/**
 * Measures the hidden DI coupling between zones. For each service role it boots the Nest container (compile only, no listen, no DB traffic) with the zone's
 * own modules plus SHARED, and while Nest reports "can't resolve dependencies ... argument X", it adds the other-zone AppModule root that provides X as a
 * DEPENDENCY-ONLY root (its controllers answer 404 at run time). The result is written to boundaries/generated/service-dependencies.json; every entry
 * is one concrete import to remove behind a port (Docs/SERVICE_SEPARATION_DESIGN.md stage 1). A shrinking list is the progress metric.
 *   DATABASE_URL=postgresql://x:x@127.0.0.1:1/x npx ts-node --transpile-only scripts/gen-service-dependencies.ts
 */
import 'reflect-metadata';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { Test } from '@nestjs/testing';
import { AppModule } from '../src/app.module';
import { useAppModule, appRoots, createServiceModule, zoneOfRoot } from '@kiorly/platform/service-profile/service-profile-public';
import { serviceExtras, serviceRootExclusions } from '../src/service-bootstrap';
import { ROOT_MODULE_ZONES } from '@kiorly/platform/service-profile/service-profile-public';

// The provider zone is not part of this repository any more: the marketplace service reaches it only over signed HTTP, so the measurement runs with every
// provider-owned port remote (placeholder peer and secret, nothing is called). A token that no marketplace module and no remote client binds fails the run
// with the token name: that is the boot check of the separation (the list of dependency-only provider roots must stay empty).
process.env.KIORLY_SERVICE_ROLE = 'marketplace';
process.env.SEPARATION_PEER_PROVIDER_URL ??= 'http://provider.invalid';
process.env.SEPARATION_PORT_SECRET ??= 'boot-check-placeholder-secret-0123456789abcdef';
useAppModule(AppModule);
const nm = (m: any): Function => (m?.module ?? m);
const kids = (m: any): any[] => [...(Reflect.getMetadata('imports', nm(m)) ?? []), ...(m?.imports ?? [])].map((x: any) => (x?.forwardRef ? x.forwardRef() : x)).filter(Boolean);
const providersOf = (m: any): string[] => [...(Reflect.getMetadata('providers', nm(m)) ?? []), ...(m?.providers ?? [])].map((p: any) => (typeof p === 'function' ? p.name : String(p?.provide?.name ?? p?.provide?.description ?? p?.provide)));

/** root name -> every provider name in its static module subtree */
function providerIndex(): Map<string, string[]> {
  const idx = new Map<string, string[]>();
  for (const r of appRoots()) {
    const seen = new Set<Function>(); const stack: any[] = [r];
    while (stack.length) { const m = stack.pop(); const c = nm(m); if (seen.has(c)) continue; seen.add(c); for (const p of providersOf(m)) { const a = idx.get(p) ?? []; if (!a.includes(nm(r).name)) a.push(nm(r).name); idx.set(p, a); } stack.push(...kids(m)); }
  }
  return idx;
}

async function measure(role: 'marketplace') {
  const idx = providerIndex();
  const deps: Array<{ module: string; reason: string }> = [];
  for (let i = 0; i < 60; i++) {
    try {
      // P12-28-Q (C3): the third composition site passes the SAME per-relation exclusion list as service-bootstrap and the OpenAPI export (4th argument of createServiceModule); default flags OFF = unchanged.
      await Test.createTestingModule({ imports: [createServiceModule(role, serviceExtras(role), deps.map((d) => d.module), serviceRootExclusions(role))] }).compile();
      return deps;
    } catch (e) {
      const msg = String((e as Error).message);
      const m = /can't resolve dependencies of the (\S+) .*?argument (?:dependency|(.+?)) at index \[(\d+)\]/s.exec(msg);
      if (!m) throw new Error(`unparsed DI error: ${msg.slice(0, 400)}`);
      const needed = (m[2] ?? '').replace(/^"|"$/g, '').replace(/^Symbol\((.*)\)$/, '$1'); // a Symbol token is indexed by its description
      const owners = (idx.get(needed) ?? []).filter((n) => (ROOT_MODULE_ZONES[n]?.zone ?? 'SHARED') !== 'SHARED');
      if (!owners.length) throw new Error(`${m[1]} needs ${needed || '(unnamed token)'} and no other-zone root provides it: ${msg.slice(0, 300)}`);
      for (const o of owners.slice(0, 1)) if (!deps.some((d) => d.module === o)) deps.push({ module: o, reason: `${m[1]} needs ${needed}` });
      else throw new Error(`already added ${o} but ${m[1]} still needs ${needed}`);
    }
  }
  throw new Error('no fixpoint after 60 rounds');
}

(async () => {
  const out: Record<string, Array<{ module: string; reason: string }>> = {};
  out.marketplace = await measure('marketplace'); console.log('marketplace', out.marketplace.length, 'dependency-only roots');
  out.provider = []; // the provider service is built from kiorly-provider-services
  // consumer-provided input of @kiorly/platform (KIORLY_CONSUMER_INPUTS_DIR, default boundaries/generated)
  const outFile = join(__dirname, '..', 'boundaries', 'generated', 'service-dependencies.json');
  mkdirSync(dirname(outFile), { recursive: true });
  writeFileSync(outFile, JSON.stringify(out, null, 1) + '\n');
  process.exit(0);
})().catch((e) => { console.error(e); process.exit(1); });
