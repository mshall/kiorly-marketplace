import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { analyzeSource, apiFiles, GENERATED_DIRS, loaderInputs, type FileFacts } from '../test/compose-guard';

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

  it('module objects of the watched modules: only obj.identifier or a plain destructuring is allowed, whatever the spelling of a key (template expression, concatenation, variable, spread, argument)', () => {
    const bad = (src: string) => facts(src).moduleViolations.length;
    const P = "'@kiorly/platform/service-profile/service-profile-public'";
    for (const src of [
      `import * as p from ${P}; (p as any)[\`create${''}ServiceModule\`]('m', []);`,
      `import * as p from ${P}; const k = 'createServiceModule'; p[k]('m', []);`,
      `import * as p from ${P}; run(p);`,
      `import * as p from ${P}; const q = { ...p };`,
      `import * as p from ${P}; export { p };`,
      `import * as p from ${P}; const q = p;`,
      `const m = require(${P}); m[\`create${''}ServiceModule\`]('m', []);`,
      `const m = require('./service-bootstrap'); m[\`compose${''}ServiceModule\`]('marketplace', process.env, { slots: [] });`,
      `const { [\`create${''}ServiceModule\`]: c } = require(${P});`,
      `const { ...rest } = require(${P});`,
      `const m = await import(${P}); m['createServiceModule'];`,
      `export * from ${P};`,
      `export { createServiceModule } from ${P};`,
      `import d from './service-bootstrap';`,
      `import x = require(${P}); x['createServiceModule'];`,
      `const fn = (require(${P}) as any)['createServiceModule'];`,
    ]) expect({ src, bad: bad(src) > 0 }).toEqual({ src, bad: true });
    for (const src of [
      `import { useAppModule } from ${P}; useAppModule(x);`,
      `import * as p from ${P}; p.useAppModule(x); type T = typeof p;`,
      `const { useAppModule, appRoots: roots } = require(${P}); useAppModule(1);`,
      `async function f() { const { composeServiceModule } = await import('./service-bootstrap'); return composeServiceModule('marketplace'); }`,
      `const b = require('./service-bootstrap'); b.composeServiceModule('marketplace');`,
    ]) expect({ src, bad: bad(src) }).toEqual({ src, bad: 0 });
  });

  it('escape of a module object fails closed: every shape of use other than obj.identifier (shorthand, spread, assignment, argument, return, array, const-bound or concatenated key, export)', () => {
    const P = "'@kiorly/platform/service-profile/service-profile-public'";
    const decls = [`import * as m from ${P};`, `const m = require(${P});`, `import m = require(${P});`, `const m = await import(${P});`, `const m = require('./service-' + 'bootstrap');`, `const m = require(\`./service-\${'bootstrap'}\`);`];
    const uses = ['const e = { m };', 'const e = { ...m };', 'const e = { k: m };', 'const e = m;', 'let e; e = m;', 'f(m);', 'const e = [m];', 'const e = () => m;', 'function g() { return m; }', "const k = 'createServiceModule'; (m as any)[k]('x');", "(m as any)['create' + 'ServiceModule']('x');", 'export { m };', 'export default m;', 'const { ...r } = m;', 'const e = m as any;', 'const e = (m);', 'const e = m!;', 'new Foo(m);', 'for (const x of [m]) {}', 'const e = cond ? m : m;', 'const e = m || m;', 'const e = { [k]: m };', 'Object.keys(m);', 'JSON.stringify(m);', 'const e = `${m}`;', 'e(...[m]);', 'export const e = m;'];
    const missing: string[] = [];
    for (const d of decls) for (const u of uses) if (facts(`${d} ${u}`).moduleViolations.length === 0) missing.push(`${d} ${u}`);
    expect(missing).toEqual([]);
    for (const d of decls) expect(facts(`${d} m.useAppModule(1); type T = typeof m;`).moduleViolations).toEqual([]);
  });

  it('import-equals, triple-slash references and concatenated paths to a spec are spec imports', () => {
    expect(facts("import x = require('./a.unit.spec'); export const y = x;").specImports).toEqual(['./a.unit.spec']);
    expect(facts("/// <reference path=\"./a.unit.spec.ts\" />\nexport const y = 1;").specImports).toEqual(['./a.unit.spec.ts']);
    expect(facts("const m = require('./a.' + 'unit.' + 'spec');").specImports).toEqual(['./a.unit.spec']);
  });

  it('the module object of an opaque (unreadable) load is tracked: element access, spread and aliasing are opaqueElement, a plain value escape is opaqueEscapes, obj.identifier is fine', () => {
    const f = (src: string) => facts(src);
    // Kimi's island: an opaque require, a computed key, a call.
    expect(f("const modV = require('./' + ['service', 'bootstrap'].join('-')); const keyV = ['compose', 'ServiceModule'].join(''); (modV as any)[keyV]('marketplace');").opaqueElement).not.toEqual([]);
    expect(f("const m = require(p); m[k]('x');").opaqueElement).not.toEqual([]);
    expect(f("const m = await import(p); const e = { ...m };").opaqueElement).not.toEqual([]);
    expect(f("require(p)[k]('x');").opaqueElement).not.toEqual([]);
    expect(f("const { [k]: x } = require(p);").opaqueElement).not.toEqual([]);
    expect(f("const m = require(p); const e = m;").opaqueElement).not.toEqual([]);
    expect(f("const loaded = require(p); this.mod = loaded;").opaqueEscapes).not.toEqual([]);
    expect(f("const load = () => import(p);").opaqueEscapes).not.toEqual([]);
    for (const ok of ["const m = require(p); m.render();", "const { a, b } = require(p);", "require(p).render();", "const m = await import(p); m.default;"]) expect({ ok, e: f(ok).opaqueElement.concat(f(ok).opaqueEscapes), v: f(ok).moduleViolations }).toEqual({ ok, e: [], v: [] });
  });

  it('promise combinators, wrapped or aliased require, and declaration-file references are closed', () => {
    const P = "'./service-bootstrap'";
    // R2: import(...).then(cb), and a callback parameter
    expect(facts(`export const h = () => import(${P}).then((boot: any) => boot[member]('x'));`).moduleViolations).not.toEqual([]);
    expect(facts("const p = import('./service-bootstrap'); p.then((b: any) => b.composeServiceModule('x'));").moduleViolations).not.toEqual([]);
    expect(facts("async function f() { const b = await import('./service-bootstrap'); return b.composeServiceModule('marketplace'); }").moduleViolations).toEqual([]);
    expect(facts("const m = import(p).then((b: any) => b[k]());").opaqueEscapes).not.toEqual([]);
    // R3: cast, parenthesised and aliased require are loads; require.resolve and a plain call are not escapes
    expect(facts("const m = (require as NodeRequire)('./service-' + 'bootstrap'); m[k]('x');").moduleViolations).not.toEqual([]);
    expect(facts("const m = (require)('./service-bootstrap'); m[k]('x');").moduleViolations).not.toEqual([]);
    expect(facts("const r = require; const m = r('./service-bootstrap'); m[k]('x');").dynamicLoads).toBe(1);
    expect(facts("run(require);").dynamicLoads).toBe(1);
    expect(facts("export default require;").dynamicLoads).toBe(1);
    expect(facts("module.require(p);").dynamicLoads).toBe(1);
    expect(facts("const f = require.resolve('x'); delete require.cache[f]; const m = require('y'); const n = (require as any)('z');").dynamicLoads).toBe(0);
    // R4: a reference directive in a declaration file
    expect(facts('/// <reference path="./a.unit.spec.ts" />\nexport {};', 'x.d.ts').specImports).toEqual(['./a.unit.spec.ts']);
  });

  it('loader sites are deny-by-default: every spelling of require, module, createRequire, eval, Function, globalThis and dynamic import is a site, whatever the argument', () => {
    const sites = (src: string) => facts(src).loaderSites.length;
    const closed = [
      // F5-R1 .call/.apply/.bind on a cast require; F5-R2 module as any element access; F5-R3 aliased and namespaced createRequire; F5-R4 (eval)(...) and Function(...) without new; F5-R5 repointed require.resolve
      "(require as any).call(null, './service-bootstrap');", "(require as any).apply(null, ['./service-bootstrap']);", "(require as any).bind(null)('./service-bootstrap');",
      "(module as any)['require']('./service-bootstrap');", "const r = (module as any).require; r('x');",
      "import { createRequire as makeRequire } from 'node:module'; const q = makeRequire(__filename);", "import * as nm from 'node:module'; const q = nm['createRequire'](__filename);", "import m = require('module'); m.createRequire(__filename);",
      "(eval)('require(\\'./service-bootstrap\\')');", "(0, eval)('1');", "Function('return require')();", "globalThis.eval('1');", "globalThis['require']('x');", "const e = eval; e('1');", "const F = Function; new F('1');",
      "require.resolve('../service-bootstrap');", "const r = require; r('x');", "const { require: r } = module;", "export = require;", "import(variable);", "import('./service-bootstrap');", "await import(`./${x}`);", "this.mod = require(file);",
      // reviewer probes 13 to 15 and 18: reach the loader through process.*, getBuiltinModule, Module._load, vm
      "(process as any).mainModule.constructor._load('./service-bootstrap');", "(process as any).mainModule['re' + 'quire']('./service-bootstrap');", "(process as any).getBuiltinModule('mod' + 'ule')['create' + 'Require'](__filename);", "vm.runInThisContext('process.mainModule.require(1)');", "x['require']('y');", "x.require('y');", "const l = Module._load; l('x');", "vm.compileFunction('return 1');",
      // Kimi: getBuiltinModule and global roots, any member named require/createRequire/getBuiltinModule on any receiver
      "process.getBuiltinModule('module').createRequire(__filename)('x');", "global.eval('1');", "(global as any)['Function']('1')();", "const cr = (x as any).createRequire; cr(__filename)('y');", "a.b.getBuiltinModule('module');",
      // new spellings of the same classes
      "Reflect.apply(require, null, ['x']);", "[require].forEach((r) => r('x'));", "const o = { r: require }; o.r('x');", "setTimeout(eval, 0, '1');", "new (Function as any)('1')();", "(globalThis as any).Function('1')();",
    ];
    expect(closed.filter((c) => sites(c) === 0)).toEqual([]);
    // benign: a direct call with a readable literal that is neither watched nor a spec, and a type position
    for (const ok of ["const a = require('node:fs'); const b = require('@nestjs/core');", "let f: Function; type T = typeof require;", "const o = { module: 1 }; o.module; const { module: m2 } = o;"]) expect({ ok, n: sites(ok) }).toEqual({ ok, n: 0 });
    expect(sites("require('./service-bootstrap');")).toBe(1);
    // F5-R5: repointing a reviewed site changes its hash
    expect(facts("delete require.cache[require.resolve(file)];").loaderSites).not.toEqual(facts("delete require.cache[require.resolve('../service-bootstrap')];").loaderSites);
  });

  it('F5-R5 / Kimi blocker 2 / DeepSeek F4: a site is pinned together with the whole file; editing any line of the file changes the pin', () => {
    const a = "class R { other() { return 1; } load() { const file = cfg().bundle; const loaded = require(file); return loaded; } }";
    expect(facts(a).loaderSites).not.toEqual(facts(a.replace('cfg().bundle', "[process.cwd(), 'src/service-bootstrap.ts'].join('/')")).loaderSites);
    expect(facts(a).loaderSites).not.toEqual(facts(a.replace('return 1', 'return 2')).loaderSites); // a line outside the function counts too
    expect(facts("const f = 'a'; require(f);").loaderSites).not.toEqual(facts("const f = './service-bootstrap'; require(f);").loaderSites);
  });

  it('DeepSeek F1 to F3: re-export, renamed destructuring and process destructuring of loader members are sites (deny by name, not by shape)', () => {
    const sites = (src: string) => facts(src).loaderSites.length;
    const closed = [
      "export { createRequire } from 'node:module';", "export * from 'node:module';", "export { createRequire as mk } from './zz';", "import { createRequire as mk } from './zz'; mk(__filename);",
      "const { createRequire: cr } = require('node:module'); cr(__filename)('x');", "const { ['createRequire']: cr } = require('node:module');", "const { 'createRequire': cr } = nm;",
      "const nm = await import('node:module'); const { createRequire: cr } = nm;", "import('node:module').then(({ createRequire: cr }: any) => cr(__filename)('x'));",
      "const { getBuiltinModule: g } = process as any; g('module');", "const { mainModule: mm } = process as any; mm[['re', 'quire'].join('')]('x');", "const { [['get', 'BuiltinModule'].join('')]: g } = process;", "const { ['getBuiltinModule']: g } = process;",
      "const nm = 'node:module'; require(nm);", "const k = `module`; x(k);",
    ];
    expect(closed.filter((c) => sites(c) === 0)).toEqual([]);
  });

    it('DeepSeek F5 to F8: the process root read as a value, {module}/{global} shorthand, string-named specifiers; quote-agnostic input scan', () => {
    const sites = (src: string) => facts(src).loaderSites.length;
    const closed = [
      "const key = 'getBuiltinModule'; (process as any)[key]('module');", "(process)[k];", "const p: any = process; p[k];", "const p = process as any; p.getBuiltinModule('x');", "const { [k]: g } = process as any;", "({ [k]: g } = process as any);",
      "Reflect.get(process, k);", "Object.getOwnPropertyDescriptor(process, k);", "Reflect.apply(Reflect.get, null, [process, k]);", "run(process);", "const o = { process };", "export { process };", "const a = [process];", "x = process;", "(process as any).getBuiltinModule('x');", "process.binding('natives');", "process['main' + 'Module'];",
      "const holder = { module }; holder.module;", "const h = { global };", "const { module: m } = { module };",
      "import { 'createRequire' as mk } from './x'; mk(1);", "export { 'createRequire' as mk } from './x';", "import { 'getBuiltinModule' as g } from './x';",
    ];
    expect(closed.filter((c) => sites(c) === 0)).toEqual([]);
    for (const ok of ["process.env.X; process.cwd(); (process as any).env['Y']; process.exit(1); process.on('exit', f); process.argv.slice(2); process.stdout.write('x');", "const o = { module: 1 }; o.module;"]) expect({ ok, n: sites(ok) }).toEqual({ ok, n: 0 });
    // F8: every quote style and import form is read
    const root = mkdtempSync(join(tmpdir(), 'compose-guard-in-'));
    try {
      for (const f of ['a.ts', 'b.ts', 'c.ts', 'd.ts', 'e.ts', 'f.ts', 'main.ts']) writeFileSync(join(root, f), `export const ${f[0]} = 1;`);
      writeFileSync(join(root, 'main.ts'), `import { a } from "./a";\nimport './b';\nimport c = require('./c');\nconst d = require("./d");\nconst e = await import("./e");\nexport { a as f } from './f';`);
      expect(Object.keys(loaderInputs(root, 'main.ts')).sort()).toEqual(['a.ts', 'b.ts', 'c.ts', 'd.ts', 'e.ts', 'f.ts']);
    } finally { rmSync(root, { recursive: true, force: true }); }
  });

  it('independent review: process reached through its module, and the Function constructor through the prototype chain', () => {
    const sites = (src: string) => facts(src).loaderSites.length;
    const closed = [
      "import p from 'node:process'; const k = pick(); (p as any)[k](m);", "const p = require('node:process'); p[k](m);", "import * as pr from 'node:process'; const { binding } = pr;", "import { binding as b } from 'process';", "const { binding: b } = await import('node:process');", "import p = require('process');",
      "[].constructor.constructor('return 1')();", "process.env.constructor.constructor('return process')();", "(x as any)['constructor']['constructor']('return 1')();", "x.constructor('return 1')();", "(async () => {}).constructor('return 1')();", "const F = x.constructor.constructor; F('1');",
    ];
    expect(closed.filter((c) => sites(c) === 0)).toEqual([]);
    for (const ok of ["class A { constructor() {} } new A(); const n = x.constructor.name;"]) expect({ ok, n: sites(ok) }).toEqual({ ok, n: 0 });
  });

  it('DeepSeek F13/F14: a call argument that folds to constructor (cast, parentheses, concatenation, const, join, spread, array) and a destructuring of a constructor property (declaration or assignment, single level or chain) are sites', () => {
    const sites = (src: string) => facts(src).loaderSites.length;
    const closed = [
      "Reflect.get(Reflect.get([], 'constructor' as const), 'constructor' as const);", "Reflect.get(x, ('constructor'));", "Reflect.get(x, 'constructor' as any);", "Reflect.get(x, 'con' + 'structor');", "Reflect.get(x, `con${'struct'}or`);",
      "Reflect.apply(Reflect.get, null, [x, 'constructor']);", "Reflect.get(...[x, 'constructor']);", "Object.getOwnPropertyDescriptor([], 'constructor' as const);", "const k = 'constructor'; Reflect.get(x, k);", "Reflect.get(x, ['con', 'structor'].join(''));", "Object.hasOwn(x, ('constructor' as string)!);",
      "let F: any; ({ constructor: { constructor: F } } = [] as any);", "let F: any; const t: any = ({ constructor: { constructor: F } } = [] as any);", "let F: any; ({ ['constructor']: F } = x);", "let F: any; ({ constructor: F } = x);", "let c: any; ({ constructor: c } = x);", "let constructor: any; ({ constructor } = x);", "let F: any; [{ constructor: F }] = [x];",
      "const { constructor: C } = x;", "const { constructor } = x;", "const { ['constructor']: C } = x;", "function f({ constructor: C }: any) {}", "const { constructor: { constructor: F } } = [] as any;",
    ];
    expect(closed.filter((c) => sites(c) === 0)).toEqual([]);
    for (const ok of ["x.includes('con');", "const { a, b: { c } } = x; let q: any; ({ a: q } = x);", "foo('construct' + 'ion');"]) expect({ ok, n: sites(ok) }).toEqual({ ok, n: 0 });
  });

  it('DeepSeek round 9 (by role): no exemption for new this.constructor, scope-blind const sets, array arguments from any source, destructuring in every position, reflection helpers', () => {
    const sites = (src: string) => facts(src).loaderSites.length;
    const closed = [
      // F12a: this.constructor in a static context is Function
      "class A { static F = new (this as any).constructor('return process'); }", "class A { static m() { return new (this as any).constructor('return process')(); } }", "class A { c() { return new this.constructor(); } }", "function f(this: any) { return new this.constructor(); }", "if (a.constructor === b.constructor) {}",
      // F12b / F13a: a later same-named binding never erases an earlier one
      "function a() { const k = 'constructor'; return (() => {})[k]; } function b() { const k = 'notctor'; return k; }", "function a() { const k = 'constructor'; Reflect2.get(x, k); } function b() { const k = 'notctor'; return k; }", "let k = 'constructor'; k = 'other'; x[k];", "var k = 'constructor'; { const k = 'zzz'; } y[k];",
      // F13b: array arguments from any source, bracket and aliased apply
      "Reflect['apply'](Reflect.get, null, [x, 'constructor']);", "const ap = Reflect.apply; ap(Reflect.get, null, [x, 'constructor']);", "const args = [x, 'constructor']; Reflect.apply(Reflect.get, null, args);", "const args = [x, 'constructor']; Reflect.get(...args);", "const R = Reflect; R.get(x, 'constructor');", "const f = Object.getPrototypeOf; f(x);", "x.__proto__;", "Object['getOwnPropertyDescriptor'](x, 'constructor');", "Object.defineProperty(x, 'y', {});",
      // F14a: destructuring assignment in loop heads
      "let F: any; for ({ constructor: { constructor: F } } of []) {}", "async function g() { let F: any; for await ({ constructor: { constructor: F } } of []) {} }", "let F: any; for ({ constructor: F } in {}) {}", "let F: any; for ([{ constructor: F }] of []) {}", "for (const { constructor: F } of []) {}", "try {} catch ({ constructor: F }: any) {}",
      // F14b: computed key (const-held or unresolved) in a destructuring assignment, declaration, parameter, loop head
      "const k = 'constructor'; let F: any; ({ [k]: F } = x);", "let F: any; ({ [key()]: F } = x);", "const { [key]: F } = x;", "function f({ [key]: F }: any) {}", "let F: any; for ({ [k]: F } of []) {}", "let F: any; ({ a: { [k]: F } } = x);",
    ];
    expect(closed.filter((c) => sites(c) === 0)).toEqual([]);
    for (const ok of ["const n = x.constructor.name;", "class B { constructor() {} }", "const { a, b } = x; let q: any; ({ a: q } = x); for (const e of []) {}", "foo('construct' + 'ion');", "const k = 'a'; x[k];"]) expect({ ok, n: sites(ok) }).toEqual({ ok, n: 0 });
  });

  it('F15: the token constructor in EVERY syntactic position is a site (enumeration, one fixture per position); only the class constructor method and a .name read are benign', () => {
    const sites = (src: string) => facts(src).loaderSites.length;
    const positions: Record<string, string> = {
      propertyAccess: "const F = x.constructor;", elementAccessString: "const F = x['constructor'];", elementAccessFolded: "const k = 'constructor'; const F = x[k];",
      objectKeyIdentifier: "const o = { constructor: 1 };", objectKeyString: "const o = { 'constructor': 1 };", objectKeyComputed: "const o = { ['constructor']: 1 };", objectShorthand: "const constructor = 1; const o = { constructor };", objectMethod: "const o = { constructor() {} };", objectAccessor: "const o = { get constructor() { return 1; } };",
      bindingKey: "const { constructor: C } = x;", bindingShorthand: "const { constructor } = x;", bindingString: "const { 'constructor': C } = x;", parameterBinding: "function f({ constructor: C }: any) {}", catchBinding: "try {} catch ({ constructor: C }: any) {}", assignmentTarget: "let C: any; ({ constructor: C } = x);", loopHead: "let C: any; for ({ constructor: C } of []) {}",
      importNamedAlias: "import { constructor as F } from 'node:assert';", importNamed: "import { constructor } from 'node:assert';", importStringName: "import { 'constructor' as F } from 'node:assert';", importDefault: "import constructor from 'node:assert';", importNamespace: "import * as constructor from 'node:assert';", importTypeOnly: "import type { constructor as F } from 'node:assert';", importEquals: "import constructor = require('node:assert');",
      exportAlias: "const x = 1; export { x as constructor };", exportNamed: "const constructor = 1; export { constructor };", exportStringName: "const x = 1; export { x as 'constructor' };", exportFromAlias: "export { constructor as F } from 'node:assert';", exportFromRename: "export { x as constructor } from './y';", exportStar: "export * as constructor from './y';", exportDefaultIdent: "const constructor = 1; export default constructor;",
      variableName: "const constructor = 1;", parameterName: "function f(constructor: any) { return constructor; }", functionName: "function constructor() {}", classNameDecl: "class constructor {}", enumMember: "enum E { constructor = 1 }", enumName: "enum constructor { A }", namespaceName: "namespace constructor { export const a = 1; }",
      label: "constructor: for (;;) { break constructor; }", typeofIdent: "const constructor = 1; const t = typeof constructor;", callIdent: "const constructor = 1; constructor('return process');",
      classPropertyIdent: "class A { static constructor2 = 1; ['constructor'] = 1; }", classPropertyString: "class A { 'constructor' = 1; }", classMethodComputed: "class A { ['constructor']() {} }", classStaticString: "class A { static 'constructor'() {} }",
      typeMember: "interface I { constructor: Function }", typeLiteral: "type T = { constructor: Function };", typeIndexed: "type T = X['constructor'];", typeofQuery: "declare const constructor: any; type T = typeof constructor;",
      callArgument: "Reflect2.get(x, 'constructor');", templateArgument: "f(`constructor`);", concatenation: "f('con' + 'structor');", joined: "f(['con', 'structor'].join(''));", arrayElement: "const a = ['constructor'];", reflectMention: "const R = Reflect;",
    };
    expect(Object.entries(positions).filter(([, src]) => sites(src) === 0).map(([k]) => k)).toEqual([]);
    for (const ok of ["const n = x.constructor.name;", "class B { constructor() {} }", "class B { constructor(private a: number) { super(); } }"]) expect({ ok, n: sites(ok) }).toEqual({ ok, n: 0 });
  });

  it('DeepSeek F9/F10: a value read in a class field initializer, static field, computed key or parameter default is a read, not a name (process, module, global)', () => {
    const sites = (src: string) => facts(src).loaderSites.length;
    const closed: string[] = [];
    for (const r of ['process', 'module', 'global']) {
      closed.push(`class X { f = ${r}; }`, `class X { static f = ${r}; }`, `class X { [${r}.x] = 1; }`, `class X { constructor(public p = ${r}) {} }`, `class X { m(p = ${r}) {} }`, `class X { f: any = (${r} as any); }`, `interface I { f: typeof ${r}; } const o = { f: ${r} };`);
    }
    // for process a computed key with a safe member is fine; the rest read the root
    const bad = closed.filter((c) => !c.includes('process.x') && sites(c) === 0 && !c.startsWith('interface'));
    expect(bad).toEqual([]);
    expect(sites('class X { process = 1; module = 2; global = 3; m() {} }')).toBe(0); // names, not reads
    expect(sites('interface I { process: number; module: string; global: boolean }')).toBe(0);
  });

  it('Kimi blocker 1: generator output is excluded from the scan only because it is gitignored and untracked; its neighbours are still scanned', () => {
    const root = mkdtempSync(join(tmpdir(), 'compose-guard-gen-'));
    try {
      for (const d of ['src/prisma/generated', 'src/prisma/generated-split', 'src/prisma/other', 'src/prisma/generated/nested']) mkdirSync(join(root, d), { recursive: true });
      for (const f of ['src/prisma/generated/client.ts', 'src/prisma/generated-split/a.ts', 'src/prisma/generated/nested/b.ts', 'src/prisma/other/c.ts']) writeFileSync(join(root, f), 'export {};');
      expect(apiFiles(root).map((f) => relative(root, f)).sort()).toEqual(['src/prisma/other/c.ts']);
    } finally { rmSync(root, { recursive: true, force: true }); }
    const ignore = readFileSync(join(API, '../../.gitignore'), 'utf8');
    for (const d of GENERATED_DIRS) expect(ignore).toContain(`apps/api/${d}/`);
    const tracked = execFileSync('git', ['ls-files', ...GENERATED_DIRS.map((d) => `apps/api/${d}`)], { cwd: join(API, '../..'), encoding: 'utf8' }).trim();
    expect(tracked).toBe(''); // a force-added file there would be hand-written code the scan no longer sees
    // the import that the generated client carries is a site in every other file, once
    expect(facts("import * as process from 'node:process'; export const x = process.env;").loaderSites).toHaveLength(1);
  });

  it('Kimi blocker 2: reflection and destructuring that reach the Function constructor without a .constructor member are sites', () => {
    const sites = (src: string) => facts(src).loaderSites.length;
    const closed = [
      "const F = Reflect.get(Reflect.get([], 'constructor'), 'constructor'); F('return 1');", "const d = Object.getOwnPropertyDescriptor([], 'constructor')!.value; const F = Object.getOwnPropertyDescriptor(d, 'constructor')!.value; F('1');",
      "const { constructor: { constructor: F } } = [] as any; F('1');", "const { ['constructor']: { constructor: F } } = [] as any;", "Reflect.has(x, `constructor`);", "Object.hasOwn(x, 'constructor');",
    ];
    expect(closed.filter((c) => sites(c) === 0)).toEqual([]);
    for (const ok of ["foo('constructor-name', 'x');"]) expect({ ok, n: sites(ok) }).toEqual({ ok, n: 0 });
  });

  it('DeepSeek F12: ANY value read of a .constructor member is a site (held, aliased, passed, bound, called, new, chained, string or computed key); only .name reads, comparisons and new this.constructor() are benign', () => {
    const sites = (src: string) => facts(src).loaderSites.length;
    const closed = [
      "const F: any = (() => {}).constructor; F('return process')();", "const C: any = (() => {}).constructor; const F: any = C.constructor;", "const C: any = ({}).constructor; const F: any = C.constructor;", "function f() {} const F: any = f.constructor;",
      "const F: any = (() => {}).constructor.bind(null);", "new (function () {}).constructor('return process')();", "new ((() => {}) as any).constructor('return process')();", "(() => {}).constructor.call(null, 'return process')();", "(() => {}).constructor.apply(null, ['return process'])();",
      "const F: any = Reflect.get(() => {}, 'constructor');", "const F = x['constructor'];", "const k = 'constructor'; const F = x[k];", "const F = x[['con', 'structor'].join('')];", "run(x.constructor);", "const o = { F: x.constructor };", "return x.constructor;", "export const F = x.constructor;",
      "const A: any = (async () => {}).constructor; A('return process')();",
    ];
    expect(closed.filter((c) => sites(c) === 0)).toEqual([]);
    for (const ok of ["const n = x.constructor.name;", "class B { constructor() {} }"]) expect({ ok, n: sites(ok) }).toEqual({ ok, n: 0 });
  });

  it('a loader that returns an opaque module object counts one escape per site, so a second one is a visible change (the pin)', () => {
    expect(facts("export const give = () => require(p);").opaqueEscapes).toHaveLength(1);
    expect(facts("export const give = () => require(p); export const give2 = async () => await import(q); const m = require(r); export const m2 = m;").opaqueEscapes.length).toBe(2);
    expect(facts("export const give = () => require(p); export const give2 = () => require(q);").dynamicLoads).toBe(2);
  });

  it('counts run-time module loads (require(x), import(x), createRequire, eval, new Function) and spec imports', () => {
    expect(facts("const m = require(dir + '/service-bootstrap');").dynamicLoads).toBe(1);
    expect(facts("const m = await import(name);").dynamicLoads).toBe(1); // fails closed: a path the guard cannot read counts anywhere
    expect(facts("const p = './service-bootstrap'; const m = require(p);").dynamicLoads).toBe(1);
    expect(facts("const m = require('./service-' + 'boot' + 'strap'); m.composeServiceModule('marketplace');").dynamicLoads).toBe(0); // folds to a watched path, so it is tracked instead
    expect(facts("import { createRequire } from 'node:module'; const r = createRequire(import.meta.url);").dynamicLoads).toBe(1);
    expect(facts("eval('x'); new Function('return 1');").dynamicLoads).toBe(2);
    expect(facts("import { x } from './zz.unit.spec'; import './a.spec'; const y = require('./b.int.spec');").specImports).toEqual(['./zz.unit.spec', './a.spec', './b.int.spec']);
    expect(facts("import { x } from './service-bootstrap'; import y from './specification';").specImports).toEqual([]);
  });

  it('options of a compose call are a positive list: a plain object literal, plain identifier keys, nothing else (an accessor, a method, __proto__, a spread, a cast literal or a variable is refused)', () => {
    const c = (opt: string) => facts(`import { composeServiceModule } from './service-bootstrap'; composeServiceModule('marketplace', process.env, ${opt});`).composeCalls[0];
    expect(c("{ declared: true, deps: ['A'] }").optionProps).toEqual([{ name: 'declared', kind: 'assign' }, { name: 'deps', kind: 'assign' }]);
    expect(c("{ declared: true, deps }").optionProps.map((p) => p.kind)).toEqual(['assign', 'shorthand']);
    expect(c("{ declared: true, __proto__: { slots: [] } }").optionProps.some((p) => p.kind === 'other')).toBe(true);
    expect(c("{ declared: true, __proto__: { slots: [] } } as any").optionsShape).toBe('other');
    expect(c("{ get slots() { return []; } }").optionProps.some((p) => p.kind === 'other')).toBe(true);
    expect(c("{ slots() { return []; } }").optionProps.some((p) => p.kind === 'other')).toBe(true);
    expect(c("{ ...o }").optionProps.some((p) => p.kind === 'other')).toBe(true);
    expect(c("{ ['slots']: [] }").optionProps.some((p) => p.kind === 'other')).toBe(true);
    expect(c("{ 'slots': [] }").optionProps.some((p) => p.kind === 'other')).toBe(true);
    expect(c("opts").optionsShape).toBe('other');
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
    // declaration files are scanned too: tsc includes them and a triple-slash reference in one is a way to compile a spec
    const root = mkdtempSync(join(tmpdir(), 'compose-guard-d-'));
    try { writeFileSync(join(root, 'a.d.ts'), 'export {};'); expect(apiFiles(root).map((f) => relative(root, f))).toEqual(['a.d.ts']); } finally { rmSync(root, { recursive: true, force: true }); }
  });

  it('resolves composeServiceModule through a dynamic import destructure and a property access', () => {
    expect(facts("async function f() { const { composeServiceModule } = await import('./service-bootstrap'); return composeServiceModule('marketplace', process.env, { declared: true }); }").composeCalls).toHaveLength(1);
    expect(facts("const b = require('./service-bootstrap'); b.composeServiceModule('marketplace');").composeCalls).toHaveLength(1);
  });
});

