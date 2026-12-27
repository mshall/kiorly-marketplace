import ts from 'typescript';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { createHash } from 'node:crypto';

/**
 * Syntax-tree facts about how a source file reaches `createServiceModule` (the platform call) and `composeServiceModule` (the one helper of service-bootstrap.ts). Used by the compose guard spec.
 * Resolved syntactically per file (no type checker): import specifiers with an alias, namespace and property access, destructured require / dynamic import, element access with a string, variable
 * aliases, re-exports. Comments and string contents are never seen. A name that depends on a run-time value (`sp[someVariable]`) is out of reach (static spellings are resolved: quoted, template, computed, concatenated) of any static check: the call count in
 * service-bootstrap.ts and the absence of the identifier everywhere else are the guard, not a proof against deliberate obfuscation.
 *
 * Still out of reach of THIS scan on purpose (reviewer's probes 16 to 20): code carried as a plain string to a Worker, execFileSync or vm and run there (only template literals that mention ServiceModule are
 * parsed), and Object.prototype.slots / defineProperty on Object.prototype (nothing is loaded). The second is closed at RUN TIME by F-RT: composeServiceModule (service-bootstrap.ts, readComposeOptions) reads
 * its options from own data properties only, accepts no `slots` at all, and chooses the slot set by the id of a reviewed set (only 'production', the frozen EXCLUSION_SLOTS, outside a test process); an unknown id,
 * an inherited or accessor option and an unknown option throw (service-compose-runtime-slots.unit.spec.ts). The first stays open here: string-borne code runs in a realm that can alter the module itself, so it is
 * held by the loader-route review and the per-file hash pins (test/loader-site-pins.json), not by the run-time check.
 *
 * Disclosed residuals (reviewer, round 6): `(function () { return this; })()[k]` (the sloppy-mode global `this`) and the AsyncFunction/GeneratorFunction constructors reached without a `.constructor` call
 * (for example through Object.getPrototypeOf). Both need run-time values the scan cannot see; F-RT (PR 637) is the barrier for what they could pass to composeServiceModule.
 *
 * Disclosed residuals (independent reviewer, round 7): the Function constructor reached without a literal `constructor` key anywhere (Object.getPrototypeOf, .bind, an array map, a key built at run time).
 * Any call argument that folds to 'constructor' (through casts, parentheses, concatenation, const identifiers, [..].join, spread and array arguments) and any destructuring (declaration, parameter or assignment) naming a `constructor` property ARE sites. Each needs a run-time value; F-RT (PR 637) is the barrier for what they could pass to composeServiceModule.
 *
 * WHAT THIS IS: a static scan is a tripwire for unreviewed additions, NOT a proof. It cannot see a value built at run time. The run-time check above (F-RT) is the boundary for slot sets; it must stay in place
 * before any slot file returns an entry.
 */
export interface CallFacts { argCount: number; enclosing: string; options: Record<string, 'true' | 'false' | 'other'>; optionsShape: 'none' | 'literal' | 'other'; optionProps: { name: string; kind: 'assign' | 'shorthand' | 'other' }[]; thirdArgText?: string; fourthArgCallee?: string; via: 'call' | 'call-method' | 'apply' | 'reflect-apply'; firstArgOf?: string }
export interface FileFacts { loaderSites: string[]; opaqueEscapes: string[]; opaqueElement: string[]; watchedMentions: number; moduleViolations: string[]; dynamicLoads: number; specImports: string[]; createRefs: number; composeRefs: number; composeNonCallRefs: number; createAliases: string[]; createCalls: CallFacts[]; composeCalls: CallFacts[] }

const CREATE = 'createServiceModule';
const COMPOSE = 'composeServiceModule';

/** Strips parentheses, non-null assertions and every type-level wrapper (as, satisfies, <T>x) so `(f as any)(...)` and `f!(...)` are the same call as `f(...)`. */
const unwrap = (e: ts.Expression): ts.Expression => {
  let c = e;
  while (ts.isParenthesizedExpression(c) || ts.isNonNullExpression(c) || ts.isAsExpression(c) || ts.isSatisfiesExpression(c) || ts.isTypeAssertionExpression(c)) c = c.expression;
  return c;
};

/** Static text of a key: string literal, template without substitutions, computed key around those, or a `+` of them ('create' + 'ServiceModule'); undefined when it depends on a run-time value. */
let FOLD = false; // constant folding of const identifiers and [..].join() is on only for the `constructor` key rule (elsewhere a variable-held path must stay dynamic)
let CONST_SETS = new Map<string, Set<string>>(); // `const id = <static text>` of the file being analysed (every static binding of a name anywhere in the file, as a set: a later same-named binding never erases an earlier one)
const staticText = (n: ts.Node | undefined): string | undefined => {
  if (!n) return undefined;
  if (FOLD && ts.isIdentifier(n) && CONST_SETS.has(n.text)) { const v = CONST_SETS.get(n.text)!; return v.has('constructor') ? 'constructor' : [...v][0]; }
  if (FOLD && ts.isCallExpression(n) && ts.isPropertyAccessExpression(n.expression) && n.expression.name.text === 'join' && ts.isArrayLiteralExpression(unwrap(n.expression.expression))) {
    const parts = (unwrap(n.expression.expression) as ts.ArrayLiteralExpression).elements.map((e) => staticText(e)); const sep = n.arguments.length ? staticText(n.arguments[0]) : ',';
    return parts.every((x) => x !== undefined) && sep !== undefined ? (parts as string[]).join(sep) : undefined;
  }
  if (ts.isStringLiteral(n) || ts.isNoSubstitutionTemplateLiteral(n)) return n.text;
  if (ts.isComputedPropertyName(n)) return staticText(n.expression);
  if (ts.isParenthesizedExpression(n) || ts.isAsExpression(n) || ts.isSatisfiesExpression(n) || ts.isNonNullExpression(n) || ts.isTypeAssertionExpression(n)) return staticText(n.expression);
  if (ts.isTemplateExpression(n)) { let out = n.head.text; for (const sp of n.templateSpans) { const v = staticText(sp.expression); if (v === undefined) return undefined; out += v + sp.literal.text; } return out; }
  if (ts.isBinaryExpression(n) && n.operatorToken.kind === ts.SyntaxKind.PlusToken) { const a = staticText(n.left); const b = staticText(n.right); return a !== undefined && b !== undefined ? a + b : undefined; }
  return undefined;
};
const isNamed = (n: ts.Node | undefined, name: string): boolean => !!n && ((ts.isIdentifier(n) && n.text === name) || staticText(n) === name);

