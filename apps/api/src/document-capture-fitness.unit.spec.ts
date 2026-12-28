/**
 * Architecture fitness (W359 / DC-11, adopted by W583-D2 / Q-219): no NEW document camera, scanner, picker or canvas image encoder
 * outside the shared Document Capture SDK (@kiorly/document-capture). The engine is the canonical Clinic file
 * `scripts/ci/document-capture-fitness.mjs`, copied byte for byte and pinned by SHA-256 below, so drift is a red test,
 * not a silent fork. Rule, allowlist and adoption/update procedure: Clinic `_docs/document-capture/FITNESS_RULE.md`.
 * Runs from the existing `npm run test:unit -w apps/api` (jest `unit` project, `api` CI job; no new check name).
 * The real-tree run uses today's date, so a MIGRATE_TO_SDK row past its expiry turns this suite red until the screen moves.
 */
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";

const ROOT = resolve(__dirname, "..", "..", "..");
const script = join(ROOT, "scripts", "ci", "document-capture-fitness.mjs");
const configFile = join(ROOT, "scripts", "ci", "document-capture-fitness.config.json");
const allowlistFile = join(ROOT, "scripts", "ci", "document-capture-allowlist.json");
/** SHA-256 of Clinic origin/main `scripts/ci/document-capture-fitness.mjs` (canonical copy c443becf...9ac7b). */
const ENGINE_SHA256 = "c443becfe6945a8c6856a31e36d4facc88fe32a838a1a5a03cdf0b5a0989ac7b";
/** Coordinator decision 20261226T1005Z: one programme date for every MIGRATE_TO_SDK row. Rows may leave early, never move later. */
const PROGRAMME_EXPIRY = "2027-06-30";
/** MIGRATE_TO_SDK rows at adoption (inventory MP-04, MP-05). Shrink-only: a migrated screen deletes its id here and its row. */
const ADOPTED_MIGRATE_IDS = ["MP-04a", "MP-04b", "MP-04c", "MP-05"];
const TODAY = "2026-12-28";

type Entry = { id: string; file: string; signals: Record<string, number>; class: string; owner: string; expiry: string | null; expiryRef: string };
const run = (args: string[]) => spawnSync(process.execPath, [script, ...args], { encoding: "utf8" });
const allow = JSON.parse(readFileSync(allowlistFile, "utf8")) as { entries: Entry[] };
const migrate = allow.entries.filter((e) => e.class === "MIGRATE_TO_SDK");

describe("document capture fitness rule", () => {
  it("vendored engine is identical to the canonical Clinic copy (pinned SHA-256)", () => {
    expect(createHash("sha256").update(readFileSync(script)).digest("hex")).toBe(ENGINE_SHA256);
  });

  it("the real tree has no unauthorised capture implementation, stale or expired allowlist entry", () => {
    const r = run(["--repo", ROOT]);
    expect(r.stderr).toBe("");
    expect(r.status).toBe(0);
    expect(r.stdout).toMatch(/document-capture-fitness: \d+ files scanned, 8 allowlist entries/);
    expect(r.stdout).toContain("document-capture-fitness: ok");
  });

  it("allowlist rows carry an owner and a reason, with exact files and no wildcards", () => {
    expect(allow.entries.length).toBeGreaterThan(0);
    for (const e of allow.entries) {
      expect(typeof e.owner).toBe("string");
      expect(e.owner.length).toBeGreaterThan(0);
      expect(typeof e.expiryRef).toBe("string");
      expect(e.expiryRef.length).toBeGreaterThan(0);
      expect(String(e.file)).not.toMatch(/[*?{}[\]]/);
    }
  });

  it("MIGRATE_TO_SDK rows only shrink and never move past the programme expiry", () => {
    for (const e of migrate) {
      expect(ADOPTED_MIGRATE_IDS).toContain(e.id);
      expect(String(e.expiry)).toMatch(/^\d{4}-\d{2}-\d{2}$/);
      expect(String(e.expiry) <= PROGRAMME_EXPIRY).toBe(true);
      expect(e.expiryRef).toMatch(/^tracker MP-0[45] \(DC-0[89]\)/);
    }
  });

  describe("mutation proofs on a scratch tree (real config and real allowlist)", () => {
    let dir = "";
    const config = JSON.parse(readFileSync(configFile, "utf8")) as { roots: string[] };
    const go = (today = TODAY) => run(["--repo", dir, "--today", today]);
    beforeEach(() => {
      dir = mkdtempSync(join(tmpdir(), "dcfit-mp-"));
      for (const r of config.roots) mkdirSync(join(dir, r), { recursive: true });
      for (const e of allow.entries) {
        mkdirSync(join(dir, dirname(e.file)), { recursive: true });
        cpSync(join(ROOT, e.file), join(dir, e.file));
      }
    });
    afterEach(() => rmSync(dir, { recursive: true, force: true }));

    it("scratch copy of the scanned files with the real allowlist passes", () => {
      const r = go();
      expect(r.status).toBe(0);
      expect(r.stdout).toContain("document-capture-fitness: ok");
    });

    it("still passes on the expiry date itself", () => {
      const r = go(PROGRAMME_EXPIRY);
      expect(r.status).toBe(0);
    });

    it("fails loudly on every MIGRATE_TO_SDK row the day after its expiry", () => {
      const r = go("2027-07-01");
      expect(r.status).toBe(1);
      expect(migrate.length).toBeGreaterThan(0);
      for (const e of migrate) expect(r.stderr).toContain(`EXPIRED allowlist entry ${e.id}: ${e.file} was due to move to the SDK by ${e.expiry}`);
      expect(r.stderr.match(/EXPIRED allowlist entry/g)?.length).toBe(migrate.length);
    });

    it('fails on a type="file" input added in a new file with the documented message', () => {
      const rel = "apps/web/src/features/notes/new-capture.tsx";
      mkdirSync(join(dir, dirname(rel)), { recursive: true });
      writeFileSync(join(dir, rel), 'export const NewCapture = () => <input type="file" accept="application/pdf" />;\n');
      const r = go();
      expect(r.status).toBe(1);
      expect(r.stderr).toContain("NEW unauthorised document capture implementation: apps/web/src/features/notes/new-capture.tsx (FILE_INPUT x1, line 1)");
    });

    it("fails when a counted site is deleted without lowering its allowlist row", () => {
      const rel = "apps/web/src/pages/RecordsPage.tsx";
      const before = readFileSync(join(dir, rel), "utf8");
      const after = before.replace('type="file"', 'type="text"');
      expect(after).not.toBe(before);
      writeFileSync(join(dir, rel), after);
      const r = go();
      expect(r.status).toBe(1);
      expect(r.stderr).toContain("stale allowlist entry MP-04b: apps/web/src/pages/RecordsPage.tsx has no capture sites any more, delete the entry (ratchet)");
    });

    it("fails when a new capture site is added to an allowlisted file", () => {
      const rel = "apps/ops/src/pages/growth/corporate/AccountDetailPage.tsx";
      writeFileSync(join(dir, rel), `${readFileSync(join(dir, rel), "utf8")}\nconst extra = '<input type="file" accept="application/pdf" />';\n`);
      const r = go();
      expect(r.status).toBe(1);
      expect(r.stderr).toMatch(/NEW capture site in allowlisted file apps\/ops\/src\/pages\/growth\/corporate\/AccountDetailPage\.tsx: FILE_INPUT 2 found, 1 allowed \(entry MP-06c, line 79,\d+\)\./);
    });
  });
});
