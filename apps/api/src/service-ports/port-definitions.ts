import type { PortDef, PortName } from './port-contract';

/** The first batch of ports of design section 5. Timeouts are the HTTP adapter's; reads are not mutating, so they need no idempotency key. */
export const PORT_DEFS: Record<PortName, PortDef> = {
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
};
export const PORT_NAMES = Object.keys(PORT_DEFS) as PortName[];
