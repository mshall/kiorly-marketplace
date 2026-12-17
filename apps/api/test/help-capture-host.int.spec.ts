import { existsSync, writeFileSync } from 'node:fs';
import { createCtx, TestCtx } from './harness';

/**
 * Screenshot capture host (Workstream F, tools/help/capture-screenshots.mjs). NOT a test: it is skipped unless HELP_CAPTURE_HOST=1.
 * It boots the real API application against a private database with synthetic staff tokens, listens on HELP_CAPTURE_PORT, writes the tokens to
 * HELP_CAPTURE_OUT and waits until HELP_CAPTURE_OUT + '.stop' exists. No real user, patient, credential or provider is involved; PSP and messaging stay in mock mode.
 */
const on = process.env.HELP_CAPTURE_HOST === '1';
(on ? describe : describe.skip)('help capture host', () => {
  let c: TestCtx;
  beforeAll(async () => {
    process.env.CONTROL_CENTER_PROVIDER_360_ENABLED = 'true';
    process.env.CONTROL_CENTER_COMMERCIAL_MANAGEMENT_ENABLED = 'true';
    process.env.CONTROL_CENTER_REPORTING_ENABLED = 'true';
    c = await createCtx();
  });
  afterAll(async () => { await c?.close(); });
  it('serves until stopped', async () => {
    const out = process.env.HELP_CAPTURE_OUT!;
    await c.app.listen(Number(process.env.HELP_CAPTURE_PORT ?? 4010), '127.0.0.1');
    const mk = (sub: string, roles: string[]) => c.token({ sub, roles, email: `${sub}@synthetic.invalid`, claims: { acr: 'urn:kiorex:acr:mfa', amr: ['otp', 'totp', 'mfa'], auth_time: Math.floor(Date.now() / 1000) } });
    writeFileSync(out, JSON.stringify({ port: Number(process.env.HELP_CAPTURE_PORT ?? 4010), users: {
      owner: { sub: 'help_cap_owner', name: 'Synthetic Owner', roles: ['platform_owner'], token: await mk('help_cap_owner', ['platform_owner']) },
      marketing: { sub: 'help_cap_marketing', name: 'Synthetic Marketer', roles: ['marketing'], token: await mk('help_cap_marketing', ['marketing']) },
    } }));
    const deadline = Date.now() + 15 * 60_000;
    while (!existsSync(`${out}.stop`) && Date.now() < deadline) await new Promise((r) => setTimeout(r, 500));
  }, 16 * 60_000);
});
