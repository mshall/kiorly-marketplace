#!/usr/bin/env node
// Applied-migration immutability check. Prisma `migrate deploy` records a checksum when a migration is applied and does NOT re-verify it afterwards, so a migration that
// is already applied may only change in its COMMENTS. This script proves it: for every apps/api/prisma/migrations/*/migration.sql that differs from the base ref, the SQL
// with comments removed must be byte-identical to the base version. Added or deleted migration files: a new migration is fine, deleting an existing one fails.
//   node scripts/migration-comment-only.mjs [baseRef]    (default: origin/main; exit 1 on any executable change to an existing migration)
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/** Removes `-- ...` line comments and nested block comments; single-quoted strings, double-quoted identifiers and dollar-quoted bodies are kept verbatim. */
export function stripSqlComments(sql) {
  let out = '', i = 0; const n = sql.length;
  while (i < n) {
    const c = sql[i], d = sql[i + 1];
    if (c === '-' && d === '-') { while (i < n && sql[i] !== '\n') i++; continue; }
    if (c === '/' && d === '*') { let depth = 1; i += 2; while (i < n && depth) { if (sql[i] === '/' && sql[i + 1] === '*') { depth++; i += 2; } else if (sql[i] === '*' && sql[i + 1] === '/') { depth--; i += 2; } else i++; } out += ' '; continue; }
    if (c === "'" || c === '"') { const q = c; out += c; i++; while (i < n) { out += sql[i]; if (sql[i] === q) { if (sql[i + 1] === q) { out += sql[i + 1]; i += 2; continue; } i++; break; } i++; } continue; }
    if (c === '$') { const m = /^\$[A-Za-z_]*\$/.exec(sql.slice(i)); if (m) { const end = sql.indexOf(m[0], i + m[0].length); const stop = end < 0 ? n : end + m[0].length; out += sql.slice(i, stop); i = stop; continue; } }
    out += c; i++;
  }
  return out.replace(/[ \t]+$/gm, '').replace(/\n{2,}/g, '\n').trim();
}

/**
 * The ONLY executable edits allowed in an already-applied migration (founder decision 20 Dec 2026, rename round 2). Each entry names the file, line and the exact
 * replacement; the file must equal the base version with that one replacement (after comment stripping). Not a general allowance: any other change still fails.
 */
export const EXECUTABLE_EXCEPTIONS = [
  { file: 'apps/api/prisma/migrations/20270502090000_waitlist_clinic_offers/migration.sql', line: 2, from: `DEFAULT 'KIOREX'`, to: `DEFAULT 'KIORLY'`, why: 'later migrations set the same final default; a fresh database ends identical' },
];

export function check(baseRef = 'origin/main') {
  const git = (...a) => execFileSync('git', a, { cwd: root, encoding: 'utf8', maxBuffer: 64 << 20 });
  const problems = [];
  const changed = git('diff', '--name-status', '--no-renames', `${baseRef}...HEAD`, '--', 'apps/api/prisma/migrations').split('\n').filter(Boolean);
  const dirty = git('diff', '--name-status', '--no-renames', 'HEAD', '--', 'apps/api/prisma/migrations').split('\n').filter(Boolean);
  const seen = new Set();
  for (const line of [...changed, ...dirty]) {
    const [st, file] = line.split('\t');
    if (!file || !file.endsWith('/migration.sql') || seen.has(file)) continue; seen.add(file);
    if (st === 'A') continue;
    if (st === 'D') { problems.push(`${file}: an applied migration was deleted`); continue; }
    const before = git('show', `${baseRef}:${file}`); const after = fs.readFileSync(path.join(root, file), 'utf8');
    const ex = EXECUTABLE_EXCEPTIONS.find((e) => e.file === file);
    const expected = ex ? stripSqlComments(before).replace(ex.from, ex.to) : stripSqlComments(before);
    if (ex && before.split('\n')[ex.line - 1]?.includes(ex.from) !== true) problems.push(`${file}: exception expects ${ex.from} on line ${ex.line} of the base version`);
    if (expected !== stripSqlComments(after)) problems.push(`${file}: executable SQL changed (only comments may change in an applied migration)`);
  }
  return problems;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const p = check(process.argv[2]);
  if (p.length) { console.error('migration-comment-only: ' + p.length + ' violation(s)\n' + p.map((x) => '  ' + x).join('\n')); process.exit(1); }
  console.log('migration-comment-only: OK');
}
