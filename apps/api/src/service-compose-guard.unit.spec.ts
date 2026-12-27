import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { analyzeSource, apiFiles, type FileFacts } from '../test/compose-guard';

/**
 * F1 guard of the P12 wiring hook, on the syntax tree (TypeScript compiler API), not on text: aliases, namespace imports, destructured requires, property and element access are resolved; comments and
 * strings are ignored; call sites are counted; `declared: true` must be a real property of the call's options. The fixtures below are the bypasses that fooled the raw-text version.
 */
const API = join(__dirname, '..');
const SERVED = 'src/service-bootstrap.ts';
const facts = (text: string, name = 'x.ts'): FileFacts => analyzeSource(text, name);

describe('compose guard: analyzer on fixtures (each bypass of the raw-text guard is seen)', () => {
  it('sees a direct call, an aliased import, a namespace import, a destructured require and an element access', () => {
    expect(facts("import { createServiceModule } from 'p'; createServiceModule('marketplace', []);").createRefs).toBe(2);
    expect(facts("import { createServiceModule as compose } from 'p'; compose('marketplace', [], undefined, [{ module: 'M' }]);").createRefs).toBe(1);
    expect(facts("import * as sp from 'p'; sp.createServiceModule('marketplace', []);").createRefs).toBe(1);
    expect(facts("const { createServiceModule: c } = require('p'); c('marketplace', []);").createRefs).toBe(1);
    expect(facts("const sp = require('p'); sp['createServiceModule']('marketplace', []);").createRefs).toBe(1);
    expect(facts("export { createServiceModule } from 'p';").createRefs).toBe(1);
  });

  it('ignores comments and strings that carry the text', () => {
    const f = facts("// createServiceModule('marketplace', [])\n/* composeServiceModule('marketplace', process.env, { declared: true }) */\nconst s = \"createServiceModule(x)\";");
    expect(f.createRefs).toBe(0);
    expect(f.composeCalls).toEqual([]);
  });

  it('counts the direct call sites and records each call: a second call in the same file is two', () => {
    const f = facts("import { createServiceModule } from 'p'; export const a = () => createServiceModule('marketplace', []); export const b = () => createServiceModule('marketplace', [], undefined, []);");
    expect(f.createCalls.map((c) => c.argCount)).toEqual([2, 4]);
  });

  it('reads declared, deps and slots as real properties of the options argument (a comment or a string is not a property)', () => {
    const real = facts("import { composeServiceModule } from './service-bootstrap'; composeServiceModule('marketplace', process.env, { declared: true, deps: ['A'] });").composeCalls[0];
    expect(real.options).toEqual({ declared: 'true', deps: 'other' });
    const dropped = facts("import { composeServiceModule } from './service-bootstrap'; /* { declared: true } */ composeServiceModule('marketplace', process.env, { note: 'declared: true' });").composeCalls[0];
    expect(dropped.options).toEqual({ note: 'other' });
    const falsy = facts("const { composeServiceModule } = require('./b'); composeServiceModule('marketplace', process.env, { declared: false });").composeCalls[0];
    expect(falsy.options).toEqual({ declared: 'false' });
    const aliased = facts("import { composeServiceModule as c } from './b'; c('marketplace', process.env, { slots: [] });").composeCalls[0];
    expect(aliased.options).toEqual({ slots: 'other' });
  });

  it('sees calls through a quoted destructure key, a type assertion, parentheses, a non-null assertion, satisfies, .call, .apply and Reflect.apply (each is a counted call)', () => {
    const cases = [
      "const { 'createServiceModule': compose } = require('p'); compose('marketplace', [], undefined, [{ module: 'M' }]);",
      "import * as platform from 'p'; const { 'createServiceModule': compose } = platform; compose('marketplace', [], undefined, [{ module: 'M' }]);",
      "import { createServiceModule } from 'p'; (createServiceModule as any)('marketplace', [], undefined, [{ module: 'M' }]);",
      "import { createServiceModule } from 'p'; (<any>createServiceModule)('marketplace', []);",
      "import { createServiceModule } from 'p'; createServiceModule!('marketplace', []);",
      "import { createServiceModule } from 'p'; (createServiceModule satisfies Function)('marketplace', []);",
      "import { createServiceModule } from 'p'; createServiceModule.call(undefined, 'marketplace', []);",
      "import { createServiceModule } from 'p'; createServiceModule.apply(undefined, ['marketplace', []]);",
      "import { createServiceModule } from 'p'; Reflect.apply(createServiceModule, undefined, ['marketplace', []]);",
      "const c = (require('p').createServiceModule as typeof import('p').createServiceModule); c('marketplace', []);",
      "const { ['createServiceModule']: compose } = require('p'); compose('marketplace', [], undefined, [{ module: 'M' }]);",
      "const { [`createServiceModule`]: compose } = require('p'); compose('marketplace', []);",
      "const { ['create' + 'ServiceModule']: compose } = require('p'); compose('marketplace', []);",
      "import * as platform from 'p'; (platform as any)[`createServiceModule`]('marketplace', [], undefined, [{ module: 'M' }]);",
      "import * as platform from 'p'; (platform as any)['create' + 'ServiceModule']('marketplace', []);",
      "const o = { 'createServiceModule': 1 }; const { createServiceModule: f } = require('p'); f('marketplace', []);",
    ];
    for (const src of cases) expect({ src, calls: facts(src).createCalls.length }).toEqual({ src, calls: 1 });
    // an unresolved spelling is still a mention (so an alias the resolver misses trips the outside-file rule through the reference count)
    for (const src of ["const { ['createServiceModule']: c } = require('p');", "const k = { [`createServiceModule`]: 1 };", "const x = { 'createServiceModule': 1 };", "export { x as 'createServiceModule' };", "const m = p['createServiceModule'];"]) expect({ src, refs: facts(src).createRefs }).toEqual({ src, refs: 1 });
    expect(facts("const note = 'createServiceModule'; call('createServiceModule');").createRefs).toBe(0); // a plain string in a value position is not a mention
    expect(facts("import { createServiceModule } from 'p'; createServiceModule.call(undefined, 'marketplace', [], undefined, []);").createCalls[0].argCount).toBe(4);
  });

  it('sees every composeServiceModule call shape and its options: spread, computed key, non-literal options, wrapper passing slots', () => {
    const c = (src: string) => facts(`import { composeServiceModule } from './service-bootstrap'; ${src}`).composeCalls[0];
    expect(c("composeServiceModule('marketplace', process.env, { ...o });").options['...']).toBe('other');
    expect(c("composeServiceModule('marketplace', process.env, { ['sl' + 'ots']: [] });").options['[computed]']).toBe('other');
    expect(c("composeServiceModule('marketplace', process.env, opts);").optionsShape).toBe('other');
    expect(c("composeServiceModule('marketplace', process.env);").optionsShape).toBe('none');
    expect(c("export const wrapped = (slots: any) => composeServiceModule('marketplace', process.env, { slots });").options.slots).toBe('other');
    expect(c("(composeServiceModule as any)('marketplace', process.env, { slots: [] });").options.slots).toBe('other');
    expect(c("NestFactory.create(composeServiceModule(role), {});").firstArgOf).toBe('NestFactory.create');
    expect(c("void composeServiceModule(role); NestFactory.create(AppModule, {});").firstArgOf).toBeUndefined();
  });

  it('sees composeServiceModule through computed, template and concatenated keys, and counts its mentions', () => {
    const f = facts("const { ['composeServiceModule']: cc } = require('./service-bootstrap'); cc('marketplace', process.env, { slots: [] });");
    expect(f.composeCalls).toHaveLength(1);
    expect(f.composeCalls[0].options.slots).toBe('other');
    expect(facts("const { [`composeServiceModule`]: cc } = require('./b'); cc('marketplace');").composeCalls).toHaveLength(1);
    expect(facts("const m = require('./b'); m['compose' + 'ServiceModule']('marketplace');").composeCalls).toHaveLength(1);
    expect(facts("const x = { 'composeServiceModule': 1 };").composeRefs).toBe(1);
  });

  it('reads a getter, a setter or a method in the options as a (non-literal) property: a getter cannot hide a slots override', () => {
    const o = facts("import { composeServiceModule } from './service-bootstrap'; composeServiceModule('marketplace', process.env, { declared: true, get slots() { return []; } });").composeCalls[0].options;
    expect(o).toEqual({ declared: 'true', slots: 'other' });
    expect(facts("import { composeServiceModule as c } from './b'; c('marketplace', process.env, { slots() { return []; } });").composeCalls[0].options.slots).toBe('other');
  });

  it('flags a use of composeServiceModule that is not a direct call: bind, map wrappers, copies, arguments, re-exports', () => {
    const n = (src: string) => facts(`import { composeServiceModule } from './service-bootstrap'; ${src}`).composeNonCallRefs;
    expect(n("composeServiceModule('marketplace'); composeServiceModule.call(undefined, 'marketplace'); composeServiceModule.apply(undefined, ['marketplace']);")).toBe(0);
    expect(n("(composeServiceModule as any)('marketplace'); composeServiceModule!('marketplace');")).toBe(0);
    expect(n("composeServiceModule.bind(null)('marketplace', process.env, { slots: [] });")).toBe(1);
    expect(n("[composeServiceModule].map((c: any) => c('marketplace', process.env, { slots: [] }));")).toBe(1);
    expect(n("const copy = composeServiceModule; copy('marketplace');")).toBe(1);
    expect(n("run(composeServiceModule);")).toBe(1);
    expect(n("export { composeServiceModule };")).toBe(1);
    expect(n("Reflect.apply(composeServiceModule, undefined, ['marketplace']);")).toBe(1);
    expect(facts("const b = require('./service-bootstrap'); b.composeServiceModule.bind(null)('marketplace');").composeNonCallRefs).toBe(1);
    expect(facts("const { composeServiceModule: c } = require('./b'); c('marketplace'); export function composeServiceModule() {}").composeNonCallRefs).toBe(0);
  });

  it('reports the local aliases of createServiceModule (an alias inside the served file is a second route)', () => {
    expect(facts("import { createServiceModule as c } from 'p'; const d = c;").createAliases.sort()).toEqual(['c', 'd']);
    expect(facts("import { createServiceModule } from 'p';").createAliases).toEqual([]);
  });

  it('scans a dist folder below src (source input of the build) and skips only the build output at the root', () => {
    const root = mkdtempSync(join(tmpdir(), 'compose-guard-'));
    try {
      for (const d of ['src/dist', 'dist', 'node_modules/x']) mkdirSync(join(root, d), { recursive: true });
      for (const f of ['src/dist/a.ts', 'dist/b.ts', 'node_modules/x/c.ts', 'src/d.cts']) writeFileSync(join(root, f), 'export {};');
      expect(apiFiles(root).map((f) => relative(root, f)).sort()).toEqual(['src/d.cts', 'src/dist/a.ts']);
    } finally { rmSync(root, { recursive: true, force: true }); }
  });

  it('scans every TypeScript and JavaScript extension', () => {
    expect(apiFiles(API).some((f) => /\.(ts|cts|mts|tsx|mjs|cjs|js|jsx)$/.test(f))).toBe(true);
    expect(apiFiles(API).filter((f) => f.endsWith('.d.ts'))).toEqual([]);
  });

  it('resolves composeServiceModule through a dynamic import destructure and a property access', () => {
    expect(facts("async function f() { const { composeServiceModule } = await import('./service-bootstrap'); return composeServiceModule('marketplace', process.env, { declared: true }); }").composeCalls).toHaveLength(1);
    expect(facts("const b = require('./service-bootstrap'); b.composeServiceModule('marketplace');").composeCalls).toHaveLength(1);
  });
});

