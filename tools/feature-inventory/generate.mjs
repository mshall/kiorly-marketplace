#!/usr/bin/env node
/**
 * Feature inventory generator (Workstream B, product-quality recovery).
 * Reads the REAL implementation (ops SPA source, role/workspace tables, API controllers + OpenAPI + admin route inventory, flag catalogue, jobs, i18n)
 * and writes Docs/recovery/feature-inventory.json. Read-only on product code. Re-run: `node tools/feature-inventory/generate.mjs`.
 * All detections are STATIC: findings are CANDIDATES until reproduced by the crawl (apps/ops/e2e/recovery) or by hand. Heuristic ones say so.
 */
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { REPO, ts, rel, read, exists, walk, parse, visit, lineOf, textOf, evalStr, fileConsts, loadTsModule, resolveOpsImport, normPath, sigOf } from "./lib/ast.mjs";

const OPS = path.join(REPO, "apps/ops");
const SRC = path.join(OPS, "src");
const API = path.join(REPO, "apps/api");
const OUT = path.join(REPO, "Docs/recovery/feature-inventory.json");
const git = (...a) => { try { return execFileSync("git", a, { cwd: REPO, encoding: "utf8" }).trim(); } catch { return ""; } };

const findings = [];
let fseq = 0;
const finding = (type, severity, title, detail = {}) => { findings.push({ id: `INV-${String(++fseq).padStart(3, "0")}`, type, severity, title, evidence: "STATIC_CANDIDATE", ...detail }); };

// ---------------------------------------------------------------------------------------------------------------- roles / workspaces (evaluated from the real tables)
const financeScopes = loadTsModule(path.join(SRC, "lib/financeScopes.ts"));
const roleAccess = loadTsModule(path.join(SRC, "lib/roleAccess.ts"), (id) => (id === "./financeScopes" ? financeScopes : null));
const workspaces = loadTsModule(path.join(SRC, "lib/workspaces.ts"));
const { CONSOLE_ROLES, canOpen, rolesAllowedFor, DASHBOARDS_BY_ROLE } = roleAccess;
const { workspaceForOpsPath, canAccessWorkspace, entryPathForRoles, ROLE_PRODUCT_SCOPE } = workspaces;
const WS = ["global", "marketplace", "business"];

// ---------------------------------------------------------------------------------------------------------------- routes
function parseRoutes() {
  const file = path.join(SRC, "App.tsx");
  const { sf } = parse(file);
  // lazy component name -> file
  const lazyMap = new Map();
  visit(sf, (n) => {
    if (ts.isVariableDeclaration(n) && n.initializer && ts.isCallExpression(n.initializer) && n.initializer.expression.getText(sf) === "lazy") {
      let spec = null, named = null;
      visit(n.initializer, (m) => {
        if (ts.isCallExpression(m) && m.expression.kind === ts.SyntaxKind.ImportKeyword && ts.isStringLiteralLike(m.arguments[0])) spec = m.arguments[0].text;
        if (ts.isPropertyAccessExpression(m) && m.expression.getText(sf) === "m") named = m.name.text;
      });
      if (spec) lazyMap.set(n.name.text, { file: resolveOpsImport(spec, file, SRC), exportName: named ?? "default" });
    }
  });
  // statically imported page components (SimplePages, AuthCallbackPage, ...)
  for (const st of sf.statements) if (ts.isImportDeclaration(st) && ts.isStringLiteral(st.moduleSpecifier) && st.importClause) {
    const r = resolveOpsImport(st.moduleSpecifier.text, file, SRC); if (!r || !/\/pages\//.test(r)) continue;
    const c = st.importClause; if (c.name) lazyMap.set(c.name.text, { file: r, exportName: "default" });
    if (c.namedBindings && ts.isNamedImports(c.namedBindings)) for (const e of c.namedBindings.elements) lazyMap.set(e.name.text, { file: r, exportName: (e.propertyName ?? e.name).text });
  }
  const routes = [];
  const walkJsx = (node, prefix, layoutChain) => {
    const kids = (node.children ?? []).filter((c) => ts.isJsxElement(c) || ts.isJsxSelfClosingElement(c));
    for (const k of kids) {
      const open = ts.isJsxElement(k) ? k.openingElement : k;
      const tag = open.tagName.getText(sf);
      if (tag !== "Route") { if (ts.isJsxElement(k)) walkJsx(k, prefix, layoutChain); continue; }
      const attrs = {};
      for (const a of open.attributes.properties) if (ts.isJsxAttribute(a)) attrs[a.name.text] = a.initializer && ts.isStringLiteral(a.initializer) ? a.initializer.text : a.initializer?.getText(sf);
      const elemText = attrs.element ?? "";
      const comp = /<\s*([A-Za-z0-9_]+)/.exec(elemText)?.[1] ?? null;
      const isIndex = "index" in attrs || (open.attributes.properties.some((a) => ts.isJsxAttribute(a) && a.name.text === "index"));
      const seg = attrs.path ?? "";
      const full = ("/" + [prefix, seg].filter(Boolean).join("/")).replace(/\/+/g, "/").replace(/\/$/, "") || "/";
      const hasKids = ts.isJsxElement(k);
      const redirect = /Navigate\s+to="([^"]+)"/.exec(elemText)?.[1] ?? null;
      const isLayoutRoute = hasKids && !seg ? true : hasKids;
      routes.push({ path: isIndex ? (prefix ? "/" + prefix.replace(/^\/+/, "") : "/") : full, rawPath: seg, index: isIndex, component: comp, redirect, hasChildren: hasKids, parent: layoutChain.at(-1) ?? null, line: lineOf(sf, k), file: comp && lazyMap.get(comp)?.file ? rel(lazyMap.get(comp).file) : null, lazyExport: comp && lazyMap.get(comp)?.exportName });
      if (hasKids) walkJsx(k, seg ? [prefix, seg].filter(Boolean).join("/") : prefix, [...layoutChain, full]);
    }
  };
  visit(sf, (n) => { if (ts.isJsxElement(n) && n.openingElement.tagName.getText(sf) === "Routes") { walkJsx(n, "", []); return false; } });
  return { routes, lazyMap };
}
const { routes: ROUTES_RAW } = parseRoutes();
const ROUTES = ROUTES_RAW.filter((r) => !(r.hasChildren && !r.component)); // pure wrappers (the RequireOps layout route) are not features
const routePatternMatches = (pattern, concrete) => {
  const a = pattern.split("/").filter(Boolean), b = concrete.split("/").filter(Boolean);
  if (pattern === "*") return true;
  if (a.length !== b.length) return false;
  return a.every((s, i) => s.startsWith(":") || s === b[i]);
};
const concreteRoutes = ROUTES.filter((r) => r.path !== "*" && r.rawPath !== "*" && !r.redirect && r.component);
const routeExists = (p) => concreteRoutes.some((r) => routePatternMatches(r.path, p.split("?")[0].split("#")[0].replace(/\/+$/, "") || "/"));
const catchAll = ROUTES_RAW.find((r) => r.rawPath === "*");

