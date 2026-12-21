import { createHash, randomBytes } from 'node:crypto';

/** Real Passport phone-OTP sign-in (authorization code + PKCE S256) against a dev IdP, the way a browser does it. Seeded numbers accept 000000 (KX_DEV_OTP_BYPASS, dev only). */
class Jar {
  private jar = new Map<string, string>();
  private ip = `10.9.${Math.floor(Math.random() * 250)}.${1 + Math.floor(Math.random() * 250)}`;
  async req(url: string, init: { method?: string; form?: Record<string, string> } = {}): Promise<Response> {
    const headers: Record<string, string> = { 'x-forwarded-for': this.ip, 'user-agent': 'KiorexCloseE2E/1.0' };
    if (this.jar.size) headers.cookie = [...this.jar].map(([k, v]) => `${k}=${v}`).join('; ');
    let body: string | undefined;
    if (init.form) { headers['content-type'] = 'application/x-www-form-urlencoded'; body = new URLSearchParams(init.form).toString(); }
    const res = await fetch(url, { method: init.method, headers, body, redirect: 'manual' });
    for (const sc of res.headers.getSetCookie()) {
      const [pair] = sc.split(';'); const i = pair!.indexOf('=');
      const name = pair!.slice(0, i), val = pair!.slice(i + 1);
      if (!val || /expires=Thu, 01 Jan 1970/i.test(sc)) this.jar.delete(name); else this.jar.set(name, val);
    }
    return res;
  }
  async follow(res: Response, base: string, stopAt: string): Promise<{ res: Response; url: string }> {
    let url = base;
    while (res.status >= 300 && res.status < 400) { url = new URL(res.headers.get('location')!, url).toString(); if (url.startsWith(stopAt)) return { res, url }; res = await this.req(url); }
    return { res, url };
  }
}
export const decodeJwt = (t: string): Record<string, any> => JSON.parse(Buffer.from(t.split('.')[1]!, 'base64url').toString());

export async function passportLogin(passport: string, phone: string, o: { clientId?: string; redirectUri?: string; otp?: string } = {}) {
  const clientId = o.clientId ?? 'kiorly-web'; const redirectUri = o.redirectUri ?? 'http://localhost:5180/auth/callback';
  const b = new Jar(); const verifier = randomBytes(32).toString('base64url'); const state = randomBytes(8).toString('hex');
  const q = new URLSearchParams({ client_id: clientId, redirect_uri: redirectUri, response_type: 'code', scope: 'openid profile phone kx offline_access', state, code_challenge: createHash('sha256').update(verifier).digest('base64url'), code_challenge_method: 'S256', ui_locales: 'en', prompt: 'login' });
  let r = await b.req(`${passport}/auth?${q}`);
  const { url } = await b.follow(r, passport, redirectUri);
  const uid = new URL(url).pathname.split('/')[2];
  r = await b.req(`${passport}/interaction/${uid}`); if (r.status !== 200) throw new Error(`phone page ${r.status}`);
  r = await b.req(`${passport}/interaction/${uid}/phone`, { method: 'POST', form: { phone, lang: 'en' } }); if (r.status !== 200) throw new Error(`send otp ${r.status}`);
  r = await b.req(`${passport}/interaction/${uid}/verify`, { method: 'POST', form: { code: o.otp ?? '000000', lang: 'en' } });
  if (r.status === 200 && (await r.clone().text()).includes(`/interaction/${uid}/totp`)) throw new Error('TOTP required (privileged role): not used by this suite');
  if (r.status === 200) r = await b.req(`${passport}/interaction/${uid}/finish`, { method: 'POST', form: { lang: 'en' } });
  const end = await b.follow(r, passport, redirectUri);
  if (!end.url.startsWith(redirectUri)) throw new Error(`no callback: ${end.res.status} ${end.url}`);
  const cb = new URL(end.url); if (cb.searchParams.get('state') !== state) throw new Error('state mismatch');
  const tr = await fetch(`${passport}/token`, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ grant_type: 'authorization_code', code: cb.searchParams.get('code')!, redirect_uri: redirectUri, code_verifier: verifier, client_id: clientId }) });
  const tj: any = await tr.json(); if (!tr.ok) throw new Error(`token exchange: ${JSON.stringify(tj)}`);
  const claims = decodeJwt(tj.access_token);
  return { accessToken: tj.access_token as string, sub: claims.sub as string, sid: claims.sid as string | undefined, claims };
}
