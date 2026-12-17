import type { Dataset } from './types';

/**
 * Refuses a dataset that could reach a real person: every id must be SYN-, every e-mail @synthetic.invalid, every phone +999, every payment sandbox.
 * Call it before loading the dataset anywhere (database, API, export).
 */
export function assertSynthetic(d: Dataset): void {
  const bad: string[] = [];
  if (d.marker !== 'SYNTHETIC') bad.push('marker');
  for (const o of d.orgs) {
    if (!o.id.startsWith('SYN-ORG-')) bad.push(`org id ${o.id}`);
    if (!/^syn-\d+@synthetic\.invalid$/.test(o.email)) bad.push(`email ${o.id}`);
    if (!o.phone.startsWith('+999 ')) bad.push(`phone ${o.id}`);
    if (o.synthetic !== true) bad.push(`flag ${o.id}`);
  }
  for (const p of d.payments) if (p.sandbox !== true) bad.push(`payment ${p.id}`);
  for (const s of d.subscriptions) if (!s.id.startsWith('SYN-SUB-')) bad.push(`sub ${s.id}`);
  if (bad.length) throw new Error(`NOT_SYNTHETIC: ${bad.slice(0, 10).join(', ')}`);
}
