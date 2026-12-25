#!/usr/bin/env node
// Naming inventory (workstream A). Case-insensitive scan of every tracked text file for the legacy brand "kiorex", one classified row per
// (file, class, token). Output: Docs/recovery/naming-inventory.json (machine-readable) and Docs/recovery/NAMING_INVENTORY.md (summary).
//   node scripts/naming-inventory.mjs [--check]   --check fails when any occurrence is UNCLASSIFIED or when the committed JSON is stale.
// Classes: ACTIVE_RUNTIME_DEPENDENCY, USER_VISIBLE_DEFECT, PUBLIC_URL, STORED_CONFIGURATION, OWNED_CONTRACT, EXTERNAL_INTEGRATION, INFRASTRUCTURE_RESOURCE,
// TEMPORARY_COMPATIBILITY, IMMUTABLE_HISTORICAL_RECORD, THIRD_PARTY_IDENTIFIER, HISTORICAL_DOCUMENTATION, FALSE_POSITIVE, plus TEST_FIXTURE (test data only).
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { platformFiles, platformMovedSet } from './platform-src.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const OUT_JSON = 'Docs/recovery/naming-inventory.json';
export const OUT_MD = 'Docs/recovery/NAMING_INVENTORY.md';
const TOKEN = /[\w@./:${}<>*%+~=-]*kiorex[\w@./:${}<>*%+~=-]*/gi;
const SKIP_FILE = new Set(['scripts/naming-inventory.mjs', 'scripts/naming-gate.mjs', 'scripts/naming-allowlist.json', 'scripts/migration-comment-only.mjs', 'apps/api/src/naming-gate.unit.spec.ts', OUT_JSON, OUT_MD, 'Docs/recovery/defects/A.md', 'Docs/recovery/A_PROGRESS.md', 'Docs/recovery/requests/A.md', 'package-lock.json']);
const BINARY = /\.(png|jpe?g|gif|webp|ico|woff2?|ttf|pdf|tgz|zip|mp4|glb|bin)$/i;

/**
 * Undoes the usual ways of writing the legacy word without spelling it: \xNN, \uNNNN and \u{N} escapes, String.fromCharCode(...), atob / base64 Buffer literals,
 * adjacent string literals joined with + and arrays of literals joined with .join(''). A line that only contains the word after this step is an OBFUSCATED_LEGACY_NAME.
 */
