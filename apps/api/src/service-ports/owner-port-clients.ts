import { randomUUID } from 'node:crypto';
import { ConflictException, HttpException, NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import { READ_OPS, type BookingEventReads, type MarketplaceOwnedAccess, type MarketplaceOwnedReads, type ProviderDirectoryReads, type ProviderIndexWritePort, type ProviderOwnedAccess, type ProviderOwnedReads } from '../common/ports/owner-reads.port';
import type { ZoneReadCatalogue, ZoneReadModel } from '../prisma/zone-reads';
import { HttpPortTransport } from './http-port-transport';
import { PortError, PortUnavailableError, type PortName } from './port-contract';
import { PORT_DEFS } from './port-definitions';
import { ACCESS_OPS, OWNED_DELEGATES, SERVICE_HANDLE_EXPOSURE, ZONE_READ_OPS, ZONE_READ_OWNER, isReadOp, zoneSlug, type OwnerZone } from './owner-port-catalogue';
import { decodeWire, encodeWire } from './port-wire-codec';

/** Maps a port failure to the typed HTTP exception the caller's code already handles. An unreachable peer is ALWAYS an error (503), never an empty result. */
export function ownerPortHttpError(e: unknown, port: string): unknown {
  if (e instanceof PortUnavailableError) return new ServiceUnavailableException({ code: 'OWNER_PORT_UNAVAILABLE', port, reason: e.code, message: `the owning service did not answer (${port}): ${e.code}` });
  if (e instanceof PortError) {
    if (e.status === 404 && e.code === 'RECORD_NOT_FOUND') return new NotFoundException({ code: e.code });
    if (e.status === 409) return new ConflictException({ code: e.code });
    return new HttpException({ code: e.code, port }, e.status);
  }
  return e;
}

/** The caller side of the owner ports: signs and posts through the one HttpPortTransport (timeouts, breaker, retries with the same key). Values are tagged by the wire codec. */
export class OwnerPortRemote {
  constructor(private readonly transport: HttpPortTransport) {}
  async call(port: PortName, op: string, input: unknown, idempotencyKey?: string): Promise<unknown> {
    let res: unknown;
    try { res = await this.transport.call(PORT_DEFS[port], op, input, idempotencyKey); } catch (e) { throw ownerPortHttpError(e, port); }
    if (res === undefined) throw new ServiceUnavailableException({ code: 'OWNER_PORT_BAD_RESPONSE', port, message: 'the owning service answered without a result' });
    return decodeWire(res);
  }
}

const readPort = (z: OwnerZone) => `owner-read-${zoneSlug(z)}` as PortName;
const writePort = (z: OwnerZone) => `owner-write-${zoneSlug(z)}` as PortName;
const handlePort = (z: OwnerZone) => `service-handle-${zoneSlug(z)}` as PortName;

/** A ZoneReads reader of `model` that reads the owning service. Same methods and results as the delegate view. */
export function remoteZoneReader<K extends ZoneReadModel>(remote: OwnerPortRemote, model: K): ZoneReadCatalogue[K] {
  const zone = ZONE_READ_OWNER[model];
  const out: Record<string, unknown> = {};
  for (const op of ZONE_READ_OPS) out[op] = (args?: unknown) => remote.call(readPort(zone), 'zoneRead', { model, op, args: encodeWire(args) });
  return out as ZoneReadCatalogue[K];
}

/** PROVIDER_OWNED_READS / MARKETPLACE_OWNED_READS over HTTP: one read view per owned table. */
export function remoteOwnedReads(remote: OwnerPortRemote, zone: OwnerZone): ProviderOwnedReads | MarketplaceOwnedReads {
  const out: Record<string, Record<string, unknown>> = {};
  for (const delegate of OWNED_DELEGATES[zone]) {
    out[delegate] = {};
    for (const op of READ_OPS) out[delegate][op] = (args?: unknown) => remote.call(readPort(zone), 'ownedRead', { delegate, op, args: encodeWire(args) });
  }
  return out as unknown as ProviderOwnedReads | MarketplaceOwnedReads;
}

const NO_TX = () => new HttpException({ code: 'TX_NOT_SUPPORTED_REMOTE', message: 'a caller transaction cannot span two services: run this access in process or split the transaction' }, 501);
/**
 * PROVIDER_OWNED_ACCESS / MARKETPLACE_OWNED_ACCESS over HTTP. Reads go to the read port, every other operation to the write port with ONE idempotency key per logical
 * call (the transport retries a timed-out write with the same key; the owner replays the stored answer). Passing a caller transaction is refused, never ignored.
 */
export function remoteAccess(remote: OwnerPortRemote, zone: OwnerZone): ProviderOwnedAccess | MarketplaceOwnedAccess {
  const out: Record<string, (db?: unknown) => Record<string, unknown>> = {};
  for (const [delegate, ops] of Object.entries(ACCESS_OPS[zone])) {
    out[delegate] = (db?: unknown) => {
      if (db) throw NO_TX();
      const m: Record<string, unknown> = {};
      for (const op of ops) {
        m[op] = isReadOp(op)
          ? (args?: unknown) => remote.call(readPort(zone), 'accessRead', { delegate, op, args: encodeWire(args) })
          : (args?: unknown) => remote.call(writePort(zone), 'accessWrite', { delegate, op, args: encodeWire(args) }, `access:${randomUUID()}`);
      }
      return m;
    };
  }
  return out as unknown as ProviderOwnedAccess | MarketplaceOwnedAccess;
}

/** The READ_OPS of one owner read view (BOOKING_EVENT_READS / PROVIDER_DIRECTORY_READS) over HTTP: the same method names and results as `readOnlyView`. */
function remoteReadView<T>(remote: OwnerPortRemote, port: PortName): T {
  const out: Record<string, unknown> = {};
  for (const op of READ_OPS) out[op] = (args?: unknown) => remote.call(port, op, { args: encodeWire(args) });
  return out as T;
}

/** BOOKING_EVENT_READS over HTTP: the read-only view of the PROVIDER-owned BookingEvent rows (`readOnlyView(p.bookingEvent, READ_OPS)`). */
export function remoteBookingEventReads(remote: OwnerPortRemote): BookingEventReads {
  return remoteReadView<BookingEventReads>(remote, 'owner-booking-event-reads');
}

/** PROVIDER_DIRECTORY_READS over HTTP: the read-only view of the PROVIDER-owned Provider directory (`readOnlyView(p.provider, READ_OPS)`). */
export function remoteProviderDirectoryReads(remote: OwnerPortRemote): ProviderDirectoryReads {
  return remoteReadView<ProviderDirectoryReads>(remote, 'owner-provider-directory-reads');
}

/** PROVIDER_INDEX_WRITES over HTTP: `updateMany` on the provider slot index, with ONE idempotency key per logical call (the transport retries it with the same key). */
export function remoteProviderIndexWrites(remote: OwnerPortRemote): ProviderIndexWritePort {
  return { updateMany: (args) => remote.call('owner-provider-index-writes', 'updateMany', { args: encodeWire(args) }, `provider-index:updateMany:${randomUUID()}`) as Promise<{ count: number }> };
}

/** A SERVICE_HANDLE (SVC token) of the owner over HTTP: only the methods the owner exposes; any other member is a typed 501, never a silent no-op. */
export function remoteServiceHandle(remote: OwnerPortRemote, key: string): object {
  const ex = SERVICE_HANDLE_EXPOSURE[key];
  if (!ex) throw new Error(`service handle ${key} is not exposed over HTTP`);
  return new Proxy({}, {
    get: (_t, method) => {
      if (typeof method !== 'string' || method === 'then') return undefined; // never look like a thenable
      if (ex.read.includes(method)) return (...args: unknown[]) => remote.call(handlePort(ex.zone), 'read', { key, method, args: encodeWire(args) });
      if (ex.command.includes(method)) return (...args: unknown[]) => remote.call(handlePort(ex.zone), 'command', { key, method, args: encodeWire(args) }, `handle:${key}.${method}:${randomUUID()}`);
      return () => { throw new HttpException({ code: 'SERVICE_HANDLE_METHOD_NOT_EXPOSED', message: `${key}.${method} is not exposed over HTTP` }, 501); };
    },
  });
}
