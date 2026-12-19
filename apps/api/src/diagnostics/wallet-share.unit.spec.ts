import { redactShareItem, redactShareResults, SHARE_CONSENT_SCOPE, SHAREABLE_KINDS, shareOptInGranted, shareRecordWhere, shareTimeValid } from './wallet-share';
import { performingLabOf, resultsFromEvent } from './wallet-model';

const now = new Date('2027-01-10T12:00:00Z');
const future = new Date('2027-01-10T13:00:00Z');
const past = new Date('2027-01-10T11:00:00Z');

describe('D-69 explicit opt-in for diagnostic wallet shares (default deny)', () => {
  it('only an explicit granted=true LAB_RESULTS consent opts in; missing, null or false is a denial', () => {
    expect(SHARE_CONSENT_SCOPE).toBe('LAB_RESULTS');
    expect(shareOptInGranted({ granted: true })).toBe(true);
    expect(shareOptInGranted({ granted: false })).toBe(false);
    expect(shareOptInGranted({})).toBe(false);
    expect(shareOptInGranted(null)).toBe(false);
    expect(shareOptInGranted(undefined)).toBe(false);
  });

  it('a share is openable only before its expiry and never after revocation', () => {
    expect(shareTimeValid({ expiresAt: future, revokedAt: null }, now)).toBe(true);
    expect(shareTimeValid({ expiresAt: future }, now)).toBe(true);
    expect(shareTimeValid({ expiresAt: now }, now)).toBe(false); // expiry is inclusive: at the boundary it is gone
    expect(shareTimeValid({ expiresAt: past }, now)).toBe(false);
    expect(shareTimeValid({ expiresAt: future, revokedAt: now }, now)).toBe(false);
    expect(shareTimeValid(null, now)).toBe(false);
  });

  it('declared scope on read: chosen ids only, same owner, same profile, ACTIVE and shareable kind', () => {
    const self = shareRecordWhere({ ownerSub: 'sub_amira', dependantId: null, recordIds: ['rec_1', 'rec_2'] });
    expect(self).toEqual({ id: { in: ['rec_1', 'rec_2'] }, sub: 'sub_amira', dependantId: null, status: 'ACTIVE', kind: { in: [...SHAREABLE_KINDS] } });
    // a share created for a dependant only ever reads that dependant's records
    expect(shareRecordWhere({ ownerSub: 'sub_amira', dependantId: 'dep_1', recordIds: ['rec_3'] })).toMatchObject({ dependantId: 'dep_1' });
    // malformed/tampered stored scopes cannot widen the query or invent ids
    expect(shareRecordWhere({ ownerSub: 'sub_amira', dependantId: undefined, recordIds: ['rec_1', 7, null, 'rec_1'] })).toMatchObject({ id: { in: ['rec_1', 'rec_1'] }, dependantId: null });
    expect(shareRecordWhere({ ownerSub: 'sub_amira', recordIds: 'not-an-array' })).toMatchObject({ id: { in: [] } });
  });
});

