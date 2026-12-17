#!/usr/bin/env node
/**
 * Build the @kiorly/passport-sdk package from src/passport-v2-g1/sdk (+ starter + certification): compile with declarations, write package.json, npm pack,
 * then SMOKE-INSTALL the tarball in an empty temp directory and run a certification from the installed copy. A tarball is only reported after the smoke passes
 * (a bare npm pack once shipped a partial dist). Usage: node scripts/passport-sdk-pack.mjs <outDir>
 */
import { execFileSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '../src/passport-v2-g1');
const out = resolve(process.argv[2] ?? 'passport-sdk-dist');
const build = mkdtempSync(join(tmpdir(), 'passport-sdk-build-'));
const list = (d) => readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? list(join(d, e.name)) : [join(d, e.name)]));
const files = [...list(join(root, 'sdk')), ...list(join(root, 'starter')), ...list(join(root, 'certification'))].filter((f) => f.endsWith('.ts') && !f.endsWith('.spec.ts') && !f.endsWith('cli.ts'));
const program = ts.createProgram(files, { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, declaration: true, outDir: join(build, 'dist'), rootDir: root, strict: true, skipLibCheck: true, esModuleInterop: true, types: ['node'], typeRoots: [resolve(here, '../../../node_modules/@types')] });
const emit = program.emit();
const diags = ts.getPreEmitDiagnostics(program).concat(emit.diagnostics);
if (diags.length) { console.error(ts.formatDiagnostics(diags, { getCanonicalFileName: (f) => f, getCurrentDirectory: () => root, getNewLine: () => '\n' })); process.exit(1); }
const pkg = {
  name: '@kiorly/passport-sdk', version: '1.0.0', description: 'Kiorly Passport Integration SDK: contracts, server pipeline, client, webhooks, sandbox and certification runner. No dependencies.',
  license: 'UNLICENSED', main: './dist/sdk/index.js', types: './dist/sdk/index.d.ts', engines: { node: '>=24' },
  exports: { '.': { types: './dist/sdk/index.d.ts', default: './dist/sdk/index.js' }, './sandbox': { types: './dist/sdk/sandbox/harness.d.ts', default: './dist/sdk/sandbox/harness.js' }, './starter': { types: './dist/starter/starter-adapter.d.ts', default: './dist/starter/starter-adapter.js' }, './certification': { types: './dist/certification/runner.d.ts', default: './dist/certification/runner.js' }, './adopters': { types: './dist/sdk/adopters/products.d.ts', default: './dist/sdk/adopters/products.js' }, './package.json': './package.json' },
  files: ['dist', 'README.md'],
};
writeFileSync(join(build, 'package.json'), JSON.stringify(pkg, null, 2));
writeFileSync(join(build, 'README.md'), '# @kiorly/passport-sdk\n\nSee Docs/PASSPORT_SDK/INTEGRATION_GUIDE.md in the marketplace repository. Sandbox and certification only; never ships credentials.\n');
mkdirSync(out, { recursive: true });
const tgz = execFileSync('npm', ['pack', '--pack-destination', out, '--silent'], { cwd: build, encoding: 'utf8' }).trim().split('\n').pop();
// Smoke install in an empty directory and certify one product from the INSTALLED copy.
const smoke = mkdtempSync(join(tmpdir(), 'passport-sdk-smoke-'));
writeFileSync(join(smoke, 'package.json'), '{"name":"smoke","private":true}');
execFileSync('npm', ['install', '--no-audit', '--no-fund', '--silent', join(out, tgz)], { cwd: smoke, stdio: 'inherit' });
const probe = `const {certify}=require('@kiorly/passport-sdk/certification');const {ADOPTERS}=require('@kiorly/passport-sdk/adopters');const sdk=require('@kiorly/passport-sdk');
(async()=>{const r=await certify(ADOPTERS.PHARMACY);if(r.result!=='PASS'||sdk.OPERATION_IDS.length!==14){console.error('SMOKE FAILED',JSON.stringify(r.checks.filter(c=>c.status==='FAIL')));process.exit(1)}console.log('smoke ok',sdk.SDK_VERSION,sdk.CONTRACT_VERSION,r.counts)})()`;
execFileSync('node', ['-e', probe], { cwd: smoke, stdio: 'inherit' });
rmSync(build, { recursive: true, force: true }); rmSync(smoke, { recursive: true, force: true });
console.log(`packed and smoke-installed: ${join(out, tgz)}`);