// ---------------------------------------------------------------------------------------------------------------- navigation
function parseNav() {
  const file = path.join(SRC, "components/OpsLayout.tsx");
  const { sf } = parse(file);
  const items = []; const groups = {};
  visit(sf, (n) => {
    if (ts.isVariableDeclaration(n) && ts.isIdentifier(n.name)) {
      if (n.name.text === "NAV") {
        const arr = ts.isAsExpression(n.initializer) ? n.initializer.expression : n.initializer;
        for (const el of arr.elements) {
          if (!ts.isObjectLiteralExpression(el)) continue;
          const o = {}; for (const p of el.properties) if (ts.isPropertyAssignment(p)) o[p.name.getText(sf)] = ts.isStringLiteral(p.initializer) ? p.initializer.text : p.initializer.getText(sf);
          items.push({ to: o.to, key: o.key, icon: o.icon, line: lineOf(sf, el) });
        }
      }
      if (n.name.text === "NAV_GROUP" && ts.isObjectLiteralExpression(n.initializer)) for (const p of n.initializer.properties) if (ts.isPropertyAssignment(p)) groups[p.name.getText(sf).replace(/["']/g, "")] = p.initializer.getText(sf).replace(/["']/g, "");
    }
  });
  return { items: items.map((i) => ({ ...i, group: groups[i.key] ?? "More" })), groups };
}
const NAV = parseNav();

function parseGrowthSections() {
  const file = path.join(SRC, "components/growth/sections.ts");
  const { sf } = parse(file); const out = [];
  visit(sf, (n) => {
    if (ts.isVariableDeclaration(n) && n.name.getText(sf) === "GROWTH_SECTIONS") {
      const arr = ts.isAsExpression(n.initializer) ? n.initializer.expression : n.initializer;
      for (const el of arr.elements ?? []) { const o = {}; for (const p of el.properties ?? []) if (ts.isPropertyAssignment(p)) o[p.name.getText(sf)] = ts.isStringLiteral(p.initializer) ? p.initializer.text : p.initializer.getText(sf); out.push({ key: o.key, to: o.to, status: o.status, phase: o.phase, pkg: o.pkg }); }
    }
  });
  return out;
}
const GROWTH = parseGrowthSections();

// ---------------------------------------------------------------------------------------------------------------- i18n (static en/ar key sets, merged exactly like src/i18n/index.ts)
function flatten(obj, prefix = "", out = new Map()) {
  for (const [k, v] of Object.entries(obj ?? {})) {
    const p = prefix ? `${prefix}.${k}` : k;
    if (v && typeof v === "object" && !Array.isArray(v)) flatten(v, p, out); else out.set(p, v);
  }
  return out;
}
function loadI18n() {
  const dir = path.join(SRC, "i18n");
  const en = new Map(), ar = new Map(); const namespaces = [];
  const add = (target, m) => { for (const [k, v] of m) if (!target.has(k)) target.set(k, v); };
  const enBase = JSON.parse(read(path.join(dir, "locales/en.json"))), arBase = JSON.parse(read(path.join(dir, "locales/ar.json")));
  add(en, flatten(enBase)); add(ar, flatten(arBase));
  namespaces.push({ ns: "locales/en.json+ar.json", keys: flatten(enBase).size, arKeys: flatten(arBase).size });
  for (const f of fs.readdirSync(dir).filter((x) => x.endsWith(".json")).sort()) {
    const j = JSON.parse(read(path.join(dir, f)));
    if (j.en || j.ar) { const e = flatten(j.en ?? {}), a = flatten(j.ar ?? {}); add(en, e); add(ar, a); namespaces.push({ ns: f.replace(/\.json$/, ""), keys: e.size, arKeys: a.size }); }
    else namespaces.push({ ns: f.replace(/\.json$/, ""), keys: flatten(j).size, note: "no {en,ar} wrapper (not merged by index.ts)" });
  }
  const loc = (l) => { const d = path.join(dir, l); return fs.existsSync(d) ? fs.readdirSync(d).filter((x) => x.endsWith(".json")).map((f) => ({ f, tree: flatten(JSON.parse(read(path.join(d, f)))) })) : []; };
  const fr = new Map(), es = new Map(); for (const x of loc("fr")) add(fr, x.tree); for (const x of loc("es")) add(es, x.tree);
  return { en, ar, fr, es, namespaces };
}
const I18N = loadI18n();
const pluralBase = (k) => k.replace(/_(zero|one|two|few|many|other)$/, "");
const hasKey = (m, k) => m.has(k) || [...["_one", "_other", "_zero", "_two", "_few", "_many"]].some((s) => m.has(k + s));

// ---------------------------------------------------------------------------------------------------------------- API: backend operations
function backendOps() {
  const ops = new Map(); // sig -> {...}
  const oa = JSON.parse(read(path.join(API, "openapi/kiorex-api.v1.openapi.json")));
  for (const [p, item] of Object.entries(oa.paths)) for (const [m, op] of Object.entries(item)) {
    if (!["get", "post", "put", "patch", "delete"].includes(m)) continue;
    const bare = p.replace(/^\/api\/v1/, "");
    ops.set(sigOf(m, bare), { method: m.toUpperCase(), path: bare, operationId: op.operationId, tag: (op.tags ?? [])[0] ?? null, summary: op.summary ?? null, sources: ["openapi"] });
  }
  // controllers (AST): catches routes the committed OpenAPI lacks (stale spec) and gives guard decorators
  const controllers = walk(path.join(API, "src"), (p) => p.endsWith(".ts") && !p.endsWith(".spec.ts") && !p.endsWith(".d.ts"));
  let ctrlCount = 0;
  for (const f of controllers) {
    const text = read(f); if (!text.includes("@Controller(")) continue;
    const { sf } = parse(f);
    visit(sf, (n) => {
      if (!ts.isClassDeclaration(n)) return;
      const decs = ts.getDecorators ? ts.getDecorators(n) ?? [] : [];
      const cd = decs.find((d) => ts.isCallExpression(d.expression) && d.expression.expression.getText(sf) === "Controller");
      if (!cd) return;
      ctrlCount++;
      const arg = cd.expression.arguments[0];
      let prefix = arg ? (ts.isStringLiteralLike(arg) ? arg.text : ts.isObjectLiteralExpression(arg) ? (arg.properties.find((p) => p.name?.getText(sf) === "path")?.initializer?.text ?? "") : evalStr(arg) ?? "") : "";
      const classDecs = decs.map((d) => d.expression.getText(sf).slice(0, 80));
      for (const m of n.members) {
        if (!ts.isMethodDeclaration(m)) continue;
        const md = ts.getDecorators(m) ?? [];
        for (const d of md) {
          if (!ts.isCallExpression(d.expression)) continue;
          const name = d.expression.expression.getText(sf);
          if (!["Get", "Post", "Put", "Patch", "Delete"].includes(name)) continue;
          const a0 = d.expression.arguments[0];
          const sub = a0 ? (evalStr(a0) ?? "") : "";
          const full = "/" + [prefix, sub].filter(Boolean).join("/").replace(/\/+/g, "/");
          const sig = sigOf(name, full.replace(/^\/api\/v1/, ""));
          const guards = [...md, ...[]].map((x) => x.expression.getText(sf).split("(")[0]).filter((x) => !["Get", "Post", "Put", "Patch", "Delete", "ApiOkResponse", "ApiCreatedResponse", "ApiOperation", "ApiTags", "ApiBody", "ApiResponse", "ApiParam", "ApiQuery", "HttpCode"].includes(x));
          const ex = ops.get(sig);
          const rec = { method: name.toUpperCase(), path: full, controller: n.name?.text, handler: m.name.getText(sf), file: rel(f), line: lineOf(sf, m), decorators: [...new Set([...classDecs.map((x) => x.split("(")[0]), ...guards])] };
          if (ex) { Object.assign(ex, { controller: rec.controller, handler: rec.handler, file: rec.file, line: rec.line, decorators: rec.decorators }); ex.sources.push("controller"); }
          else ops.set(sig, { ...rec, operationId: null, tag: null, summary: null, sources: ["controller"] });
        }
      }
    });
  }
  return { ops, ctrlCount };
}
const BACKEND = backendOps();
const adminInv = JSON.parse(read(path.join(REPO, "Docs/CONTROL_CENTER_ADMIN_ROUTE_INVENTORY.json")));
const invByRoute = new Map(); for (const r of adminInv.routes) invByRoute.set(sigOf(r.method, "/" + r.route), r);
for (const [sig, op] of BACKEND.ops) { const c = invByRoute.get(sig); if (c) op.adminClass = { class: c.class, workspace: c.workspace, productScope: c.productScope, dataSensitivity: c.dataSensitivity, mfaStepUpHint: c.mfaStepUpHint }; }
const backendBySig = BACKEND.ops;
const backendMatch = (method, p) => {
  const sig = sigOf(method, p);
  if (backendBySig.has(sig)) return sig;
  // wildcard-tolerant: compare segment-wise where * on either side matches
  const a = sig.split(" ")[1].split("/").filter(Boolean);
  for (const [s] of backendBySig) { if (!s.startsWith(method.toUpperCase() + " ")) continue; const b = s.split(" ")[1].split("/").filter(Boolean); if (a.length === b.length && a.every((x, i) => x === "*" || b[i] === "*" || x === b[i])) return s; }
  return null;
};

// ---------------------------------------------------------------------------------------------------------------- frontend API client calls: export name -> [{method,path}]
function frontendApi() {
  const files = walk(SRC, (p) => /\.tsx?$/.test(p) && !p.endsWith(".d.ts") && !/\.test\./.test(p) && !/__tests__|\/test\//.test(p) && !/components\/ui\//.test(p) && !/api\/schema\.d/.test(p));
  const byFile = new Map(); const all = []; const unresolved = [];
  for (const f of files) {
    const { sf } = parse(f); const consts = fileConsts(sf); const perExport = new Map(); const loose = [];
    const record = (node, method, p) => {
      if (!p) return;
      p = p.replace(/^\/api\/v1(?=\/)/, "");
      let enc = node; let exp = null;
      while (enc) { if ((ts.isVariableDeclaration(enc) || ts.isFunctionDeclaration(enc)) && enc.name && ts.isIdentifier(enc.name)) { if (ts.isSourceFile(enc.parent?.parent?.parent ?? {}) || true) { exp = enc.name.text; if (enc.parent?.parent?.parent && ts.isSourceFile(enc.parent.parent.parent)) break; if (ts.isFunctionDeclaration(enc) && ts.isSourceFile(enc.parent)) break; } } enc = enc.parent; }
      const call = { method, path: p, file: rel(f), line: lineOf(sf, node) };
      all.push(call); if (exp) { if (!perExport.has(exp)) perExport.set(exp, []); perExport.get(exp).push(call); } else loose.push(call);
    };
    visit(sf, (n) => {
      if (!ts.isCallExpression(n)) return;
      const callee = n.expression.getText(sf);
      if (callee === "rawApi") { const m = evalStr(n.arguments[0], consts); const p = evalStr(n.arguments[1], consts); if (m && p) record(n, m, p); else unresolved.push(`${rel(f)}:${lineOf(sf, n)}`); }
      else if (callee === "rawText" || callee === "rawBlob") record(n, "GET", evalStr(n.arguments[0], consts));
      else if (/^(api|client|rawClient)\.(GET|POST|PUT|PATCH|DELETE)$/.test(callee)) record(n, callee.split(".")[1], evalStr(n.arguments[0], consts));
      else if (callee === "fetch" || callee === "globalThis.fetch") { const p = evalStr(n.arguments[0], consts); if (p && p.includes("/api/v1/")) record(n, "GET", p.slice(p.indexOf("/api/v1") + 7)); }
    });
    byFile.set(f, { perExport, loose, local: all.filter((c) => c.file === rel(f)) });
  }
  return { byFile, all, unresolved };
}
const FE_API = frontendApi();

// ---------------------------------------------------------------------------------------------------------------- per-file UI analysis
const INTERACTIVE = new Set(["Button", "button", "DropdownMenuItem", "MenuItem", "ContextMenuItem"]);
const TOGGLES = new Set(["Switch", "Checkbox"]);
const TRIGGERS = /(Trigger|Close|Action|Cancel)$/;
const PLACEHOLDER_RE = /\b(coming soon|lorem ipsum|not implemented|to be implemented|placeholder data|dummy|sample data|fake data|mock data|TODO|FIXME|TBD)\b/i;
const KIOREX_RE = /kiorex/i;

function analyzeFile(file) {
  const { sf, text } = parse(file);
  const a = { identicalBranches: [], buttons: 0, noHandlerButtons: [], noopHandlers: [], toggles: 0, noHandlerToggles: [], tabs: [], dialogs: 0, forms: 0, inputs: 0, searches: 0, exports: [], bulk: false, selects: 0, links: [], navigations: [], tKeys: [], tDynamic: [], placeholders: [], fakeStats: [], kiorex: [], flagLiterals: [], externalLinks: [], apiImports: [], imports: [], emptyCatch: 0 };
  const imports = [];
  for (const st of sf.statements) if (ts.isImportDeclaration(st) && ts.isStringLiteral(st.moduleSpecifier)) {
    const spec = st.moduleSpecifier.text; const names = [];
    const c = st.importClause; if (c) { if (c.name) names.push({ local: c.name.text, imported: "default" }); if (c.namedBindings && ts.isNamedImports(c.namedBindings)) for (const e of c.namedBindings.elements) names.push({ local: e.name.text, imported: (e.propertyName ?? e.name).text }); }
    imports.push({ spec, names });
  }
  a.imports = imports;
  const inside = (node, pred) => { for (let p = node.parent; p; p = p.parent) if (pred(p)) return true; return false; };
  const attrMap = (open) => { const m = {}; let spread = false; for (const p of open.attributes.properties) { if (ts.isJsxSpreadAttribute(p)) { spread = true; continue; } m[p.name.getText(sf)] = p.initializer ? (ts.isStringLiteral(p.initializer) ? p.initializer.text : p.initializer.getText(sf)) : "true"; } return { m, spread }; };
  const handlerIsNoop = (src) => /^\{\s*\(\s*\)\s*=>\s*(\{\s*\}|undefined|null|void 0)\s*\}$/.test(src.trim()) || /^\{\s*(noop|\(\)\s*=>\s*\{\s*\})\s*\}$/.test(src.trim());
  visit(sf, (n) => {
    // JSX
    if (ts.isJsxOpeningElement(n) || ts.isJsxSelfClosingElement(n)) {
      const tag = n.tagName.getText(sf); const { m, spread } = attrMap(n); const line = lineOf(sf, n);
      if (INTERACTIVE.has(tag)) {
        a.buttons++;
        const hasHandler = ["onClick", "onSelect", "onPointerDown", "onMouseDown"].some((h) => h in m) || m.type === '"submit"' || m.type === "submit" || "asChild" in m || "href" in m || "to" in m || spread;
        const wrapped = inside(n, (p) => ts.isJsxElement(p) && TRIGGERS.test(p.openingElement.tagName.getText(sf)));
        const formSubmit = !("type" in m) && inside(n, (p) => ts.isJsxElement(p) && p.openingElement.tagName.getText(sf) === "form"); // default type of <button>/<Button> in a form is submit
        if (!hasHandler && !wrapped && !formSubmit && !/disabled\b/.test(m.disabled ?? "") ) a.noHandlerButtons.push({ line, tag, label: (n.parent && ts.isJsxElement(n.parent) ? n.parent.children.map((c) => c.getText(sf)).join("").replace(/\s+/g, " ").trim().slice(0, 60) : "") });
        const hv = m.onClick ?? m.onSelect; if (hv && handlerIsNoop(hv)) a.noopHandlers.push({ line, tag, handler: hv.slice(0, 60) });
        if (hv && /coming soon|not implemented|not available yet|todo/i.test(hv)) a.noopHandlers.push({ line, tag, handler: hv.slice(0, 100), reason: "handler only announces unavailability" });
        const lbl = n.parent && ts.isJsxElement(n.parent) ? n.parent.getText(sf) : "";
        if (/export|csv|download/i.test(lbl.slice(0, 400)) || /export|csv|download/i.test(m["data-testid"] ?? "")) a.exports.push({ line, label: lbl.replace(/\s+/g, " ").slice(0, 60) });
      }
      if (TOGGLES.has(tag)) { a.toggles++; if (!("onCheckedChange" in m) && !("onChange" in m) && !("checked" in m) && !spread) a.noHandlerToggles.push({ line, tag }); }
      if (tag === "TabsTrigger" && m.value) a.tabs.push({ value: m.value.replace(/["{}']/g, ""), line });
      if (/^(Dialog|AlertDialog|Sheet|Drawer|Popover)$/.test(tag)) a.dialogs++;
      if (tag === "form") a.forms++;
      if (/^(Input|input|Textarea|textarea)$/.test(tag)) { a.inputs++; if (/search|q\b|filter/i.test(`${m.placeholder ?? ""} ${m["aria-label"] ?? ""} ${m.type ?? ""} ${m["data-testid"] ?? ""}`)) a.searches++; }
      if (/^(Select|select)$/.test(tag)) a.selects++;
      if (tag === "Checkbox" && inside(n, (p) => ts.isJsxElement(p) && /TableHead|th$/.test(p.openingElement.tagName.getText(sf)))) a.bulk = true;
      if (tag === "Link" || tag === "NavLink") { const to = m.to; if (to) a.links.push({ to: to.replace(/^["{`]|["}`]$/g, ""), line, dynamic: !/^"/.test(to) }); }
      if (tag === "a" && m.href) a.externalLinks.push({ href: m.href.replace(/^["{`]|["}`]$/g, ""), line });
      for (const [k, v] of Object.entries(m)) {
        if (/^(value|count|total|amount|delta)$/.test(k) && /^\{?\s*-?\d{2,}(\.\d+)?\s*\}?$/.test(v) && /^(Stat|Kpi|KPI|Tile|Metric|Card|StatCard|Counter|Pulse)/.test(tag)) a.fakeStats.push({ line, tag, prop: k, value: v });
      }
    }
    if (ts.isCallExpression(n)) {
      const callee = n.expression.getText(sf);
      if (callee === "t" || callee === "i18n.t" || callee === "tr") {
        const a0 = n.arguments[0]; const opts = n.arguments[1]; const hasDefault = !!opts && ts.isObjectLiteralExpression(opts) && opts.properties.some((p) => p.name?.getText(sf) === "defaultValue") || (!!opts && ts.isStringLiteralLike(opts));
        if (a0 && ts.isStringLiteralLike(a0)) a.tKeys.push({ key: a0.text, line: lineOf(sf, n), hasDefault });
        else if (a0 && (ts.isTemplateExpression(a0))) a.tDynamic.push({ template: evalStr(a0), line: lineOf(sf, n), hasDefault });
      }
      if (callee === "navigate" || callee === "go" || callee === "nav") { const p = evalStr(n.arguments[0]); if (p && p.startsWith("/")) a.navigations.push({ to: p, line: lineOf(sf, n) }); }
      if (callee === "Math.random") a.fakeStats.push({ line: lineOf(sf, n), tag: "Math.random()", prop: "", value: "" });
    }
    if (ts.isJsxAttribute(n) && n.name.getText(sf) === "to" && n.initializer) { /* Navigate/Link counted above */ }
    if (ts.isJsxSelfClosingElement(n) && n.tagName.getText(sf) === "Navigate") { const { m } = attrMap(n); if (m.to) a.navigations.push({ to: m.to.replace(/^["{`]|["}`]$/g, ""), line: lineOf(sf, n), redirect: true }); }
    if (ts.isCatchClause(n) && n.block.statements.length === 0) a.emptyCatch++;
    if (ts.isConditionalExpression(n) && ts.isStringLiteralLike(n.whenTrue) && ts.isStringLiteralLike(n.whenFalse) && n.whenTrue.text === n.whenFalse.text && n.whenTrue.text.length > 1) a.identicalBranches.push({ line: lineOf(sf, n), text: n.whenTrue.text, cond: n.condition.getText(sf).slice(0, 60) });
    if (ts.isStringLiteralLike(n) || ts.isNoSubstitutionTemplateLiteral(n)) {
      const t = n.text; const line = lineOf(sf, n);
      if (t.length < 400 && PLACEHOLDER_RE.test(t) && !/^\s*(import|\/\/)/.test(t)) a.placeholders.push({ line, text: t.slice(0, 100) });
      if (KIOREX_RE.test(t)) a.kiorex.push({ line, text: t.slice(0, 120), userVisible: !/^(kiorex-|kiorex_|@kiorex|[\w./:-]*kiorex[\w./:-]*$)/i.test(t) || / /.test(t) });
      if (ALL_FLAG_KEYS.has(t)) a.flagLiterals.push(t);
    }
    if (ts.isJsxText(n)) { const t = n.getText(sf).trim(); if (t && PLACEHOLDER_RE.test(t)) a.placeholders.push({ line: lineOf(sf, n), text: t.slice(0, 100) }); if (t && KIOREX_RE.test(t)) a.kiorex.push({ line: lineOf(sf, n), text: t.slice(0, 120), userVisible: true }); }
  });
  a.placeholders = a.placeholders.slice(0, 20);
  return a;
}

// ---------------------------------------------------------------------------------------------------------------- flags (catalogue loaded through ts-node so the real module is the source of truth)
function loadFlagCatalogue() {
  const helper = path.join(path.dirname(new URL(import.meta.url).pathname), "lib/dump-flags.cjs");
  try {
    const out = execFileSync(process.execPath, [path.join(REPO, "node_modules/ts-node/dist/bin.js"), "--transpile-only", "--project", path.join(API, "tsconfig.json"), helper], { cwd: API, encoding: "utf8", maxBuffer: 64 * 1024 * 1024, env: { ...process.env, TS_NODE_TRANSPILE_ONLY: "true" } });
    return JSON.parse(out);
  } catch (e) { console.error("flag catalogue load failed:", String(e.message).slice(0, 300)); return { flags: [], error: String(e.message).slice(0, 300) }; }
}
const FLAGS = loadFlagCatalogue();
const ALL_FLAG_KEYS = new Set(FLAGS.flags.map((f) => f.key));

function envSwitches() {
  const file = path.join(API, "src/common/config.ts"); const { sf } = parse(file); const out = [];
  visit(sf, (n) => {
    if (ts.isCallExpression(n) && ts.isIdentifier(n.expression) && ["bool", "env", "num"].includes(n.expression.text) && n.arguments[0] && ts.isStringLiteralLike(n.arguments[0])) {
      const name = n.arguments[0].text; if (/(_ENABLED|_MODE|JOBS)/.test(name)) out.push({ env: name, kind: n.expression.text, default: n.arguments[1]?.getText(sf), line: lineOf(sf, n) });
    }
  });
  return out;
}
const ENV_SWITCHES = envSwitches();

// ---------------------------------------------------------------------------------------------------------------- jobs / workers
function scanJobs() {
  const files = walk(path.join(API, "src"), (p) => p.endsWith(".ts") && !p.endsWith(".spec.ts") && !p.endsWith(".d.ts"));
  const jobs = [];
  for (const f of files) {
    const text = read(f);
    if (!/(@Cron\(|@Interval\(|setInterval\(|\.job\.ts$|JOBS_ENABLED|jobsEnabled)/.test(text) && !/job|worker|scheduler|ticker/i.test(path.basename(f))) continue;
    const { sf } = parse(f);
    const kinds = new Set(); const intervals = [];
    visit(sf, (n) => {
      if (ts.isDecorator(n) && ts.isCallExpression(n.expression)) { const nm = n.expression.expression.getText(sf); if (nm === "Cron" || nm === "Interval") { kinds.add(nm); intervals.push(`${nm}(${n.expression.arguments.map((x) => x.getText(sf)).join(",").slice(0, 60)})`); } }
      if (ts.isCallExpression(n) && n.expression.getText(sf) === "setInterval") { kinds.add("setInterval"); intervals.push(`setInterval(..., ${n.arguments[1]?.getText(sf).slice(0, 50)})`); }
    });
    const gated = /jobsEnabled|JOBS_ENABLED/.test(text);
    if (kinds.size || /\.job\.ts$/.test(f) || /worker|scheduler|ticker/i.test(path.basename(f))) {
      const cls = []; visit(sf, (n) => { if (ts.isClassDeclaration(n) && n.name) cls.push(n.name.text); });
      jobs.push({ file: rel(f), classes: cls.slice(0, 4), mechanisms: [...kinds], schedules: intervals.slice(0, 6), gatedByJobsEnabled: gated, flagKeys: [...new Set([...text.matchAll(/['"]([a-z0-9_]+(?:\.[a-z0-9_]+)+)['"]/g)].map((m) => m[1]).filter((k) => ALL_FLAG_KEYS.has(k)))] });
    }
  }
  return jobs;
}
const JOBS = scanJobs();

// ---------------------------------------------------------------------------------------------------------------- test references
function testIndex() {
  const files = [...walk(path.join(OPS, "e2e"), (p) => /\.(spec|test)\.tsx?$/.test(p)), ...walk(SRC, (p) => /\.test\.tsx?$/.test(p)), ...walk(path.join(API, "test"), (p) => /\.spec\.ts$/.test(p))];
  return files.map((f) => ({ file: rel(f), text: read(f) }));
}
const TESTS = testIndex();

// ---------------------------------------------------------------------------------------------------------------- closure of UI files per page
const analysisCache = new Map();
const analyze = (f) => { if (!analysisCache.has(f)) analysisCache.set(f, analyzeFile(f)); return analysisCache.get(f); };
function closure(entry) {
  const seen = new Set(); const stack = [entry];
  while (stack.length) {
    const f = stack.pop(); if (!f || seen.has(f)) continue;
    if (/\/components\/ui\//.test(f) || /\/api\//.test(f)) continue;
    seen.add(f);
    for (const imp of analyze(f).imports) { const r = resolveOpsImport(imp.spec, f, SRC); if (r && /\.(tsx|ts)$/.test(r) && !/\/(test|__tests__)\//.test(r) && /\/(pages|components|lib|hooks|brand)\//.test(r)) stack.push(r); }
  }
  return [...seen];
}
function apiCallsFor(files) {
  const calls = new Map();
  for (const f of files) { const info = FE_API.byFile.get(f); if (info && !/\/src\/api\//.test(f)) for (const c of info.local) calls.set(`${c.method} ${c.path}`, c); }
  for (const f of files) for (const imp of analyze(f).imports) {
    const r = resolveOpsImport(imp.spec, f, SRC); if (!r || !/\/src\/api\//.test(r)) continue;
    const info = FE_API.byFile.get(r); if (!info) continue;
    for (const nm of imp.names) { const hits = info.perExport.get(nm.imported); if (hits) for (const c of hits) calls.set(`${c.method} ${c.path}`, c); }
    // exported helper wrappers that call other helpers inside the same module are covered by module-level loose calls only when imported by name; keep it name-precise.
  }
  return [...calls.values()];
}

// ---------------------------------------------------------------------------------------------------------------- assemble features
const slug = (p) => p.replace(/^\//, "").replace(/[/:]+/g, ".").replace(/\.\./g, ".") || "root";
const navByTo = new Map(NAV.items.map((i) => [i.to, i]));
const growthByTo = new Map(GROWTH.map((g) => [g.to, g]));
const KIOREX_ALLOWED_TECH = /^(KIOREX_[A-Z_]+$|kiorex-ops|kiorex-web|kiorex-mobile|kiorex-api|@kiorex\/|x-kiorex-|kiorex\.admin)/i;

// link edges (to detect pages with no nav)
const linkTargets = new Map(); // route path -> [{fromFile, line}]
const noteLink = (to, from, line) => { const clean = to.split("?")[0].split("#")[0]; if (!clean.startsWith("/")) return; (linkTargets.get(clean) ?? linkTargets.set(clean, []).get(clean)).push({ file: rel(from), line }); };
const allUiFiles = walk(SRC, (p) => /\.(tsx|ts)$/.test(p) && !/\.test\./.test(p) && !/__tests__|\/test\//.test(p) && !/components\/ui\//.test(p));
for (const f of allUiFiles) { const an = analyze(f); for (const l of an.links) if (!l.dynamic) noteLink(l.to, f, l.line); for (const n of an.navigations) noteLink(n.to, f, n.line); }

const features = [];
const seenFeature = new Set();
for (const r of concreteRoutes) {
  const fp = r.path === "/" ? "/" : r.path;
  if (seenFeature.has(fp)) continue; seenFeature.add(fp);
  const sample = fp.replace(/:[A-Za-z]+/g, "sample-id");
  const ws = workspaceForOpsPath(sample) ?? null;
  const rolesAllowed = CONSOLE_ROLES.filter((role) => canOpen([role], sample) && (!ws || canAccessWorkspace([role], ws)));
  const rolesRule = rolesAllowedFor(sample);
  const nav = navByTo.get(fp) ?? null; const gs = growthByTo.get(fp) ?? null;
  const entry = r.file ? path.join(REPO, r.file) : null;
  const files = entry && exists(entry) ? closure(entry) : [];
  const per = files.map((f) => ({ f, a: analyze(f) }));
  const sum = (k) => per.reduce((s, p) => s + p.a[k], 0);
  const cat = (k) => per.flatMap((p) => p.a[k].map((x) => ({ ...x, file: rel(p.f) })));
  const calls = apiCallsFor(files);
  const apiOps = calls.map((c) => ({ method: c.method.toUpperCase(), path: normPath(c.path).replace(/\{p\}/g, ":p"), backend: !!backendMatch(c.method, c.path), declaredAt: `${c.file}:${c.line}` }));
  const flagsUsed = [...new Set(per.flatMap((p) => p.a.flagLiterals))];
  const tKeys = per.flatMap((p) => p.a.tKeys.map((k) => ({ ...k, file: rel(p.f) })));
  const base = path.basename(entry ?? "");
  const testRefs = TESTS.filter((t) => (fp.length > 1 && (t.text.includes(`"${fp}"`) || t.text.includes(`'${fp}'`) || t.text.includes(`\`${fp}\``) || t.text.includes(`"${fp}/`) || t.text.includes(`${fp}?`))) || (r.file && t.text.includes(path.basename(r.file, ".tsx")) && /import|from/.test(t.text))).map((t) => t.file);
  const backendFlags = new Set();
  for (const c of apiOps) { const sig = backendMatch(c.method, c.path); const op = sig && backendBySig.get(sig); if (op?.file) { const text = read(path.join(REPO, op.file)); for (const m of text.matchAll(/['"]([a-z0-9_]+(?:\.[a-z0-9_]+)+)['"]/g)) if (ALL_FLAG_KEYS.has(m[1])) backendFlags.add(m[1]); } }
  features.push({
    id: `CC.${ws ?? "unscoped"}.${slug(fp)}`,
    workspace: ws, route: fp, parameterised: /:/.test(fp), component: r.component, file: r.file,
    label: nav ? `nav.${nav.key}` : gs ? `growth.sections.${gs.key}.nav` : null,
    surface: nav ? "sidebar" : gs ? "growth-nav" : (linkTargets.has(fp) ? "linked-only" : "deep-link-only"),
    navGroup: nav?.group ?? null, navKey: nav?.key ?? null, growthStatus: gs?.status ?? null,
    rolesAllowed, rolesRule: rolesRule.length ? undefined : "NO_RULE_DENY_ALL",
    flags: { uiLiterals: flagsUsed, apiLiterals: [...backendFlags].sort() },
    apiOps, uiFiles: files.map(rel),
    ui: { buttons: sum("buttons"), toggles: sum("toggles"), tabs: cat("tabs"), dialogs: sum("dialogs"), forms: sum("forms"), inputs: sum("inputs"), searchFields: sum("searches"), selects: sum("selects"), exportActions: cat("exports"), hasBulkSelect: per.some((p) => p.a.bulk), emptyCatches: sum("emptyCatch") },
    dataSource: apiOps.length ? "api" : "none-detected",
    testRefs: [...new Set(testRefs)].slice(0, 12),
    status: { routed: true, inNav: !!(nav || gs), growthPlanned: gs?.status === "planned", haveApi: apiOps.length > 0, haveTests: testRefs.length > 0 },
    _tKeys: tKeys, _per: per,
  });
}

// ---------------------------------------------------------------------------------------------------------------- findings
// F1 nav -> missing page
for (const n of NAV.items) {
  if (!routeExists(n.to)) finding("nav_to_missing_page", "P1", `Sidebar item nav.${n.key} points to ${n.to} which has no route (falls into the catch-all and redirects to ${catchAll ? "/home" : "nowhere"})`, { route: n.to, navKey: n.key, file: "apps/ops/src/components/OpsLayout.tsx", line: n.line });
  const labelKey = `nav.${n.key}`; if (!hasKey(I18N.en, labelKey)) finding("nav_label_missing_en", "P2", `Sidebar label ${labelKey} is missing from the English catalogue: the raw key is rendered`, { route: n.to, key: labelKey });
  else if (!hasKey(I18N.ar, labelKey)) finding("nav_label_missing_ar", "P3", `Sidebar label ${labelKey} is missing from the Arabic catalogue`, { route: n.to, key: labelKey });
  const sample = n.to; const any = CONSOLE_ROLES.some((r) => canOpen([r], sample) && (!workspaceForOpsPath(sample) || canAccessWorkspace([r], workspaceForOpsPath(sample))));
  if (!any) finding("nav_item_no_role_can_open", "P1", `Sidebar item nav.${n.key} (${n.to}) can be opened by no console role (nav filter / roleAccess deny-by-default)`, { route: n.to });
  if (!NAV.groups[n.key]) finding("nav_item_ungrouped", "P3", `nav.${n.key} has no NAV_GROUP entry and lands in "More"`, { route: n.to });
}
for (const g of GROWTH) { if (!routeExists(g.to)) finding("nav_to_missing_page", "P1", `Growth nav item ${g.key} points to ${g.to} which has no route`, { route: g.to }); if (g.status === "planned") finding("planned_page_in_nav", "P3", `Growth section ${g.key} is marked planned (Phase ${g.phase}) but is listed in navigation and routed`, { route: g.to, pkg: g.pkg }); }
// F2 routes nobody can open / no nav
for (const f of features) {
  if (!f.parameterised && f.rolesAllowed.length === 0 && f.route !== "/no-access") finding("route_no_role_can_open", "P2", `Route ${f.route} is registered but no console role passes canOpen (dead route)`, { route: f.route, file: f.file });
  if (f.surface === "deep-link-only" && !f.parameterised && !["/no-access", "/", "/auth/callback"].includes(f.route)) finding("page_without_nav", "P3", `Route ${f.route} has no sidebar/growth entry and no in-app link (reachable only by typing the URL)`, { route: f.route, file: f.file });
  if (f.ui.tabs.length === 0 && f.ui.buttons === 0 && f.apiOps.length === 0 && f.uiFiles.length <= 2 && f.file) finding("page_without_actions_or_data", "P2", `Page ${f.route} (${f.file}) renders no buttons, tabs or API data (possible static/placeholder page)`, { route: f.route, file: f.file });
}
// F3 per-file UI findings
const reported = new Set();
for (const f of features) for (const p of f._per) {
  const k = rel(p.f); if (reported.has(k)) continue; reported.add(k);
  for (const b of p.a.noHandlerButtons) finding("button_without_handler", "P2", `Button without onClick/submit/link target in ${k}:${b.line}${b.label ? ` ("${b.label}")` : ""}`, { file: k, line: b.line, route: f.route, heuristic: true });
  for (const b of p.a.noopHandlers) finding("button_noop_handler", "P1", `Button handler does nothing or only announces unavailability in ${k}:${b.line} (${b.handler})`, { file: k, line: b.line, route: f.route });
  for (const b of p.a.noHandlerToggles) finding("toggle_without_handler", "P2", `${b.tag} without change handler in ${k}:${b.line}`, { file: k, line: b.line, route: f.route, heuristic: true });
  for (const s of p.a.fakeStats) finding("fabricated_stat", s.tag === "Math.random()" ? "P1" : "P2", `${s.tag === "Math.random()" ? "Math.random() used in UI code" : `Hard-coded numeric ${s.prop}=${s.value} on <${s.tag}>`} in ${k}:${s.line}`, { file: k, line: s.line, route: f.route, heuristic: true });
  for (const s of p.a.placeholders) finding("placeholder_text", "P3", `Placeholder-like text in ${k}:${s.line}: "${s.text}"`, { file: k, line: s.line, route: f.route, heuristic: true });
  for (const l of [...p.a.links.filter((x) => !x.dynamic).map((x) => ({ ...x, kind: "link" })), ...p.a.navigations.map((x) => ({ ...x, kind: "navigate" }))]) {
    if (!l.to.startsWith("/")) continue;
    if (!routeExists(l.to)) finding("link_to_missing_route", "P1", `${l.kind} to ${l.to} in ${k}:${l.line} matches no route (lands on catch-all redirect)`, { file: k, line: l.line, route: f.route, target: l.to });
  }
  for (const x of p.a.identicalBranches) finding("identical_ternary_branches", "P2", `Conditional renders the same literal \"${x.text}\" on both branches (${x.cond}) in ${k}:${x.line}: typical leftover of a bulk text rename; two different options show the same label`, { file: k, line: x.line, route: f.route });
  for (const x of p.a.kiorex) if (x.userVisible && !KIOREX_ALLOWED_TECH.test(x.text)) finding("legacy_kiorex_in_ui_source", "P2", `Legacy "kiorex" string in UI source ${k}:${x.line}: ${x.text}`, { file: k, line: x.line, route: f.route });
}
// F4 i18n keys used but not defined
{
  const seen = new Set();
  for (const f of features) for (const k of f._tKeys) {
    const id = `${k.file}|${k.key}`; if (seen.has(id)) continue; seen.add(id);
    if (!hasKey(I18N.en, k.key) && !k.hasDefault) finding("i18n_key_missing_en", "P2", `t("${k.key}") has no English entry and no defaultValue (raw key shown): ${k.file}:${k.line}`, { file: k.file, line: k.line, key: k.key, route: f.route });
    else if (hasKey(I18N.en, k.key) && !hasKey(I18N.ar, k.key) && !k.hasDefault) finding("i18n_key_missing_ar", "P3", `t("${k.key}") exists in English only (Arabic falls back to English): ${k.file}:${k.line}`, { file: k.file, line: k.line, key: k.key, route: f.route });
  }
}
// F5 API <-> UI
const feSigs = new Map();
for (const c of FE_API.all) { const sig = sigOf(c.method, c.path); (feSigs.get(sig) ?? feSigs.set(sig, []).get(sig)).push(c); }
for (const [sig, calls] of feSigs) {
  const [m, p] = [sig.split(" ")[0], sig.split(" ")[1]];
  if (!p.startsWith("/")) continue;
  if (!backendMatch(m, p)) finding("frontend_call_without_backend", "P1", `Ops UI calls ${m} ${p} but no backend route matches (${calls[0].file}:${calls[0].line})`, { method: m, path: p, file: calls[0].file, line: calls[0].line });
}
const consumedSigs = new Set(); for (const [sig] of feSigs) { const [m, p] = [sig.split(" ")[0], sig.split(" ")[1]]; const hit = backendMatch(m, p); if (hit) consumedSigs.add(hit); }
// consumption by other first-party clients (web, mobile, widget) so we do not over-report
const otherClients = walk(path.join(REPO, "apps"), (p) => /\/(web|mobile|widget)\/(src|app|lib)\//.test(p) && /\.(tsx?|js)$/.test(p) && !/test|spec/.test(p));
const otherText = otherClients.map(read).join("\n");
let adminOps = 0, adminUnconsumed = [];
for (const [sig, op] of backendBySig) {
  if (!op.path.startsWith("/admin")) continue; adminOps++;
  if (consumedSigs.has(sig)) { op.consumedByOps = true; continue; }
  op.consumedByOps = false;
  const stem = op.path.split("/").filter((s) => !s.startsWith(":") && !s.startsWith("{")).slice(0, 4).join("/");
  op.consumedByOtherClient = otherText.includes(stem);
  adminUnconsumed.push(op);
}
// group unconsumed admin ops by first two path segments
const unconsumedByDomain = {};
for (const op of adminUnconsumed) { const d = op.path.split("/").slice(2, 4).join("/"); (unconsumedByDomain[d] ??= []).push(`${op.method} ${op.path}`); }
finding("admin_api_never_consumed_by_ops_ui", "P3", `${adminUnconsumed.length} of ${adminOps} admin API operations are not called by the ops UI (statically). Some are machine/webhook/CLI endpoints; each needs an owner decision (build UI or retire).`, { count: adminUnconsumed.length, total: adminOps, byDomain: Object.fromEntries(Object.entries(unconsumedByDomain).sort((a, b) => b[1].length - a[1].length).slice(0, 40).map(([k, v]) => [k, v.length])) });

// F6 kiorex in i18n catalogues (user-visible copy)
const kiorexI18n = [];
for (const [lang, m] of [["en", I18N.en], ["ar", I18N.ar], ["fr", I18N.fr], ["es", I18N.es]]) for (const [k, v] of m) if (typeof v === "string" && KIOREX_RE.test(v)) kiorexI18n.push({ lang, key: k, text: v.slice(0, 140) });
if (kiorexI18n.length) finding("legacy_kiorex_in_i18n_copy", "P2", `${kiorexI18n.length} user-visible i18n strings still say "kiorex"`, { count: kiorexI18n.length, sample: kiorexI18n.slice(0, 25) });
// kiorex in public assets / index.html / brand
const publicHits = [];
for (const f of [path.join(OPS, "index.html"), ...walk(path.join(OPS, "public"), () => true)]) { try { const t = read(f); if (KIOREX_RE.test(t) && !/\.(png|jpg|ico|woff2?)$/.test(f)) publicHits.push({ file: rel(f), lines: t.split("\n").map((l, i) => [i + 1, l]).filter(([, l]) => KIOREX_RE.test(l)).slice(0, 5).map(([i, l]) => `${i}: ${l.trim().slice(0, 120)}`) }); } catch { /* binary */ } }
if (publicHits.length) finding("legacy_kiorex_in_public_assets", "P2", `Legacy kiorex in ${publicHits.length} ops public/index files`, { files: publicHits });

// F7 NAV vs workspace / roles: nav items hidden from supers
for (const role of ["platform_owner", "super_admin"]) for (const ws of WS) {
  const visible = NAV.items.filter((n) => canOpen([role], n.to) && workspaceForOpsPath(n.to) === ws);
  if (visible.length === 0) finding("workspace_with_empty_nav", "P1", `${role} sees zero sidebar items in workspace ${ws}`, { role, workspace: ws });
}
// F8 flags: flags referenced by UI but missing from catalogue are impossible by construction; instead report catalogue flags with no UI/API reference
const flagRefs = new Map();
for (const f of features) for (const k of f.flags.uiLiterals) (flagRefs.get(k) ?? flagRefs.set(k, []).get(k)).push(f.id);
// J: which API source files mention each flag (cheap grep index)
const apiSrc = walk(path.join(API, "src"), (p) => p.endsWith(".ts") && !p.endsWith(".spec.ts")); const apiFlagUse = new Map();
for (const f of apiSrc) { const t = read(f); for (const m of t.matchAll(/['"`]([a-z0-9_]+(?:\.[a-z0-9_]+)+)['"`]/g)) if (ALL_FLAG_KEYS.has(m[1])) (apiFlagUse.get(m[1]) ?? apiFlagUse.set(m[1], new Set()).get(m[1])).add(rel(f)); }
const flagOut = FLAGS.flags.map((f) => ({ ...f, uiFeatures: flagRefs.get(f.key) ?? [], apiFiles: [...(apiFlagUse.get(f.key) ?? [])].filter((x) => !/flag-catalogue|seed|contract/.test(x)).slice(0, 8), enforcedInApi: [...(apiFlagUse.get(f.key) ?? [])].some((x) => !/flag-catalogue|seed/.test(x)) }));
const flagsNeverEnforced = flagOut.filter((f) => !f.enforcedInApi && f.product !== "kiorly-clinic" && f.product !== "kiorly-pharmacy" && f.product !== "kiorly-lab" && f.product !== "kiorly-dental" && f.product !== "kiorly-radiology" && f.product !== "kiorly-nurse");
if (flagsNeverEnforced.length) finding("flag_in_catalogue_never_enforced_in_marketplace_api", "P3", `${flagsNeverEnforced.length} catalogue flags (marketplace/platform scope) are never referenced in apps/api/src outside the catalogue (cannot gate anything here)`, { count: flagsNeverEnforced.length, keys: flagsNeverEnforced.map((f) => f.key).slice(0, 60) });

// F9 role dashboards / roles
const rolesOut = CONSOLE_ROLES.map((r) => ({ role: r, productScope: ROLE_PRODUCT_SCOPE[r] ?? null, entryPath: entryPathForRoles([r]), dashboards: DASHBOARDS_BY_ROLE[r] ?? [], routesOpen: features.filter((f) => f.rolesAllowed.includes(r)).length, navVisible: Object.fromEntries(WS.map((w) => [w, NAV.items.filter((n) => canOpen([r], n.to) && workspaceForOpsPath(n.to) === w && canAccessWorkspace([r], w)).length])) }));
for (const r of rolesOut) if (r.entryPath === "/no-access") finding("role_lands_on_no_access", "P2", `Role ${r.role} lands on /no-access (opens no workspace)`, { role: r.role });
for (const r of rolesOut) if (r.routesOpen === 0) finding("role_opens_nothing", "P2", `Role ${r.role} can open no route`, { role: r.role });

// F10 UI/API workspace drift
{
  const apiWs = read(path.join(API, "src/auth/control-center-workspaces.ts"));
  const m = /OPS_PATH_WORKSPACE[^=]*=\s*\[([\s\S]*?)\n\];/.exec(apiWs);
  if (m) { const apiEntries = new Map([...m[1].matchAll(/\[\s*'([^']+)'\s*,\s*'(global|marketplace|business)'\s*\]/g)].map((x) => [x[1], x[2]])); const uiEntries = new Map(workspaces.OPS_PATH_WORKSPACE.map(([p, w]) => [p, w]));
    for (const [p, w] of uiEntries) if (apiEntries.size && apiEntries.get(p) !== w) finding("ui_api_workspace_drift", "P2", `Workspace of path prefix ${p}: UI says ${w}, API says ${apiEntries.get(p) ?? "(absent)"}`, { path: p, ui: w, api: apiEntries.get(p) ?? null }); }
}
// F11 requests per route: parameterised routes need seeded ids (informational)
// F12 sidebar items that are visible but whose page flag-gates off by default are discovered by the crawl, not statically.

// ---------------------------------------------------------------------------------------------------------------- output
const sample = (p) => p;
const outFeatures = features.map(({ _tKeys, _per, ...rest }) => rest);
const counts = {
  features: outFeatures.length,
  routesDeclared: ROUTES_RAW.filter((r) => r.component || r.redirect).length,
  routesConcrete: concreteRoutes.length,
  routesParameterised: outFeatures.filter((f) => f.parameterised).length,
  sidebarItems: NAV.items.length, growthNavItems: GROWTH.length,
  hiddenRoutes_deepLinkOnly: outFeatures.filter((f) => f.surface === "deep-link-only").length,
  linkedOnlyRoutes: outFeatures.filter((f) => f.surface === "linked-only").length,
  uiActions: { buttons: outFeatures.reduce((s, f) => s + f.ui.buttons, 0), toggles: outFeatures.reduce((s, f) => s + f.ui.toggles, 0), tabs: outFeatures.reduce((s, f) => s + f.ui.tabs.length, 0), dialogs: outFeatures.reduce((s, f) => s + f.ui.dialogs, 0), forms: outFeatures.reduce((s, f) => s + f.ui.forms, 0), exports: outFeatures.reduce((s, f) => s + f.ui.exportActions.length, 0), searchFields: outFeatures.reduce((s, f) => s + f.ui.searchFields, 0) },
  uiActionsNote: "per-feature counts include shared components reached from the page; a shared component is counted once per page that uses it",
  featuresWithoutTestRefs: outFeatures.filter((f) => !f.status.haveTests).length, featuresWithoutApiOps: outFeatures.filter((f) => !f.status.haveApi).length, featuresNoRoleCanOpen: outFeatures.filter((f) => f.rolesAllowed.length === 0 && !['/', '/auth/callback'].includes(f.route)).length,
  uniqueUiFilesAnalysed: analysisCache.size,
  i18nKeyCallsChecked: features.reduce((s, f) => s + f._tKeys.length, 0),
  backendOperations: BACKEND.ops.size, backendAdminOperations: adminOps, backendControllers: BACKEND.ctrlCount,
  frontendApiCallSites: FE_API.all.length, frontendApiCallSitesUnresolved: FE_API.unresolved.length, frontendDistinctEndpoints: feSigs.size,
  adminOpsUnconsumedByOpsUi: adminUnconsumed.length,
  jobs: JOBS.length, flagsInCatalogue: flagOut.length, envSwitches: ENV_SWITCHES.length, roles: CONSOLE_ROLES.length,
  i18nNamespaces: I18N.namespaces.length, i18nKeysEn: I18N.en.size, i18nKeysAr: I18N.ar.size, i18nKeysFr: I18N.fr.size, i18nKeysEs: I18N.es.size,
  findings: findings.length,
};
const bySev = {}; for (const f of findings) bySev[f.severity] = (bySev[f.severity] ?? 0) + 1;
const byType = {}; for (const f of findings) byType[f.type] = (byType[f.type] ?? 0) + 1;
const doc = {
  schemaVersion: 1,
  generator: "tools/feature-inventory/generate.mjs",
  source: { repo: "mshall/kiorly-marketplace", commit: git("rev-parse", "HEAD"), baseRef: git("rev-parse", "--abbrev-ref", "HEAD") },
  note: "Generated from the real implementation. `findings` are STATIC CANDIDATES (evidence STATIC_CANDIDATE) until reproduced by the crawl or by hand; entries marked heuristic can be false positives.",
  counts, findingsBySeverity: bySev, findingsByType: byType,
  workspaces: WS, roles: rolesOut,
  navigation: { sidebar: NAV.items, growth: GROWTH, groups: NAV.groups },
  features: outFeatures,
  routesRaw: ROUTES_RAW.map(({ hasChildren, ...r }) => r),
  api: {
    backendOperations: [...BACKEND.ops.values()].map((o) => ({ method: o.method, path: o.path, operationId: o.operationId, controller: o.controller ?? null, handler: o.handler ?? null, file: o.file ?? null, tag: o.tag, sources: o.sources, adminClass: o.adminClass ?? null, consumedByOpsUi: !!o.consumedByOps, consumedByOtherClient: o.consumedByOtherClient ?? null })),
    frontendEndpoints: [...feSigs.entries()].map(([sig, calls]) => ({ sig, backend: !!backendMatch(sig.split(" ")[0], sig.split(" ")[1]), sites: calls.slice(0, 3).map((c) => `${c.file}:${c.line}`) })),
  },
  jobs: JOBS, flags: flagOut, envSwitches: ENV_SWITCHES,
  i18n: { namespaces: I18N.namespaces, legacyKiorexStrings: kiorexI18n.length },
  findings,
};
fs.mkdirSync(path.dirname(OUT), { recursive: true });
fs.writeFileSync(OUT, JSON.stringify(doc, null, 1) + "\n");
console.log(JSON.stringify({ out: rel(OUT), counts, findingsBySeverity: bySev, findingsByType: byType }, null, 2));
