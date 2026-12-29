import { Global, Inject, Injectable, Module, Optional } from '@nestjs/common';
import { ApiError } from '@kiorly/platform/common/errors';
import { commsOwnerPort } from '@kiorly/platform/comms-owner-port';

/**
 * W1 comms owner-port slice 3 (Q-702, option B): the ONE Marketplace reader/writer of the comms-owned `DeviceToken` push-device registry. The six former direct
 * device-delegate sites and the two `EngagementService` device-registry calls go through the owner ops `activeDevices` / `listDevices` / `devicesByIds` /
 * `deviceById` / `revokeDevice` (LOCAL in this process while `COMMS_OWNER_PORT_REMOTE` is unset, a signed call to the owner when it is `true`).
 *  - fail closed: no port wired, an owner that refuses, errors, does not answer within the deadline, or answers something malformed is the typed 503
 *    `OWNER_PORT_UNAVAILABLE`; a device list is never silently empty, a lookup never silently missing, a revoke never silently false.
 *  - privacy: `listDevices` / `deviceById` answers are projected to the presented view and MUST NOT carry a push token (a token in a listDevices answer is a
 *    malformed answer); `activeDevices` / `devicesByIds` carry the token because the caller builds a push target from it, and it is never logged or put in a key.
 *  - subject scoping is the owner's: `activeDevices`/`listDevices`/`deviceById` require `sub`; `devicesByIds` is the bounded explicit-id read for notification bindings.
 *  - writes use a fresh idempotency key per logical call (`commsOwnerKey.revokeDevice(nonce)` carries only the nonce); the remote transport retries a lost answer with the same key.
 */
export const DEVICE_READ_DEADLINE_MS = 3000; // PORT_DEFS comms-owner.activeDevices / listDevices / devicesByIds / deviceById
export const DEVICE_WRITE_DEADLINE_MS = 5000; // PORT_DEFS comms-owner.revokeDevice
export const deviceRegistryUnavailable = (reason: string) =>
  new ApiError(503, 'OWNER_PORT_UNAVAILABLE', 'The comms owner did not answer; try again later', { port: 'comms-owner', reason });

type Port = Pick<commsOwnerPort.CommsOwnerPort, 'activeDevices' | 'listDevices' | 'devicesByIds' | 'deviceById' | 'revokeDevice'>;
type DeviceView = commsOwnerPort.DeviceView;
type ActiveDeviceView = commsOwnerPort.ActiveDeviceView;

/** Same shape the owner port validates for ids; a malformed id cannot name a device row, so deviceById answers null without an owner call (404 parity). */
const SAFE_ID = /^[A-Za-z0-9][A-Za-z0-9:_.\-@]{0,119}$/;

let nonceSeq = 0;
const freshNonce = (): string => `${Date.now().toString(36)}${(nonceSeq++).toString(36)}${Math.random().toString(36).slice(2, 10)}`;

const isBase = (x: unknown): x is DeviceView => {
  const v = x as Partial<DeviceView> | null;
  return !!v && typeof v.id === 'string' && typeof v.platform === 'string' && (v.appVersion === null || typeof v.appVersion === 'string') && (v.locale === null || typeof v.locale === 'string') && typeof v.createdAt === 'string' && typeof v.lastSeenAt === 'string';
};
const isActive = (x: unknown): x is ActiveDeviceView => isBase(x) && typeof (x as { token?: unknown }).token === 'string';
/** Explicit projection: only the presented fields leave this wrapper (never an extra/token). */
const projectView = (v: DeviceView): DeviceView => ({ id: v.id, platform: v.platform, appVersion: v.appVersion ?? null, locale: v.locale ?? null, createdAt: v.createdAt, lastSeenAt: v.lastSeenAt });
const projectActive = (v: ActiveDeviceView): ActiveDeviceView => ({ ...projectView(v), token: v.token });

@Injectable()
export class CommsDeviceRegistry {
  deadlineMs = DEVICE_READ_DEADLINE_MS;

  constructor(@Optional() @Inject(commsOwnerPort.COMMS_OWNER_PORT) private readonly port?: Port | null) {}

