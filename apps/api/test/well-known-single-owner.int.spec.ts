import { readFileSync } from 'node:fs';
import { createCtx, TestCtx } from './harness';
import { walkVirtual } from './platform-src';


/** Packages E (public site) and H (deep links) once both wanted /.well-known/*: exactly ONE module owns the route (H, market/app-links.controller.ts); E never registers it. */
describe('/.well-known/* has exactly one owner', () => {
  let c: TestCtx;
  beforeAll(async () => { c = await createCtx(); });
  afterAll(async () => { await c.close(); });

  it('only market/app-links.controller.ts declares a .well-known route in the source tree', () => {
    // The tree is apps/api/src plus the @kiorly/platform sources under the same relative paths (the controller moved into the package); see test/platform-src.ts.
    const owners = walkVirtual('', (rel) => rel.endsWith('.ts') && !rel.endsWith('.spec.ts'))
      .filter((f) => /@Controller\(\s*['"]\/?\.well-known|\.(get|use|all)\(\s*\[?\s*['"]\/\.well-known/.test(readFileSync(f.abs, 'utf8')))
      .map((f) => f.rel);
    expect(owners).toEqual(['market/app-links.controller.ts']);
  });

  it.each(['/.well-known/apple-app-site-association', '/.well-known/assetlinks.json'])('%s answers JSON with no redirect and no HTML shell', async (path) => {
    const r = await c.http().get(path).redirects(0);
    expect(r.status).toBe(200);
    expect(r.headers['content-type']).toMatch(/application\/json/);
    expect(r.text).not.toMatch(/<html/i);
  });

  it('/.well-known/security.txt (RFC 9116) answers text with Contact and Expires, no redirect; the contact is a flagged placeholder until a person sets SECURITY_CONTACT', async () => {
    const r = await c.http().get('/.well-known/security.txt').redirects(0);
    expect(r.status).toBe(200);
    expect(r.headers['content-type']).toMatch(/text\/plain/);
    expect(r.text).toMatch(/^Contact: .+$/m); expect(r.text).toMatch(/^Expires: \d{4}-\d{2}-\d{2}T/m);
    expect(r.text).toContain('TODO_NEEDS_HUMAN'); expect(r.headers['x-kiorly-security-txt']).toBe('placeholder');
    process.env.SECURITY_CONTACT = 'mailto:security@example.test';
    try { const s = await c.http().get('/.well-known/security.txt'); expect(s.text).toContain('Contact: mailto:security@example.test'); expect(s.text).not.toContain('TODO_NEEDS_HUMAN'); } finally { delete process.env.SECURITY_CONTACT; }
  });
});
