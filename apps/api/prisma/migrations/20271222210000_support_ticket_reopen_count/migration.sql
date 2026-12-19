-- D-73 (founder directive, 19 Dec 2026): measured support workload + reopen tracking.
-- Additive only: one persisted reopen counter on ControlCenterSupportTicket. Existing rows default to 0;
-- historical reopens before this migration are NOT backfilled (reopen tracking starts at deployment).

ALTER TABLE "ControlCenterSupportTicket"
    ADD COLUMN IF NOT EXISTS "reopenCount" INTEGER NOT NULL DEFAULT 0;
