/**
 * R11-03: start a loopback ClamAV daemon inside the API image.
 * DAM publication stays fail-closed until clamd answers. A scanner start failure does not stop the API.
 * Mock mode and a non-loopback CMS_DAM_CLAMD_HOST skip the local daemon.
 */
import { spawn } from "node:child_process";
import { access, writeFile } from "node:fs/promises";
import net from "node:net";

const log = (m) => process.stderr.write(`[boot] ${m}\n`);

export function clamAvBootPlan(env = process.env) {
  const mode = String(env.CMS_DAM_MALWARE_MODE ?? "clamav").trim().toLowerCase();
  if (mode === "mock") return { start: false, reason: "mock" };
  const host = String(env.CMS_DAM_CLAMD_HOST ?? "127.0.0.1").trim() || "127.0.0.1";
  if (host !== "127.0.0.1" && host !== "localhost") return { start: false, reason: "remote-host", host };
  const port = Number(env.CMS_DAM_CLAMD_PORT ?? 3310);
  return {
    start: true,
    host: "127.0.0.1",
    port: Number.isInteger(port) && port > 0 ? port : 3310,
    databaseDirectory: String(env.CMS_DAM_CLAMAV_DB ?? "/var/lib/clamav"),
  };
}

export function clamdConfig(plan) {
  return [
    "LogFile /tmp/kiorly-clamd.log",
    "PidFile /tmp/kiorly-clamd.pid",
    `DatabaseDirectory ${plan.databaseDirectory}`,
    "TCPSocket " + plan.port,
    "TCPAddr 127.0.0.1",
    "Foreground true",
    "MaxThreads 2",
    "",
  ].join("\n");
}

export function freshclamConfig(plan) {
  return [
    `DatabaseDirectory ${plan.databaseDirectory}`,
    "UpdateLogFile /tmp/kiorly-freshclam.log",
    "DatabaseMirror database.clamav.net",
    "ConnectTimeout 30",
    "ReceiveTimeout 60",
    "",
  ].join("\n");
}

async function signaturePresent(dir) {
  for (const name of ["main.cvd", "main.cld", "daily.cvd", "daily.cld"]) {
    try {
      await access(`${dir}/${name}`);
      return true;
    } catch {
      /* try the next signature file */
    }
  }
  return false;
}

function probe(host, port, timeoutMs) {
  return new Promise((resolve) => {
    const socket = net.connect({ host, port });
    const done = (ok) => {
      socket.destroy();
      resolve(ok);
    };
    socket.setTimeout(timeoutMs);
    socket.on("connect", () => done(true));
    socket.on("timeout", () => done(false));
    socket.on("error", () => done(false));
  });
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Start clamd on loopback. Never throws: DAM scans fail closed if the daemon is down. */
export async function startLocalClamd(env = process.env, deps = {}) {
  const plan = clamAvBootPlan(env);
  if (!plan.start) {
    log(`ClamAV local daemon skipped (${plan.reason})`);
    return { started: false, reason: plan.reason };
  }
  const spawnFn = deps.spawn ?? spawn;
  const write = deps.writeFile ?? writeFile;
  try {
    await write("/tmp/kiorly-clamd.conf", clamdConfig(plan));
    await write("/tmp/kiorly-freshclam.conf", freshclamConfig(plan));
  } catch (e) {
    log(`ClamAV config write failed: ${e?.message ?? e}; DAM publication stays fail-closed`);
    return { started: false, reason: "config" };
  }

  const refresh = () => {
    const child = spawnFn("freshclam", ["--config-file", "/tmp/kiorly-freshclam.conf"], { stdio: "inherit" });
    child.on?.("error", (e) => log(`freshclam failed: ${e.message}; existing signatures stay in use if present`));
    return child;
  };

  if (!(await (deps.signaturePresent ?? signaturePresent)(plan.databaseDirectory))) {
    log("ClamAV signatures missing; downloading before clamd start. DAM scans fail closed until then");
    refresh();
    for (let i = 0; i < 36; i++) {
      if (await (deps.signaturePresent ?? signaturePresent)(plan.databaseDirectory)) break;
      await sleep(deps.pollMs ?? 5000);
    }
  } else {
    refresh();
  }

  if (!(await (deps.signaturePresent ?? signaturePresent)(plan.databaseDirectory))) {
    log("ClamAV signatures still missing; clamd not started; DAM publication stays fail-closed");
    return { started: false, reason: "signatures" };
  }

  const daemon = spawnFn("clamd", ["--config-file", "/tmp/kiorly-clamd.conf"], { stdio: "inherit" });
  daemon.on?.("error", (e) => log(`clamd failed to start: ${e.message}; DAM publication stays fail-closed`));
  daemon.on?.("exit", (code) => log(`clamd exited ${code}; DAM publication stays fail-closed`));

  for (let i = 0; i < 30; i++) {
    if (await (deps.probe ?? probe)(plan.host, plan.port, 1000)) {
      log(`clamd listening on ${plan.host}:${plan.port}`);
      return { started: true, host: plan.host, port: plan.port };
    }
    await sleep(deps.pollMs ?? 1000);
  }
  log("clamd did not accept connections; DAM publication stays fail-closed");
  return { started: false, reason: "listen" };
}
