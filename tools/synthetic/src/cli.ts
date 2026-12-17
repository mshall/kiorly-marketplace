/**
 * Usage: npx ts-node --transpile-only tools/synthetic/src/cli.ts <functional|operational|scale> [--seed N] [--out /absolute/path.json]
 * Writes nothing unless --out is given (summary to stdout). The output is SYNTHETIC only and safe to share; it contains no real contact.
 */
import { writeFileSync } from 'node:fs';
import { generate, assertSynthetic, type Tier } from './index';

const args = process.argv.slice(2);
const tier = (args[0] ?? 'functional') as Tier;
if (!['functional', 'operational', 'scale'].includes(tier)) { console.error('tier must be functional, operational or scale'); process.exit(2); }
const flag = (n: string): string | undefined => { const i = args.indexOf(n); return i >= 0 ? args[i + 1] : undefined; };
const d = generate(tier, flag('--seed') ? Number(flag('--seed')) : undefined);
assertSynthetic(d);
const out = flag('--out');
if (out) writeFileSync(out, JSON.stringify(d));
console.log(JSON.stringify({ tier: d.tier, seed: d.seed, asOf: d.asOf, orgs: d.orgs.length, subscriptions: d.subscriptions.length, invoices: d.invoices.length, payments: d.payments.length, bookings: d.bookings.length, written: out ?? null }));
