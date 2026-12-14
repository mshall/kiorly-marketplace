import { createHmac } from 'node:crypto';
import type { TestCtx } from './harness';
import { futureSlot, seedProvider } from './harness';

/**
 * Shared synthetic fixtures for the Control Center A–O business acceptance suites (master prompt §38).
 * Every subject, organisation, record and amount here is synthetic; nothing points at a real tenant, patient or PSP.
 */
export type Auth = Record<string, string>;
export const V1 = '/api/v1';
export const CC = `${V1}/admin/internal/control-center`;
export const PHI_MARKER = 'AO-SYNTHETIC-PHI-7f3a';

/**
 * A staff token optionally pinned to a market through X-Kiorly-Market (legacy X-Kiorex-Market still accepted by the API).
 * Default: fresh MFA step-up (acr + auth_time). Pass `mfa: false` for a session without step-up,
 * or `authAgeSeconds` to mint a stale MFA claim (still has acr/amr, but older than STEP_UP_MAX_AGE_S).
 */
export async function staff(c: TestCtx, sub: string, roles: string[], o: { market?: string; mfa?: boolean; authAgeSeconds?: number } = {}): Promise<Auth> {
  const mfa = o.mfa === false
    ? { noStepUp: true }
    : { acr: 'urn:kiorex:acr:mfa', amr: ['otp', 'totp', 'mfa'], auth_time: Math.floor(Date.now() / 1000) - (o.authAgeSeconds ?? 0) };
  const h: Auth = { Authorization: `Bearer ${await c.token({ sub, roles, email: `${sub}@synthetic.invalid`, claims: mfa })}` };
  if (o.market) h['X-Kiorly-Market'] = o.market;
  return h;
}

/** A LIVE synthetic provider plus a signed-in synthetic patient with a profile, ready to book. */
export async function marketplaceFixture(c: TestCtx, o: { tenantId?: string; clinicId?: string; depositAmount?: number } = {}) {
  c.kiorly.slots = [futureSlot(72), futureSlot(96), futureSlot(120)];
  const providerId = await seedProvider(c, { tenantId: o.tenantId ?? 'org_ao_clinic', clinicId: o.clinicId ?? 'cl_ao_1', ...(o.depositAmount ? { depositAmount: o.depositAmount } : {}) });
  const patient = await c.as('sub_ao_patient');
  await c.http().put(`${V1}/me/profile`).set(patient).send({ nameEn: 'Synthetic Patient' }).expect(200);
  return { providerId, patient };
}

/** Hold + confirm one booking for the synthetic patient; returns the booking id. */
export async function book(c: TestCtx, patient: Auth, providerId: string, slot = 0): Promise<string> {
  const h = await c.http().post(`${V1}/bookings`).set(patient).send({ providerId, typeId: 'typ_1', ...c.kiorly.slots[slot] }).expect(201);
  await c.http().post(`${V1}/bookings/${h.body.id}/confirm`).set(patient).send({ marketplaceConsent: true }).expect(200);
  return h.body.id as string;
}

/** Deposit booking captured through the sandbox-fake PSP (PSP_MODE=sandbox-fake). Returns the booking and the CAPTURED payment id. */
export async function capturedDeposit(c: TestCtx, patient: Auth, providerId: string, slot = 0) {
  const bookingId = await book(c, patient, providerId, slot);
  const co = (await c.http().post(`${V1}/bookings/${bookingId}/deposit-checkout`).set(patient).expect(200)).body;
  await c.http().post(`${V1}/pay/fake-checkout/${co.paymentId}/complete`).send({ outcome: 'pay' }).expect(200);
  return { bookingId, paymentId: co.paymentId as string, checkoutUrl: co.checkoutUrl as string };
}

const RECORD_SHARE_SECRET = 'dev-record-share-secret';
/** A clinic shares a signed visit summary that carries a synthetic PHI marker into the patient's vault. Returns the vault record id. */
export async function sharedClinicalRecord(c: TestCtx, patient: Auth, sub = 'sub_ao_patient') {
  await c.prisma.kiorlyPatientLink.create({ data: { sub, clinicId: 'cl_ao_1', kiorlyPatientId: 'pat_ao_1', evidence: 'PHONE' } });
  const summary = { encounterId: 'enc_ao_1', clinicId: 'cl_ao_1', signedAt: '2026-11-18T10:00:00.000Z', soap: { chiefComplaint: PHI_MARKER, subjective: null, objective: null, assessment: `${PHI_MARKER}-assessment`, plan: 'rest' } };
  const signature = createHmac('sha256', RECORD_SHARE_SECRET).update(JSON.stringify(summary), 'utf8').digest('hex');
  const r = await c.webhook('VISIT_SUMMARY_SHARED', { patientId: 'pat_ao_1', scope: 'VISIT_SUMMARY', summary, signature }, { aggregateType: 'Encounter', aggregateId: summary.encounterId });
  if (r.body.status !== 'APPLIED') throw new Error(`record share not applied: ${JSON.stringify(r.body)}`);
  const list = (await c.http().get(`${V1}/me/vault`).set(patient).expect(200)).body;
  return list.items[0].id as string;
}