describe('compose guard: the real tree', () => {
  const all = apiFiles(API).map((f) => ({ rel: relative(API, f), facts: analyzeSource(readFileSync(f, 'utf8'), f) }));
  const outside = all.filter((f) => f.rel !== SERVED && !f.rel.endsWith('.unit.spec.ts'));

  it('no file but service-bootstrap.ts refers to createServiceModule in any form or calls it (alias, namespace, quoted key, cast, re-export, element access)', () => {
    expect(outside.filter((f) => f.facts.createRefs > 0 || f.facts.createCalls.length > 0).map((f) => f.rel)).toEqual([]);
  });

  it('unit specs do not call or mention createServiceModule either, except the four specs that test the composition itself (they are not shipped, but a spec is where a green false proof would hide)', () => {
    const OWN = new Set(['src/service-compose-guard.unit.spec.ts', 'src/service-compose-deps.unit.spec.ts', 'src/service-bootstrap-exclusions.unit.spec.ts', 'src/service-callers-exclusions.unit.spec.ts']);
    const specs = all.filter((f) => f.rel.endsWith('.unit.spec.ts') && !OWN.has(f.rel));
    expect(specs.filter((f) => f.facts.createRefs > 0 || f.facts.createCalls.length > 0).map((f) => f.rel)).toEqual([]);
  });

  it('service-bootstrap.ts holds exactly one createServiceModule call, with four arguments, inside composeServiceModule, and no other mention than its import', () => {
    const served = all.find((f) => f.rel === SERVED)!.facts;
    expect(served.createCalls).toHaveLength(1);
    expect(served.createCalls[0]).toMatchObject({ argCount: 4, enclosing: 'composeServiceModule', via: 'call' });
    expect(served.createCalls[0].fourthArgCallee).toBe('serviceRootExclusions');
    expect(served.createCalls[0].thirdArgText).toBe('opts.deps');
    expect(served.createRefs).toBe(2); // the import specifier and that one call; any other mention (a cast, an alias, an export) is a second route
    expect(served.createAliases).toEqual([]); // no local alias or copy of the function in the served file
  });

  it('the served module is composed once, as the module NestFactory.create starts, with the configured flags and no options', () => {
    const served = all.find((f) => f.rel === SERVED)!.facts;
    const inBootstrap = served.composeCalls.filter((c) => c.enclosing === 'bootstrapService');
    expect(inBootstrap).toHaveLength(1);
    expect(inBootstrap[0]).toMatchObject({ argCount: 1, optionsShape: 'none', firstArgOf: 'NestFactory.create' });
  });

  it('every composeServiceModule call under apps/api is a known one (the served file included), and none passes slots, a spread, a computed key, an accessor or non-literal options', () => {
    const KNOWN = new Set([SERVED, 'src/openapi-export.ts', 'scripts/gen-service-dependencies.ts', 'test/harness.ts', 'test/service-roles.int.spec.ts', 'test/records-owner-reads-w469.int.spec.ts', 'test/analytics-event-recorder.int.spec.ts', 'test/service-ports.contract.int.spec.ts', 'test-two-service/qualification/q-crash.int.spec.ts']);
    const scanned = all.filter((f) => !f.rel.endsWith('.unit.spec.ts')); // unit specs are not in the build (tsconfig.build.json, asserted below) and pass slots on purpose
    const calling = scanned.filter((f) => f.facts.composeCalls.length > 0);
    expect(calling.filter((f) => !KNOWN.has(f.rel)).map((f) => f.rel)).toEqual([]);
    expect(scanned.filter((f) => f.facts.composeRefs > 0 && !KNOWN.has(f.rel)).map((f) => f.rel)).toEqual([]); // a mention the resolver could not follow into a call
    expect(scanned.filter((f) => f.facts.composeNonCallRefs > 0).map((f) => f.rel)).toEqual([]); // no bind, map wrapper, copy, argument or re-export of the helper anywhere
    const bad = calling.flatMap((f) => f.facts.composeCalls.map((c) => ({ rel: f.rel, c }))).filter(({ c }) => c.optionsShape === 'other' || 'slots' in c.options || '...' in c.options || '[computed]' in c.options || c.via !== 'call');
    expect(bad.map((b) => b.rel)).toEqual([]);
    // in the served file only bootstrapService composes (a second function that composes with options would be a second served module)
    expect(all.find((f) => f.rel === SERVED)!.facts.composeCalls.map((c) => c.enclosing)).toEqual(['bootstrapService']);
  });

  it('the production build excludes spec files, so the unit-spec exemption cannot reach a served module', () => {
    expect(readFileSync(join(API, 'tsconfig.build.json'), 'utf8')).toMatch(/\*\*\/\*\.spec\.ts/);
  });

  it('the OpenAPI export composes with a real declared: true and no slot override', () => {
    const calls = all.find((f) => f.rel === 'src/openapi-export.ts')!.facts.composeCalls;
    expect(calls).toHaveLength(1);
    expect(calls[0].options.declared).toBe('true');
    expect(calls[0].options.slots).toBeUndefined();
  });

  it('the dependency generator composes with a real declared: true and a deps option, and no slot override', () => {
    const calls = all.find((f) => f.rel === 'scripts/gen-service-dependencies.ts')!.facts.composeCalls;
    expect(calls).toHaveLength(1);
    expect(calls[0].options.declared).toBe('true');
    expect(calls[0].options.deps).toBeDefined();
    expect(calls[0].options.slots).toBeUndefined();
  });

  it.each(['test/harness.ts', 'test/service-roles.int.spec.ts', 'test/records-owner-reads-w469.int.spec.ts', 'test/analytics-event-recorder.int.spec.ts', 'test/service-ports.contract.int.spec.ts', 'test-two-service/qualification/q-crash.int.spec.ts'])('%s composes through composeServiceModule with the configured view (one call, no declared, no slot override)', (rel) => {
    const calls = all.find((f) => f.rel === rel)!.facts.composeCalls;
    expect(calls).toHaveLength(1);
    expect(calls[0].options.declared).toBeUndefined();
    expect(calls[0].options.slots).toBeUndefined();
  });
});
