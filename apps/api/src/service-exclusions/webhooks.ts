import type { RootExclusion } from '@kiorly/platform/service-profile/service-profile-public';
import { slotActive } from './service-exclusions-public';

/**
 * Exclusion slot for WebhooksInboxAdminModule (P12-31 S5, Option A): the 2 `webhooks/inbox` + `webhooks/inbox/replay` admin routes (moved to
 * WebhooksInboxAdminModule by BC PR 217, `0.66.0`) are served by the owner; `WebhooksModule` keeps the 5 public POST receivers mounted on Marketplace.
 * Flag name and entry are PROPOSAL per coordinator `20261228T1630Z` item 4; flag default OFF (rollback = flag OFF); OpenAPI export forces declared view.
 * Known prerequisites NOT solved by this slot (kept OFF until each lands): P12-08 narrow `webhooks/inbox` edge rule (never broad `webhooks` which would
 * capture the 5 public receivers), the 10 `ops` dashboard reads of `InboundEventInbox`/`Communication`, and P12-02 comms dependencies.
 */
export const WEBHOOKS_INBOX_ADMIN_OWNER_FLAG = 'SERVICE_EXCLUSIONS_WEBHOOKS_INBOX_ADMIN_OWNER';

export const WEBHOOKS_INBOX_ADMIN_OWNER_EXCLUSION: Readonly<RootExclusion> = Object.freeze({
  module: 'WebhooksInboxAdminModule',
  reason: 'P12-31 S5: the webhooks/inbox admin routes (WebhooksInboxAdminModule, BC 0.66.0) are served by the kernel owner process; the marketplace business role does not mount WebhooksInboxAdminModule while WebhooksModule keeps the 5 public receivers',
  servedBy: 'platform' as const,
});

export const webhooksExclusions = (env: Record<string, string | undefined> = process.env): readonly RootExclusion[] =>
  slotActive(env, WEBHOOKS_INBOX_ADMIN_OWNER_FLAG) ? [WEBHOOKS_INBOX_ADMIN_OWNER_EXCLUSION] : [];