/** Names (local bindings) under which `target` is reachable in this file: the name itself plus every alias made by import, destructuring or assignment. */
function aliasesOf(sf: ts.SourceFile, target: string): Set<string> {
  const names = new Set<string>([target]);
  let grew = true;
  const refersTo = (e: ts.Expression | undefined): boolean => {
    if (!e) return false;
    const u = unwrap(e);
    if (ts.isIdentifier(u)) return names.has(u.text);
    if (ts.isPropertyAccessExpression(u)) return u.name.text === target;
    if (ts.isElementAccessExpression(u)) return isNamed(u.argumentExpression, target);
    return false;
  };
  const visit = (n: ts.Node): void => {
    if (ts.isImportSpecifier(n) && (n.propertyName ?? n.name).text === target && !names.has(n.name.text)) { names.add(n.name.text); grew = true; }
    if (ts.isBindingElement(n) && ts.isIdentifier(n.name) && (n.propertyName ? isNamed(n.propertyName as ts.Node, target) : n.name.text === target) && !names.has(n.name.text)) { names.add(n.name.text); grew = true; }
    if (ts.isVariableDeclaration(n) && ts.isIdentifier(n.name) && refersTo(n.initializer) && !names.has(n.name.text)) { names.add(n.name.text); grew = true; }
    ts.forEachChild(n, visit);
  };
  while (grew) { grew = false; visit(sf); }
  return names;
}

/**
 * How many times `n` itself is a mention of `name`: an identifier of that name, or a static key spelled any other way (quoted, template, computed, concatenated) in a position that names a member:
 * element access, computed property name, binding / property assignment / import / export specifier names.
 */
function refsAt(n: ts.Node, name: string): number {
  if (ts.isIdentifier(n)) return n.text === name ? 1 : 0;
  if (ts.isElementAccessExpression(n)) return !ts.isIdentifier(n.argumentExpression) && staticText(n.argumentExpression) === name ? 1 : 0;
  if (ts.isComputedPropertyName(n)) return staticText(n) === name ? 1 : 0;
  if (ts.isExportSpecifier(n)) return [n.propertyName, n.name].filter((k) => k && !ts.isIdentifier(k) && staticText(k) === name).length;
  const key = ts.isBindingElement(n) ? n.propertyName : ts.isPropertyAssignment(n) ? n.name : ts.isImportSpecifier(n) || ts.isExportSpecifier(n) ? n.propertyName : undefined;
  return key && !ts.isIdentifier(key) && !ts.isComputedPropertyName(key) && staticText(key) === name ? 1 : 0;
}

/** The expression, climbed through type-level wrappers and parentheses, as it sits in its parent. */
const climb = (e: ts.Node): ts.Node => { let c = e; while (c.parent && (ts.isParenthesizedExpression(c.parent) || ts.isNonNullExpression(c.parent) || ts.isAsExpression(c.parent) || ts.isSatisfiesExpression(c.parent) || ts.isTypeAssertionExpression(c.parent))) c = c.parent; return c; };
const isCalleeOf = (e: ts.Node): boolean => {
  const c = climb(e); const p = c.parent;
  if (p && ts.isCallExpression(p) && p.expression === c) return true;
  if (p && ts.isPropertyAccessExpression(p) && p.expression === c && (p.name.text === 'call' || p.name.text === 'apply')) { const g = climb(p); return !!g.parent && ts.isCallExpression(g.parent) && g.parent.expression === g; }
  return false;
};
/**
 * Is `n` a use of `name` (or a local alias of it) that is neither an import / destructuring binding / declaration nor the callee of a direct call (`f(...)`, `f.call(...)`, `f.apply(...)`)?
 * `.bind(null)(...)`, `[f].map(...)`, `const g = f`, passing it as an argument, re-exporting it all land here: the function escapes the call shapes the guard can follow.
 */
function isNonCallUse(n: ts.Node, name: string, names: Set<string>): boolean {
  if (ts.isIdentifier(n) && names.has(n.text)) {
    const p = n.parent;
    if (ts.isImportSpecifier(p) || ts.isNamespaceImport(p) || (ts.isBindingElement(p) && (p.name === n || p.propertyName === n)) || (ts.isVariableDeclaration(p) && p.name === n) || (ts.isFunctionDeclaration(p) && p.name === n)) return false;
    if (ts.isPropertyAccessExpression(p) && p.name === n) return false; // the member name is judged on the access itself
    return !isCalleeOf(n);
  }
  if (ts.isPropertyAccessExpression(n) && n.name.text === name) return !isCalleeOf(n);
  if (ts.isElementAccessExpression(n) && staticText(n.argumentExpression) === name) return !isCalleeOf(n);
  return false;
}