  private async run<T>(reason: string, deadlineMs: number, fn: (port: Port) => Promise<T>): Promise<T> {
    const port = this.port;
    if (!port) throw deviceRegistryUnavailable('PORT_NOT_WIRED');
    let timer: NodeJS.Timeout | undefined;
    const deadline = new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error('COMMS_OWNER_DEADLINE')), deadlineMs); timer.unref?.(); });
    try {
      return await Promise.race([fn(port), deadline]);
    } catch (e) {
      if (e instanceof ApiError) throw e;
      throw deviceRegistryUnavailable((e as Error)?.message === 'COMMS_OWNER_DEADLINE' ? 'DEADLINE' : 'OWNER_ERROR');
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  /** Active devices of one subject for addressing a push (newest first, bounded by the owner); token included. */
  async activeDevices(sub: string, take?: number): Promise<ActiveDeviceView[]> {
    const answer = await this.run('activeDevices', DEVICE_READ_DEADLINE_MS, (p) => p.activeDevices({ sub, ...(take !== undefined ? { take } : {}) }));
    const items = answer?.items;
    if (!Array.isArray(items) || !items.every(isActive)) throw deviceRegistryUnavailable('BAD_RESPONSE');
    return items.map(projectActive);
  }

  /** The presented device list for a UI / presence check (never the token). A token in the owner's answer is a malformed answer, never silently dropped. */
  async listDevices(sub: string): Promise<DeviceView[]> {
    const answer = await this.run('listDevices', DEVICE_READ_DEADLINE_MS, (p) => p.listDevices({ sub }));
    const items = answer?.items;
    if (!Array.isArray(items) || !items.every(isBase) || (items as unknown[]).some((i) => 'token' in (i as object))) throw deviceRegistryUnavailable('BAD_RESPONSE');
    return items.map(projectView);
  }

  /** Active devices for explicit ids (notification bindings); token included. */
  async devicesByIds(ids: string[]): Promise<ActiveDeviceView[]> {
    const answer = await this.run('devicesByIds', DEVICE_READ_DEADLINE_MS, (p) => p.devicesByIds({ ids }));
    const items = answer?.items;
    if (!Array.isArray(items) || !items.every(isActive)) throw deviceRegistryUnavailable('BAD_RESPONSE');
    return items.map(projectActive);
  }

  /** One active device by id AND subject: `{ id }` only, or null. A malformed id cannot name a row and answers null (the caller keeps its 404). */
  async deviceById(id: string, sub: string): Promise<{ id: string } | null> {
    if (!SAFE_ID.test(id)) return null;
    const answer = await this.run('deviceById', DEVICE_READ_DEADLINE_MS, (p) => p.deviceById({ id, sub }));
    const d = answer?.device;
    if (d === null) return null;
    if (!d || typeof d.id !== 'string') throw deviceRegistryUnavailable('BAD_RESPONSE');
    return { id: d.id };
  }

  /** Revoke one active device by row id (CAS in the owner); true only when an active row was revoked. */
  async revokeById(id: string): Promise<boolean> {
    const answer = await this.run('revokeDevice', DEVICE_WRITE_DEADLINE_MS, (p) => p.revokeDevice({ id, idempotencyKey: commsOwnerPort.commsOwnerKey.revokeDevice(freshNonce()), issuedAt: new Date().toISOString() }));
    if (!answer || typeof answer.revoked !== 'boolean') throw deviceRegistryUnavailable('BAD_RESPONSE');
    return answer.revoked;
  }

  /** Revoke the active device row of a dead push token reported by the provider; true only when an active row was revoked. */
  async revokeByToken(token: string): Promise<boolean> {
    const answer = await this.run('revokeDevice', DEVICE_WRITE_DEADLINE_MS, (p) => p.revokeDevice({ token, idempotencyKey: commsOwnerPort.commsOwnerKey.revokeDevice(freshNonce()), issuedAt: new Date().toISOString() }));
    if (!answer || typeof answer.revoked !== 'boolean') throw deviceRegistryUnavailable('BAD_RESPONSE');
    return answer.revoked;
  }
}

/**
 * Global so the converted services need no module import. `COMMS_OWNER_PORT` is bound globally by `NotificationPreferenceReadsModule` / `CommsOwnerPortModule`
 * (LOCAL default; REMOTE when `COMMS_OWNER_PORT_REMOTE=true`); this module only provides the device-registry wrapper over that same port.
 */
@Global()
@Module({ providers: [CommsDeviceRegistry], exports: [CommsDeviceRegistry] })
export class CommsDeviceRegistryModule {}
