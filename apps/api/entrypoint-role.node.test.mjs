import assert from "node:assert/strict";
import test from "node:test";
import { resolveServiceEntry } from "./entrypoint-role.mjs";

// Roles that behave exactly as before the fail-closed change.
test("unset, empty and blank role keep booting main.js (marketplace service since #465)", () => {
  for (const env of [{}, { KIORLY_SERVICE_ROLE: "" }, { KIORLY_SERVICE_ROLE: "   " }]) {
    assert.deepEqual(resolveServiceEntry(env), { ok: true, role: "", entry: "main.js" });
  }
});

test("marketplace selects main-marketplace.js (case and spaces tolerated)", () => {
  for (const v of ["marketplace", " Marketplace ", "MARKETPLACE"]) {
    assert.deepEqual(resolveServiceEntry({ KIORLY_SERVICE_ROLE: v }), { ok: true, role: "marketplace", entry: "main-marketplace.js" });
  }
});

test("the explicit monolith names platform and all keep selecting main.js", () => {
  for (const v of ["platform", "all", " ALL "]) {
    const r = resolveServiceEntry({ KIORLY_SERVICE_ROLE: v });
    assert.equal(r.ok, true);
    assert.equal(r.entry, "main.js");
  }
});

// Fail closed: nothing else may reach the monolith.
test("admin has no dedicated entry and is refused, naming the role", () => {
  const r = resolveServiceEntry({ KIORLY_SERVICE_ROLE: "admin" });
  assert.equal(r.ok, false);
  assert.equal(r.entry, undefined);
  assert.match(r.message, /"admin"/);
});

test("provider is not built from this image and is refused", () => {
  assert.equal(resolveServiceEntry({ KIORLY_SERVICE_ROLE: "provider" }).ok, false);
});

test("garbage and prototype-key roles are refused (no inherited-property lookup)", () => {
  for (const v of ["billing", "marketplace2", "market place", "../main", "constructor", "__proto__", "toString", "hasOwnProperty"]) {
    const r = resolveServiceEntry({ KIORLY_SERVICE_ROLE: v });
    assert.equal(r.ok, false, v);
    assert.equal(r.entry, undefined, v);
  }
});

test("the refusal message lists the allowed roles and never prints other env values", () => {
  const r = resolveServiceEntry({ KIORLY_SERVICE_ROLE: "admin", DATABASE_URL: "postgresql://u:secret@h/db" });
  assert.match(r.message, /marketplace/);
  assert.doesNotMatch(r.message, /secret/);
});