const enclosingName = (n: ts.Node): string => {
  for (let p: ts.Node | undefined = n.parent; p; p = p.parent) {
    if (ts.isFunctionDeclaration(p) && p.name) return p.name.text;
    if ((ts.isArrowFunction(p) || ts.isFunctionExpression(p)) && ts.isVariableDeclaration(p.parent) && ts.isIdentifier(p.parent.name)) return p.parent.name.text;
    if (ts.isMethodDeclaration(p) && ts.isIdentifier(p.name)) return p.name.text;
  }
  return '<module>';
};

/** Does this expression denote `target` itself (identifier alias, property access, string element access), after unwrapping type-level wrappers? */
const denotes = (e: ts.Expression, target: string, names: Set<string>): boolean => {
  const c = unwrap(e);
  if (ts.isIdentifier(c)) return names.has(c.text);
  if (ts.isPropertyAccessExpression(c)) return c.name.text === target;
  if (ts.isElementAccessExpression(c)) return isNamed(c.argumentExpression, target);
  return false;
};

/** How a call reaches `target`: directly, through .call, through .apply, or through Reflect.apply(target, ...). Returns the shape and the argument count the target would receive (-1 when not knowable). */
function callVia(n: ts.CallExpression, target: string, names: Set<string>): { via: CallFacts['via']; argCount: number } | undefined {
  if (denotes(n.expression, target, names)) return { via: 'call', argCount: n.arguments.length };
  const c = unwrap(n.expression);
  if (ts.isPropertyAccessExpression(c) && denotes(c.expression, target, names)) {
    if (c.name.text === 'call') return { via: 'call-method', argCount: Math.max(0, n.arguments.length - 1) };
    if (c.name.text === 'apply') return { via: 'apply', argCount: n.arguments[1] && ts.isArrayLiteralExpression(unwrap(n.arguments[1])) ? (unwrap(n.arguments[1]) as ts.ArrayLiteralExpression).elements.length : -1 };
  }
  if (ts.isPropertyAccessExpression(c) && c.name.text === 'apply' && ts.isIdentifier(c.expression) && c.expression.text === 'Reflect' && n.arguments[0] && denotes(n.arguments[0], target, names)) return { via: 'reflect-apply', argCount: -1 };
  return undefined;
}

const optionsOf = (arg: ts.Expression | undefined): Record<string, 'true' | 'false' | 'other'> => {
  const out: Record<string, 'true' | 'false' | 'other'> = {};
  const lit = arg && unwrap(arg);
  if (!lit || !ts.isObjectLiteralExpression(lit)) return out;
  for (const p of lit.properties) {
    if (ts.isPropertyAssignment(p) && (ts.isIdentifier(p.name) || ts.isStringLiteral(p.name))) out[p.name.text] = p.initializer.kind === ts.SyntaxKind.TrueKeyword ? 'true' : p.initializer.kind === ts.SyntaxKind.FalseKeyword ? 'false' : 'other';
    else if (ts.isGetAccessorDeclaration(p) || ts.isSetAccessorDeclaration(p) || ts.isMethodDeclaration(p)) out[ts.isIdentifier(p.name) ? p.name.text : staticText(p.name) ?? '[computed]'] = 'other'; // a getter or method supplies a value at run time
    else if (ts.isShorthandPropertyAssignment(p)) out[p.name.text] = 'other';
    else if (ts.isSpreadAssignment(p)) out['...'] = 'other';
    else if (p.name && !ts.isIdentifier(p.name) && !ts.isStringLiteral(p.name)) out['[computed]'] = 'other';
  }
  return out;
};

/** Every property of the options literal with how it was written; anything but `name: value` and `name` shorthand (accessor, method, spread, computed or quoted key, __proto__) is 'other'. */
function propsOf(arg: ts.Expression | undefined): { name: string; kind: 'assign' | 'shorthand' | 'other' }[] {
  if (!arg || !ts.isObjectLiteralExpression(arg)) return [];
  return arg.properties.map((p) => {
    if (ts.isPropertyAssignment(p) && ts.isIdentifier(p.name) && p.name.text !== '__proto__') return { name: p.name.text, kind: 'assign' as const };
    if (ts.isShorthandPropertyAssignment(p)) return { name: p.name.text, kind: 'shorthand' as const };
    return { name: p.name && (ts.isIdentifier(p.name) || ts.isStringLiteral(p.name)) ? p.name.text : '[other]', kind: 'other' as const };
  });
}

/**
 * Structural rule (fails closed): the two watched modules (anything under service-profile, and service-bootstrap) may only be reached by NAMED imports, or by a module object (namespace import,
 * require, import()) whose every use is `obj.identifier` or a destructuring with plain identifier keys. So no element access, template key, spread, argument, re-export or alias of the
 * module object exists, whatever its spelling; names that are not literal (`require(x)`, `import(x)`, createRequire, eval, new Function) are counted so a file that uses them can be refused.
 */
