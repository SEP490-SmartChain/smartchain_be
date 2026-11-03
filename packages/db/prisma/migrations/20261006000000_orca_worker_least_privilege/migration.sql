-- Migration: 20261006000000_orca_worker_least_privilege
-- Scope: Replace the blanket orca_worker_app table grants from 20261005010000 with the exact
--        table/column privileges the worker process uses today.
-- Why: RLS policy `orca_system_job_allowed` only guards tables that call orca_resource_allowed.
--      Auth tables (platform_users, users, role grants, ...) have no such policy, so a blanket
--      INSERT/UPDATE/DELETE grant let a SYSTEM-scope worker transaction rewrite them.
-- Contract: docs/ORCA-WORKER-PRINCIPAL.md §2 (worker DB privileges).

BEGIN;
SET LOCAL lock_timeout = '5s';

-- 1. Drop every privilege granted by the previous blanket statements, including defaults.
REVOKE ALL ON ALL TABLES IN SCHEMA public FROM orca_worker_app;
REVOKE ALL ON ALL SEQUENCES IN SCHEMA public FROM orca_worker_app;
ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON TABLES FROM orca_worker_app;
ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON SEQUENCES FROM orca_worker_app;

-- 2. outbox_events: claim and mark events (iam_outbox_audit). Only the delivery-state columns
--    are writable; payload, ownership and aggregate columns stay immutable for the worker.
--    SELECT ... FOR UPDATE SKIP LOCKED requires UPDATE on at least one column.
GRANT SELECT ON outbox_events TO orca_worker_app;
GRANT UPDATE (status, attempts, available_at, published_at, last_error, updated_at)
  ON outbox_events TO orca_worker_app;

-- 3. Password-reset and staff-invitation processors resolve the recipient and write/clear
--    their own one-time tokens. Nothing else in the identity catalog is writable.
GRANT SELECT ON users, tenants TO orca_worker_app;
-- platform_users carries password_hash: expose only what the reset processor selects.
GRANT SELECT (id, email, status, deleted_at) ON platform_users TO orca_worker_app;
GRANT SELECT, INSERT ON user_tokens TO orca_worker_app;
GRANT UPDATE (raw_token, updated_at) ON user_tokens TO orca_worker_app;

-- 4. Carrier health probe reads active carriers and their endpoints (no writes).
GRANT SELECT ON carriers, carrier_endpoints TO orca_worker_app;

-- A new background job that needs more tables must add its own GRANT in its own migration,
-- together with the orca_system_job_allowed entry and a negative test.

COMMIT;
