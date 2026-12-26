import ts from 'typescript';
import { readdirSync } from 'node:fs';
import { join } from 'node:path';

/**
 * Syntax-tree facts about how a source file reaches `createServiceModule` (the platform call) and `composeServiceModule` (the one helper of service-bootstrap.ts). Used by the compose guard spec.
 * Resolved syntactically per file (no type checker): import specifiers with an alias, namespace and property access, destructured require / dynamic import, element access with a string, variable
 * aliases, re-exports. Comments and string contents are never seen. A name built at run time (`sp['create' + 'ServiceModule']`) is out of reach of any static check: the call count in
 * service-bootstrap.ts and the absence of the identifier everywhere else are the guard, not a proof against deliberate obfuscation.
 */
export interface CallFacts { argCount: number; enclosing: string; options: Record<string, 'true' | 'false' | 'other'>; optionsShape: 'none' | 'literal' | 'other'; thirdArgText?: string; fourthArgCallee?: string; via: 'call' | 'call-method' | 'apply' | 'reflect-apply'; firstArgOf?: string }
export interface FileFacts { createRefs: number; createCalls: CallFacts[]; composeCalls: CallFacts[] }

const CREATE = 'createServiceModule';
const COMPOSE = 'composeServiceModule';

/** Strips parentheses, non-null assertions and every type-level wrapper (as, satisfies, <T>x) so `(f as any)(...)` and `f!(...)` are the same call as `f(...)`. */
const unwrap = (e: ts.Expression): ts.Expression => {
  let c = e;
  while (ts.isParenthesizedExpression(c) || ts.isNonNullExpression(c) || ts.isAsExpression(c) || ts.isSatisfiesExpression(c) || ts.isTypeAssertionExpression(c)) c = c.expression;
  return c;
};

const isNamed = (n: ts.Node | undefined, name: string): boolean => !!n && ((ts.isIdentifier(n) && n.text === name) || (ts.isStringLiteral(n) && n.text === name));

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
    else if (ts.isShorthandPropertyAssignment(p)) out[p.name.text] = 'other';
    else if (ts.isSpreadAssignment(p)) out['...'] = 'other';
    else if (p.name && !ts.isIdentifier(p.name) && !ts.isStringLiteral(p.name)) out['[computed]'] = 'other';
  }
  return out;
};

export function analyzeSource(text: string, fileName: string): FileFacts {
  const sf = ts.createSourceFile(fileName, text, ts.ScriptTarget.Latest, true, /\.tsx$/.test(fileName) ? ts.ScriptKind.TSX : /\.jsx$/.test(fileName) ? ts.ScriptKind.JSX : /\.(m?js|cjs)$/.test(fileName) ? ts.ScriptKind.JS : ts.ScriptKind.TS);
  const createNames = aliasesOf(sf, CREATE);
  const composeNames = aliasesOf(sf, COMPOSE);
  const facts: FileFacts = { createRefs: 0, createCalls: [], composeCalls: [] };
  const visit = (n: ts.Node): void => {
    // every mention of the platform call by its own name, in any syntactic position (declaration, specifier, property, re-export, element access with a string)
    if (ts.isIdentifier(n) && n.text === CREATE) facts.createRefs++;
    else if (ts.isElementAccessExpression(n) && isNamed(n.argumentExpression, CREATE)) facts.createRefs++;
    if (ts.isCallExpression(n)) {
      const c = callVia(n, CREATE, createNames);
      if (c) {
        const [, , third, fourth] = n.arguments;
        const f4 = fourth && unwrap(fourth);
        facts.createCalls.push({ argCount: c.argCount, via: c.via, enclosing: enclosingName(n), options: {}, optionsShape: 'none', thirdArgText: third?.getText(sf), fourthArgCallee: f4 && ts.isCallExpression(f4) && ts.isIdentifier(f4.expression) ? f4.expression.text : undefined });
      }
      const k = callVia(n, COMPOSE, composeNames);
      if (k) {
        const third = n.arguments[2];
        const parent = n.parent;
        facts.composeCalls.push({ argCount: k.argCount, via: k.via, enclosing: enclosingName(n), options: optionsOf(third), optionsShape: !third ? 'none' : ts.isObjectLiteralExpression(unwrap(third)) ? 'literal' : 'other', firstArgOf: ts.isCallExpression(parent) && parent.arguments[0] === n ? parent.expression.getText(sf) : undefined });
      }
    }
    // a template literal can hold a script that is run (the crash qualification spawns one): its text is parsed as source too and its facts are merged. Plain strings and comments are never parsed.
    if ((ts.isNoSubstitutionTemplateLiteral(n) || ts.isTemplateExpression(n)) && n.getText(sf).length > 40 && /ServiceModule/.test(n.getText(sf))) {
      const inner = analyzeSource(n.getText(sf).slice(1, -1).replace(/\$\{[^}]*\}/g, '0'), `${fileName}#template`);
      facts.createRefs += inner.createRefs; facts.createCalls.push(...inner.createCalls); facts.composeCalls.push(...inner.composeCalls);
      return;
    }
    ts.forEachChild(n, visit);
  };
  visit(sf);
  return facts;
}

/** Every TypeScript and JavaScript file (.ts .cts .mts .tsx .mjs .cjs .js .jsx) under apps/api that can compose a service (src, test, scripts, test-two-service), without build output or dependencies. */
export function apiFiles(api: string, skip: readonly string[] = ['node_modules', 'dist']): string[] {
  return readdirSync(api, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? (skip.includes(e.name) ? [] : apiFiles(join(api, e.name), skip)) : /\.(ts|cts|mts|tsx|mjs|cjs|js|jsx)$/.test(e.name) && !/\.d\.[cm]?ts$/.test(e.name) ? [join(api, e.name)] : []));
}