const PROMISE_MEMBER = /^(then|catch|finally)$/;
const WATCHED = /service-profile|service-bootstrap/;
const SPEC_IMPORT = /(^|\/)[^/]*\.spec(\.[a-z]+)?$/;
function moduleFacts(sf: ts.SourceFile): { loaderSites: string[]; opaqueEscapes: string[]; opaqueElement: string[]; watchedMentions: number; moduleViolations: string[]; dynamicLoads: number; specImports: string[] } {
  const violations: string[] = []; const opaqueEscapes: string[] = []; const opaqueElement: string[] = []; const specImports: string[] = []; let dynamicLoads = 0; let opaque = 0; let watchedMentions = 0;
  const where = (n: ts.Node) => `line ${sf.getLineAndCharacterOfPosition(n.getStart(sf)).line + 1}`;
  // A module object of a path the guard cannot read (opaque) is tracked like any other. Value escapes (returned, stored, passed) of such an object are reported apart (opaqueEscapes) because
  // script loaders do that; any element access, spread or non-identifier destructuring of it is reported as opaqueElement, which only the pinned crash qualification may have.
  const report = (opaqueLoad: boolean, n: ts.Node, msg: string): void => {
    const w = climb(n); const p = w.parent;
    const element = !!p && ((ts.isElementAccessExpression(p) && p.expression === w) || ts.isSpreadAssignment(p) || ts.isSpreadElement(p) || (ts.isBindingElement(p) && !!p.dotDotDotToken) || ts.isObjectBindingPattern(p) || ts.isVariableDeclaration(p));
    if (!opaqueLoad) violations.push(msg); else if (element) opaqueElement.push(msg); else opaqueEscapes.push(msg);
  };
  const track = (name: ts.Identifier, declaration: ts.Node, opaqueLoad = false): void => {
    const visit = (n: ts.Node): void => {
      if (ts.isIdentifier(n) && n.text === name.text && n !== name && n.parent !== declaration) {
        const p = n.parent;
        const okUse = (ts.isPropertyAccessExpression(p) && p.expression === n && ts.isIdentifier(p.name) && !PROMISE_MEMBER.test(p.name.text)) || ts.isTypeQueryNode(p) || (ts.isPropertyAccessExpression(p) && p.name === n) || (ts.isBindingElement(p) && (p.propertyName === n || p.name === n)) || (ts.isPropertyAssignment(p) && p.name === n);
        if (!okUse) report(opaqueLoad, n, `${where(n)}: module object ${name.text} used other than as ${name.text}.identifier`);
      }
      ts.forEachChild(n, visit);
    };
    visit(sf);
  };
  const patternOk = (pat: ts.BindingName): boolean => ts.isObjectBindingPattern(pat) && pat.elements.every((e) => !e.dotDotDotToken && ts.isIdentifier(e.name) && (!e.propertyName || ts.isIdentifier(e.propertyName)));
  const consumed = (call: ts.Node, opaqueLoad = false): void => {
    let c: ts.Node = call;
    while (c.parent && (ts.isAwaitExpression(c.parent) || ts.isParenthesizedExpression(c.parent) || ts.isAsExpression(c.parent) || ts.isNonNullExpression(c.parent) || ts.isSatisfiesExpression(c.parent) || ts.isTypeAssertionExpression(c.parent))) c = c.parent;
    const p = c.parent;
    if (p && ts.isPropertyAccessExpression(p) && p.expression === c && ts.isIdentifier(p.name) && !PROMISE_MEMBER.test(p.name.text)) return; // .then/.catch/.finally hand the module object to a callback the guard does not follow
    if (p && ts.isVariableDeclaration(p) && p.initializer === c) {
      if (ts.isIdentifier(p.name)) { track(p.name, p, opaqueLoad); return; }
      if (patternOk(p.name)) return;
    }
    report(opaqueLoad, c, `${where(call)}: module object of a watched module used other than as obj.identifier or a plain destructuring`);
  };
  const visit = (n: ts.Node): void => {
    if (ts.isImportDeclaration(n) && ts.isStringLiteral(n.moduleSpecifier)) {
      const spec = n.moduleSpecifier.text;
      if (SPEC_IMPORT.test(spec)) specImports.push(spec);
      if (WATCHED.test(spec)) watchedMentions++;
      if (WATCHED.test(spec) && n.importClause) {
        if (n.importClause.name) violations.push(`${where(n)}: default import of a watched module`);
        const nb = n.importClause.namedBindings;
        if (nb && ts.isNamespaceImport(nb)) track(nb.name, n.importClause);
      }
    }
    if (ts.isImportEqualsDeclaration(n) && ts.isExternalModuleReference(n.moduleReference)) {
      const t = staticText(n.moduleReference.expression);
      if (t === undefined) opaque++;
      else { if (SPEC_IMPORT.test(t)) specImports.push(t); if (WATCHED.test(t)) { watchedMentions++; track(n.name, n); } }
    }
    if (ts.isExportDeclaration(n) && n.moduleSpecifier && ts.isStringLiteral(n.moduleSpecifier)) {
      if (SPEC_IMPORT.test(n.moduleSpecifier.text)) specImports.push(n.moduleSpecifier.text);
      if (WATCHED.test(n.moduleSpecifier.text)) watchedMentions++;
      if (WATCHED.test(n.moduleSpecifier.text)) violations.push(`${where(n)}: re-export of a watched module`);
    }
    if (ts.isCallExpression(n)) {
      const callee = unwrap(n.expression);
      const isRequire = ts.isIdentifier(callee) && callee.text === 'require';
      const isImport = n.expression.kind === ts.SyntaxKind.ImportKeyword;
      if (isRequire || isImport) {
        const a = n.arguments[0];
        const t = a ? staticText(a) : undefined;
        if (t === undefined) { if (a && WATCHED.test(a.getText(sf))) dynamicLoads++; else opaque++; consumed(n, true); } // the module object of an unreadable path is tracked like any other: only obj.identifier // a visible piece of a watched path counts at once; any other run-time path counts when the file also names a watched module
        else {
          if (SPEC_IMPORT.test(t)) specImports.push(t);
          if (WATCHED.test(t)) { watchedMentions++; consumed(n); }
        }
      }
      if (ts.isPropertyAccessExpression(callee) && callee.name.text === 'require') opaque++; // module.require(...) and the like
      if (ts.isIdentifier(n.expression) && (n.expression.text === 'eval' || n.expression.text === 'createRequire')) opaque++;
    }
    if (ts.isNewExpression(n) && ts.isIdentifier(n.expression) && n.expression.text === 'Function') opaque++;
    // `require` itself used as a value (aliased, passed, returned, cast then stored) is a load the guard cannot follow; require.resolve / require.cache and a direct (possibly parenthesised or cast) call are fine
    if (ts.isIdentifier(n) && n.text === 'require') {
      const w = climb(n); const q = w.parent;
      const direct = !!q && ts.isCallExpression(q) && q.expression === w;
      const member = !!q && ts.isPropertyAccessExpression(q) && q.expression === w && !PROMISE_MEMBER.test(q.name.text);
      const decl = !!q && ((ts.isImportEqualsDeclaration(q)) || (ts.isParameter(q) && q.name === n) || (ts.isVariableDeclaration(q) && q.name === n) || (ts.isPropertyAccessExpression(n.parent) && n.parent.name === n) || ts.isTypeQueryNode(n.parent) || ts.isPropertyAssignment(n.parent) && n.parent.name === n || ts.isBindingElement(n.parent));
      if (!direct && !member && !decl) opaque++;
    }
    ts.forEachChild(n, visit);
  };
  for (const r of [...sf.referencedFiles, ...sf.typeReferenceDirectives, ...sf.libReferenceDirectives]) { if (SPEC_IMPORT.test(r.fileName)) specImports.push(r.fileName); if (WATCHED.test(r.fileName)) violations.push(`reference directive names a watched module: ${r.fileName}`); }
  visit(sf);
  dynamicLoads += opaque; // fails closed: a run-time path the guard cannot read (a const-bound or computed name) may reach a watched module, so every such load is listed and reviewed
  return { loaderSites: loaderSites(sf), opaqueEscapes, opaqueElement, watchedMentions, moduleViolations: violations, dynamicLoads, specImports };
}


