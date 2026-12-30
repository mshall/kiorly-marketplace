/**
 * Q-534 C10 slice S3d (PatientProfile port reads): tests for the two sites convertible on the `patient-identity` contract at 0.87.0.
 *  - `passport-v3-g3/app-control.service.ts` optIn (R26) via N1 `profileFacts` (`exists`/`live`/`hasPhone`; the selected names were unused);
 *  - `growth/lifecycle/send-gate.service.ts` evaluate (indirect `profileBySub`) via N1 `profileFacts` + N7 `contactChannelState`
 *    (`hasAddress`/`suppressed` booleans; the address is hashed on the owner and never crosses).
 * The other 11 S3d sites need fields the owner contract does not expose (`createdAt`, display names, phone→sub) and stay class F
 * (mailbox QUESTION `20261229T0650Z`). Synthetic subjects only; the port is stubbed; no database, no network.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { AppControlService, CURRENT_TERMS_VERSION } from './passport-v3-g3/app-control.service';
import { SendGateService, type SendRequest } from './growth/lifecycle/send-gate.service';
import { defaultQuiet } from './growth/lifecycle/quiet-hours';
import { PatientProfileOps, profileUnavailable, type ProfileFacts } from './common/ports/patient-profile-ops';

const SRC = join(__dirname);
const read = (rel: string) => readFileSync(join(SRC, rel), 'utf8');
const NOW = new Date('2027-03-10T10:00:00Z'); // 12:00 Cairo, outside the default quiet window
const SUB = 'sub_s3d';

// ─────────────────────────── app-control.optIn (R26): N1 profileFacts ───────────────────────────
describe('C10 S3d app-control.optIn: identityVerified and onProfile come from N1 profileFacts only', () => {
  const facts = (o: Partial<ProfileFacts> = {}): ProfileFacts => ({ exists: true, live: true, hasPhone: true, hasEmail: true, ...o });
  const body = { region: 'EG', service: 'consultation', basis: 'USER_CHOICE', acceptedTermsVersion: CURRENT_TERMS_VERSION, supplied: [] };
  const svcFor = (answer: () => Promise<ProfileFacts>, user: Record<string, unknown> = { sub: SUB, emailVerified: true }) => {
    const update = jest.fn(async () => ({ state: 'OPTED_IN', agreementVersion: CURRENT_TERMS_VERSION }));
    const audit = jest.fn(async () => ({}));
    const findUnique = jest.fn(async () => ({ id: 'part_1', state: 'TERMS_SHOWN', termsVersion: CURRENT_TERMS_VERSION }));
    const svc = Object.create(AppControlService.prototype) as Record<string, unknown>;
    svc.prisma = { passportV3Participation: { findUnique, update }, passportV3Audit: { create: audit } };
    svc.launch = {};
    svc.profiles = { marketOf: async () => 'EG' };
    const profileFacts = jest.fn(answer);
    svc.profileOps = { profileFacts };
    svc.decisionAllows = async () => ({ allows: true });
    return { svc: svc as unknown as AppControlService, profileFacts, update, audit, user: user as never };
  };

  it('live profile with a phone and a verified e-mail: opt-in succeeds and the ops client is asked for the subject only', async () => {
    const h = svcFor(async () => facts());
    await expect(h.svc.optIn(h.user, body, NOW)).resolves.toMatchObject({ state: 'OPTED_IN', directCareUnaffected: true });
    expect(h.profileFacts).toHaveBeenCalledWith(SUB);
    expect(h.update).toHaveBeenCalledTimes(1);
  });

  it('no phone on the profile (hasPhone false): refused MISSING_FIELDS, nothing written (same rule as the old !!profile.phone)', async () => {
    const h = svcFor(async () => facts({ hasPhone: false }));
    await expect(h.svc.optIn(h.user, body, NOW)).rejects.toMatchObject({ status: 409, code: 'OPT_IN_REFUSED' });
    expect(h.update).not.toHaveBeenCalled();
  });

  it('deleted profile (live false): identity is not verified, opt-in refused and nothing written (same rule as the old !deletedAt)', async () => {
    const h = svcFor(async () => facts({ live: false }));
    await expect(h.svc.optIn(h.user, body, NOW)).rejects.toMatchObject({ status: 409, code: 'OPT_IN_REFUSED' });
    expect(h.update).not.toHaveBeenCalled();
  });

  it('unverified e-mail: refused regardless of the profile facts (unchanged rule)', async () => {
    const h = svcFor(async () => facts(), { sub: SUB, emailVerified: false });
    await expect(h.svc.optIn(h.user, body, NOW)).rejects.toMatchObject({ status: 409, code: 'OPT_IN_REFUSED' });
    expect(h.update).not.toHaveBeenCalled();
  });

  it('owner unavailable: typed 503, no participation write and no audit row (fail closed, never a guessed identity)', async () => {
    const h = svcFor(async () => { throw profileUnavailable('TIMEOUT'); });
    await expect(h.svc.optIn(h.user, body, NOW)).rejects.toMatchObject({ status: 503, code: 'OWNER_PORT_UNAVAILABLE' });
    expect(h.update).not.toHaveBeenCalled();
    expect(h.audit).not.toHaveBeenCalled();
  });

  it('source pin: app-control holds no PatientProfile delegate read and no name/phone/deletedAt select', () => {
    const src = read('passport-v3-g3/app-control.service.ts');
    expect(src).not.toMatch(/\.patientProfile\b/);
    expect(src).not.toMatch(/select:\s*\{[^}]*\b(?:nameEn|nameAr|phone|deletedAt)\b/);
    expect(src).toMatch(/this\.profileOps\.profileFacts\(u\.sub\)/);
  });
});

// ─────────────────────────── send-gate.evaluate (indirect profileBySub): N1 + N7 ───────────────────────────
describe('C10 S3d send-gate.evaluate: market/hasAddress from N1, suppression from N7 (no raw address crosses)', () => {
  const policy = { versionId: 'v1', version: 1, source: 'ACTIVE', caps: { perDay: 1, perWeek: 3 }, quiet: defaultQuiet('EG'), holdoutBps: 0, journeys: {} };
  const facts = (o: Partial<ProfileFacts> = {}): ProfileFacts => ({ exists: true, live: true, hasPhone: true, hasEmail: true, market: 'SA', ...o });
  const req = (channel: SendRequest['channel'], messageClass: SendRequest['step']['messageClass'] = 'MARKETING'): SendRequest => ({
    sub: SUB, def: { key: 's3d' } as never, step: { step: 1, kind: 'BOOKING_RECOVERY', messageClass, purpose: messageClass === 'MARKETING' ? 'MARKETING' : 'SERVICE' } as never,
    channel, anchorId: 'a1', anchorParams: {}, now: NOW, policy: policy as never, marketingFlagOn: true, journeyEnabled: true,
  });
  const gateFor = (o: { facts?: () => Promise<ProfileFacts>; suppressed?: boolean; channelFail?: boolean; channels?: (channels: readonly string[]) => Array<{ channel: string; hasAddress: boolean; suppressed: boolean }> } = {}) => {
    const profileFacts = jest.fn(o.facts ?? (async () => facts()));
    const contactChannels = jest.fn(async (_sub: string, channels: readonly string[], _market?: string) => {
      if (o.channelFail) throw profileUnavailable('OWNER_ERROR');
      const rows = o.channels ? o.channels(channels) : channels.map((c) => ({ channel: c, hasAddress: true, suppressed: o.suppressed === true }));
      return new Map(rows.map((r): [string, { hasAddress: boolean; suppressed: boolean }] => [r.channel, { hasAddress: r.hasAddress, suppressed: r.suppressed }]));
    });
    const prisma = {};
    const engagement = { activeDevices: async () => [{ id: 'd1' }], marketingSentSince: async () => [] };
    const prefCentre = { consentDefaults: async () => ({ maxMarketingPerDay: 1, maxMarketingPerWeek: 3 }) };
    const gate = new SendGateService(
      prisma as never, { hasConsent: async () => true } as never, engagement as never, prefCentre as never,
      { marketOf: async () => 'SA' } as never, { channel: async () => null } as never, { profileFacts, contactChannels } as never,
      { byDedupeKey: async () => null, byId: async () => null } as never,
      { activeDevices: async () => [{ id: 'd1' }] } as never,
    );
    return { gate, profileFacts, contactChannels };
  };

  it('owner suppression on N7 blocks a marketing send with SUPPRESSED; N7 is asked for that one channel and the owner market', async () => {
    const { gate, profileFacts, contactChannels } = gateFor({ suppressed: true });
    const { outcome, input } = await gate.evaluate(req('EMAIL'));
    expect(outcome).toEqual({ decision: 'SKIP', reason: 'SUPPRESSED' });
    expect(input.suppressed).toBe(true);
    expect(input.hasAddress).toBe(true); // from N1 hasEmail, no address value read
    expect(profileFacts).toHaveBeenCalledWith(SUB);
    expect(contactChannels).toHaveBeenCalledWith(SUB, ['EMAIL'], 'SA');
  });

  it('a marketing SMS with hasPhone true and not suppressed sends; suppression is read from N7, never from a raw phone', async () => {
    const { gate, contactChannels } = gateFor({ suppressed: false });
    const { outcome, input } = await gate.evaluate(req('SMS'));
    expect(outcome).toEqual({ decision: 'SEND', reason: 'OK' });
    expect(input).toMatchObject({ suppressed: false, hasAddress: true });
    expect(contactChannels).toHaveBeenCalledTimes(1);
    expect(contactChannels.mock.calls[0]?.[1]).toEqual(['SMS']);
  });

  it('hasAddress comes from the N1 boolean: a profile without a phone has no SMS address (NO_ADDRESS) and no address is read', async () => {
    const { gate, contactChannels } = gateFor({ facts: async () => facts({ hasPhone: false }), channels: () => [{ channel: 'SMS', hasAddress: false, suppressed: false }] });
    const { outcome, input } = await gate.evaluate(req('SMS'));
    expect(outcome).toEqual({ decision: 'SKIP', reason: 'NO_ADDRESS' });
    expect(input.hasAddress).toBe(false);
    expect(contactChannels).toHaveBeenCalledTimes(1);
  });

  it('non-marketing classes never consult N7 and neither an opt-out nor a suppression can block them (unchanged gate rule)', async () => {
    for (const messageClass of ['TRANSACTIONAL', 'SECURITY', 'CLINICAL'] as const) {
      const { gate, contactChannels } = gateFor({ suppressed: true });
      const { outcome, input } = await gate.evaluate(req('EMAIL', messageClass));
      expect(outcome).toEqual({ decision: 'SEND', reason: 'OK' });
      expect(input.suppressed).toBe(false);
      expect(contactChannels).not.toHaveBeenCalled();
    }
  });

  it('PUSH keeps its device-based hasAddress and INAPP stays exempt; neither consults N7 for suppression', async () => {
    const push = gateFor({ suppressed: true });
    expect((await push.gate.evaluate(req('PUSH'))).outcome).toEqual({ decision: 'SEND', reason: 'OK' });
    expect(push.contactChannels).not.toHaveBeenCalled();
    const inapp = gateFor({ suppressed: true });
    const r = await inapp.gate.evaluate(req('INAPP'));
    expect(r.outcome).toEqual({ decision: 'SEND', reason: 'OK' });
    expect(r.input.hasAddress).toBe(true);
    expect(inapp.contactChannels).not.toHaveBeenCalled();
  });

  it('N1 owner failure: typed 503, never a guessed market/address', async () => {
    const { gate } = gateFor({ facts: async () => { throw profileUnavailable('TIMEOUT'); } });
    await expect(gate.evaluate(req('EMAIL'))).rejects.toMatchObject({ status: 503, code: 'OWNER_PORT_UNAVAILABLE' });
  });

  it('N7 owner failure on a marketing send: typed 503, never "not suppressed"', async () => {
    const { gate } = gateFor({ channelFail: true });
    await expect(gate.evaluate(req('EMAIL'))).rejects.toMatchObject({ status: 503, code: 'OWNER_PORT_UNAVAILABLE' });
  });

  it('source pins: send-gate holds no profileBySub / PatientProfile delegate, holds the ops client, and S3c preference read stays', () => {
    const src = read('growth/lifecycle/send-gate.service.ts');
    expect(src).not.toMatch(/profileBySub/);
    expect(src).not.toMatch(/\.patientProfile\b/);
    expect(src).not.toMatch(/\.email\b|\.phone\b/);
    expect(src).toMatch(/this\.profileOps\.profileFacts\(/);
    expect(src).toMatch(/this\.profileOps\.contactChannels\(/);
    expect(src).toMatch(/this\.prefs\.channel\(/);
  });
});

// ─────────────────────────── N7 wrapper on PatientProfileOps (port wiring, fail-closed) ───────────────────────────
describe('C10 S3d PatientProfileOps.contactChannels (N7): contract keys only and fail closed', () => {
  const opsOver = (handlers: Record<string, unknown>) => {
    const h: Record<string, ReturnType<typeof jest.fn>> = Object.fromEntries(Object.entries(handlers).map(([k, v]) => [k, jest.fn(v as never)]));
    const ops = new PatientProfileOps({} as never, { get: () => ({ get: () => h }) } as never);
    return { ops, h };
  };

  it('sends only {sub, channels, market} and returns the per-channel booleans; profileFacts sends only {sub}', async () => {
    const { ops, h } = opsOver({
      profileFacts: async () => ({ exists: true, live: true, hasPhone: true, hasEmail: true, market: 'SA' }),
      contactChannelState: async () => ({ items: [{ channel: 'EMAIL', hasAddress: true, suppressed: true }] }),
    });
    await expect(ops.contactChannels(SUB, ['EMAIL'], 'SA')).resolves.toEqual(new Map([['EMAIL', { hasAddress: true, suppressed: true }]]));
    expect(h.contactChannelState!.mock.calls[0]?.[0]).toEqual({ sub: SUB, channels: ['EMAIL'], market: 'SA' });
    expect(Object.keys(h.contactChannelState!.mock.calls[0]?.[0] as object).sort()).toEqual(['channels', 'market', 'sub']);
    await ops.profileFacts(SUB);
    expect(h.profileFacts!.mock.calls[0]?.[0]).toEqual({ sub: SUB });
  });

  it.each([
    ['no items array', async () => ({})],
    ['an empty page', async () => ({ items: [] })],
    ['another channel only', async () => ({ items: [{ channel: 'SMS', hasAddress: true, suppressed: false }] })],
    ['a non-boolean hasAddress', async () => ({ items: [{ channel: 'EMAIL', hasAddress: 'yes', suppressed: false }] })],
    ['a non-boolean suppressed', async () => ({ items: [{ channel: 'EMAIL', hasAddress: true, suppressed: 1 }] })],
  ])('a malformed owner answer (%s) is the typed 503, never a default', async (_name, answer) => {
    const { ops } = opsOver({ contactChannelState: answer });
    await expect(ops.contactChannels(SUB, ['EMAIL'])).rejects.toMatchObject({ status: 503, code: 'OWNER_PORT_UNAVAILABLE' });
  });

  it('an unavailable owner is the typed 503 (no "not suppressed" default)', async () => {
    const { ops } = opsOver({ contactChannelState: async () => { throw new Error('socket hang up'); } });
    await expect(ops.contactChannels(SUB, ['EMAIL'])).rejects.toMatchObject({ status: 503, code: 'OWNER_PORT_UNAVAILABLE' });
  });

  it('invalid channel input is refused before any owner call; the class F ops stay absent', async () => {
    const { ops, h } = opsOver({ contactChannelState: async () => ({ items: [] }) });
    await expect(ops.contactChannels(SUB, [])).rejects.toMatchObject({ status: 400, code: 'INVALID_INPUT' });
    await expect(ops.contactChannels(SUB, ['FAX'] as never)).rejects.toMatchObject({ status: 400, code: 'INVALID_INPUT' });
    expect(h.contactChannelState).not.toHaveBeenCalled();
    for (const classF of ['displayNames', 'resolveSubByPhone', 'confirmAddressPhone', 'liftOwnOptOut', 'profileCreatedAt', 'listDisplayNames']) {
      expect((ops as unknown as Record<string, unknown>)[classF]).toBeUndefined();
    }
  });

  it('in-process fallback (no PortClients) calls the shared owner PatientService methods with the same input', async () => {
    const patients = {
      profileFacts: jest.fn(async () => ({ exists: true, live: true, hasPhone: true, hasEmail: false })),
      contactChannelState: jest.fn(async () => ({ items: [{ channel: 'SMS', hasAddress: true, suppressed: false }] })),
    };
    const ops = new PatientProfileOps(patients as never);
    await expect(ops.contactChannels(SUB, ['SMS'], 'EG')).resolves.toEqual(new Map([['SMS', { hasAddress: true, suppressed: false }]]));
    expect(patients.contactChannelState).toHaveBeenCalledWith({ sub: SUB, channels: ['SMS'], market: 'EG' });
    await expect(ops.profileFacts(SUB)).resolves.toMatchObject({ exists: true, hasPhone: true });
  });
});
