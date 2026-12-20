import { enrolmentFrom } from './enrolment-header';

describe('enrolment header dual-read', () => {
  it('uses the Kiorly header first', () => expect(enrolmentFrom('kxe_new', 'kxe_old')).toBe('kxe_new'));
  it('falls back to the legacy header for N-1 partners', () => expect(enrolmentFrom(undefined, 'kxe_old')).toBe('kxe_old'));
  it('is undefined when neither is sent', () => expect(enrolmentFrom(undefined, undefined)).toBeUndefined());
});