/**
 * DENY BY DEFAULT for the ways code can reach a module by a route the tracker cannot follow. A "loader site" is any reference to `require`, `module`, `createRequire`, `eval`, `Function`, `globalThis`
 * (as a value, element access, cast, call, .call/.apply/.bind/.then, alias or argument; whatever the arguments) and any import from `module` / `node:module` (whatever the alias or namespace), except a
 * direct `require('<literal>')` of something that is neither watched nor a spec. Each site is identified by the hash of its normalized enclosing statement; the guard spec pins the exact hashes per
 * file (no other file may have a site), so repointing a reviewed site (`require.resolve('./x')` to another path) changes its hash and breaks the pin.
 * This is a tripwire for unreviewed additions, not a proof: a reviewer still reads what a pinned site loads.
 */
const LOADER_IDS = new Set(['require', 'module', 'createRequire', 'eval', 'Function', 'globalThis', 'global']);
const LOOSE_NAMES = new Set(['module', 'global']); // common property names: a site only as a value, never as a member or key
// Names that reach the loader without any of the identifiers above: process.mainModule, process.getBuiltinModule, Module._load, vm run functions. They count wherever they appear, as a property name too, and a
// static-string element access naming any denied identifier or member (obj['re' + 'quire']) is a site as well.
const LOADER_MEMBERS = new Set(['mainModule', 'getBuiltinModule', '_load', 'require', 'createRequire', 'eval', 'Function', 'runInThisContext', 'runInNewContext', 'runInContext', 'compileFunction']);
const ROOT_OBJECTS = new Set(['process', 'globalThis', 'global']);
// `process` is everywhere; only a plain member access with one of these literal keys (through parentheses and casts) is not a site. Anything else that reads the root as a value (bare, argument, alias,
// destructuring, Reflect.get, an unresolvable key) is a site, so it cannot hand a loader member to code the guard does not follow.
const SAFE_PROCESS_MEMBERS = new Set(['env', 'cwd', 'argv', 'argv0', 'exit', 'exitCode', 'platform', 'version', 'versions', 'stdout', 'stderr', 'stdin', 'nextTick', 'hrtime', 'memoryUsage', 'uptime', 'pid', 'ppid', 'on', 'once', 'off', 'emit', 'emitWarning', 'arch', 'execPath', 'cpuUsage', 'title', 'kill', 'umask', 'release', 'listenerCount', 'removeListener', 'removeAllListeners', 'resourceUsage', 'exitCode']);
const MODULE_BUILTIN = /^(node:)?(module|process)$/; // the process object is a root too: import p from 'node:process', require('process'), import * as pr from 'process', whatever the alias
const STRICT_NAMES = new Set([...LOADER_IDS, ...LOADER_MEMBERS]);
function loaderSites(sf: ts.SourceFile): string[] {
  const out: string[] = [];
  const stmtOf = (n: ts.Node): ts.Node => { let c = n; while (c.parent && !(ts.isSourceFile(c.parent) || ts.isBlock(c.parent) || ts.isModuleBlock(c.parent) || ts.isCaseClause(c.parent) || ts.isDefaultClause(c.parent))) c = c.parent; return c; };
  // A site is identified by its statement AND the hash of the WHOLE file (not only the enclosing function): code that computes what is loaded may sit anywhere in the file. What a pinned opaque loader imports
  // (site.config.ts feeding ssr-renderer.ts) is pinned by the guard spec as well.
  const fileHash = createHash('sha1').update(sf.getFullText().replace(/\s+/g, ' ')).digest('hex').slice(0, 10);
  const add = (n: ts.Node): void => { const t = stmtOf(n).getText(sf).replace(/\s+/g, ' ').trim(); out.push(`${createHash('sha1').update(t).digest('hex').slice(0, 10)} ${t.slice(0, 70)} @${fileHash}`); };
  const inType = (n: ts.Node): boolean => { for (let c: ts.Node | undefined = n; c; c = c.parent) if (ts.isTypeNode(c) && !ts.isExpressionWithTypeArguments(c)) return true; return false; };
  const benignLiteral = (t: string | undefined): boolean => t !== undefined && !WATCHED.test(t) && !SPEC_IMPORT.test(t) && !MODULE_BUILTIN.test(t);
  const visit = (n: ts.Node): void => {
    // Deny by default, whatever the syntactic role: a loader name as an identifier anywhere (value, property name, binding key, export or import specifier, alias source), `module` only as a value.
    if (ts.isIdentifier(n) && STRICT_NAMES.has(n.text) && !inType(n)) {
      const p = n.parent;
      const looseModule = LOOSE_NAMES.has(n.text) && ((ts.isPropertyAccessExpression(p) && p.name === n) || (ts.isPropertyAssignment(p) && p.name === n) || ((ts.isPropertySignature(p) || ts.isPropertyDeclaration(p) || ts.isMethodDeclaration(p)) && p.name === n) || ts.isQualifiedName(p) || (ts.isBindingElement(p) && p.propertyName === n));
      const benignRequire = n.text === 'require' && ts.isCallExpression(p) && p.expression === n && p.arguments.length === 1 && benignLiteral(staticText(p.arguments[0]));
      if (!looseModule && !benignRequire) add(n);
    }
    // the process root read as a value other than `process.<safe literal member>` (casts and parentheses looked through)
    if (ts.isIdentifier(n) && n.text === 'process' && !inType(n)) {
      const p = n.parent;
      const isName = (ts.isPropertyAccessExpression(p) && p.name === n) || (ts.isPropertyAssignment(p) && p.name === n) || ((ts.isPropertySignature(p) || ts.isPropertyDeclaration(p) || ts.isMethodDeclaration(p)) && p.name === n) || ts.isQualifiedName(p) || (ts.isBindingElement(p) && p.propertyName === n) || ((ts.isVariableDeclaration(p) || ts.isParameter(p)) && p.name === n);
      if (!isName) { const w = climb(n); const q = w.parent; const safe = !!q && ts.isPropertyAccessExpression(q) && q.expression === w && SAFE_PROCESS_MEMBERS.has(q.name.text); if (!safe) add(n); }
    }
    // ROLE, deny by default: every way to name or reach the Function constructor is a site, and the real uses are pinned by hash (test/loader-site-pins.json).
    //  (1) the token `constructor` in ANY syntactic position (enumerated in the PR body and fixtures), a `.constructor` member, a `constructor` property/binding key, and any expression that folds to the text 'constructor' (literal, template, concatenation, const/let/var identifier bound to it anywhere in the file, [..].join, cast/parenthesised/spread/array/const-held forms) in ANY position;
    //  (2) a computed key in any destructuring pattern (declaration, parameter, catch, assignment, for-in/of/await head);
    //  (3) the reflection helpers: Reflect (any mention), getPrototypeOf, setPrototypeOf, __proto__, getOwnPropertyDescriptor(s), defineProperty.
    // Only `x.constructor.name` is benign. There is no `new this.constructor` or comparison exemption (in a static context `this.constructor` is Function).
    {
      const nameOnly = (id: ts.Identifier): boolean => { const q = id.parent; return (ts.isPropertyAccessExpression(q) && q.name === id) || (ts.isPropertyAssignment(q) && q.name === id) || (ts.isShorthandPropertyAssignment(q) && q.name === id) || (ts.isBindingElement(q) && (q.name === id || q.propertyName === id)) || (ts.isVariableDeclaration(q) && q.name === id) || (ts.isParameter(q) && q.name === id) || (ts.isMethodDeclaration(q) && q.name === id) || (ts.isPropertySignature(q) && q.name === id) || (ts.isPropertyDeclaration(q) && q.name === id); };
      if (ts.isPropertyAccessExpression(n) && n.name.text === 'constructor') { const w = climb(n); const q = w.parent; if (!(q && ts.isPropertyAccessExpression(q) && q.expression === w && q.name.text === 'name')) add(n); }
      // the token `constructor` as an identifier in ANY position (import/export specifier incl. `as`/re-export, default/namespace import name, label, variable/parameter/function/class/enum/namespace name, object/binding/type member key, `typeof constructor`); only the language `constructor(){}` of a class (a keyword node, not an Identifier) and the `.name` read are exempt
      // a class member written as a string name ('constructor'(){} , static 'constructor'(){}) parses as a Constructor node without the keyword: also a site, and so is a static one
      if (ts.isConstructorDeclaration(n) && (!n.getChildren(n.getSourceFile()).some((c) => c.kind === ts.SyntaxKind.ConstructorKeyword) || !!ts.getModifiers(n)?.some((m) => m.kind === ts.SyntaxKind.StaticKeyword))) add(n);
      if (ts.isIdentifier(n) && n.text === 'constructor' && !(ts.isPropertyAccessExpression(n.parent) && n.parent.name === n)) add(n);
      const foldsCtor = (e: ts.Node): boolean => { FOLD = true; const t = staticText(e); FOLD = false; return t === 'constructor'; };
      const textNode = ts.isStringLiteral(n) || ts.isNoSubstitutionTemplateLiteral(n) || ts.isTemplateExpression(n) || (ts.isBinaryExpression(n) && n.operatorToken.kind === ts.SyntaxKind.PlusToken) || (ts.isCallExpression(n) && ts.isPropertyAccessExpression(n.expression) && n.expression.name.text === 'join') || (ts.isIdentifier(n) && !nameOnly(n) && CONST_SETS.get(n.text)?.has('constructor'));
      if (textNode && foldsCtor(n)) add(n);
      if (ts.isBindingElement(n) && ts.isObjectBindingPattern(n.parent) && n.propertyName && ts.isComputedPropertyName(n.propertyName)) add(n);
      const target = (t: ts.Node | undefined): void => {
        if (!t) return; const u = ts.isExpression(t) ? unwrap(t) : t;
        if (ts.isArrayLiteralExpression(u)) { u.elements.forEach(target); return; }
        if (ts.isSpreadElement(u)) return target(u.expression);
        if (ts.isBinaryExpression(u) && u.operatorToken.kind === ts.SyntaxKind.EqualsToken) return target(u.left);
        if (!ts.isObjectLiteralExpression(u)) return;
        for (const pr of u.properties) { if (pr.name && ts.isComputedPropertyName(pr.name)) add(pr); if (ts.isPropertyAssignment(pr)) target(pr.initializer); }
      };
      if (ts.isBinaryExpression(n) && n.operatorToken.kind === ts.SyntaxKind.EqualsToken) target(n.left);
      if ((ts.isForOfStatement(n) || ts.isForInStatement(n)) && !ts.isVariableDeclarationList(n.initializer)) target(n.initializer);
      const REFLECT = /^(Reflect|getPrototypeOf|setPrototypeOf|__proto__|getOwnPropertyDescriptors?|defineProperty)$/;
      if (ts.isIdentifier(n) && REFLECT.test(n.text) && !(ts.isPropertyAssignment(n.parent) && n.parent.name === n) && !ts.isImportSpecifier(n.parent)) add(n);
      if (ts.isElementAccessExpression(n)) { FOLD = true; const k = staticText(n.argumentExpression); FOLD = false; if (k !== undefined && REFLECT.test(k)) add(n); }
    }
    // a name written as a string or computed key: obj['re' + 'quire'], { ['createRequire']: cr } = x, { 'getBuiltinModule': g } = process
    if (ts.isElementAccessExpression(n) && !inType(n)) { const k = staticText(n.argumentExpression); if (k !== undefined ? STRICT_NAMES.has(k) : ts.isIdentifier(n.expression) && ROOT_OBJECTS.has(n.expression.text)) add(n); }
    // destructuring the process / global roots, or reading them with a key that cannot be resolved, is how a loader member is picked without naming it
    if (ts.isVariableDeclaration(n) && n.initializer && ts.isObjectBindingPattern(n.name) && ts.isIdentifier(unwrap(n.initializer)) && ROOT_OBJECTS.has((unwrap(n.initializer) as ts.Identifier).text)) add(n);
    if (ts.isComputedPropertyName(n) && ts.isBindingElement(n.parent)) { const k = staticText(n.expression); if (k === undefined || STRICT_NAMES.has(k)) add(n); } else if (ts.isComputedPropertyName(n)) { const k = staticText(n.expression); if (k !== undefined && STRICT_NAMES.has(k)) add(n); }
    if ((ts.isStringLiteral(n) || ts.isNoSubstitutionTemplateLiteral(n)) && !inType(n)) {
      const p = n.parent;
      if ((ts.isImportSpecifier(p) || ts.isExportSpecifier(p)) && STRICT_NAMES.has(n.text)) add(n);
      if ((ts.isBindingElement(p) && p.propertyName === n) || (ts.isPropertyAssignment(p) && p.name === n) || (ts.isMethodDeclaration(p) && p.name === n)) { if (STRICT_NAMES.has(n.text)) add(n); }
      if (MODULE_BUILTIN.test(n.text) && !ts.isLiteralTypeNode(p)) add(n); // every mention of the module builtin: import, export-from, require, import(), a variable that holds it
    }
    if (ts.isCallExpression(n) && n.expression.kind === ts.SyntaxKind.ImportKeyword) { const t = n.arguments[0] ? staticText(n.arguments[0]) : undefined; if (!benignLiteral(t)) add(n); }
    ts.forEachChild(n, visit);
  };
  visit(sf);
  return [...new Set(out)].sort(); // one entry per distinct site statement
}

