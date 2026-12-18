/**
 * Synthetic data programme (Workstream C). Every record is SYNTHETIC: ids start with `SYN-`, e-mail addresses end in `@synthetic.invalid` (RFC 2606, cannot
 * be delivered), phone numbers use the unassigned country code +999 (cannot ring), names are generated placeholders. No real person, patient, clinic or
 * payment instrument is represented, and no message may be sent to any of these contacts (messaging stays in sandbox).
 */
export const SYNTHETIC_MARKER = 'SYNTHETIC' as const;

export type Vertical = 'CLINIC' | 'DENTAL' | 'PHARMACY' | 'LAB' | 'RADIOLOGY' | 'NURSING';
export type Market = 'EG' | 'AE' | 'SA';
export type Currency = 'EGP' | 'AED' | 'SAR';
export type Lifecycle =
  | 'PROSPECT' | 'LEAD' | 'REGISTERED' | 'ONBOARDING_INCOMPLETE'
  | 'TRIAL' | 'FREE' | 'PAYING' | 'PAYING_INACTIVE' | 'PAST_DUE' | 'CANCELLED' | 'CHURNED' | 'REACTIVATED';
export type Channel = 'MARKETPLACE_CONNECTED' | 'BUSINESS_ONLY' | 'MARKETPLACE_ONLY';
export type SubStatus = 'ACTIVE' | 'TRIALING' | 'PAST_DUE' | 'CANCELLED';
export type Tier = 'functional' | 'operational' | 'scale';
export type Verification = 'UNREGISTERED' | 'PENDING' | 'VERIFIED';
export type Onboarding = 'NOT_STARTED' | 'INCOMPLETE' | 'COMPLETE';
export type MigrationState = 'NONE' | 'PENDING' | 'BLOCKED' | 'DONE';
export type ActivityCoverage = 'OBSERVED' | 'NEVER_OBSERVED' | 'UNAVAILABLE' | 'STALE';
export type TrialOutcome = 'NONE' | 'ACTIVE' | 'EXPIRED' | 'CONVERTED';
export type WorkforceRole =
  | 'PLATFORM_OWNER' | 'GLOBAL_ADMIN' | 'SECURITY_ADMIN' | 'MARKETPLACE_SUPER_ADMIN' | 'BUSINESS_SUPER_ADMIN'
  | 'MARKETPLACE_CONTENT_EDITOR' | 'BUSINESS_CONTENT_EDITOR' | 'CONTENT_PUBLISHER' | 'COMMERCIAL_MANAGER' | 'COMMERCIAL_APPROVER'
  | 'SALES_MANAGER' | 'SALES_EMPLOYEE' | 'CS_MANAGER' | 'CS_EMPLOYEE' | 'FINANCE_MANAGER' | 'FINANCE_REVIEWER'
  | 'MARKETPLACE_OPERATIONS' | 'BUSINESS_OPERATIONS' | 'SUPPORT' | 'COMPLIANCE' | 'AUDITOR'
  | 'RESTRICTED_COUNTRY' | 'RESTRICTED_VERTICAL' | 'RESTRICTED_ORGANIZATION' | 'OFFBOARDED' | 'EXPIRED_JIT' | 'MULTI_ASSIGNMENT';

export interface SynOrg {
  id: string; // SYN-ORG-000001
  synthetic: true;
  name: string;
  vertical: Vertical;
  extraVerticals: Vertical[]; // multi-product organisations hold a second subscription
  market: Market;
  lifecycle: Lifecycle;
  channel: Channel;
  branches: number;
  email: string;
  phone: string;
  createdAt: string; // ISO
  /** Last real sign-in. null = never signed in (never invented). */
  lastLoginAt: string | null;
  /** Days with at least one meaningful (non-login) action in the trailing 30 days. */
  meaningfulActiveDays30: number;
  verification: Verification;
  onboarding: Onboarding;
  migration: MigrationState;
  /** UNAVAILABLE and STALE are coverage facts. They are not a zero login and not NEVER_SUBSCRIBED. */
  activityCoverage: ActivityCoverage;
  trialOutcome: TrialOutcome;
  /** Grace is a payment overlay on a past-due subscription. It is not a separate subscription status. */
  grace: boolean;
}

