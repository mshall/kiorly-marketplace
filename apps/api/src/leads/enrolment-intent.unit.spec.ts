import { issueEnrolment } from './enrolment-intent';

describe('issueEnrolment (provider intent partnerEnrolment.create, caller side)', () => {
  const input = { kind: 'LAB', label: 'Lab One' };
  it('in process: one call, the key is sent but the code is always there', async () => {
    const create = jest.fn(async () => ({ id: 'e1', kind: 'LAB', code: 'CODE1' }));
    expect(await issueEnrolment({ create }, 'u1', input, 'enrol:r1:approved', { tx: 1 })).toMatchObject({ id: 'e1', code: 'CODE1' });
    expect(create).toHaveBeenCalledTimes(1);
    expect(create).toHaveBeenCalledWith('u1', { ...input, idempotencyKey: 'enrol:r1:approved' }, { tx: 1 });
  });
  it('a replay without a code (provider redacted it) issues a new code under the next business key', async () => {
    const create = jest.fn().mockResolvedValueOnce({ id: 'e1', kind: 'LAB', code: null }).mockResolvedValueOnce({ id: 'e2', kind: 'LAB', code: 'CODE2' });
    expect(await issueEnrolment({ create }, 'u1', input, 'enrol:r1:approved')).toMatchObject({ id: 'e2', code: 'CODE2' });
    expect(create.mock.calls.map((c) => c[1].idempotencyKey)).toEqual(['enrol:r1:approved', 'enrol:r1:approved:r1']);
  });
  it('two replays in a row are a 409, never an enrolment without a readable code', async () => {
    const create = jest.fn(async () => ({ id: 'e1', kind: 'LAB', code: null }));
    await expect(issueEnrolment({ create }, 'u1', input, 'k')).rejects.toMatchObject({ response: { code: 'ENROLMENT_CODE_UNAVAILABLE' } });
    expect(create).toHaveBeenCalledTimes(2);
  });
  it('an owner error (invalid kind) passes through and is not retried', async () => {
    const create = jest.fn(async () => { throw Object.assign(new Error('x'), { status: 400 }); });
    await expect(issueEnrolment({ create }, 'u1', input, 'k')).rejects.toMatchObject({ status: 400 });
    expect(create).toHaveBeenCalledTimes(1);
  });
});
