// P12-06 boundary check (W978, AH-C2 W2, class A, risk 1). STATIC, fixed-string and regex scan, no database, no network.
//   node scripts/check-reference-catalogue-readers.mjs [--json]     exit 0 when no unlisted reader exists, 1 otherwise
// Purpose: `ReferenceCatalogue` has 0 production readers outside its own module (P12-05 NOT NEEDED, S5 route move in P12-06).
// This guard makes the claim fail loudly: a new reader of the 3 catalogue tables or the catalogue service outside the allow-list is an error,
// so a future reader forces a replica decision (reopen P12-05) instead of silently breaking after the module leaves the business process.
// Known limits (W979 finding 5/6, accepted; no regex guard closes them): string-built or computed model names (`prisma['reference' + 'Item']`),
// raw SQL split across string pieces or built with Prisma.raw, and dynamic `ModuleRef` lookups. The P12-06 wiring PR closes them at run time:
// with the module excluded in the container the routes 404 and the boot test of design section 5.2 fails on a missing provider. Unquoted raw SQL folds to
// lower case and cannot hit the quoted tables. Type-only imports are matched like any import (conservative). `apps/ops` is scanned for direct Prisma use only; its HTTP calls are not readers.
// It feeds no other gate and changes no runtime behaviour. Pure helpers (`table-reader`, `reference-mapping`) read no database and are allowed by import path.
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative, sep, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
export const REPO_ROOT = join(HERE, '..', '..', '..');
export const SCAN_ROOTS = ['apps/api/src', 'apps/api/test', 'apps/api/prisma', 'apps/api/scripts', 'apps/ops', 'tools', 'libs', 'scripts'];
export const GUARD_FILES = ['apps/api/scripts/check-reference-catalogue-readers.mjs', 'apps/api/scripts/check-reference-catalogue-readers.test.mjs'];
const EXT = /\.(ts|tsx|mjs|js|cjs|sql)$/;
// node_modules, dist and .git are skipped at any depth; `vendor` only at the repo top level (a source directory named vendor is scanned); DDL history (migrations, split baselines) defines the tables, it does not read them.
const SKIP_ANY = new Set(['node_modules', 'dist', '.git']);
const SKIP_PATH = new Set(['vendor', 'apps/api/prisma/migrations', 'apps/api/prisma/split']);

/** What counts as a reader. Each rule has a stable id used by the allow-list. */
export const RULES = [
  { id: 'delegate', re: /\breference(?:Catalogue|Item|Import(?:Row|Issue)?)\b/ },
  { id: 'sql-table', re: /"Reference(?:Catalogue|Item|Import(?:Row|Issue)?)"/ },
  { id: 'service', re: /\b(?:ReferenceCatalogueService|ReferenceImportService|ReferenceFeedGuard)\b/ },
  { id: 'module', re: /\bReferenceCatalogueModule\b/ },
  // any platform import of the module except the two pure helpers (no database access)
  { id: 'platform-import', re: /@kiorly\/platform\/reference-catalogue(?:\/(?!table-reader\b|reference-mapping\b)[\w./-]+)?(?![\w/-])/ },
];

/** Closed allow-list: file -> rule ids permitted there, with the reason. Anything else is a violation. */
export const ALLOW = {
  'apps/api/src/app.module.ts': { rules: ['module', 'platform-import'], why: 'root composition lists the module; P12-06 excludes it per container, never by editing this file' },
  'apps/api/test/reference-catalogue.int.spec.ts': { rules: ['sql-table', 'delegate'], why: 'integration test of the module through the full app (raw TRUNCATE, UPDATE and trigger checks, one referenceImport.count)' },
};

/** Pure. files: [{rel, text}] with `/` separators. Returns the violations and the allowed hits. */
export function scanReaders(files, allow = ALLOW) {
  const violations = []; const allowed = [];
  for (const { rel, text } of files) {
    if (GUARD_FILES.includes(rel)) continue; // this guard and its test name the patterns (exact paths only)
    const lines = text.split('\n');
    lines.forEach((line, i) => {
      for (const rule of RULES) {
        if (!rule.re.test(line)) continue;
        const hit = { file: rel, line: i + 1, rule: rule.id, text: line.trim().slice(0, 140) };
        (allow[rel]?.rules.includes(rule.id) ? allowed : violations).push(hit);
      }
    });
  }
  return { violations, allowed, staleAllow: Object.keys(allow).filter((f) => !allowed.some((h) => h.file === f) && files.some((x) => x.rel === f)) };
}

function walk(abs, out, root) {
  for (const name of readdirSync(abs)) {
    if (SKIP_ANY.has(name)) continue;
    const p = join(abs, name); const rel = relative(root, p).split(sep).join('/');
    if (SKIP_PATH.has(rel)) continue;
    const s = statSync(p);
    if (s.isDirectory()) walk(p, out, root); else if (EXT.test(name)) out.push(p);
  }
}

export function gather(root = REPO_ROOT, roots = SCAN_ROOTS) {
  const abs = []; for (const r of roots) { try { walk(join(root, r), abs, root); } catch { /* root absent in this checkout */ } }
  return abs.map((p) => ({ rel: relative(root, p).split(sep).join('/'), text: readFileSync(p, 'utf8') }));
}

if (process.argv[1] && process.argv[1].endsWith('check-reference-catalogue-readers.mjs')) {
  const r = scanReaders(gather());
  if (process.argv.includes('--json')) process.stdout.write(JSON.stringify(r, null, 1) + '\n');
  else {
    console.log(`reference catalogue readers: ${r.violations.length} unlisted, ${r.allowed.length} allowed hit(s) in ${Object.keys(ALLOW).length} listed file(s)`);
    for (const v of r.violations) console.log(`  VIOLATION ${v.file}:${v.line} [${v.rule}] ${v.text}`);
    for (const f of r.staleAllow) console.log(`  NOTE allow-list entry has no hit any more: ${f}`);
  }
  process.exit(r.violations.length ? 1 : 0);
}
