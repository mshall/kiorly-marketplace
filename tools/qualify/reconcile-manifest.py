#!/usr/bin/env python3
"""Reconcile the canonical R10 acceptance manifest into Docs/recovery/acceptance-manifest.json.

Preserves every canonical case verbatim (id, suite, definition, definitionHash, owner, note) and adds:
  - evidenceStatus from the single recovery evidence model (never PASS without evidence)
  - definitionStatus (the original R10 'status', RESTORED_DEFINITION | NOT_STARTED)
  - priorClaim (non-authoritative text scraped from the 104-case evidence register)
  - supplementary suites BRAND-AT and GUIDE-AT (tools/qualify/suites/*.json)
  - supplementaryStrategic (43 scenarios) loaded only from a real source file; never invented
Usage: reconcile-manifest.py --source R10.yaml [--register 104.md] [--strategic file.json] --out manifest.json
"""
import argparse, hashlib, json, re, sys, pathlib
import yaml

HERE = pathlib.Path(__file__).parent
EVIDENCE_MODEL = ["NOT_STARTED","IN_PROGRESS","BUILT","FIXTURE_TESTED","INTEGRATION_TESTED","LOCAL_E2E_TESTED","CI_VERIFIED",
  "DEPLOYED_TEST","ENABLED_TEST","SIGNED_IN_VERIFIED","BUSINESS_JOURNEY_VERIFIED","PILOT_VERIFIED","PRODUCTION_QUALIFIED",
  "BLOCKED_FOUNDER","BLOCKED_EXTERNAL"]
EXPECTED = {"AZ":26,"IDP":12,"K":20,"CMS-AT":12,"COM-AT":18,"PROV-AT":16,"BIZ-AT":30,"VALUE-AT":16}

def sha(p): return hashlib.sha256(pathlib.Path(p).read_bytes()).hexdigest()

def scrape_register(path):
    claims = {}
    for line in pathlib.Path(path).read_text().splitlines():
        m = re.match(r"^\|\s*((?:AZ-|IDP-|K|CMS-AT|COM-AT|PROV-AT|BIZ-AT|VALUE-AT)[A-Za-z0-9-]*)\s*\|(.*)$", line)
        if not m: continue
        cols = [c.strip() for c in m.group(2).split("|")]
        cid = m.group(1)
        if cid.startswith("AZ-"): cid = cid[3:]
        if len(cols) >= 2: claims[cid] = re.sub(r"\s+", " ", cols[1])
    return claims

def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--source", required=True); ap.add_argument("--register")
    ap.add_argument("--strategic"); ap.add_argument("--out", required=True)
    a = ap.parse_args()
    src = yaml.safe_load(open(a.source))
    cases = src["cases"]
    by = {}
    for c in cases: by[c["suite"]] = by.get(c["suite"], 0) + 1
    if by != EXPECTED: sys.exit(f"canonical suite counts differ from expected: {by} != {EXPECTED}")
    if len(cases) != 150: sys.exit("canonical total is not 150")
    claims = scrape_register(a.register) if a.register else {}
    out_cases = []
    for c in cases:
        ev = c.get("evidenceStatus", "NOT_STARTED")
        if ev not in EVIDENCE_MODEL: sys.exit(f"{c['id']}: evidenceStatus {ev} outside the model")
        o = {"id": c["id"], "suite": c["suite"], "tier": "CANONICAL", "definition": c["definition"],
             "definitionHash": c["definitionHash"], "owner": c.get("owner"), "definitionStatus": c["status"],
             "evidenceStatus": ev, "evidence": []}
        if c.get("note"): o["note"] = c["note"]
        if c["id"] in claims: o["priorClaim"] = {"text": claims[c["id"]], "authoritative": False,
            "caveat": "scraped from the 15 Dec register; may describe a pre-directive meaning; not evidence under the recovery model"}
        out_cases.append(o)
    for s in ("branding", "guide"):
        d = json.load(open(HERE / "suites" / f"{s}.json"))
        for c in d["cases"]:
            out_cases.append({"id": c["id"], "suite": d["suite"], "tier": "SUPPLEMENTARY", "definition": c["definition"],
              "definitionHash": hashlib.sha256(c["definition"].encode()).hexdigest(), "owner": "WS-G",
              "definitionStatus": "AUTHORED_RECOVERY", "evidenceStatus": "NOT_STARTED", "probe": c.get("probe"), "evidence": []})
    regs = []
    for r in src.get("preservedRegressions", []):
        regs.append({"id": r["id"], "suite": "REGRESSION", "tier": "PRESERVED_REGRESSION", "definition": r["definition"],
          "definitionHash": r["definitionHash"], "mapsFormerClaim": r["mapsFormerClaim"], "priorEvidence": r["tipEvidence"],
          "evidenceStatus": "FIXTURE_TESTED" if r["tipEvidence"].startswith("FIXTURE") else "INTEGRATION_TESTED", "evidence": [],
          "note": "carried from R10; evidence is fixture/integration on a historic tip, not hosted"})
    strategic = {"expected": 43, "sourceStatus": "NOT_FOUND_IN_REPOS", "cases": [],
        "note": "The 43 supplementary strategic scenarios were not found in kiorly-marketplace, kiorly-workspace or sibling worktrees. Nothing was invented. Supply the original file via --strategic."}
    if a.strategic:
        s = json.load(open(a.strategic)); cs = s["cases"] if isinstance(s, dict) else s
        for c in cs: c.setdefault("evidenceStatus", "NOT_STARTED"); c.setdefault("evidence", [])
        strategic = {"expected": 43, "sourceStatus": "LOADED" if len(cs) == 43 else f"COUNT_MISMATCH_{len(cs)}", "cases": cs}
    manifest = {
      "manifestVersion": "G1-2026-12-17", "derivedFrom": {"file": pathlib.Path(a.source).name, "manifestVersion": src["manifestVersion"], "sha256": sha(a.source)},
      "evidenceModel": EVIDENCE_MODEL,
      "passRule": "A case is PASS only when evidenceStatus >= SIGNED_IN_VERIFIED (BUSINESS_JOURNEY_VERIFIED for journey suites) AND its latest ledger entry binds to a deployment record whose build equals the release under test. Anything else is not PASS.",
      "counts": {"canonical": len(cases), "bySuite": by, "supplementary": sum(1 for c in out_cases if c["tier"] == "SUPPLEMENTARY"),
                 "preservedRegressions": len(regs), "strategicExpected": 43, "strategicLoaded": len(strategic["cases"])},
      "cases": out_cases, "preservedRegressions": regs, "supplementaryStrategic": strategic}
    json.dump(manifest, open(a.out, "w"), indent=2, ensure_ascii=False); open(a.out, "a").write("\n")
    print("wrote", a.out, manifest["counts"])

main()