export interface SynWorkforce {
  id: string; // SYN-WF-001
  synthetic: true;
  role: WorkforceRole;
  email: string;
  market: Market | 'ALL';
  vertical: Vertical | 'ALL';
  organizationId: string | null;
  status: 'ACTIVE' | 'OFFBOARDED' | 'JIT_EXPIRED';
  assignments: number;
}

export interface SynSubscription {
  id: string; // SYN-SUB-000001
  orgId: string;
  vertical: Vertical;
  market: Market;
  currency: Currency;
  status: SubStatus;
  interval: 'MONTHLY' | 'ANNUAL';
  listMonthlyMinor: number;
  discountMonthlyMinor: number;
  /** Monthly-equivalent contracted recurring, net of discount (what the product billing projection reports). */
  mrrMinor: number;
  startedAt: string;
  trialEndsAt: string | null;
  cancelledAt: string | null;
  /** The earlier cancelled subscription this one replaces (reactivation). */
  reactivatesSubscriptionId: string | null;
  plan: 'TRIAL' | 'FREE' | 'PAID';
}

export interface SynInvoice {
  id: string; orgId: string; subscriptionId: string; period: string; currency: Currency;
  grossMinor: number; discountMinor: number; netMinor: number;
  status: 'PAID' | 'OPEN' | 'VOID';
  issuedAt: string; paidAt: string | null;
}
export interface SynPaymentEvent {
  id: string; invoiceId: string; orgId: string; kind: 'CHARGE' | 'REFUND'; amountMinor: number; currency: Currency; at: string;
  /** Always true: no live payment instrument exists in this dataset. */
  sandbox: true;
}
export interface SynBookingEvent {
  eventKey: string; bookingRef: string; orgId: string; market: Market; currency: Currency; service: 'CLINIC_IN_PERSON';
  type: 'COMPLETED_PAID' | 'REFUND_PARTIAL' | 'REFUND_FULL' | 'CANCELLED' | 'NO_SHOW';
  collectedServiceMinor: number; refundServiceMinor: number; patientKnownToFacility: boolean; at: string;
}
export interface SynLead { id: string; orgId: string | null; market: Market; vertical: Vertical; stage: 'PROSPECT' | 'LEAD' | 'REGISTERED' | 'TRIAL' | 'PAYING'; createdAt: string }
export interface SynActivity { orgId: string; at: string; kind: 'LOGIN' | 'MEANINGFUL' }
export interface SynCostLine { id: string; category: string; period: string; currency: Currency; amountMinor: number; sourceClass: 'ACTUAL_INVOICED' | 'ACTUAL_ACCRUED' | 'ALLOCATED' | 'ESTIMATED' | 'FORECAST'; product: string | null; sourceRef: string; approved: boolean }
export interface SynSupportCase { id: string; orgId: string; kind: 'SUPPORT' | 'COMPLIANCE'; status: 'OPEN' | 'RESOLVED'; openedAt: string }
export interface SynMigrationJob { id: string; orgId: string; status: 'PLANNED' | 'RUNNING' | 'DONE' | 'FAILED'; rows: number }
export interface SynProposal { id: string; orgId: string; status: 'DRAFT' | 'SENT' | 'ACCEPTED' | 'LOST'; valueMonthlyMinor: number; currency: Currency }
export interface SynCmsRevision { id: string; page: string; revision: number; status: 'DRAFT' | 'IN_REVIEW' | 'PUBLISHED' | 'SUPERSEDED'; locale: 'en' | 'ar' | 'fr' | 'es' }

export interface Dataset {
  marker: typeof SYNTHETIC_MARKER;
  tier: Tier;
  seed: number;
  /** The fixed "now" every figure is measured at (no wall-clock reads anywhere). */
  asOf: string;
  period: string; // YYYY-MM of asOf
  orgs: SynOrg[];
  subscriptions: SynSubscription[];
  invoices: SynInvoice[];
  payments: SynPaymentEvent[];
  bookings: SynBookingEvent[];
  leads: SynLead[];
  activity: SynActivity[];
  costLines: SynCostLine[];
  supportCases: SynSupportCase[];
  migrationJobs: SynMigrationJob[];
  proposals: SynProposal[];
  cmsRevisions: SynCmsRevision[];
  workforce: SynWorkforce[];
}

export const TIER_SIZES: Record<Tier, number> = { functional: 96, operational: 1000, scale: 10000 };
