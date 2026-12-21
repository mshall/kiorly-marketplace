import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { BOOKING_EVENT_READS, PROVIDER_DIRECTORY_READS, PROVIDER_INDEX_WRITES } from '@kiorly/platform/common/ports/owner-reads.port';
import { OwnerClientsModule } from '@kiorly/platform/service-ports/owner-clients.module';

const SRC = join(__dirname, '..');
const walk = (d: string): string[] => readdirSync(d).flatMap((f) => { const p = join(d, f); return statSync(p).isDirectory() ? (f === 'generated' ? [] : walk(p)) : [p]; });
const files = walk(SRC).filter((f) => f.endsWith('.ts') && !f.endsWith('.spec.ts'))
  .map((f) => ({ file: relative(SRC, f).split('\\').join('/'), text: readFileSync(f, 'utf8') }));

/** Tokens whose HTTP clients DS-5c added and whose call sites DS-5f wires to the OwnerClientsModule remote bindings (flags default OFF). */
const TOKENS = [
  { token: 'BOOKING_EVENT_READS', models: ['bookingEvent'] },
  { token: 'PROVIDER_DIRECTORY_READS', models: ['provider'] },
  { token: 'PROVIDER_INDEX_WRITES', models: ['provider'] },
] as const;

/** Files that DEFINE/BIND the tokens rather than consume them (owner bindings, port owner, shared type leaf). */
const owners = (file: string) => file.startsWith('service-ports/') || file === 'common/ports/owner-reads.port.ts' || file === 'booking/owner-reads.providers.ts';

describe('DS-5f call-site wiring: the remaining consumers of the three single-token owner ports inject the token (never a local Prisma delegate)', () => {
  for (const { token, models } of TOKENS) {
    it(`${token}: every consuming call site injects the token, so OwnerClientsModule.register() swaps in the HTTP client when the REMOTE flag is ON`, () => {
      const consumers = files.filter((f) => new RegExp(`\\b${token}\\b`).test(f.text) && !owners(f.file));
      expect(consumers.length).toBeGreaterThan(0);
      for (const c of consumers) {
        expect({ file: c.file, injects: new RegExp(`@Inject\\(${token}\\)`).test(c.text) }).toEqual({ file: c.file, injects: true });
        for (const model of models) {
          const direct = new RegExp(`\\b(?:prisma|tx|db|client|trx)\\.${model}\\.(?:findMany|findFirst|findUnique|findUniqueOrThrow|count|groupBy|aggregate|create|update|updateMany|upsert|delete|deleteMany)\\b`);
          expect({ file: c.file, direct: direct.test(c.text) }).toEqual({ file: c.file, direct: false });
        }
        // the local binding factories belong to the owner side only; a consumer never constructs its own in-process view
        expect({ file: c.file, localBinding: /readOnlyView\s*\(|readViews\s*\(|OWNER_READ_PROVIDERS/.test(c.text) }).toEqual({ file: c.file, localBinding: false });
      }
    });
  }
});

describe('DS-5f call-site wiring: which flag puts each single-token port on the HTTP client', () => {
  const SECRET = 'owner-callsites-pair-secret-0123456789abcdef-xyz';
  const httpEnv = { KIORLY_PORT_TRANSPORT: 'http', SEPARATION_PEER_PROVIDER_URL: 'http://provider.test', SEPARATION_PORT_SECRET: SECRET };
  const provided = (env: Record<string, string | undefined>) => new Set(((OwnerClientsModule.register(env).providers ?? []) as Array<{ provide?: unknown }>).map((p) => p.provide));
  const tokens = [BOOKING_EVENT_READS, PROVIDER_DIRECTORY_READS, PROVIDER_INDEX_WRITES];

  it('http mode for the marketplace role binds all three tokens to the remote clients; the provider role (owner) and default in-process mode bind none of them (local bindings stay)', () => {
    const marketplace = provided({ ...httpEnv, KIORLY_SERVICE_ROLE: 'marketplace' });
    for (const t of tokens) expect(marketplace.has(t)).toBe(true);
    const provider = provided({ ...httpEnv, KIORLY_SERVICE_ROLE: 'provider' });
    for (const t of tokens) expect(provider.has(t)).toBe(false);
    const off = provided({ ...httpEnv, KIORLY_SERVICE_ROLE: 'marketplace', KIORLY_PORT_TRANSPORT: 'inprocess' });
    for (const t of tokens) expect(off.has(t)).toBe(false);
  });

  it('each token also switches on its own SEPARATION_PORT_OWNER_*_REMOTE flag (default OFF)', () => {
    const base = { SEPARATION_PEER_PROVIDER_URL: 'http://provider.test', SEPARATION_PORT_SECRET: SECRET };
    const flags = [
      [BOOKING_EVENT_READS, 'SEPARATION_PORT_OWNER_BOOKING_EVENT_READS_REMOTE'],
      [PROVIDER_DIRECTORY_READS, 'SEPARATION_PORT_OWNER_PROVIDER_DIRECTORY_READS_REMOTE'],
      [PROVIDER_INDEX_WRITES, 'SEPARATION_PORT_OWNER_PROVIDER_INDEX_WRITES_REMOTE'],
    ] as const;
    for (const [token, flag] of flags) {
      const only = provided({ ...base, [flag]: 'true' });
      expect(only.has(token)).toBe(true);
      for (const [other, otherFlag] of flags) if (otherFlag !== flag) expect(only.has(other)).toBe(false); // independent flags
      expect(provided(base).has(token)).toBe(false);
    }
  });
});
