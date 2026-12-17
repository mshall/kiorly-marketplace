import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
export const readJson = (p, d) => (existsSync(p) ? JSON.parse(readFileSync(p, 'utf8')) : d);
export const writeJson = (p, o) => writeFileSync(p, JSON.stringify(o, null, 2) + '\n');
export const arg = (n, d) => { const i = process.argv.indexOf(`--${n}`); return i > -1 ? (process.argv[i + 1]?.startsWith('--') ? true : process.argv[i + 1] ?? true) : d; };
export const git = (...a) => { try { return execFileSync('git', a, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim(); } catch { return null; } };
export async function http(url, { method = 'GET', timeout = 15000, headers = {}, body } = {}) {
  const c = new AbortController(); const t = setTimeout(() => c.abort(), timeout);
  try { const r = await fetch(url, { method, headers, body, signal: c.signal, redirect: 'manual' });
    const text = await r.text(); return { ok: true, status: r.status, headers: Object.fromEntries(r.headers), text, location: r.headers.get('location') };
  } catch (e) { return { ok: false, status: 0, error: String(e.cause?.code ?? e.code ?? e.message) }; } finally { clearTimeout(t); }
}
