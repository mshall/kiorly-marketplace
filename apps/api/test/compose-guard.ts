import ts from 'typescript';
import { readdirSync } from 'node:fs';
import { join } from 'node:path';

/**
 * Syntax-tree facts about how a source file reaches `createServiceModule` (the platform call) and `composeServiceModule` (the one helper of service-bootstrap.ts). Used by the compose guard spec.
 * Resolved syntactically per file (no type checker): import specifiers with an alias, namespace and property access, destructured require / dynamic import, element access with a string, variable
 * aliases, re-exports. Comments and string contents are never seen. A name built at run time (`sp['create' + 'ServiceModule']`) is out of reach of any static check: the call count in
 * service-bootstrap.ts and the absence of the identifier everywhere else are the guard, not a proof against deliberate obfuscation.
 */
export interface CallFacts { argCount: number; enclosing: string; options: Record<string, 'true' | 'false' | 'other'>; thirdArgText?: string; fourthArgCallee?: string }
export interface FileFacts { createRefs: number; createCalls: CallFacts[]; composeCalls: CallFacts[] }

const CREATE = 'createServiceModule';
const COMPOSE = 'composeServiceModule';

const isNamed = (n: ts.Node | undefined, name: string): boolean => !!n && ((ts.isIdentifier(n) && n.text === name) || (ts.isStringLiteral(n) && n.text === name));

/** Names (local bindings) under which `target` is reachable in this file: the name itself plus every alias made by import, destructuring or assignment. */
function aliasesOf(sf: ts.SourceFile, target: string): Set<string> {
  const names = new Set<string>([target]);
  let grew = true;
  const refersTo = (e: ts.Expression | undefined): boolean => {
    if (!e) return false;
    if (ts.isIdentifier(e)) return names.has(e.text);
    if (ts.isPropertyAccessExpression(e)) return e.name.text === target;
    if (ts.isElementAccessExpression(e)) return isNamed(e.argumentExpression, target);
    if (ts.isParenthesizedExpression(e) || ts.isNonNullExpression(e) || ts.isAsExpression(e)) return refersTo(e.expression as ts.Expression);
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

const calleeIs = (callee: ts.Expression, target: string, names: Set<string>): boolean => {
  let c = callee;
  while (ts.isParenthesizedExpression(c) || ts.isNonNullExpression(c)) c = c.expression;
  if (ts.isIdentifier(c)) return names.has(c.text);
  if (ts.isPropertyAccessExpression(c)) return c.name.text === target;
  if (ts.isElementAccessExpression(c)) return isNamed(c.argumentExpression, target);
  return false;
};

const optionsOf = (arg: ts.Expression | undefined): Record<string, 'true' | 'false' | 'other'> => {
  const out: Record<string, 'true' | 'false' | 'other'> = {};
  if (!arg || !ts.isObjectLiteralExpression(arg)) return out;
  for (const p of arg.properties) {
    if (ts.isPropertyAssignment(p) && (ts.isIdentifier(p.name) || ts.isStringLiteral(p.name))) out[p.name.text] = p.initializer.kind === ts.SyntaxKind.TrueKeyword ? 'true' : p.initializer.kind === ts.SyntaxKind.FalseKeyword ? 'false' : 'other';
    else if (ts.isShorthandPropertyAssignment(p)) out[p.name.text] = 'other';
  }
  return out;
};

export function analyzeSource(text: string, fileName: string): FileFacts {
  const sf = ts.createSourceFile(fileName, text, ts.ScriptTarget.Latest, true, fileName.endsWith('.js') || fileName.endsWith('.mjs') ? ts.ScriptKind.JS : ts.ScriptKind.TS);
  const createNames = aliasesOf(sf, CREATE);
  const composeNames = aliasesOf(sf, COMPOSE);
  const facts: FileFacts = { createRefs: 0, createCalls: [], composeCalls: [] };
  const visit = (n: ts.Node): void => {
    // every mention of the platform call by its own name, in any syntactic position (declaration, specifier, property, re-export, element access with a string)
    if (ts.isIdentifier(n) && n.text === CREATE) facts.createRefs++;
    else if (ts.isElementAccessExpression(n) && isNamed(n.argumentExpression, CREATE)) facts.createRefs++;
    if (ts.isCallExpression(n)) {
      if (calleeIs(n.expression, CREATE, createNames)) {
        const [, , third, fourth] = n.arguments;
        facts.createCalls.push({ argCount: n.arguments.length, enclosing: enclosingName(n), options: {}, thirdArgText: third?.getText(sf), fourthArgCallee: fourth && ts.isCallExpression(fourth) && ts.isIdentifier(fourth.expression) ? fourth.expression.text : undefined });
      }
      if (calleeIs(n.expression, COMPOSE, composeNames)) facts.composeCalls.push({ argCount: n.arguments.length, enclosing: enclosingName(n), options: optionsOf(n.arguments[2]) });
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

/** Every .ts / .mjs / .js file under apps/api that can compose a service (src, test, scripts, test-two-service), without build output or dependencies. */
export function apiFiles(api: string, skip: readonly string[] = ['node_modules', 'dist', 'openapi', 'gen']): string[] {
  return readdirSync(api, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? (skip.includes(e.name) ? [] : apiFiles(join(api, e.name), skip)) : /\.(ts|mjs|js)$/.test(e.name) && !e.name.endsWith('.d.ts') ? [join(api, e.name)] : []));
}
