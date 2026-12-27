import assert from "node:assert/strict";
import test from "node:test";
import { spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { ENTRY_BY_ROLE, PENDING_ROLES, resolveServiceEntry } from "./entrypoint-role.mjs";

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

// Admin Control Center separation (E3): `admin` is a registered boot target whose composition (main-admin.js) has not landed. It stays fail closed and is distinct from the monolith.
test("admin is registered as a pending role with its own entry name, distinct from every bootable entry", () => {
  assert.equal(PENDING_ROLES.admin, "main-admin.js");
  assert.ok(!Object.values(ENTRY_BY_ROLE).includes(PENDING_ROLES.admin));
  assert.equal(Object.hasOwn(ENTRY_BY_ROLE, "admin"), false);
});

test("admin (any case or spacing) is refused as not yet composed and never maps to the monolith or marketplace entry", () => {
  for (const v of ["admin", " Admin ", "ADMIN"]) {
    const r = resolveServiceEntry({ KIORLY_SERVICE_ROLE: v });
    assert.equal(r.ok, false, v);
    assert.equal(r.role, "admin", v);
    assert.equal(r.pending, true, v);
    assert.equal(r.entry, undefined, v);
    assert.match(r.message, /admin role is registered but not yet composed/);
    assert.match(r.message, /main-admin\.js/);
    assert.doesNotMatch(r.message, /main\.js"|main-marketplace/);
  }
});

test("existing roles are unchanged by the admin registration (table frozen, exact entries)", () => {
  assert.deepEqual({ ...ENTRY_BY_ROLE }, { "": "main.js", platform: "main.js", all: "main.js", marketplace: "main-marketplace.js" });
  assert.ok(Object.isFrozen(ENTRY_BY_ROLE) && Object.isFrozen(PENDING_ROLES));
  assert.deepEqual(resolveServiceEntry({ KIORLY_SERVICE_ROLE: "marketplace" }), { ok: true, role: "marketplace", entry: "main-marketplace.js" });
  assert.equal(resolveServiceEntry({ KIORLY_SERVICE_ROLE: "provider" }).pending, undefined);
});

test("unknown roles stay a plain refusal, not pending (and prototype keys are not pending)", () => {
  for (const v of ["billing", "constructor", "__proto__", "admin2", "administrator"]) {
    const r = resolveServiceEntry({ KIORLY_SERVICE_ROLE: v });
    assert.equal(r.ok, false, v);
    assert.equal(r.pending, undefined, v);
  }
});

// Boot check: the real entrypoint exits 1 with the not-composed message before any secret fetch, migration or spawn.
test("docker-entrypoint with KIORLY_SERVICE_ROLE=admin exits 1 naming the pending composition and starts nothing", () => {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const r = spawnSync(process.execPath, [path.join(here, "docker-entrypoint.mjs")], {
    env: { PATH: process.env.PATH, KIORLY_SERVICE_ROLE: "admin", PRISMA_MIGRATE_ON_BOOT: "true" },
    encoding: "utf8",
    timeout: 20000,
  });
  assert.equal(r.status, 1);
  assert.match(r.stderr, /FATAL: .*admin role is registered but not yet composed/);
  assert.doesNotMatch(r.stderr, /migrat|clamd|listening|service: marketplace/i);
});
