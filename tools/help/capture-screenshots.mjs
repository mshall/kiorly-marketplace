#!/usr/bin/env node
/**
 * Real screenshots for the Help Center (Workstream F). Playwright drives the real ops console; synthetic data only; numbered callouts are placed on live elements.
 *
 *   Local stack (default):
 *     TEST_DATABASE_URL=postgresql://...  (a PRIVATE database, never a shared one; migrations are applied by the jest global setup)
 *     [HELP_JEST_MAPPER='{"^@kiorly/contracts$": ...}']  only when node_modules is stale against vendor/ (see Docs/help/AUTHORING.md)
 *     node tools/help/capture-screenshots.mjs
 *   It starts the API host (apps/api/test/help-capture-host.int.spec.ts), the ops dev server on 5191, signs a synthetic user in by writing the oidc-client
 *   user into sessionStorage, captures every shot of Docs/help/capture-plan.json into Docs/help/media/<articleId>/, then stops what it started.
 *
 *   Hosted (later wave): HELP_CAPTURE_BASE_URL + HELP_CAPTURE_AUTHORITY + HELP_CAPTURE_CLIENT_ID + HELP_CAPTURE_TOKEN_FILE; no local stack is started.
 */
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as sleep } from 'node:timers/promises';
import os from 'node:os';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const plan = JSON.parse(readFileSync(join(ROOT, 'Docs/help/capture-plan.json'), 'utf8'));
const hosted = !!process.env.HELP_CAPTURE_BASE_URL;
const only = process.argv.find((a) => a.startsWith('--only='))?.slice(7);
const children = [];
const stop = () => { for (const c of children) { try { c.kill('SIGTERM'); } catch { /* already gone */ } } };
process.on('exit', stop); process.on('SIGINT', () => { stop(); process.exit(130); });

const run = (cmd, args, opts) => { const c = spawn(cmd, args, { stdio: ['ignore', 'pipe', 'pipe'], ...opts }); children.push(c); let log = ''; c.stdout.on('data', (d) => { log += d; }); c.stderr.on('data', (d) => { log += d; }); c.getLog = () => log; return c; };
async function waitFor(fn, ms, what) { const end = Date.now() + ms; while (Date.now() < end) { try { const v = await fn(); if (v) return v; } catch { /* retry */ } await sleep(500); } throw new Error(`timeout waiting for ${what}`); }

let base, authority, clientId, tokens, outFile;
if (hosted) {
  base = process.env.HELP_CAPTURE_BASE_URL; authority = process.env.HELP_CAPTURE_AUTHORITY; clientId = process.env.HELP_CAPTURE_CLIENT_ID ?? 'kiorex-ops';
  tokens = JSON.parse(readFileSync(process.env.HELP_CAPTURE_TOKEN_FILE, 'utf8'));
} else {
  if (!process.env.TEST_DATABASE_URL) { console.error('TEST_DATABASE_URL is required: point it at a PRIVATE Postgres database (never a shared one).'); process.exit(2); }
  outFile = join(os.tmpdir(), `help-capture-${process.pid}.json`);
  const env = { ...process.env, HELP_CAPTURE_HOST: '1', HELP_CAPTURE_OUT: outFile, HELP_CAPTURE_PORT: '4010', NODE_OPTIONS: '--experimental-vm-modules --max-old-space-size=8192' };
  const args = ['jest', '--selectProjects', 'integration', '--runInBand', '--forceExit', '--testPathPatterns', 'help-capture-host'];
  if (process.env.HELP_JEST_MAPPER) args.push('--moduleNameMapper', process.env.HELP_JEST_MAPPER);
  const host = run('npx', args, { cwd: join(ROOT, 'apps/api'), env });
  tokens = await waitFor(() => existsSync(outFile) && JSON.parse(readFileSync(outFile, 'utf8')), 240_000, `API host (log tail: ${host.getLog().slice(-400)})`).catch((e) => { console.error(e.message, '\n', host.getLog().slice(-1500)); process.exit(1); });
  const vite = run('npx', ['vite', '--port', '5191', '--strictPort', '--host', '127.0.0.1'], { cwd: join(ROOT, 'apps/ops'), env: { ...process.env, KIOREX_API_URL: 'http://127.0.0.1:4010' } });
  base = 'http://127.0.0.1:5191'; authority = 'http://localhost:4400'; clientId = 'kiorex-ops';
  await waitFor(async () => (await fetch(base)).ok, 90_000, `ops dev server (${vite.getLog().slice(-300)})`);
}

