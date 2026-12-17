// Shared AST + filesystem helpers for the feature-inventory generator (Workstream B). Read-only: never writes to product code.
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import vm from "node:vm";

export const REPO = path.resolve(new URL("../../..", import.meta.url).pathname);
const require = createRequire(path.join(REPO, "package.json"));
export const ts = require("typescript");

export const rel = (p) => path.relative(REPO, p).split(path.sep).join("/");
export const read = (p) => fs.readFileSync(p, "utf8");
export const exists = (p) => fs.existsSync(p);

export function walk(dir, filter = () => true, out = []) {
  if (!fs.existsSync(dir)) return out;
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (e.name === "node_modules" || e.name === "dist" || e.name === ".git" || e.name === "generated") continue;
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, filter, out); else if (filter(p)) out.push(p);
  }
  return out;
}

const cache = new Map();
export function parse(file) {
  if (cache.has(file)) return cache.get(file);
  const text = read(file);
  const sf = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, file.endsWith("x") ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
  const r = { sf, text };
  cache.set(file, r);
  return r;
}

export function visit(node, fn) {
  const go = (n) => { if (fn(n) === false) return; ts.forEachChild(n, go); };
  go(node);
}
export const lineOf = (sf, node) => sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1;
export const textOf = (sf, node) => node.getText(sf);

/** Evaluate a string-ish expression (literal, template, +, identifier const). Unknown pieces become `{p}`. */
export function evalStr(node, consts = new Map()) {
  if (!node) return null;
  if (ts.isStringLiteralLike(node)) return node.text;
  if (ts.isNoSubstitutionTemplateLiteral(node)) return node.text;
  if (ts.isTemplateExpression(node)) {
    let s = node.head.text;
    for (const sp of node.templateSpans) { s += (evalStr(sp.expression, consts) ?? "{p}") + sp.literal.text; }
    return s;
  }
  if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.PlusToken) {
    const a = evalStr(node.left, consts), b = evalStr(node.right, consts);
    if (a === null && b === null) return null;
    return (a ?? "{p}") + (b ?? "{p}");
  }
  if (ts.isIdentifier(node)) return consts.has(node.text) ? consts.get(node.text) : null;
  if (ts.isParenthesizedExpression(node) || ts.isAsExpression(node) || ts.isNonNullExpression(node)) return evalStr(node.expression, consts);
  if (ts.isConditionalExpression(node)) return evalStr(node.whenTrue, consts);
  return null;
}

export function fileConsts(sf) {
  const m = new Map();
  for (const st of sf.statements) {
    if (!ts.isVariableStatement(st)) continue;
    for (const d of st.declarationList.declarations) {
      if (ts.isIdentifier(d.name) && d.initializer) { const v = evalStr(d.initializer, m); if (v !== null && !v.includes("{p}") ) m.set(d.name.text, v); else if (v !== null && /^\//.test(v)) m.set(d.name.text, v); }
    }
  }
  return m;
}

/** Transpile + evaluate a small, dependency-light TS module (roleAccess, workspaces, financeScopes). */
export function loadTsModule(file, resolver = () => null) {
  const { text } = parse(file);
  const out = ts.transpileModule(text, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
  const mod = { exports: {} };
  const req = (id) => { const r = resolver(id, file); if (r) return r; throw new Error(`cannot resolve ${id} from ${file}`); };
  vm.runInNewContext(out, { module: mod, exports: mod.exports, require: req, console, import_meta: {} });
  return mod.exports;
}

/** Resolve an import specifier of the ops app to a file path (alias @ -> apps/ops/src). */
export function resolveOpsImport(spec, fromFile, opsSrc) {
  let base;
  if (spec.startsWith("@/")) base = path.join(opsSrc, spec.slice(2));
  else if (spec.startsWith(".")) base = path.resolve(path.dirname(fromFile), spec);
  else return null;
  for (const c of [base + ".tsx", base + ".ts", path.join(base, "index.tsx"), path.join(base, "index.ts"), base]) if (fs.existsSync(c) && fs.statSync(c).isFile()) return c;
  return null;
}

export const normPath = (p) => (p || "").split("?")[0].replace(/([^/{])\$\{[^}]*\}$/, "$1").replace(/\$\{[^}]*\}/g, "{p}").replace(/([^/}])\{p\}$/, "$1").replace(/\{[^}/]*\}/g, "{p}").replace(/:[A-Za-z_][A-Za-z0-9_]*/g, "{p}").replace(/\/+$/, "").replace(/\/+/g, "/");
export const sigOf = (method, p) => `${method.toUpperCase()} ${normPath(p).replace(/\{p\}/g, "*")}`;
