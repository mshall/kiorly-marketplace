import { createHash } from 'node:crypto';
import { describe, expect, it } from '@jest/globals';
import { patientMarketplaceAcquisition as pma } from '@kiorly/engines';
import { PatientAcquisitionService } from './patient-acquisition.service';

function makePrisma(seed: { redemptions?: Array<{ jti: string; sub: string; orgRef: string; status: string; patientRef?: string | null }> } = {}) {
  const redemptions = [...(seed.redemptions ?? [])];
  return {
    activationRedemption: {
      findFirst: async ({ where }: { where: Record<string, unknown> }) => {
        const status = where.status as string | undefined;
        const jti = where.jti as string | undefined;
        const or = where.OR as Array<Record<string, string>> | undefined;
        const hit = redemptions.find((r) => {
          if (status && r.status !== status) return false;
          if (jti && !or) return r.jti === jti;
          if (!or) return false;
          return or.some((clause) => {
            if (clause.jti) return r.jti === clause.jti;
            return r.sub === clause.sub && r.orgRef === clause.orgRef;
          });
        });
        return hit ? { id: 'row_' + hit.jti, status: hit.status } : null;
      },
      create: async ({
        data,
      }: {
        data: { jti: string; sub: string; orgRef: string; status: string; patientRef?: string | null };
      }) => {
        if (redemptions.some((r) => r.jti === data.jti)) {
          const err = Object.assign(new Error('Unique constraint'), { code: 'P2002' });
          throw err;
        }
        if (
          data.status === 'REDEEMED' &&
          redemptions.some(
            (r) => r.status === 'REDEEMED' && r.sub === data.sub && r.orgRef === data.orgRef,
          )
        ) {
          const err = Object.assign(new Error('Unique constraint'), { code: 'P2002' });
          throw err;
        }
        redemptions.push({
          jti: data.jti,
          sub: data.sub,
          orgRef: data.orgRef,
          status: data.status,
          patientRef: data.patientRef ?? null,
        });
        return { id: 'row_' + data.jti, ...data, redeemedAt: new Date() };
      },
    },
  };
}

const PHONE = '+201000000001';
/** Every claim names its recipient; this binds a fixture claim to the test user's verified phone. */
const bind = (orgRef: string) => createHash('sha256').update(`acq-recipient:${orgRef}:${PHONE}`).digest('hex');