function collectConsts(sf: ts.SourceFile): Map<string, Set<string>> {
  const m = new Map<string, Set<string>>(); CONST_SETS = m; FOLD = true;
  const put = (k: string, v: string | undefined): void => { if (v === undefined) return; (m.get(k) ?? m.set(k, new Set()).get(k)!).add(v); };
  for (let pass = 0; pass < 3; pass++) {
    const visit = (n: ts.Node): void => {
      if (ts.isVariableDeclaration(n) && ts.isIdentifier(n.name) && n.initializer) put(n.name.text, staticText(n.initializer));
      if (ts.isBinaryExpression(n) && n.operatorToken.kind === ts.SyntaxKind.EqualsToken && ts.isIdentifier(n.left)) put(n.left.text, staticText(n.right));
      ts.forEachChild(n, visit);
    };
    visit(sf);
  }
  FOLD = false;
  return m;
}
export function analyzeSource(text: string, fileName: string): FileFacts {
  const sf = ts.createSourceFile(fileName, text, ts.ScriptTarget.Latest, true, /\.tsx$/.test(fileName) ? ts.ScriptKind.TSX : /\.jsx$/.test(fileName) ? ts.ScriptKind.JSX : /\.(m?js|cjs)$/.test(fileName) ? ts.ScriptKind.JS : ts.ScriptKind.TS);
  collectConsts(sf);
  const createNames = aliasesOf(sf, CREATE);
  const composeNames = aliasesOf(sf, COMPOSE);
  const facts: FileFacts = { ...moduleFacts(sf), createRefs: 0, composeRefs: 0, composeNonCallRefs: 0, createAliases: [...createNames].filter((x) => x !== CREATE), createCalls: [], composeCalls: [] };
  const visit = (n: ts.Node): void => {
    // every mention of the platform call by its own name, in any syntactic position (declaration, specifier, property, re-export, element access with a string)
    facts.createRefs += refsAt(n, CREATE);
    facts.composeRefs += refsAt(n, COMPOSE);
    if (isNonCallUse(n, COMPOSE, composeNames)) facts.composeNonCallRefs++;
    if (ts.isCallExpression(n)) {
      const c = callVia(n, CREATE, createNames);
      if (c) {
        const [, , third, fourth] = n.arguments;
        const f4 = fourth && unwrap(fourth);
        facts.createCalls.push({ argCount: c.argCount, via: c.via, enclosing: enclosingName(n), options: {}, optionsShape: 'none', optionProps: [], thirdArgText: third?.getText(sf), fourthArgCallee: f4 && ts.isCallExpression(f4) && ts.isIdentifier(f4.expression) ? f4.expression.text : undefined });
      }
      const k = callVia(n, COMPOSE, composeNames);
      if (k) {
        const third = n.arguments[2];
        const parent = n.parent;
        facts.composeCalls.push({ argCount: k.argCount, via: k.via, enclosing: enclosingName(n), options: optionsOf(third), optionsShape: !third ? 'none' : ts.isObjectLiteralExpression(third) ? 'literal' : 'other', optionProps: propsOf(third), firstArgOf: ts.isCallExpression(parent) && parent.arguments[0] === n ? parent.expression.getText(sf) : undefined });
      }
    }
    // a template literal can hold a script that is run (the crash qualification spawns one): its text is parsed as source too and its facts are merged. Plain strings and comments are never parsed.
    if ((ts.isNoSubstitutionTemplateLiteral(n) || ts.isTemplateExpression(n)) && n.getText(sf).length > 40 && /ServiceModule/.test(n.getText(sf))) {
      const inner = analyzeSource(n.getText(sf).slice(1, -1).replace(/\$\{[^}]*\}/g, '0'), `${fileName}#template`);
      facts.createRefs += inner.createRefs; facts.moduleViolations.push(...inner.moduleViolations); facts.opaqueEscapes.push(...inner.opaqueEscapes); facts.loaderSites.push(...inner.loaderSites); facts.opaqueElement.push(...inner.opaqueElement); facts.watchedMentions += inner.watchedMentions; facts.dynamicLoads += inner.dynamicLoads; facts.specImports.push(...inner.specImports); facts.composeRefs += inner.composeRefs; facts.composeNonCallRefs += inner.composeNonCallRefs; facts.createAliases.push(...inner.createAliases); facts.createCalls.push(...inner.createCalls); facts.composeCalls.push(...inner.composeCalls);
      return;
    }
    ts.forEachChild(n, visit);
  };
  visit(sf);
  return facts;
}

