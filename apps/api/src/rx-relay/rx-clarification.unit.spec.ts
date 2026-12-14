import { clarificationRequestData, parseClarificationRequest } from './rx-clarification.core';
import { parseRxEvent } from './rx-relay.core';

const base = { clarificationId: 'clr_1', prescriptionId: 'enc_1:v2', clinicId: 'cl_1', pharmacyRef: 'whatever_the_sender_wrote', reasonCode: 'DOSE_OR_QUANTITY_QUERY', requestedAt: '2027-03-05T14:00:00.000Z' };

describe('pharmacy clarification (06.06) pure rules', () => {
  it('pharmacyRef is always the authenticated registration; version and encounter come from the prescription id', () => {
    const p = parseClarificationRequest(base, 'reg_ph1');
    expect(p).toMatchObject({ ok: true, req: { pharmacyRef: 'reg_ph1', encounterId: 'enc_1', version: 2 } });
    expect(parseClarificationRequest({ ...base, prescriptionId: 'enc_1', version: 3 }, 'reg_ph1')).toMatchObject({ ok: true, req: { encounterId: 'enc_1', version: 3 } });
  });
  it('refuses anything outside the closed contract', () => {
    for (const [bad, code] of [[{ reasonCode: 'please call me about the amoxicillin' }, 'REASON_NOT_ALLOWED'], [{ clarificationId: '' }, 'CLARIFICATION_ID_REQUIRED'], [{ clinicId: undefined }, 'CLINIC_ID_REQUIRED'], [{ requestedAt: 'yesterday' }, 'REQUESTED_AT_REQUIRED']] as const) {
      expect(parseClarificationRequest({ ...base, ...bad }, 'r')).toEqual({ ok: false, code });
    }
    expect(parseClarificationRequest(null, 'r')).toEqual({ ok: false, code: 'DATA_REQUIRED' });
  });
  it('the data sent on carries ids, a closed code and times only (no free text, no extra field survives)', () => {
    const p = parseClarificationRequest({ ...base, note: 'patient Amira takes amoxicillin', drug: 'x' }, 'reg_ph1');
    if (!p.ok) throw new Error('expected ok');
    const d = clarificationRequestData(p.req);
    expect(Object.keys(d).sort()).toEqual(['aggregateId', 'aggregateType', 'clarificationId', 'clinicId', 'encounterId', 'pharmacyRef', 'prescriptionId', 'reasonCode', 'requestedAt', 'version']);
    expect(JSON.stringify(d)).not.toMatch(/amoxicillin|Amira/);
  });
  it('the Clinic answer is a relay type, so it reaches the bound pharmacy through the existing relay path', () => {
    const r = parseRxEvent({ eventId: 'e1', type: 'PrescriptionClarificationAnswered', aggregateType: 'Prescription', aggregateId: 'enc_1', occurredAt: '2027-03-05T15:00:00.000Z', data: { clarificationId: 'clr_1', prescriptionId: 'enc_1', clinicId: 'cl_1', pharmacyRef: 'reg_ph1', outcome: 'CONFIRMED_AS_WRITTEN', answeredAt: '2027-03-05T15:00:00.000Z' } });
    expect(r).toMatchObject({ ok: true, event: { type: 'PrescriptionClarificationAnswered', encounterId: 'enc_1', version: 1 } });
  });
});