describe('PatientAcquisitionService (ADR-110)', () => {
  const secret = 'unit-test-activation-secret!!';
  const consent = {
    hasConsent: async (_sub: string, _purpose: string) => true,
  };
  const guardians = { guardianCheck: async () => ({ allowed: true }) } as never;

  it('views a valid mint and refuses garbage', () => {
    process.env.PATIENT_ACQUISITION_CLAIM_SECRET = secret;
    const svc = new PatientAcquisitionService(consent as never, makePrisma() as never, guardians);
    const token = pma.mintActivationClaim(secret, {
      jti: 'jti_unit_1',
      exp: Math.floor(Date.now() / 1000) + 600,
      providerDisplayName: 'Delta Care',
      vertical: 'CLINIC',
      marketCode: 'EG',
      orgRef: 'org_hash_x',
      locale: 'en',
    });
    const view = svc.view(token);
    expect(view.status).toBe('READY');
    expect(view.providerDisplayName).toBe('Delta Care');
    expect(() => svc.view('kxpa1.bad.sig')).toThrow();
  });

  it('redeem preview requires auth and derives alreadyLinked=false from empty ledger', async () => {
    process.env.PATIENT_ACQUISITION_CLAIM_SECRET = secret;
    const svc = new PatientAcquisitionService(consent as never, makePrisma() as never, guardians);
    const token = svc.mintFixture({
      jti: 'jti_unit_2',
      providerDisplayName: 'Delta Care',
      vertical: 'CLINIC',
      marketCode: 'EG',
      orgRef: 'org_hash_x',
      recipientBind: bind('org_hash_x'),
    });
    await expect(svc.redeemPreview(token, undefined)).rejects.toMatchObject({ code: 'AUTH_REQUIRED' });
    const r = await svc.redeemPreview(token, { sub: 'user_1', roles: [], phone: PHONE });
    expect(r.next).toBe('LINK_EXISTING');
    expect(r.attribution).toBe('EXISTING_ACCOUNT_LINKED');
    expect(r.derived).toEqual({ signedIn: true, alreadyLinked: false, consentGranted: true });
    expect(r.clinicalAccessGranted).toBe(false);
  });

  it('redeem preview refuses when MARKETPLACE_PROCESSING consent is absent on the server', async () => {
    process.env.PATIENT_ACQUISITION_CLAIM_SECRET = secret;
    const noConsent = new PatientAcquisitionService({ hasConsent: async () => false } as never, makePrisma() as never, guardians);
    const token = noConsent.mintFixture({
      jti: 'jti_unit_3',
      providerDisplayName: 'Delta Care',
      vertical: 'CLINIC',
      marketCode: 'EG',
      orgRef: 'org_hash_x',
      recipientBind: bind('org_hash_x'),
    });
    await expect(noConsent.redeemPreview(token, { sub: 'user_2', roles: [], phone: PHONE })).rejects.toMatchObject({
      code: 'CONSENT_REQUIRED',
    });
  });

  it('never falls back to FIELD_ENCRYPTION_KEY for claim signing', () => {
    delete process.env.PATIENT_ACQUISITION_CLAIM_SECRET;
    const svc = new PatientAcquisitionService(consent as never, makePrisma() as never, guardians);
    expect(() => svc.view('anything')).toThrow(/ACTIVATION_MISCONFIGURED|CLAIM_SECRET/i);
  });

  it('redeemConfirm writes ledger and subsequent preview reports alreadyLinked', async () => {
    process.env.PATIENT_ACQUISITION_CLAIM_SECRET = secret;
    const prisma = makePrisma();
    const svc = new PatientAcquisitionService(consent as never, prisma as never, guardians);
    const token = svc.mintFixture({
      jti: 'jti_unit_4',
      providerDisplayName: 'Delta Care',
      vertical: 'CLINIC',
      marketCode: 'EG',
      orgRef: 'org_hash_y',
      recipientBind: bind('org_hash_y'),
    });
    const confirmed = await svc.redeemConfirm(token, { sub: 'user_3', roles: [], phone: PHONE });
    expect(confirmed.redemptionId).toMatch(/^row_/);
    expect(confirmed.derived.alreadyLinked).toBe(true);
    expect(confirmed.clinicalAccessGranted).toBe(false);
    await expect(svc.redeemPreview(token, { sub: 'user_3', roles: [], phone: PHONE })).rejects.toMatchObject({ code: 'ALREADY_LINKED' });
    await expect(svc.redeemConfirm(token, { sub: 'user_3', roles: [], phone: PHONE })).rejects.toMatchObject({ code: 'ALREADY_LINKED' });
  });

  it('stores opaque patientRef from the claim and refuses concurrent subject+org via unique race', async () => {
    process.env.PATIENT_ACQUISITION_CLAIM_SECRET = secret;
    const prisma = makePrisma();
    const svc = new PatientAcquisitionService(consent as never, prisma as never, guardians);
    const patientRef = 'b'.repeat(64);
    const tokenA = svc.mintFixture({
      jti: 'jti_bind_a',
      providerDisplayName: 'Delta Care',
      vertical: 'CLINIC',
      marketCode: 'EG',
      orgRef: 'org_hash_bind',
      recipientBind: bind('org_hash_bind'),
      patientRef,
    });
    const tokenB = svc.mintFixture({
      jti: 'jti_bind_b',
      providerDisplayName: 'Delta Care',
      vertical: 'CLINIC',
      marketCode: 'EG',
      orgRef: 'org_hash_bind',
      recipientBind: bind('org_hash_bind'),
      patientRef,
    });
    const a = await svc.redeemConfirm(tokenA, { sub: 'user_bind', roles: [], phone: PHONE });
    expect(a.patientRef).toBe(patientRef);
    expect(a.identityBinding).toEqual({
      sub: 'user_bind',
      orgRef: 'org_hash_bind',
      patientRef,
      recipientBound: true,
      dependantId: null,
    });
    expect(a.clinicalAccessGranted).toBe(false);
    await expect(svc.redeemConfirm(tokenB, { sub: 'user_bind', roles: [], phone: PHONE })).rejects.toMatchObject({
      code: 'ALREADY_LINKED',
    });
  });

  it('refuses redeem when recipientBind does not match the Passport phone', async () => {
    process.env.PATIENT_ACQUISITION_CLAIM_SECRET = secret;
    const { createHash } = await import('node:crypto');
    const orgRef = 'org_hash_rb';
    const intended = createHash('sha256').update(`acq-recipient:${orgRef}:+201111111111`).digest('hex');
    const svc = new PatientAcquisitionService(consent as never, makePrisma() as never, guardians);
    const token = svc.mintFixture({
      jti: 'jti_rb_mismatch',
      providerDisplayName: 'Delta Care',
      vertical: 'CLINIC',
      marketCode: 'EG',
      orgRef,
      patientRef: 'd'.repeat(64),
      recipientBind: intended,
    });
    await expect(
      svc.redeemConfirm(token, { sub: 'user_rb', roles: [], phone: '+201222222222' }),
    ).rejects.toMatchObject({ code: 'RECIPIENT_MISMATCH' });
    await expect(svc.redeemConfirm(token, { sub: 'user_rb', roles: [] })).rejects.toMatchObject({
      code: 'RECIPIENT_PHONE_REQUIRED',
    });
  });

  it('binds recipient when Passport phone hashes to recipientBind and still denies clinical access', async () => {
    process.env.PATIENT_ACQUISITION_CLAIM_SECRET = secret;
    const { createHash } = await import('node:crypto');
    const orgRef = 'org_hash_rb_ok';
    const phone = '+201333333333';
    const recipientBind = createHash('sha256').update(`acq-recipient:${orgRef}:${phone}`).digest('hex');
    const patientRef = 'e'.repeat(64);
    const svc = new PatientAcquisitionService(consent as never, makePrisma() as never, guardians);
    const token = svc.mintFixture({
      jti: 'jti_rb_ok',
      providerDisplayName: 'Delta Care',
      vertical: 'CLINIC',
      marketCode: 'EG',
      orgRef,
      patientRef,
      recipientBind,
    });
    const r = await svc.redeemConfirm(token, { sub: 'user_rb_ok', roles: [], phone });
    expect(r.identityBinding).toEqual({
      sub: 'user_rb_ok',
      orgRef,
      patientRef,
      recipientBound: true,
      dependantId: null,
    });
    expect(r.clinicalAccessGranted).toBe(false);
  });

  it('refuses redeem after revokeJti even with a valid unexpired claim', async () => {
    process.env.PATIENT_ACQUISITION_CLAIM_SECRET = secret;
    const prisma = makePrisma();
    const svc = new PatientAcquisitionService(consent as never, prisma as never, guardians);
    const token = svc.mintFixture({
      jti: 'jti_revoked_1',
      providerDisplayName: 'Delta Care',
      vertical: 'CLINIC',
      marketCode: 'EG',
      orgRef: 'org_hash_rev',
      recipientBind: bind('org_hash_rev'),
      patientRef: 'c'.repeat(64),
    });
    await svc.revokeJti('jti_revoked_1');
    await expect(svc.redeemConfirm(token, { sub: 'user_rev', roles: [], phone: PHONE })).rejects.toMatchObject({
      code: 'ACTIVATION_REVOKED',
    });
  });

  it('treats prior subject+org redemption as alreadyLinked even with a new jti', async () => {
    process.env.PATIENT_ACQUISITION_CLAIM_SECRET = secret;
    const prisma = makePrisma({
      redemptions: [{ jti: 'old_jti', sub: 'user_4', orgRef: 'org_hash_z', status: 'REDEEMED' }],
    });
    const svc = new PatientAcquisitionService(consent as never, prisma as never, guardians);
    const token = svc.mintFixture({
      jti: 'new_jti',
      providerDisplayName: 'Delta Care',
      vertical: 'CLINIC',
      marketCode: 'EG',
      orgRef: 'org_hash_z',
      recipientBind: bind('org_hash_z'),
    });
    await expect(svc.redeemPreview(token, { sub: 'user_4', roles: [], phone: PHONE })).rejects.toMatchObject({ code: 'ALREADY_LINKED' });
    expect(await svc.isAlreadyLinked('user_4', 'new_jti', 'org_hash_z')).toBe(true);
  });
});
