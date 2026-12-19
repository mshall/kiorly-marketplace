import { contactTransition, inspectFile, isDeletable, matchesQuery, normPhone, safeFileName, trustLabel } from './patient-organizer-core';

const pdf = (extra = '') => Buffer.from(`%PDF-1.4\n${extra}\n%%EOF`);
const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47]), Buffer.alloc(8)]);

describe('V7-B file safety', () => {
  it('accepts a plain PDF and PNG', () => { expect(inspectFile('application/pdf', pdf()).ok).toBe(true); expect(inspectFile('image/png', png).ok).toBe(true); });
  it('refuses a type/content mismatch, empty, unsupported type', () => {
    expect(inspectFile('application/pdf', png)).toEqual({ ok: false, reason: 'MIME_MISMATCH' });
    expect(inspectFile('image/png', Buffer.alloc(0))).toEqual({ ok: false, reason: 'EMPTY' });
    expect(inspectFile('text/html', Buffer.from('<b>'))).toEqual({ ok: false, reason: 'UNSUPPORTED_TYPE' });
  });
  it('quarantines a PDF with active content', () => {
    for (const bad of ['/JavaScript (app.alert(1))', '/OpenAction 5 0 R', '/Launch', '/EmbeddedFile']) expect(inspectFile('application/pdf', pdf(bad))).toEqual({ ok: false, reason: 'ACTIVE_CONTENT' });
  });
  it('safeFileName strips paths and control characters', () => { expect(safeFileName('../../etc/passwd\n.pdf')).not.toMatch(/[\\/\n]/); expect(safeFileName('')).toBe('file'); });
});

describe('V7-B labels and deletion', () => {
  it('an uploaded item is never verified', () => { expect(trustLabel({ source: 'PATIENT_ENTERED', verifyStatus: 'UNVERIFIED', uploaderSub: 'a', sub: 'a' })).toEqual({ origin: 'PATIENT_ENTERED', verification: 'UNVERIFIED', uploadedBy: 'SELF' }); });
  it('an unknown verify value reads as UNVERIFIED', () => { expect(trustLabel({ source: 'X', verifyStatus: 'WHATEVER', uploaderSub: 'b', sub: 'a' })).toEqual({ origin: 'PATIENT_ENTERED', verification: 'UNVERIFIED', uploadedBy: 'OTHER' }); });
  it('provider originals are archive-only', () => { expect(isDeletable({ source: 'PROVIDER_ISSUED', status: 'ACTIVE' })).toBe(false); expect(isDeletable({ source: 'CORRECTED', status: 'ACTIVE' })).toBe(false); expect(isDeletable({ source: 'IMPORTED', status: 'ACTIVE' })).toBe(true); });
});

describe('V7-B search and contact state machine', () => {
  const row = { title: 'تحليل سكر', fileName: 'lab.pdf', tags: ['diabetes'], category: 'LAB_RESULT', contactName: 'Dr Mona' };
  it('matches every term across title, tags, doctor; empty query matches all', () => { expect(matchesQuery(row, 'سكر mona')).toBe(true); expect(matchesQuery(row, 'mona xray')).toBe(false); expect(matchesQuery(row, '')).toBe(true); });
  it('normalises Egyptian phone forms', () => { expect(normPhone('+20 100 123 4567')).toBe(normPhone('0100 123 4567')); });
  it('only a patient request moves SAVED_PRIVATELY to CONNECTION_REQUESTED; verification needs a pending request; reversal always returns to private', () => {
    expect(contactTransition('SAVED_PRIVATELY', 'VERIFY')).toBeNull();
    expect(contactTransition('SAVED_PRIVATELY', 'REQUEST')).toBe('CONNECTION_REQUESTED');
    expect(contactTransition('CONNECTION_REQUESTED', 'VERIFY')).toBe('VERIFIED_CONNECTION');
    expect(contactTransition('VERIFIED_CONNECTION', 'REQUEST')).toBeNull();
    expect(contactTransition('VERIFIED_CONNECTION', 'REVERSE')).toBe('SAVED_PRIVATELY');
    expect(contactTransition('SAVED_PRIVATELY', 'REVERSE')).toBeNull();
  });
});
