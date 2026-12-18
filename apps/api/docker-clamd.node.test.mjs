import assert from "node:assert/strict";
import test from "node:test";
import { clamAvBootPlan, clamdConfig, freshclamConfig } from "./docker-clamd.mjs";

test("mock mode does not start a local daemon", () => {
  assert.deepEqual(clamAvBootPlan({ CMS_DAM_MALWARE_MODE: "mock" }), { start: false, reason: "mock" });
});

test("a remote clamd host does not start a local daemon", () => {
  assert.equal(clamAvBootPlan({ CMS_DAM_CLAMD_HOST: "clamd.internal" }).start, false);
});

test("default plan binds clamd to loopback", () => {
  const plan = clamAvBootPlan({});
  assert.equal(plan.start, true);
  assert.equal(plan.host, "127.0.0.1");
  assert.equal(plan.port, 3310);
  assert.match(clamdConfig(plan), /TCPAddr 127\.0\.0\.1/);
  assert.match(clamdConfig(plan), /TCPSocket 3310/);
  assert.match(freshclamConfig(plan), /DatabaseDirectory \/var\/lib\/clamav/);
});
