import { describe, expect, it } from '@jest/globals';
import { readFileSync } from 'node:fs';
import { readVirtual } from '../../test/platform-src';
import { join } from 'node:path';

/** Parse OPS_PATH_WORKSPACE rows from a TypeScript source file. */
function parseOpsPath(src: string): Array<[string, string]> {
  const start = src.indexOf('OPS_PATH_WORKSPACE');
  expect(start).toBeGreaterThanOrEqual(0);
  const slice = src.slice(start);
  const end = slice.indexOf('];');
  const block = slice.slice(0, end);
  const re = /\[(['"])([^'"\]]+)\1,\s*(['"])(global|marketplace|business)\3\]/g;
  const rows: Array<[string, string]> = [];
  let m: RegExpExecArray | null;
  while ((m = re.exec(block)) !== null) rows.push([m[2], m[4]]);
  return rows;
}

describe('OPS_PATH_WORKSPACE SPA/API drift', () => {
  it('keeps apps/ops workspaces.ts in lockstep with API control-center-workspaces.ts', () => {
    const api = parseOpsPath(readVirtual('auth/control-center-workspaces.ts')); // src/auth ships in @kiorly/platform
    const ops = parseOpsPath(readFileSync(join(__dirname, '../../../ops/src/lib/workspaces.ts'), 'utf8'));
    const key = (rows: Array<[string, string]>) => rows.map(([p, w]) => `${p}|${w}`).sort();
    expect(key(ops)).toEqual(key(api));
  });
});
