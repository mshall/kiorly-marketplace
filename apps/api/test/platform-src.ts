// Drift guards used to read apps/api/src, which held the whole API. The SHARED zone now lives in the package @kiorly/platform, which ships its non-spec TypeScript
// sources under src/ (same tree as the former apps/api/src). This helper presents the two trees as ONE virtual source tree, so every guard keeps scanning all of the code
// (consumer + package) with the same rules. A guard must not read only apps/api/src: that would silently exempt the moved code.
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';

export const API_SRC = resolve(__dirname, '..', 'src');
export const PLATFORM_ROOT = dirname(require.resolve('@kiorly/platform/package.json'));
export const PLATFORM_SRC = join(PLATFORM_ROOT, 'src');
export const PLATFORM_PREFIX = '@kiorly/platform/';
export const SRC_ROOTS = [API_SRC, PLATFORM_SRC] as const;

if (!existsSync(PLATFORM_SRC)) throw new Error(`@kiorly/platform does not ship src/ (${PLATFORM_SRC}); drift guards need the package sources`);

/** Package-authored top-level folders (public barrels, test kit): not API modules, governed by the package's own CI. */
const PACKAGE_ONLY = ['entry', 'test-kit'];

export type SrcFile = { rel: string; abs: string; zone: 'consumer' | 'package' };

const toRel = (p: string) => p.split(sep).join('/');

/** All files below a virtual directory (posix, relative to the former src root), from both trees. The consumer wins when a path exists in both (the duplicate guard fails separately). */
export function walkVirtual(dir = '', pred: (rel: string) => boolean = () => true): SrcFile[] {
  const seen = new Map<string, SrcFile>();
  for (const [i, root] of SRC_ROOTS.entries()) {
    const base = join(root, dir);
    if (!existsSync(base)) continue;
    const go = (d: string) => {
      for (const name of readdirSync(d)) {
        if (i === 1 && d === root && PACKAGE_ONLY.includes(name)) continue; // the package's own barrels and test kit, not bounded contexts
        const abs = join(d, name);
        if (statSync(abs).isDirectory()) { go(abs); continue; }
        const rel = toRel(relative(root, abs));
        if (pred(rel) && !seen.has(rel)) seen.set(rel, { rel, abs, zone: i === 0 ? 'consumer' : 'package' });
      }
    };
    go(base);
  }
  return [...seen.values()].sort((a, b) => a.rel.localeCompare(b.rel));
}

/** Entries of a virtual directory (union of both trees). */
export function listVirtual(dir = ''): string[] {
  const out = new Set<string>();
  for (const root of SRC_ROOTS) { const d = join(root, dir); if (existsSync(d) && statSync(d).isDirectory()) for (const n of readdirSync(d)) if (!(root === PLATFORM_SRC && dir === '' && PACKAGE_ONLY.includes(n))) out.add(n); }
  return [...out].sort();
}

export function isVirtualDir(rel: string): boolean { return SRC_ROOTS.some((r) => existsSync(join(r, rel)) && statSync(join(r, rel)).isDirectory()); }

export function absOfVirtual(rel: string): string | undefined { return SRC_ROOTS.map((r) => join(r, rel)).find((p) => existsSync(p)); }

export function readVirtual(rel: string): string {
  const abs = absOfVirtual(rel);
  if (!abs) throw new Error(`virtual source file not found in apps/api/src or @kiorly/platform/src: ${rel}`);
  return readFileSync(abs, 'utf8');
}

/** Resolves an import specifier found in virtual file `fromRel` to a virtual path (posix, relative to the former src root), or undefined for an external module. */
export function resolveVirtual(fromRel: string, spec: string): string | undefined {
  if (spec.startsWith(PLATFORM_PREFIX)) return spec.slice(PLATFORM_PREFIX.length);
  if (spec.startsWith('.')) return toRel(join(dirname(fromRel), spec)).replace(/^(\.\/)+/, '');
  return undefined;
}

/**
 * Paths of the files that moved into the package (specs included, which the package keeps and runs in its own CI), from its shipped manifest moved.json. A linked-test or
 * evidence path under apps/api/src that exists in this list still exists: it lives in kiorly-backend-components at the pinned commit the manifest records.
 */
export const MOVED_PATHS: ReadonlySet<string> = new Set<string>((JSON.parse(readFileSync(join(PLATFORM_ROOT, 'moved.json'), 'utf8')) as { moved: string[] }).moved);

/** `exists` predicate for repo-root-relative evidence paths: on disk in this repository, or moved to the package (manifest). */
export const existsInRepoOrPackage = (repoRoot: string) => (abs: string): boolean => {
  if (existsSync(abs)) return true;
  const base = join(repoRoot, 'apps', 'api', 'src') + sep;
  return abs.startsWith(base) && MOVED_PATHS.has(toRel(abs.slice(base.length)));
};
