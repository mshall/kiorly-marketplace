import type { PortDef, PortName } from './port-contract';

/** The first batch of ports of design section 5. Timeouts are the HTTP adapter's; reads are not mutating, so they need no idempotency key. */
export const PORT_DEFS = {
  booking: {
    name: 'booking', callee: 'PROVIDER', description: 'BookingPort: the booking core, owned by the provider service (serves CLINIC_LINK and the marketplace)',
    ops: {
      quote: { mutating: false, timeoutMs: 4000 },
      hold: { mutating: true, timeoutMs: 8000 },
      confirm: { mutating: true, timeoutMs: 10000 },
      cancel: { mutating: true, timeoutMs: 8000 },
      reschedule: { mutating: true, timeoutMs: 8000 },
      statusByReference: { mutating: false, timeoutMs: 3000 },
    },
  },
  'provider-directory': {
    name: 'provider-directory', callee: 'PROVIDER', description: 'ProviderDirectoryPort: provider read model for marketplace search and profile pages',
    ops: { getProvider: { mutating: false, timeoutMs: 3000 }, search: { mutating: false, timeoutMs: 4000 }, availabilitySummary: { mutating: false, timeoutMs: 3000 } },
  },
  'patient-identity': {
    name: 'patient-identity', callee: 'SHARED', description: 'PatientIdentityPort: identity, consent and guardian checks (identity core stays SHARED)',
    ops: { resolveSubject: { mutating: false, timeoutMs: 3000 }, consentCheck: { mutating: false, timeoutMs: 3000 }, guardianCheck: { mutating: false, timeoutMs: 3000 } },
  },
  pay: {
    name: 'pay', callee: 'SHARED', description: 'PayPort: deposit, capture, release and refund commands with business-derived idempotency keys (deposit:<bookingId>, capture:<bookingId>, release:<bookingId>:<kind>, refund-order:<paymentId>:<reason>)',
    ops: {
      intentForBooking: { mutating: false, timeoutMs: 3000 },
      createDeposit: { mutating: true, timeoutMs: 10000 },
      capture: { mutating: true, timeoutMs: 10000, durable: true },
      release: { mutating: true, timeoutMs: 10000, durable: true },
      refund: { mutating: true, timeoutMs: 10000, durable: true },
    },
  },
  notify: {
    name: 'notify', callee: 'SHARED', description: 'NotifyPort: the single communication layer stays the only sender; callers queue a notification request',
    ops: { send: { mutating: true, timeoutMs: 5000, durable: true } },
  },
} as unknown as Record<PortName, PortDef>; // the owner ports are added below, per zone

const ownerReadOps = { zoneRead: { mutating: false, timeoutMs: 5000 }, ownedRead: { mutating: false, timeoutMs: 5000 }, accessRead: { mutating: false, timeoutMs: 5000 } };
const ownerWriteOps = { accessWrite: { mutating: true, timeoutMs: 8000 } };
const handleOps = { read: { mutating: false, timeoutMs: 5000 }, command: { mutating: true, timeoutMs: 10000 } };
const ownerPorts = (zone: 'PROVIDER' | 'MARKETPLACE'): Record<string, PortDef> => {
  const z = zone.toLowerCase();
  return {
    [`owner-read-${z}`]: { name: `owner-read-${z}` as PortName, callee: zone, description: `Reads of ${zone}-owned tables: ZoneReads models, owner read views and the read operations of the owner access port (allow-listed per table, read operations only)`, ops: ownerReadOps },
    [`owner-write-${z}`]: { name: `owner-write-${z}` as PortName, callee: zone, description: `Writes to ${zone}-owned tables through the owner access port (allow-listed per table and operation; an idempotency key is required; never inside a caller transaction)`, ops: ownerWriteOps },
    [`service-handle-${z}`]: { name: `service-handle-${z}` as PortName, callee: zone, description: `Service handles owned by ${zone} (SVC tokens), only the methods the owner exposes (read or command)`, ops: handleOps },
  };
};
Object.assign(PORT_DEFS, ownerPorts('PROVIDER'), ownerPorts('MARKETPLACE'));
export const PORT_NAMES = Object.keys(PORT_DEFS) as PortName[];
