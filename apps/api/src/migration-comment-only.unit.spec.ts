import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

/**
 * Applied migrations may change only in their comments (Prisma migrate deploy does not re-verify the checksum of an applied migration, so a comment edit is safe and an
 * executable edit is silent drift). scripts/migration-comment-only.mjs compares the comment-stripped SQL with the base ref.
 */
const script = path.resolve(__dirname, '../../../scripts/migration-comment-only.mjs');
type Mod = { stripSqlComments: (s: string) => string; check: (ref?: string) => string[] };
const load = () => import(pathToFileURL(script).href) as Promise<Mod>;

describe('migration comment-only check', () => {
  it('removes line and block comments but keeps strings, identifiers and dollar-quoted bodies', async () => {
    const { stripSqlComments: s } = await load();
    expect(s("-- head\nALTER TABLE \"T\" ADD COLUMN \"a\" TEXT DEFAULT 'x -- not a comment'; /* block /* nested */ */\n-- tail\n")).toBe("ALTER TABLE \"T\" ADD COLUMN \"a\" TEXT DEFAULT 'x -- not a comment';");
    expect(s('DO $$ BEGIN -- kept: inside a body\nEND $$; -- gone')).toBe('DO $$ BEGIN -- kept: inside a body\nEND $$;');
  });
  it('a comment edit is accepted and an executable edit is rejected', async () => {
    const { stripSqlComments: s } = await load();
    expect(s("-- old words\nCREATE TABLE \"A\" (id TEXT);")).toBe(s("-- new words\nCREATE TABLE \"A\" (id TEXT);"));
    expect(s("CREATE TABLE \"A\" (id TEXT);")).not.toBe(s("CREATE TABLE \"A\" (id TEXT, b TEXT);"));
    expect(s("ALTER TABLE \"A\" ADD COLUMN c TEXT DEFAULT 'a';")).not.toBe(s("ALTER TABLE \"A\" ADD COLUMN c TEXT DEFAULT 'b';"));
  });
  it('no applied migration in this branch changed executable SQL against the base ref', async () => {
    const ref = process.env.MIGRATION_BASE_REF ?? 'origin/main';
    try { execFileSync('git', ['rev-parse', '--verify', '--quiet', ref], { stdio: 'ignore' }); } catch { return; } // no base ref in a shallow checkout: the CI step passes it explicitly
    expect((await load()).check(ref)).toEqual([]);
  });
});
