/** Regenerates the founder-values section of Docs/CHANNEL_CONFIGURATION.md from the provider catalogue:  npx tsx apps/api/scripts/gen-channel-docs.ts */
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { FOUNDER_VALUES_BEGIN, FOUNDER_VALUES_END, founderValuesMarkdown } from '@kiorly/platform/channel-config/docs';

const file = resolve(__dirname, '../../../Docs/CHANNEL_CONFIGURATION.md');
const doc = readFileSync(file, 'utf8');
const a = doc.indexOf(FOUNDER_VALUES_BEGIN); const b = doc.indexOf(FOUNDER_VALUES_END);
if (a < 0 || b < 0) throw new Error('markers missing');
writeFileSync(file, `${doc.slice(0, a)}${FOUNDER_VALUES_BEGIN}\n\n${founderValuesMarkdown()}\n${doc.slice(b)}`);
console.log('updated', file);