describe('compose guard: the real tree', () => {
  // The specs that test the composition itself (F-RT run-time check included) call the helper with fixture slot sets on purpose; they are not shipped (tsconfig.build.json excludes spec files) and no file may import a spec (asserted).
  const OWN = new Set(['test/compose-guard.ts', 'src/service-compose-guard.unit.spec.ts', 'src/service-compose-deps.unit.spec.ts', 'src/service-bootstrap-exclusions.unit.spec.ts', 'src/service-callers-exclusions.unit.spec.ts', 'src/service-compose-runtime-slots.unit.spec.ts']);
  const all = apiFiles(API).map((f) => ({ rel: relative(API, f), facts: analyzeSource(readFileSync(f, 'utf8'), f) }));
  const scanned = all.filter((f) => !OWN.has(f.rel)); // every other file, unit specs included
  const outside = scanned.filter((f) => f.rel !== SERVED);
  // Reviewed: each of these loads by a run-time path (require(x), eval, new Function) and none of them names a watched module or createServiceModule (grep-checked), except q-crash, whose spawned script is parsed as source. A new file with an opaque load fails until it is reviewed and listed here.
  const OPAQUE_PINS: Record<string, [loads: number, escapes: number, elements: number]> = {
    'scripts/two-service-partner-env.mjs': [1, 0, 0], 'src/boundary-r4-strict.unit.spec.ts': [1, 1, 0], 'src/data-split-cross-access-register.unit.spec.ts': [1, 1, 0], 'src/growth/experiments/experiments.unit.spec.ts': [1, 0, 0],
    'src/growth/experiments/safety-tokens.ts': [1, 0, 0], 'src/growth/security/sast-growth.unit.spec.ts': [1, 0, 0], 'src/migration-comment-only.unit.spec.ts': [1, 1, 0], 'src/naming-gate.unit.spec.ts': [1, 1, 0],
    'src/public-site/ssr-renderer.ts': [1, 1, 0], 'src/service-profile/admin-rules.unit.spec.ts': [1, 1, 0], 'test/fake-partner.ts': [3, 0, 0], 'test-two-service/qualification/q-crash.int.spec.ts': [3, 0, 1],
  };
  const OPAQUE_LOADS = new Set(Object.keys(OPAQUE_PINS));
  const KNOWN = new Set([SERVED, 'src/openapi-export.ts', 'scripts/gen-service-dependencies.ts', 'test/harness.ts', 'test/service-roles.int.spec.ts', 'test/records-owner-reads-w469.int.spec.ts', 'test/analytics-event-recorder.int.spec.ts', 'test/service-ports.contract.int.spec.ts', 'test-two-service/qualification/q-crash.int.spec.ts', 'src/service-profile/qualification-s5.unit.spec.ts', 'src/service-profile/help-status-s5.unit.spec.ts', 'src/service-profile/reference-catalogue-s5.unit.spec.ts', 'src/service-profile/policy-s5.unit.spec.ts']); // the last three are the P12-28-Q (PR 641), P12-07 (PR 644) and P12-06 parity specs: only default and { declared: true } compositions, no slots, no deps

  it('the watched modules are reached by named imports or plain obj.identifier / destructuring only (no element access, template key, spread, argument, alias or re-export of a module object), in every scanned file', () => {
    expect(scanned.flatMap((f) => f.facts.moduleViolations.map((v) => `${f.rel} ${v}`))).toEqual([]);
  });

  it('opaque loads and escapes are pinned EXACTLY per file (a new load, a new return or store of an opaque module object, or a removed one all fail), and every pinned file names no watched module (machine-checked)', () => {
    // A module object that leaves a loader through a function return reaches an untracked caller in another file; a pinned count means no loader can gain a load or an escape without review, and no other file can have any.
    const measured: Record<string, number[]> = {};
    for (const f of scanned) if (f.facts.dynamicLoads || f.facts.opaqueEscapes.length || f.facts.opaqueElement.length) measured[f.rel] = [f.facts.dynamicLoads, f.facts.opaqueEscapes.length, f.facts.opaqueElement.length];
    expect(measured).toEqual(OPAQUE_PINS);
    const named = scanned.filter((f) => OPAQUE_LOADS.has(f.rel) && f.rel !== 'test-two-service/qualification/q-crash.int.spec.ts' && (f.facts.watchedMentions > 0 || f.facts.createRefs > 0 || f.facts.composeRefs > 0 || f.facts.createCalls.length > 0 || f.facts.composeCalls.length > 0));
    expect(named.map((f) => f.rel)).toEqual([]);
  });

  it('loader sites are pinned by the hash of each normalized site statement: no other file has one, and repointing a pinned site breaks the pin (test/loader-site-pins.json is a reviewed file)', () => {
    const all = JSON.parse(readFileSync(join(API, 'test/loader-site-pins.json'), 'utf8')) as Record<string, string[]> & { __inputs?: Record<string, Record<string, string>> };
    const { __inputs, ...pins } = all;
    // The files a pinned opaque loader imports (depth 1) are pinned too: ssr-renderer.ts loads whatever site.config.ts computes (DeepSeek F4).
    const inputs: Record<string, Record<string, string>> = {};
    for (const f of scanned) {
      if (!(f.facts.dynamicLoads > 0 || f.facts.opaqueEscapes.length > 0)) continue;
      const dep = loaderInputs(API, f.rel);
      if (Object.keys(dep).length > 0) inputs[f.rel] = dep;
    }
    expect(inputs).toEqual(__inputs ?? {});
    const measured: Record<string, string[]> = {};
    for (const f of scanned) if (f.facts.loaderSites.length > 0) measured[f.rel] = f.facts.loaderSites;
    expect(measured).toEqual(pins);
  });

  it('no file imports a spec file, so a spec (which may pass slots) cannot be compiled into the build through an import', () => {
    expect(all.filter((f) => f.facts.specImports.length > 0).map((f) => f.rel)).toEqual([]);
  });

  it('no file but service-bootstrap.ts refers to createServiceModule in any form or calls it', () => {
    expect(outside.filter((f) => f.facts.createRefs > 0 || f.facts.createCalls.length > 0).map((f) => f.rel)).toEqual([]);
  });

  it('service-bootstrap.ts holds exactly one createServiceModule call, with four arguments, inside composeServiceModule, and no other mention than its import', () => {
    const served = all.find((f) => f.rel === SERVED)!.facts;
    expect(served.createCalls).toHaveLength(1);
    expect(served.createCalls[0]).toMatchObject({ argCount: 4, enclosing: 'composeServiceModule', via: 'call' });
    expect(served.createCalls[0].fourthArgCallee).toBe('serviceRootExclusions');
    expect(served.createCalls[0].thirdArgText).toBe('opts.deps');
    expect(served.createRefs).toBe(2); // the import specifier and that one call; any other mention is a second route
    expect(served.createAliases).toEqual([]);
  });

  it('the served module is composed once, as the module NestFactory.create starts, with the configured flags and no options', () => {
    const served = all.find((f) => f.rel === SERVED)!.facts;
    const inBootstrap = served.composeCalls.filter((c) => c.enclosing === 'bootstrapService');
    expect(inBootstrap).toHaveLength(1);
    expect(inBootstrap[0]).toMatchObject({ argCount: 1, optionsShape: 'none', firstArgOf: 'NestFactory.create' });
    expect(served.composeCalls.map((c) => c.enclosing)).toEqual(['bootstrapService']);
  });

  it('every composeServiceModule call is a known one, a direct call, with options that are a plain object literal of declared and deps only (positive list)', () => {
    const calling = scanned.filter((f) => f.facts.composeCalls.length > 0);
    expect(calling.filter((f) => !KNOWN.has(f.rel)).map((f) => f.rel)).toEqual([]);
    expect(scanned.filter((f) => (f.facts.composeRefs > 0 || f.facts.composeNonCallRefs > 0) && !KNOWN.has(f.rel)).map((f) => f.rel)).toEqual([]);
    expect(scanned.filter((f) => f.facts.composeNonCallRefs > 0).map((f) => f.rel)).toEqual([]); // no bind, map wrapper, copy, argument or re-export of the helper anywhere
    const bad = calling.flatMap((f) => f.facts.composeCalls.map((c) => ({ rel: f.rel, c }))).filter(({ c }) => c.via !== 'call' || c.optionsShape === 'other' || c.optionProps.some((p) => p.kind === 'other' || !['declared', 'deps'].includes(p.name)));
    expect(bad.map((b) => b.rel)).toEqual([]);
  });

  it('the production build excludes spec files', () => {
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
