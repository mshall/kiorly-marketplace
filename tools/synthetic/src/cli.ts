/**
 * Usage:
 *   npx tsx tools/synthetic/src/cli.ts <functional|operational|scale> [--seed N] [--out /absolute/path.json]
 *   npx tsx tools/synthetic/src/cli.ts validate <functional|operational|scale> [--seed N]
 *   npx tsx tools/synthetic/src/cli.ts guard-target --database-url "$DATABASE_URL"
 * Writes nothing unless --out is given (summary to stdout). The output is SYNTHETIC only and safe to share; it contains no real contact.
 * guard-target refuses every database that is not a local test or synthetic database.
 */
import { writeFileSync } from 'node:fs';
import { generate, assertSynthetic, assertIsolatedDatabaseUrl, type Tier } from './index';

const args = process.argv.slice(2);
const command = args[0] ?? 'functional';
if (command === 'guard-target') {
  const i = args.indexOf('--database-url');
  try { assertIsolatedDatabaseUrl(i >= 0 ? args[i + 1] : process.env.DATABASE_URL); }
  catch (err) { console.error(err instanceof Error ? err.message : err); process.exit(2); }
  console.log(JSON.stringify({ isolated: true }));
  process.exit(0);
}
const validating = command === 'validate';
const tier = ((validating ? args[1] : command) ?? 'functional') as Tier;
if (!['functional', 'operational', 'scale'].includes(tier)) { console.error('tier must be functional, operational or scale'); process.exit(2); }
const flag = (n: string): string | undefined => { const i = args.indexOf(n); return i >= 0 ? args[i + 1] : undefined; };
const d = generate(tier, flag('--seed') ? Number(flag('--seed')) : undefined);
assertSynthetic(d);
const out = flag('--out');
if (out && !validating) writeFileSync(out, JSON.stringify(d));
console.log(JSON.stringify({ tier: d.tier, seed: d.seed, asOf: d.asOf, orgs: d.orgs.length, subscriptions: d.subscriptions.length, invoices: d.invoices.length, payments: d.payments.length, bookings: d.bookings.length, workforce: d.workforce.length, validated: validating, written: validating ? null : out ?? null }));
