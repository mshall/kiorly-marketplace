-- Rollback of 20271217100000_ws_c_exception_lifecycle_revenue_history (drops WS-C tables only; no other table touched).
DROP TRIGGER IF EXISTS cc_exception_event_append_only ON "ControlCenterExceptionEvent";
DROP FUNCTION IF EXISTS cc_exception_event_immutable();
DROP TABLE IF EXISTS "ControlCenterExceptionEvent";
DROP TABLE IF EXISTS "ControlCenterExceptionRecord";
DROP TABLE IF EXISTS "ControlCenterRevenueSnapshot";