const require = createRequire(join(ROOT, 'apps/ops/package.json'));
const { chromium } = require('@playwright/test');
const browser = await chromium.launch();
const results = [];
try {
  for (const shot of plan.shots) {
    if (only && shot.articleId !== only) continue;
    const u = tokens.users[shot.user];
    const ctx = await browser.newContext({ viewport: plan.viewport, locale: 'en-US', timezoneId: 'Africa/Cairo', colorScheme: 'light' });
    const page = await ctx.newPage();
    const user = { id_token: u.token, access_token: u.token, token_type: 'Bearer', scope: 'openid profile', profile: { sub: u.sub, name: u.name, iss: authority, aud: clientId, exp: 4102444800, iat: 1 }, expires_at: Math.floor(Date.now() / 1000) + 3600 };
    await page.addInitScript(([k, v]) => { try { window.sessionStorage.setItem(k, v); window.localStorage.setItem('kx-lang', 'en'); } catch { /* ignore */ } }, [`oidc.user:${authority}:${clientId}`, JSON.stringify(user)]);
    await page.goto(base + shot.route, { waitUntil: 'networkidle' });
    await page.waitForSelector(shot.waitFor, { timeout: 30_000 }).catch(async (e) => { const t = (await page.locator('body').innerText().catch(() => '')).slice(0, 400); if (process.env.HELP_CAPTURE_DEBUG) await page.screenshot({ path: join(os.tmpdir(), `help-capture-debug-${shot.articleId}.png`) }); throw new Error(`${shot.articleId}: ${shot.waitFor} not found at ${page.url()}; page says: ${t}`, { cause: e }); });
    await page.evaluate((callouts) => {
      for (const c of callouts) {
        const el = document.querySelector(c.selector); if (!el) continue;
        const r = el.getBoundingClientRect();
        const b = document.createElement('div'); b.textContent = String(c.n);
        Object.assign(b.style, { position: 'fixed', zIndex: '99999', left: `${Math.max(2, r.left - 10)}px`, top: `${Math.max(2, r.top - 10)}px`, width: '24px', height: '24px', borderRadius: '50%', background: '#e11d48', color: '#fff', font: '700 13px/24px system-ui', textAlign: 'center', boxShadow: '0 0 0 2px #fff' });
        const o = document.createElement('div');
        Object.assign(o.style, { position: 'fixed', zIndex: '99998', left: `${r.left}px`, top: `${r.top}px`, width: `${r.width}px`, height: `${r.height}px`, outline: '2px solid #e11d48', pointerEvents: 'none', borderRadius: '6px' });
        document.body.append(o, b);
      }
    }, shot.callouts);
    const dir = join(ROOT, 'Docs/help/media', shot.articleId); mkdirSync(dir, { recursive: true });
    await page.screenshot({ path: join(dir, shot.file) });
    results.push(`${shot.articleId}/${shot.file}`);
    await ctx.close();
  }
} finally {
  await browser.close();
  if (outFile) writeFileSync(`${outFile}.stop`, 'stop');
  await sleep(1500); stop();
  if (outFile) for (const f of [outFile, `${outFile}.stop`]) { try { rmSync(f); } catch { /* ignore */ } }
}
console.log(`captured ${results.length}: ${results.join(', ')}`);
