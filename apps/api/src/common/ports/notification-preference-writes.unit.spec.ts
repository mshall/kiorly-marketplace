import { ApiError } from '@kiorly/platform/common/errors';
import { commsOwnerPort } from '@kiorly/platform/comms-owner-port';
import { NotificationPreferenceWrites, PREFERENCE_WRITE_DEADLINE_MS } from './notification-preference-writes';

/**
 * Q-308 C10 slice S3a (Marketplace): the ONE writer of a person's channel opt-out. It goes through the comms owner port (`COMMS_OWNER_PORT`, `setPreference`, source
 * `STOP_KEYWORD`), never a local `notificationPreference` write. Synthetic subjects only; no database, no network.
 * An opt-out that the owner did not confirm is NOT recorded: the typed 503 `OWNER_PORT_UNAVAILABLE`, so the inbound is retried (the owner command is idempotent on its key).
 */
const VIEW = { channel: 'WHATSAPP', enabled: false, quietStart: null, quietEnd: null, source: 'ROW' };
const status = async (p: Promise<unknown>) => { try { await p; return { status: 200 as number, code: undefined as string | undefined }; } catch (e) { return { status: (e as ApiError).getStatus(), code: (e as { code?: string }).code }; } };
const UNAVAILABLE = { status: 503, code: 'OWNER_PORT_UNAVAILABLE' };

describe('NotificationPreferenceWrites: opt-out through the comms owner', () => {
  it('sends one setPreference command: enabled false, WHATSAPP, STOP_KEYWORD, a fresh issuedAt and the owner key recipe', async () => {
    const port = { setPreference: jest.fn(async () => VIEW) };
    const before = Date.now();
    await new NotificationPreferenceWrites(port as never).optOut('sub_1', 'WHATSAPP', 'log_1');
    expect(port.setPreference).toHaveBeenCalledTimes(1);
    const c = (port.setPreference.mock.calls[0] as unknown as [Record<string, unknown>])[0];
    expect(c).toMatchObject({ sub: 'sub_1', channel: 'WHATSAPP', enabled: false, source: 'STOP_KEYWORD', idempotencyKey: commsOwnerPort.commsOwnerKey.setPreference('sub_1', 'WHATSAPP', 'log_1') });
    expect(Object.keys(c).sort()).toEqual(['channel', 'enabled', 'idempotencyKey', 'issuedAt', 'source', 'sub']); // never quiet hours, never `enabled: true`
    expect(Date.parse(c.issuedAt as string)).toBeGreaterThanOrEqual(before);
  });

  it('duplicate command idempotent: the same inbound (same nonce) repeats the same key; another inbound gets another key', async () => {
    const port = { setPreference: jest.fn(async () => VIEW) };
    const w = new NotificationPreferenceWrites(port as never);
    await w.optOut('sub_1', 'WHATSAPP', 'log_1');
    await w.optOut('sub_1', 'WHATSAPP', 'log_1');
    await w.optOut('sub_1', 'WHATSAPP', 'log_2');
    const keys = port.setPreference.mock.calls.map((c) => ((c as unknown as [{ idempotencyKey: string }])[0]).idempotencyKey);
    expect(keys[0]).toBe(keys[1]);
    expect(keys[2]).not.toBe(keys[0]);
  });

  it('owner failure of every kind is the typed 503, never a recorded opt-out: no port wired, throw, timeout, refusal', async () => {
    expect(await status(new NotificationPreferenceWrites(undefined).optOut('sub_1', 'WHATSAPP', 'log_1'))).toEqual(UNAVAILABLE);
    expect(await status(new NotificationPreferenceWrites(null).optOut('sub_1', 'WHATSAPP', 'log_1'))).toEqual(UNAVAILABLE);
    for (const err of [new Error('db down'), new commsOwnerPort.CommsOwnerPortError(503, 'COMMS_OWNER_UNAVAILABLE', 'x', true), new commsOwnerPort.CommsOwnerPortError(400, 'BAD_INPUT', 'x')]) {
      const port = { setPreference: jest.fn(async () => { throw err; }) };
      expect(await status(new NotificationPreferenceWrites(port as never).optOut('sub_1', 'WHATSAPP', 'log_1'))).toEqual(UNAVAILABLE);
    }
    const slow = new NotificationPreferenceWrites({ setPreference: jest.fn(() => new Promise(() => undefined)) } as never);
    slow.deadlineMs = 20;
    expect(PREFERENCE_WRITE_DEADLINE_MS).toBe(8000); // the PORT_DEFS timeout of `comms-owner.setPreference`
    expect(await status(slow.optOut('sub_1', 'WHATSAPP', 'log_1'))).toEqual(UNAVAILABLE);
  });

  it('a malformed or contradicting answer is not a confirmed opt-out (still enabled, wrong channel, not an object)', async () => {
    for (const a of [null, {}, { ...VIEW, enabled: true }, { ...VIEW, enabled: 'false' }, { ...VIEW, channel: 'SMS' }]) {
      const port = { setPreference: jest.fn(async () => a) };
      expect(await status(new NotificationPreferenceWrites(port as never).optOut('sub_1', 'WHATSAPP', 'log_1'))).toEqual(UNAVAILABLE);
    }
  });

  it('blank subject never reaches the owner', async () => {
    const port = { setPreference: jest.fn(async () => VIEW) };
    expect((await status(new NotificationPreferenceWrites(port as never).optOut('', 'WHATSAPP', 'log_1'))).status).toBe(503);
    expect(port.setPreference).not.toHaveBeenCalled();
  });
});
