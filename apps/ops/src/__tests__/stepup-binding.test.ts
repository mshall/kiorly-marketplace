import { describe, expect, it } from "vitest";
import { bindRequest, sha256Hex, STEP_UP_PENDING_TTL_MS } from "@/lib/stepUpBinding";

const req = { method: "PUT", path: "/api/v1/admin/flags/x/values", bodyText: '{"value":true}' };
describe("step-up binding (method, path, body hash)", () => {
  it("hashes with SHA-256", async () => { expect(await sha256Hex("abc")).toBe("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"); });
  it("accepts exactly the bound request once", async () => {
    const b = await bindRequest(req, 1000);
    expect(await b.consume({ ...req }, 1500)).toBeNull();
    expect(await b.consume({ ...req }, 1600)).toBe("used"); // single use: no replay
  });
  it("rejects a changed method, path or body", async () => {
    for (const changed of [{ ...req, method: "POST" }, { ...req, path: "/api/v1/admin/flags/y/values" }, { ...req, bodyText: '{"value":false}' }]) {
      expect(await (await bindRequest(req, 0)).consume(changed, 1)).toBe("mismatch");
    }
  });
  it("expires quickly and a consumed-expired binding cannot be reused", async () => {
    const b = await bindRequest(req, 0);
    expect(STEP_UP_PENDING_TTL_MS).toBeLessThanOrEqual(180_000);
    expect(await b.consume(req, STEP_UP_PENDING_TTL_MS + 1)).toBe("expired");
    expect(await b.consume(req, 1)).toBe("used");
  });
});
