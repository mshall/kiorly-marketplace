import 'reflect-metadata';
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { ApiError } from '@kiorly/platform/common/errors';
import { CommsDeviceRegistry, DEVICE_READ_DEADLINE_MS, DEVICE_WRITE_DEADLINE_MS } from './comms-device-registry';

const API_SRC = join(__dirname, '..', '..');
const SOURCES = join(API_SRC, '..', '..', '..');
const walk = (d: string): string[] => readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? (['generated', 'node_modules', 'dist'].includes(e.name) ? [] : walk(join(d, e.name))) : /\.ts$/.test(e.name) && !/\.(spec|test)\.ts$/.test(e.name) ? [join(d, e.name)] : []));
const hash = (s: string) => s;

describe('W1 slice 3: DeviceToken reads/writes go through the comms owner port (Q-702 option B)', () => {
  it('no Marketplace source file reads or writes the device-token table directly any more (client name, bracket access, destructuring or relation include)', () => {
    // any client name (prisma, tx, ...), bracket access, destructuring, or `deviceToken: true/{` include; specs are excluded (test fakes)
    const DIRECT = /\b\w+\.deviceToken\b|\w+\[\s*['"]deviceToken['"]\s*\]|\{\s*deviceToken\b[^}]*\}\s*=\s*\w+|['"]deviceToken['"]\s*:\s*(?:true|\{)/;
    const offenders = walk(API_SRC).filter((f) => DIRECT.test(readFileSync(f, 'utf8'))).map((f) => relative(SOURCES, f));
    expect(offenders).toEqual([]);
  });
});

const VIEW = (o: Record<string, unknown> = {}) => ({ id: 'kx_dev_1', platform: 'IOS', appVersion: '1.0', locale: 'en', createdAt: '2027-03-10T10:00:00.000Z', lastSeenAt: '2027-03-10T11:00:00.000Z', ...o });
const ACTIVE = (o: Record<string, unknown> = {}) => VIEW({ token: 'token-0001', ...o });
const portOf = (o: Partial<Record<'activeDevices' | 'listDevices' | 'devicesByIds' | 'deviceById' | 'revokeDevice', jest.Mock>> = {}) => ({
  activeDevices: jest.fn(async () => ({ items: [ACTIVE()], asOf: 'x' })),
  listDevices: jest.fn(async () => ({ items: [VIEW()], asOf: 'x' })),
  devicesByIds: jest.fn(async () => ({ items: [ACTIVE()], asOf: 'x' })),
  deviceById: jest.fn(async () => ({ device: { id: 'kx_dev_1' }, asOf: 'x' })),
  revokeDevice: jest.fn(async () => ({ revoked: true, asOf: 'x' })),
  ...o,
});

describe('CommsDeviceRegistry: DeviceToken registry through the comms owner port', () => {
  it('deadlines match the owner PORT_DEFS (3000 ms reads, 5000 ms revoke)', () => {
    expect(DEVICE_READ_DEADLINE_MS).toBe(3000); expect(DEVICE_WRITE_DEADLINE_MS).toBe(5000);
  });
  it('activeDevices / devicesByIds project the sender view (token included) and pass take/ids through', async () => {
    const p = portOf(); const r = new CommsDeviceRegistry(p as never);
    expect(await r.activeDevices('s1')).toEqual([ACTIVE()]);
    expect(p.activeDevices).toHaveBeenLastCalledWith({ sub: 's1' });
    expect(await r.activeDevices('s1', 1)).toEqual([ACTIVE()]);
    expect(p.activeDevices).toHaveBeenLastCalledWith({ sub: 's1', take: 1 });
    expect(await r.devicesByIds('s1', ['kx_dev_1', 'kx_dev_2'])).toEqual([ACTIVE()]);
    expect(p.devicesByIds).toHaveBeenLastCalledWith({ sub: 's1', ids: ['kx_dev_1', 'kx_dev_2'] });
  });
  it('devicesByIds is subject-scoped, deduplicates ids, chunks them at COMMS_LIMITS.deviceIds (20) and merges every chunk newest lastSeenAt first', async () => {
    const p = portOf({ devicesByIds: jest.fn(async ({ ids }: { ids: string[] }) => ({ items: ids.map((id) => ACTIVE({ id, lastSeenAt: `2027-03-10T10:${String(Number(id.split('_').pop())).padStart(2, '0')}:00.000Z` })), asOf: 'x' })) });
    const r = new CommsDeviceRegistry(p as never);
    const ids = Array.from({ length: 25 }, (_, i) => `kx_dev_${i}`);
    const got = await r.devicesByIds('s1', [...ids, ...ids]); // 25 distinct ids, each duplicated: still two owner calls
    expect(p.devicesByIds).toHaveBeenCalledTimes(2);
    const calls = (p.devicesByIds.mock.calls as Array<[{ sub: string; ids: string[] }]>).map(([a]) => a);
    expect(calls.map((c) => [c.sub, c.ids.length])).toEqual([['s1', 20], ['s1', 5]]);
    expect(calls.every((c) => new Set(c.ids).size === c.ids.length)).toBe(true);
    expect(got).toHaveLength(25);
    expect(got[0]!.id).toBe('kx_dev_24'); expect(got[got.length - 1]!.id).toBe('kx_dev_0'); // merged across chunks, newest first
    expect(await r.devicesByIds('s1', [])).toEqual([]); // no binding ids: no owner call
    expect(p.devicesByIds).toHaveBeenCalledTimes(2);
  });
  it('listDevices never returns a token; deviceById returns { id } or null; a malformed id reads as missing without calling the owner', async () => {
    const p = portOf({ listDevices: jest.fn(async () => ({ items: [VIEW(), { ...VIEW(), id: 'kx_dev_2', token: 'should-not-leak' }], asOf: 'x' })) });
    const r = new CommsDeviceRegistry(p as never);
    // a token appearing in a listDevices answer is a malformed answer (never filtered silently); the clean answer projects only the presented fields
    await expect(r.listDevices('s1')).rejects.toMatchObject({ status: 503, code: 'OWNER_PORT_UNAVAILABLE' });
    const clean = portOf(); const rc = new CommsDeviceRegistry(clean as never);
    const ls = await rc.listDevices('s1');
    expect(ls).toEqual([VIEW()]); expect(JSON.stringify(ls)).not.toContain('token');
    expect(await rc.deviceById('kx_dev_1', 's1')).toEqual({ id: 'kx_dev_1' });
    expect(await new CommsDeviceRegistry(portOf({ deviceById: jest.fn(async () => ({ device: null, asOf: 'x' })) }) as never).deviceById('kx_dev_1', 's1')).toBeNull();
    const never = portOf(); const rn = new CommsDeviceRegistry(never as never);
    expect(await rn.deviceById('bad id!', 's1')).toBeNull(); // cannot name a row: 404 parity, no owner call
    expect(never.deviceById).not.toHaveBeenCalled();
    expect(JSON.stringify(await rc.deviceById('kx_dev_1', 's1'))).not.toContain('token');
  });
  it('revokeById / revokeByToken send a fresh commsOwnerKey.revokeDevice key and a fresh issuedAt, and return the owner boolean', async () => {
    const p = portOf(); const r = new CommsDeviceRegistry(p as never);
    expect(await r.revokeById('s1', 'kx_dev_1')).toBe(true);
    const c1 = p.revokeDevice.mock.calls[0]![0] as { id: string; sub: string; idempotencyKey: string; issuedAt: string };
    expect(c1.id).toBe('kx_dev_1'); expect(c1.sub).toBe('s1'); expect(c1.idempotencyKey).toMatch(/^comms-devrev:[^:]+$/); expect(Number.isNaN(Date.parse(c1.issuedAt))).toBe(false);
    expect(JSON.stringify(c1)).not.toMatch(/token-/);
    expect(await r.revokeByToken('token-0009')).toBe(true);
    const c2 = p.revokeDevice.mock.calls[1]![0] as { token: string; sub?: string; idempotencyKey: string };
    expect(c2.token).toBe('token-0009'); expect(c2.sub).toBeUndefined(); expect(c2.idempotencyKey).not.toBe(c1.idempotencyKey); // token revoke stays standalone
    expect(JSON.stringify(c2.idempotencyKey)).not.toContain('token-0009'); // the key recipe never carries the token
    expect(await new CommsDeviceRegistry(portOf({ revokeDevice: jest.fn(async () => ({ revoked: false, asOf: 'x' })) }) as never).revokeById('s1', 'kx_dev_1')).toBe(false);
  });
  it('fail closed: no port, an owner error, a malformed answer and a stalled owner are 503 OWNER_PORT_UNAVAILABLE, never an empty list / missing row / false revoke', async () => {
    const bad = [
      () => new CommsDeviceRegistry(undefined).activeDevices('s1'),
      () => new CommsDeviceRegistry(undefined).listDevices('s1'),
      () => new CommsDeviceRegistry(undefined).devicesByIds('s1', ['kx_dev_1']),
      () => new CommsDeviceRegistry(undefined).deviceById('kx_dev_1', 's1'),
      () => new CommsDeviceRegistry(undefined).revokeById('s1', 'kx_dev_1'),
      () => new CommsDeviceRegistry(undefined).revokeByToken('token-0001'),
      () => new CommsDeviceRegistry(portOf({ activeDevices: jest.fn(async () => { throw new Error('down'); }) }) as never).activeDevices('s1'),
      () => new CommsDeviceRegistry(portOf({ activeDevices: jest.fn(async () => ({ items: [{ id: 'x' }], asOf: 'x' })) }) as never).activeDevices('s1'),
      () => new CommsDeviceRegistry(portOf({ devicesByIds: jest.fn(async () => ({ items: [VIEW()], asOf: 'x' })) }) as never).devicesByIds('s1', ['kx_dev_1']),
      () => new CommsDeviceRegistry(portOf({ deviceById: jest.fn(async () => ({ device: { id: 1 }, asOf: 'x' })) }) as never).deviceById('kx_dev_1', 's1'),
      () => new CommsDeviceRegistry(portOf({ revokeDevice: jest.fn(async () => ({ revoked: 'yes', asOf: 'x' })) }) as never).revokeById('s1', 'kx_dev_1'),
    ];
    for (const call of bad) await expect(call()).rejects.toMatchObject({ status: 503, code: 'OWNER_PORT_UNAVAILABLE' });
    // the configurable deadline: a stalled status-like read becomes the typed 503 after deadlineMs (never a silent empty list)
    const slow = portOf({ activeDevices: jest.fn(() => new Promise(() => undefined)) });
    const rs = new CommsDeviceRegistry(slow as never); rs.deadlineMs = 15;
    const err = await rs.activeDevices('s1').catch((e) => e);
    expect(err).toBeInstanceOf(ApiError); expect(err).toMatchObject({ status: 503, code: 'OWNER_PORT_UNAVAILABLE' });
  });
});
