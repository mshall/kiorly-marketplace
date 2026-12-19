import { execFileSync } from 'node:child_process';
import { resolve } from 'node:path';

/**
 * Service-separation boundary rules (Docs/SERVICE_SEPARATION_DESIGN.md section 9). The linter is a plain node script so CI can run it without a build;
 * this spec keeps it honest inside the unit suite: no new violation beyond boundaries/baseline.json, every module classified, every contested table owned.
 */
const API = resolve(__dirname, '..');
const run = (script: string, ...args: string[]) => execFileSync('node', [`scripts/${script}`, ...args], { cwd: API, encoding: 'utf8' });

describe('service boundaries (MARKETPLACE / PROVIDER / SHARED)', () => {
  it('lint-boundaries finds no violation beyond the baseline', () => {
    expect(run('lint-boundaries.mjs')).toMatch(/\b0 new \(0 failing\)/);
  });

  it('every top-level module is classified and every table touched by both zones has a declared owner', () => {
    const m = JSON.parse(run('module-dependency-map.mjs', '--metrics'));
    expect(m.R6_unclassified_modules).toBe(0);
    expect(m.R5_undeclared_contested_tables).toBe(0);
  });
});