/** Every TypeScript and JavaScript file (.ts .cts .mts .tsx .mjs .cjs .js .jsx) under apps/api that can compose a service (src, test, scripts, test-two-service), without build output or dependencies. */
export function apiFiles(api: string, root = true, base = api): string[] {
  // build output is the `dist` directory of apps/api itself (and any node_modules); a `dist` folder under src is source input of the build and is scanned.
  // The Prisma client directories are generator output: gitignored (the guard spec asserts that and that no file in them is tracked), so no hand-written loader code can live there.
  const rel = relative(base, api).split('\\').join('/');
  if (GENERATED_DIRS.includes(rel)) return [];
  return readdirSync(api, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? (e.name === 'node_modules' || (root && e.name === 'dist') ? [] : apiFiles(join(api, e.name), false, base)) : /\.(ts|cts|mts|tsx|mjs|cjs|js|jsx)$/.test(e.name) ? [join(api, e.name)] : []));
}
export const GENERATED_DIRS = ['src/prisma/generated', 'src/prisma/generated-split'];

/** The files a pinned opaque loader imports (depth 1, any quote style, import / export-from / import() / require / import-equals / side-effect import), hashed. */
export function loaderInputs(api: string, rel: string): Record<string, string> {
  const text = readFileSync(join(api, rel), 'utf8');
  const sha = (t: string) => createHash('sha1').update(t.replace(/\s+/g, ' ')).digest('hex').slice(0, 10);
  const dep: Record<string, string> = {};
  for (const m of text.matchAll(/(?:\bfrom\s*|\bimport\s*\(\s*|\brequire\s*\(\s*|\bimport\s+)(['"`])(\.[^'"`]*)\1/g)) {
    for (const ext of ['', '.ts', '/index.ts', '.mjs', '.js', '.cjs', '.json']) { const full = join(api, rel, '..', m[2] + ext); if (existsSync(full) && !relative(api, full).startsWith('..') && /\.[a-z]+$/.test(full)) { dep[relative(api, full)] = sha(readFileSync(full, 'utf8')); break; } }
  }
  return dep;
}
