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
  for (const w of d.workforce ?? []) {
    if (!w.id.startsWith('SYN-WF-')) bad.push(`workforce id ${w.id}`);
    if (!/^syn-wf-\d+@synthetic\.invalid$/.test(w.email)) bad.push(`workforce email ${w.id}`);
    if (w.synthetic !== true) bad.push(`workforce flag ${w.id}`);
  }
  if (bad.length) throw new Error(`NOT_SYNTHETIC: ${bad.slice(0, 10).join(', ')}`);
}

const BLOCKED_HOST = /(^|\.)kiorly\.com$|(^|\.)amazonaws\.com$|prod|production/i;

/**
 * A load or reset may touch only an isolated test database.
 * Shared kx-test, production hosts, and databases whose name does not contain test or synthetic are refused.
 */
export function assertIsolatedDatabaseUrl(raw: string | undefined): void {
  if (!raw) throw new Error('ISOLATION_REQUIRED: DATABASE_URL is missing');
  let url: URL;
  try { url = new URL(raw); } catch { throw new Error('ISOLATION_REQUIRED: DATABASE_URL is not a URL'); }
  const host = url.hostname.toLowerCase();
  const db = url.pathname.replace(/^\//, '').toLowerCase();
  const local = host === 'localhost' || host === '127.0.0.1' || host === '::1';
  const named = db.includes('test') || db.includes('synthetic');
  if (!local || !named || BLOCKED_HOST.test(host)) {
    throw new Error(`ISOLATION_REQUIRED: refusing database host ${host} db ${db || '(none)'}`);
  }
}