describe('D-69 redaction and minimum necessary on the public share view', () => {
  const storedResult = {
    recordId: 'kx_rec_internal', reportId: 'rep_secret', reportVersion: 3, verifyStatus: 'VERIFIED', verifyRef: 'vr_secret',
    analyteKey: 'loinc:2345-7', analyteName: 'Glucose', testCode: 'GLU', loincNum: '2345-7', valueType: 'NUMERIC',
    value: 90, unit: 'mg/dL', ucumUnit: 'mg/dL', refLow: 70, refHigh: 100, refText: '70 - 100', flag: 'NORMAL', method: 'Hexokinase',
    performingLab: { labId: 'lab_secret', name: 'Nile Lab', branch: 'Maadi', phone: '+20000000000', address: 'hidden' },
    collectedAt: '2027-01-10T08:00:00Z', releasedAt: '2027-01-10T14:00:00Z',
    normalised: { value: 0.9, unit: 'g/L', family: 'MASS_CONC' },
    patientName: 'Amira Samy', nationalId: 'secret-national-id', note: 'free text that was never declared',
  };

  it('keeps only the display fields a clinician needs and drops identifiers, codes and undeclared fields', () => {
    const [r] = redactShareResults([storedResult]);
    expect(r).toEqual({ analyteName: 'Glucose', value: 90, unit: 'mg/dL', refLow: 70, refHigh: 100, refText: '70 - 100', flag: 'NORMAL', method: 'Hexokinase', normalised: { value: 0.9, unit: 'g/L' } });
    const json = JSON.stringify(r);
    for (const forbidden of ['recordId', 'reportId', 'verifyRef', 'analyteKey', 'testCode', 'loincNum', 'performingLab', 'lab_secret', 'patientName', 'nationalId', 'free text', 'rep_secret', 'vr_secret', 'HexokinaseLab']) expect(json).not.toContain(forbidden);
  });

  it('drops malformed results instead of repairing them and never invents a value', () => {
    expect(redactShareResults(null)).toEqual([]);
    expect(redactShareResults([{ analyteName: 'x' }, { value: 'only a value' }, null, 7])).toEqual([{ analyteName: '', value: 'only a value' }]);
    expect(redactShareResults([{ ...storedResult, value: { nested: true } }])).toEqual([]);
    expect(redactShareResults([{ ...storedResult, normalised: { value: 'NaN', unit: 'g/L' } }])[0].normalised).toBeUndefined();
    expect(redactShareResults([{ ...storedResult, refLow: 'high', refHigh: null }])[0]).toMatchObject({ refHigh: null });
    expect(redactShareResults([{ ...storedResult, refLow: 'high', refHigh: null }])[0]).not.toHaveProperty('refLow');
  });

  it('the share item carries an opaque per-response id and a trimmed lab, never the internal record, dependant or title', () => {
    const record = { kind: 'LAB_STRUCTURED', verifyStatus: 'VERIFIED', withdrawnReason: null, id: 'kx_rec_internal', title: 'Patient note', dependantId: 'dep_secret', hasFile: true };
    const item = redactShareItem(
      record,
      { performingLab: storedResult.performingLab, results: [storedResult], patientRef: 'sub_amira' },
      0,
    );
    expect(item).toEqual({
      id: 'item-1', kind: 'LAB_STRUCTURED', verifyStatus: 'VERIFIED', withdrawn: false, withdrawnReason: null,
      performingLab: { name: 'Nile Lab', branch: 'Maadi' },
      results: [{ analyteName: 'Glucose', value: 90, unit: 'mg/dL', refLow: 70, refHigh: 100, refText: '70 - 100', flag: 'NORMAL', method: 'Hexokinase', normalised: { value: 0.9, unit: 'g/L' } }],
    });
    const json = JSON.stringify(item);
    for (const forbidden of ['kx_rec_internal', 'dep_secret', 'lab_secret', 'Patient note', 'sub_amira', 'hasFile', 'phone', 'address']) expect(json).not.toContain(forbidden);
  });

  it('withdrawn reports keep provenance but never expose values; non-structured items carry no results', () => {
    const withdrawn = redactShareItem({ kind: 'LAB_STRUCTURED', verifyStatus: 'WITHDRAWN', withdrawnReason: 'WRONG_PATIENT' }, { withdrawn: true, reportId: 'rep_secret', orderId: 'ord_secret', labId: 'lab_secret' }, 1);
    expect(withdrawn).toMatchObject({ id: 'item-2', withdrawn: true, withdrawnReason: 'WRONG_PATIENT', performingLab: null, results: [] });
    expect(JSON.stringify(withdrawn)).not.toMatch(/rep_secret|ord_secret|lab_secret/);
    const upload = redactShareItem({ kind: 'UPLOAD', verifyStatus: null }, { results: [storedResult] }, 0);
    expect(upload).toMatchObject({ verifyStatus: 'UNVERIFIED', withdrawn: false, results: [] });
    expect(upload.performingLab).toBeNull();
    expect(redactShareItem({ kind: 'LAB_STRUCTURED', verifyStatus: 'WITHDRAWN' }, {}, 0).withdrawnReason).toBe('OTHER');
  });
});

describe('D-69 minimum necessary collection: performing lab is an allow-list projection', () => {
  it('keeps only labId, name and branch and drops everything else a sender attached', () => {
    const raw = { labId: 'lab_1', name: 'Nile Lab', branch: 'Maadi', phone: '+20000000000', address: '1 Nile St', pathologist: 'Dr X', patientName: 'Amira', extra: { nested: true } };
    expect(performingLabOf(raw)).toEqual({ labId: 'lab_1', name: 'Nile Lab', branch: 'Maadi' });
    expect(JSON.stringify(performingLabOf(raw))).not.toMatch(/phone|address|pathologist|Amira|nested|20000000000/);
  });

  it('caps lengths and fails safe on non-objects', () => {
    expect(performingLabOf({ labId: 'x'.repeat(300), name: 'n'.repeat(300), branch: 42 })).toEqual({ labId: 'x'.repeat(100), name: 'n'.repeat(200) });
    expect(performingLabOf(null)).toEqual({ labId: '', name: '' });
    expect(performingLabOf(undefined)).toEqual({ labId: '', name: '' });
  });

  it('stored results never carry undeclared fields on performingLab or on items', () => {
    const [r] = resultsFromEvent({
      reportId: 'rep_1', reportVersion: 1, verifyRef: 'vr_1',
      performingLab: { labId: 'lab_1', name: 'Nile Lab', branch: 'Maadi', phone: '+20000000000', geo: '30.0,31.2' } as never,
      items: [{ analyteName: 'Glucose', valueType: 'NUMERIC', value: 90, unit: 'mg/dL', method: 'Hexokinase', patientName: 'Amira', nationalId: 'secret' }],
    }, 'kx_rec_1');
    expect(r.performingLab).toEqual({ labId: 'lab_1', name: 'Nile Lab', branch: 'Maadi' });
    for (const forbidden of ['phone', 'geo', 'patientName', 'nationalId', 'secret', '20000000000', '30.0']) expect(JSON.stringify(r)).not.toContain(forbidden);
    expect(r.value).toBe(90);
  });
});