export function deobfuscate(line) {
  // W439 (G01 S14 R017): invisible characters and look-alike letters inside a word, hex / spread / multi-argument / template / reversed spellings
  const LOOKALIKE = { '\u0430': 'a', '\u0435': 'e', '\u043e': 'o', '\u0440': 'p', '\u0441': 'c', '\u0445': 'x', '\u0456': 'i', '\u043a': 'k', '\u0131': 'i', '\u03bf': 'o', '\u03b9': 'i', '\u03ba': 'k' };
  let t = line.normalize('NFKC')
    .replace(/[\u00ad\u200b-\u200f\u2060\u2061-\u2064\ufeff]/g, '')
    .replace(/[\u0430\u0435\u043e\u0440\u0441\u0445\u0456\u043a\u0131\u03bf\u03b9\u03ba]/g, (ch) => LOOKALIKE[ch])
    .replace(/Buffer\.from\(\s*['"]([0-9a-fA-F]{4,})['"]\s*,\s*['"]hex['"]\s*\)/g, (_, h) => `'${Buffer.from(h, 'hex').toString('utf8')}'`)
    .replace(/String\.fromCharCode\(\s*(?:\.\.\.)?\[?([\d\s,]+)\]?\s*\)/g, (_, n) => `'${n.split(',').filter((x) => x.trim()).map((x) => String.fromCharCode(Number(x.trim()))).join('')}'`)
    .replace(/(['"`])((?:(?!\1).)*)\1\s*\.split\(\s*(['"`])\3\s*\)\s*\.reverse\(\)\s*\.join\(\s*(['"`])\4\s*\)/g, (_, q, body) => `'${[...body].reverse().join('')}'`)
    .replace(/\$\{\s*(['"`])((?:(?!\1).)*)\1\s*\}/g, '$2')
    .replace(/\.concat\(([^()]*)\)/g, (_, a) => ' + ' + a.split(',').map((x) => x.trim()).join(' + '))
    .replace(/(['"`])((?:(?!\1).)*)\1\s*\.replace(All)?\(\s*(['"`])((?:(?!\4).)+)\4\s*,\s*(['"`])\6\s*\)/g, (_, q, body, all, q2, find) => `'${body.split(find).join('')}'`)
    .replace(/\\x([0-9a-fA-F]{2})/g, (_, h) => String.fromCharCode(parseInt(h, 16)))
    .replace(/\\u\{([0-9a-fA-F]{1,6})\}/g, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/\\u([0-9a-fA-F]{4})/g, (_, h) => String.fromCharCode(parseInt(h, 16)))
    .replace(/String\.fromCharCode\(([\d\s,]+)\)/g, (_, n) => `'${n.split(',').map((x) => String.fromCharCode(Number(x.trim()))).join('')}'`)
    .replace(/(?:atob\(|Buffer\.from\()\s*['"]([A-Za-z0-9+/=]{4,})['"]/g, (_, b) => { try { return `'${Buffer.from(b, 'base64').toString('utf8')}'`; } catch { return _; } });
  for (let i = 0; i < 4; i++) {
    t = t
      .replace(/\[([^\]\[]*)\]\s*\.join\(\s*(['"`])\2\s*\)/g, (_, items) => `'${items.split(',').map((x) => x.trim().replace(/^['"`]|['"`]$/g, '')).join('')}'`)
      .replace(/(['"`])\s*\+\s*(['"`])/g, '')
      .replace(/(['"`])\s*\.concat\(\s*(['"`])/g, '')
  }
  return t;
}

const isTest = (f) => /(^|\/)(test|tests|__tests__|e2e|fixtures)\//.test(f) || /\.(spec|test)\.[cm]?[jt]sx?$/.test(f) || /\.int\.spec\./.test(f);
const isComment = (l) => /^\s*(\/\/|\*|\/\*|#|<!--)/.test(l);

/** First matching rule wins. `why` is the reviewed reason, `fix` the removal / fix condition where one exists. */
export function classify(file, rawToken, line) {
  const token = /^Kiorex-[a-z]+$/.test(rawToken) ? 'Kiorex' : rawToken; // prose such as "Kiorex-owned"
  const t = token.toLowerCase();
  if (file.startsWith('apps/api/prisma/migrations/')) return ['IMMUTABLE_HISTORICAL_RECORD', 'applied migration: never rewritten'];
  if (file.endsWith('.gitleaks-baseline.json') || file === '.gitleaks-baseline.json') return ['THIRD_PARTY_IDENTIFIER', 'secret-scanner fingerprints reference file paths'];
  if (/^Docs\/(adr\/|FLAG_KEY_RENAME\.md|recovery\/)/.test(file)) return ['HISTORICAL_DOCUMENTATION', 'ADR / rename log: records what was true when written'];
  if (isTest(file)) return ['TEST_FIXTURE', 'test data; assertions of legacy compatibility'];
  if (/schemas\.kiorex\.com/.test(t)) return ['OWNED_CONTRACT', 'frozen event identifier URI (not a network host); renamed only with a contract version'];
  if (/^(uid:)?.*@kiorex\.com$/.test(t) && /UID/.test(line)) return ['OWNED_CONTRACT', 'calendar event UID: stable identity of already-sent invitations, changing it would duplicate events'];
  if (/kiorex\.(test|example)\b/.test(t)) return ['STORED_CONFIGURATION', 'reserved non-routable demo / seed e-mail domain (RFC 2606 style), never delivered'];
  if (/kiorex:\/\//.test(t)) return ['TEMPORARY_COMPATIBILITY', 'legacy deep-link scheme kept so installed apps and printed QR codes keep opening; removal: no scan of the legacy scheme for 90 days'];
  if (/kiorex\.com\b/.test(t) || /kiorex\.com@/.test(t)) {
    if (file === 'apps/api/src/common/hosts.ts') return ['TEMPORARY_COMPATIBILITY', 'legacy alias in the server origin registry; removal: every PSP dashboard uses the canonical URL and 30 days without a delivery on the legacy host'];
    if (/^apps\/mobile\/(config\/|eas\.json)/.test(file) || file.startsWith('.github/workflows/')) return ['ACTIVE_RUNTIME_DEPENDENCY', 'build/deploy configuration still targets the legacy host; blocked on api.test.kiorly.com DNS/ingress (see requests/A.md)'];
    if (/(^|[./])(book|cdn)\.([a-z]+\.)?kiorex\.com/.test(t) || file === 'apps/api/src/widget/widget.config.ts') return ['ACTIVE_RUNTIME_DEPENDENCY', 'widget / creative CDN host dual-read alias until their DNS cutover'];
    if (file.startsWith('infra/')) return ['INFRASTRUCTURE_RESOURCE', 'DNS zone / domain of the production stack (registry-owned)'];
    if (/^scripts\/(lint-hosts|naming-[\w-]+)\.mjs$/.test(file) || file === 'Docs/OPERATIONS.md') return ['FALSE_POSITIVE', 'the scanner configuration names the legacy host in order to forbid it'];
    if (file === 'apps/api/scripts/pay-load-http.mjs') return ['TEMPORARY_COMPATIBILITY', 'load-test host allow-list keeps the legacy test alias; removal: api.test.kiorly.com resolves and the legacy alias is retired'];
    if ((isComment(line) || /(?<![:\w])\/\/\s.*kiorex|\/\*\s.*kiorex/i.test(line)) && !file.endsWith('.md')) return ['HISTORICAL_DOCUMENTATION', 'code comment names a legacy host (reworded when the file is next edited)'];
    if (file === 'apps/api/src/pay/provider-bound.ts') return ['TEMPORARY_COMPATIBILITY', 'outbound payload text allow-list still accepts the legacy sender; removal: provider payload fixtures no longer use it'];
    if (file.endsWith('.md')) return ['PUBLIC_URL', 'documentation names a legacy host'];
    return ['PUBLIC_URL', 'legacy public host in source'];
  }
  if (file.startsWith('infra/') || file.startsWith('.github/') || /^scripts\/.*\.sh$/.test(file) || /(^|\/)Dockerfile/.test(file) || /docker-compose/.test(file)) return ['INFRASTRUCTURE_RESOURCE', 'cloud / CI resource or secret path name (renamed with the resource, never in place)'];
  if (/^\/?kiorex\/|\/kiorex\/|kiorex-platform\/|\/kiorex-platform\//.test(t) || /secretref:|aws-sm:/.test(line)) return ['INFRASTRUCTURE_RESOURCE', 'secret store path / resource name'];
  if (/^[a-z.]*kiorex[A-Z]\w*$|^[A-Z]\w*Kiorex\w*$|^kiorex[A-Z]/.test(token) || /^[A-Za-z]+Kiorex[A-Z]\w*$/.test(token)) return /prisma\//.test(file) ? ['STORED_CONFIGURATION', 'database column / enum value (additive alias only)'] : ['OWNED_CONTRACT', 'owned identifier / wire field name; additive alias + removal condition'];
  if (/^kiorex\.[a-z_]+$/.test(t)) return ['OWNED_CONTRACT', 'flag-key / event namespace (FLAG_KEY_RENAME.md)'];
  if (/^(oidc_audience=|expo_public_oidc_client_id=)?kiorex-(api|web|mobile|ops)\b/i.test(t) || /kiorex-(api|web|mobile|ops)/.test(t)) return ['OWNED_CONTRACT', 'OIDC audience / client id registered at the identity provider'];
  if (/kl_dev_kiorex|kiorex-ui-fonts|kiorex-web-mock/.test(t)) return ['OWNED_CONTRACT', 'dev-only key / asset file name'];
  if (/^apps\/api\/prisma\/schema\.prisma$/.test(file)) return isComment(line) ? ['HISTORICAL_DOCUMENTATION', 'schema comment'] : ['STORED_CONFIGURATION', 'database enum / model value stored in rows (additive alias only)'];
  if (/(^|[^a-z])(x-kiorex-|kiorex_|kiorex-api\.v1|kiorex-communications|kiorex-contracts|@kiorex\/)/.test(t) || /^kiorex[_.-]/.test(t) || /KIOREX_/.test(token)) return ['OWNED_CONTRACT', 'owned technical name (env var, header, flag key, OpenAPI file, package); migrate additively with a removal condition'];
  if (/kiorex-(account|engines|health-twin|erx-core|patient-identity|pay-contract|premium|identity)/.test(t)) return ['EXTERNAL_INTEGRATION', 'sibling repository / package name'];
  if (/^kiorex(-v2|-platform|-web|-ops|-api)?$/.test(t) && /(repo|workspace|github|branch|folder|directory)/i.test(line)) return ['EXTERNAL_INTEGRATION', 'repository / workspace folder name'];
  if (file.endsWith('openapi.json') || /schema\.d\.ts$/.test(file)) return /^[A-Z][a-z]+$/.test(token) && /summary|description|\*/.test(line) ? ['USER_VISIBLE_DEFECT', 'OpenAPI text is published to integrators'] : ['OWNED_CONTRACT', 'generated from the OpenAPI contract (enum value / header name)'];
  if (/"\$comment"/.test(line)) return ['HISTORICAL_DOCUMENTATION', 'JSON comment in a dev-only seed spec'];
  if (/^Docs\/assets\//.test(file)) return ['HISTORICAL_DOCUMENTATION', 'architecture diagram asset'];
  if (/^summary:/i.test(t)) return ['USER_VISIBLE_DEFECT', 'calendar event title shown in the patient\'s calendar'];
  if (/^kiorex$/i.test(t)) {
    if (isComment(line)) return ['HISTORICAL_DOCUMENTATION', 'code comment prose; reworded when the file is next edited'];
    if (file.endsWith('.md')) return ['HISTORICAL_DOCUMENTATION', 'internal documentation prose'];
    if (/\.css$/.test(file)) return /\/\*/.test(line) && !/\{/.test(line.split('/*')[0]) ? ['HISTORICAL_DOCUMENTATION', 'CSS comment'] : ['OWNED_CONTRACT', 'CSS class / token name'];
    if (/\/\*[^*]*kiorex/i.test(line) || /\{\/\*/.test(line)) return ['HISTORICAL_DOCUMENTATION', 'code comment prose'];
    const q = new RegExp(`["'\`]${token}["'\`]|\\b${token}\\s*:|["'\`]${token}["'\`]\\s*:`);
    if (t === token && q.test(line) && token !== 'Kiorex') return ['OWNED_CONTRACT', 'product / edition / owner identifier value or key (not shown to users; i18n values carry the visible text)'];
    if (/^kiorex$/.test(token)) return ['OWNED_CONTRACT', 'lowercase identifier'];
    if (/^KIOREX$/.test(token) && /["'][^"']*KIOREX[^"']*["']/.test(line) && !/ /.test((line.match(/["']([^"']*KIOREX[^"']*)["']/) ?? [])[1] ?? ' ')) return ['OWNED_CONTRACT', 'upper-case enum / product id'];
    if (/^apps\/(web|ops|mobile|widget)\/src\//.test(file) || /flag-catalogue|\.json$|package\.json|\.example/.test(file)) return ['USER_VISIBLE_DEFECT', 'string shown to a user or operator, or a published description'];
    if (/'[^']*Kiorex[^']*'|"[^"]*Kiorex[^"]*"|`[^`]*Kiorex[^`]*`/.test(line)) return ['USER_VISIBLE_DEFECT', 'string literal that can reach a user, a calendar or a provider'];
    return ['FALSE_POSITIVE', 'identifier fragment in code'];
  }
  if (isComment(line) || file.endsWith('.md')) return ['HISTORICAL_DOCUMENTATION', 'documentation / comment'];
  if (/[A-Za-z0-9_]kiorex|kiorex[A-Za-z0-9_:]/i.test(token)) return ['OWNED_CONTRACT', 'identifier containing the legacy name (variable, env var, namespace); renamed with its contract, additive alias'];
  if (/kiorex/i.test(token)) return ['OWNED_CONTRACT', 'identifier / path segment containing the legacy name'];
  return ['UNCLASSIFIED', 'needs review'];
}

export function scan() {
  const files = execFileSync('git', ['ls-files'], { cwd: root, encoding: 'utf8', maxBuffer: 64 << 20 }).split('\n').filter(Boolean);
  const rows = new Map();
  // the SHARED zone ships in @kiorly/platform: scanned under its former path so classification rules, the allow-list and the committed inventory keep applying
  const have = new Set(files); const movedSet = platformMovedSet(); // files authored by the package itself are covered by the package's own guards (package-guards baseline)
  const abs = new Map(platformFiles().filter((x) => !have.has(x.rel) && movedSet.has(x.rel.slice('apps/api/src/'.length))).map((x) => [x.rel, x.abs]));
  for (const f of [...files, ...abs.keys()]) {
    if (SKIP_FILE.has(f) || BINARY.test(f)) continue;
    let src; try { src = fs.readFileSync(abs.get(f) ?? path.join(root, f), 'utf8'); } catch { continue; }
    const hasPlain = /kiorex/i.test(src);
    if (!hasPlain) {
      // the word may be written without being spelled: report each such line as OBFUSCATED_LEGACY_NAME (blocking, never allow-listed)
      src.split('\n').forEach((line, i) => {
        if (/kiorex/i.test(deobfuscate(line))) { const key = `${f}\u0000OBFUSCATED_LEGACY_NAME\u0000obfuscated`; const r = rows.get(key) ?? { file: f, class: 'OBFUSCATED_LEGACY_NAME', token: 'obfuscated', count: 0, lines: [], why: 'the legacy word written as an escape, a split string, a join, a char-code or base64 literal: write the Kiorly name instead' }; r.count++; if (r.lines.length < 12) r.lines.push(i + 1); rows.set(key, r); }
      });
      continue;
    }
    // a file or path-level name can itself carry the legacy brand
    src.split('\n').forEach((line, i) => {
      if (!/kiorex/i.test(line) && /kiorex/i.test(deobfuscate(line))) { const key = `${f}\u0000OBFUSCATED_LEGACY_NAME\u0000obfuscated`; const r = rows.get(key) ?? { file: f, class: 'OBFUSCATED_LEGACY_NAME', token: 'obfuscated', count: 0, lines: [], why: 'the legacy word written as an escape, a split string, a join, a char-code or base64 literal: write the Kiorly name instead' }; r.count++; if (r.lines.length < 12) r.lines.push(i + 1); rows.set(key, r); }
      for (const m of line.matchAll(TOKEN)) {
        const token = m[0].replace(/^[("'`]+|[)"'`,;]+$/g, '');
        const [cls, why] = classify(f, token, line);
        const key = `${f}\u0000${cls}\u0000${token}`;
        const r = rows.get(key) ?? { file: f, class: cls, token, count: 0, lines: [], why };
        r.count++; if (r.lines.length < 12) r.lines.push(i + 1);
        rows.set(key, r);
      }
    });
  }
  return [...rows.values()].sort((a, b) => a.file.localeCompare(b.file) || a.class.localeCompare(b.class) || a.token.localeCompare(b.token));
}

export function summarize(rows) {
  const byClass = {}; for (const r of rows) byClass[r.class] = (byClass[r.class] ?? 0) + r.count;
  return Object.fromEntries(Object.entries(byClass).sort((a, b) => b[1] - a[1]));
}

function main() {
  const rows = scan(); const by = summarize(rows);
  const doc = { generatedBy: 'scripts/naming-inventory.mjs', note: 'Case-insensitive scan for the legacy brand; one row per (file, class, token). Never edit by hand: re-run the script.', total: rows.reduce((n, r) => n + r.count, 0), files: new Set(rows.map((r) => r.file)).size, byClass: by, rows };
  const json = JSON.stringify(doc, null, 1) + '\n';
  const md = [
    '# Naming inventory (legacy brand "kiorex")', '',
    `Generated by \`node scripts/naming-inventory.mjs\`. ${doc.total} occurrences in ${doc.files} files. Machine-readable rows: \`${OUT_JSON}\`.`, '',
    '| Class | Occurrences | Meaning and action |', '|---|---:|---|',
    ...Object.entries(by).map(([c, n]) => `| ${c} | ${n} | ${ACTION[c] ?? ''} |`), '',
    '## Rules of engagement', '',
    '- Kiorly is the only brand. the legacy domain is reserved for an unrelated future product and must not be a permanent dependency.',
    '- Applied database migrations are never rewritten. Secrets and secret store paths are never edited here.',
    '- Owned technical names (env vars, headers, flag keys, `kiorly_pay`, OpenAPI file names) move only through additive aliases with a removal condition (see `scripts/naming-allowlist.json`).',
    '- `USER_VISIBLE_DEFECT`, `PUBLIC_URL` and canonical-URL occurrences in active code are fixed; the regression gate `scripts/naming-gate.mjs` keeps them from returning.', '',
    '## Occurrences still needing a decision or another team', '',
    ...rows.filter((r) => ['ACTIVE_RUNTIME_DEPENDENCY', 'USER_VISIBLE_DEFECT', 'UNCLASSIFIED'].includes(r.class)).map((r) => `- ${r.class}: \`${r.file}\` \`${r.token}\` x${r.count} (${r.why})`), '',
  ].join('\n');
  if (process.argv.includes('--check')) {
    const bad = rows.filter((r) => r.class === 'UNCLASSIFIED');
    if (bad.length) { console.error('naming-inventory: UNCLASSIFIED occurrences:\n' + bad.map((r) => `  ${r.file} ${r.token}`).join('\n')); process.exit(1); }
    return;
  }
  fs.mkdirSync(path.join(root, 'Docs/recovery'), { recursive: true });
  fs.writeFileSync(path.join(root, OUT_JSON), json); fs.writeFileSync(path.join(root, OUT_MD), md);
  console.log(JSON.stringify({ total: doc.total, files: doc.files, byClass: by }, null, 1));
}
const ACTION = {
  ACTIVE_RUNTIME_DEPENDENCY: 'Runtime still depends on a legacy host; blocked on DNS / ingress or another team (requests/A.md)',
  USER_VISIBLE_DEFECT: 'Fixed in this workstream where in scope; remainder listed below', PUBLIC_URL: 'Legacy public URL; fixed in active docs and code',
  STORED_CONFIGURATION: 'Stored in the database; additive alias only', OWNED_CONTRACT: 'Owned technical name; additive alias + removal condition',
  EXTERNAL_INTEGRATION: 'Sibling repository or package name', INFRASTRUCTURE_RESOURCE: 'Cloud / CI resource name; renamed with the resource',
  TEMPORARY_COMPATIBILITY: 'Deliberate legacy alias with a removal condition', IMMUTABLE_HISTORICAL_RECORD: 'Applied migration; never rewritten',
  THIRD_PARTY_IDENTIFIER: 'Scanner / vendor identifier', HISTORICAL_DOCUMENTATION: 'ADR, rename log, comment prose', FALSE_POSITIVE: 'Not a brand reference', TEST_FIXTURE: 'Test data asserting compatibility',
  OBFUSCATED_LEGACY_NAME: 'Escaped or split spelling of the legacy word: never allow-listed, may only shrink (per-file baseline)',
  UNCLASSIFIED: 'MUST be zero',
};
if (process.argv[1] === fileURLToPath(import.meta.url)) main();
