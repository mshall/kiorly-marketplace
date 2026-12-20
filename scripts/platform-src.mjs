// The SHARED zone of the API lives in the package @kiorly/platform, which ships its non-spec sources under src/ (same tree as the former apps/api/src).
// Repository guards (naming, hosts, boundaries, env template, data split, route classification) must keep binding that code, so they scan it
// through this helper, under the SAME virtual path it had before the move (apps/api/src/<module>/...): inventories, allow-lists and rules keep matching.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const VIRTUAL_PREFIX = 'apps/api/src/';

/** Absolute path of the package's shipped sources; throws when the package is not installed or ships no sources (a guard must never silently scan less). */
export function platformSrcDir() {
  for (const base of [path.join(root, 'node_modules/@kiorly/platform'), path.join(root, 'apps/api/node_modules/@kiorly/platform')]) {
    const d = path.join(base, 'src');
    if (fs.existsSync(d)) return fs.realpathSync(d);
  }
  throw new Error('@kiorly/platform is not installed or ships no src/: run npm ci (the guards scan the package sources too)');
}

/** Every file below the package src as { rel (posix, relative to the former apps/api/src), abs }. */
export function platformSrcFiles() {
  const base = platformSrcDir(); const out = [];
  const go = (d) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); if (e.isDirectory()) go(p); else out.push({ rel: path.relative(base, p).split(path.sep).join('/'), abs: p }); } };
  go(base);
  return out;
}

/** Same files with the repo-relative virtual path they had before the move (apps/api/src/<rel>). */
export function platformFiles() { return platformSrcFiles().map((f) => ({ ...f, rel: VIRTUAL_PREFIX + f.rel })); }

export const PLATFORM_PREFIX = '@kiorly/platform/';

/** Files that came from the marketplace (manifest moved.json). Files the package authors itself (entry/ barrels, test-kit/, consumer-inputs) are governed by the package's own CI guards. */
export function platformMovedSet() {
  const dir = path.dirname(platformSrcDir());
  return new Set(JSON.parse(fs.readFileSync(path.join(dir, 'moved.json'), 'utf8')).moved);
}
/** Package-authored top-level folders that are not API modules. */
export const PACKAGE_ONLY_DIRS = ['entry/', 'test-kit/'];
