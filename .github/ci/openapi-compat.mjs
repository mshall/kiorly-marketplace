#!/usr/bin/env node
// OpenAPI old-vs-new compatibility gate. Compares the committed OpenAPI of a baseline (the PR base ref or the last release tag) with the one of the PR head and FAILS on breaking changes:
//   removed path or operation (method), removed or renamed operationId, removed response status code, a request field that became required (new required property in a JSON request body schema,
//   a request body that became required, a new required parameter). Additive changes pass.
// A missing or unreadable baseline FAILS (exit 2): the gate never skips. Reviewed, intentional breaks go in an accept file (--accept), each entry with a reason; unaccepted breaks fail.
// No dependencies (single file, reusable: kiorly-workspace is the shared home, see the shared-components rule).
//   node .github/ci/openapi-compat.mjs --base <baseline.json> --head <head.json> [--accept <accepted.json>]
//   node .github/ci/openapi-compat.mjs --base-ref <git ref> --file <path in repo> [--accept ...]   (head = working tree file, baseline = `git show <ref>:<file>`)
// Exit 0 = compatible, 1 = breaking changes, 2 = baseline/head missing or invalid.
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';

const METHODS = ['get', 'put', 'post', 'delete', 'options', 'head', 'patch', 'trace'];

const deref = (doc, node, seen = new Set()) => {
  while (node && typeof node === 'object' && typeof node.$ref === 'string') {
    if (seen.has(node.$ref)) return {};
    seen.add(node.$ref);
    node = node.$ref.replace(/^#\//, '').split('/').reduce((o, k) => o?.[k.replace(/~1/g, '/').replace(/~0/g, '~')], doc);
  }
  return node ?? {};
};

/** Required property names of a schema, following $ref and allOf (nested objects as dotted names). */
export function requiredFields(doc, schema, prefix = '', depth = 0, seen = new Set()) {
  const s = deref(doc, schema);
  const out = new Set();
  if (!s || typeof s !== 'object' || depth > 6) return out;
  for (const part of s.allOf ?? []) for (const f of requiredFields(doc, part, prefix, depth + 1, seen)) out.add(f);
  for (const r of s.required ?? []) out.add(prefix + r);
  for (const [name, prop] of Object.entries(s.properties ?? {})) {
    const ref = prop?.$ref;
    if (ref) { if (seen.has(ref)) continue; seen = new Set([...seen, ref]); }
    for (const f of requiredFields(doc, prop, `${prefix}${name}.`, depth + 1, seen)) out.add(f);
  }
  return out;
}

function operations(doc) {
  const ops = new Map();
  for (const [path, item] of Object.entries(doc?.paths ?? {})) {
    for (const m of METHODS) if (item?.[m]) ops.set(`${m.toUpperCase()} ${path}`, { op: item[m], shared: item.parameters ?? [] });
  }
  return ops;
}

const params = (doc, o) => new Map([...(o.shared ?? []), ...(o.op.parameters ?? [])].map((p) => deref(doc, p)).map((p) => [`${p.in}:${p.name}`, !!p.required]));
const bodySchema = (doc, op) => { const b = deref(doc, op.requestBody); const c = b.content ?? {}; const j = c['application/json'] ?? Object.values(c)[0]; return { required: !!b.required, schema: j?.schema, present: !!op.requestBody }; };

/** @returns {Array<{kind:string,key:string,detail:string}>} breaking changes */
export function compare(base, head) {
  const out = [];
  const add = (kind, key, detail) => out.push({ kind, key, detail });
  const b = operations(base), h = operations(head);
  const headIds = new Map([...h].filter(([, v]) => v.op.operationId).map(([k, v]) => [v.op.operationId, k]));
  for (const [key, { op }] of b) {
    const cur = h.get(key);
    if (!cur) { add('removed-operation', key, 'operation or path removed'); }
    if (op.operationId && !headIds.has(op.operationId)) add('removed-operationId', op.operationId, `operationId of ${key} no longer exists (removed or renamed)`);
    if (!cur) continue;
    for (const code of Object.keys(op.responses ?? {})) if (!(code in (cur.op.responses ?? {}))) add('removed-response', `${key} ${code}`, `response ${code} removed`);
    const bp = params(base, { op, shared: b.get(key).shared }), hp = params(head, cur);
    for (const [p, req] of hp) if (req && bp.get(p) !== true) add('new-required-parameter', `${key} ${p}`, bp.has(p) ? 'parameter became required' : 'new required parameter');
    const bb = bodySchema(base, op), hb = bodySchema(head, cur.op);
    if (hb.required && !bb.required) add('request-body-required', key, 'request body became required');
    const before = requiredFields(base, bb.schema), after = requiredFields(head, hb.schema);
    for (const f of after) if (!before.has(f)) add('new-required-field', `${key} ${f}`, 'request field became required');
  }
  return out;
}

const readJson = (text, what) => { try { const d = JSON.parse(text); if (!d || typeof d !== 'object' || !d.paths) throw new Error('no "paths"'); return d; } catch (e) { const err = new Error(`${what}: ${e.message}`); err.code = 2; throw err; } };

export function applyAccepted(breaks, accepted) {
  const ok = new Set((accepted ?? []).map((a) => { if (!a.kind || !a.key || !String(a.reason ?? '').trim()) throw Object.assign(new Error(`accepted entry needs kind, key and a reason: ${JSON.stringify(a)}`), { code: 2 }); return `${a.kind}|${a.key}`; }));
  return breaks.filter((x) => !ok.has(`${x.kind}|${x.key}`));
}

function main(argv) {
  const arg = (n) => { const i = argv.indexOf(n); return i >= 0 ? argv[i + 1] : undefined; };
  let baseText, headText;
  try {
    if (arg('--base-ref')) {
      const file = arg('--file'); if (!file) throw new Error('--file is required with --base-ref');
      baseText = execFileSync('git', ['show', `${arg('--base-ref')}:${file}`], { encoding: 'utf8', maxBuffer: 256 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'] });
      headText = readFileSync(file, 'utf8');
    } else {
      if (!arg('--base') || !arg('--head')) throw new Error('usage: --base <file> --head <file> | --base-ref <ref> --file <path>');
      baseText = readFileSync(arg('--base'), 'utf8'); headText = readFileSync(arg('--head'), 'utf8');
    }
  } catch (e) { console.error(`::error::openapi-compat: baseline or head not readable (the gate never skips): ${String(e.message).split('\n')[0]}`); return 2; }
  try {
    const breaks = applyAccepted(compare(readJson(baseText, 'baseline'), readJson(headText, 'head')), arg('--accept') ? JSON.parse(readFileSync(arg('--accept'), 'utf8')) : []);
    if (breaks.length) { for (const x of breaks) console.error(`::error::openapi-compat: ${x.kind}: ${x.key} (${x.detail})`); console.error(`openapi-compat: ${breaks.length} breaking change(s)`); return 1; }
    console.log('openapi-compat: compatible (additive changes only)'); return 0;
  } catch (e) { console.error(`::error::openapi-compat: ${e.message}`); return e.code === 2 ? 2 : 1; }
}

import { fileURLToPath } from 'node:url';
import { realpathSync } from 'node:fs';
if (process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) process.exit(main(process.argv.slice(2)));
