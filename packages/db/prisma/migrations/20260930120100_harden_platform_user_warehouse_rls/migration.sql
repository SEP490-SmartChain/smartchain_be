-- ============================================================================
-- Migration: 20260930120100_harden_platform_user_warehouse_rls
-- Packet:    AUTH-P1-01b (Schema/RLS owner)
-- Contract:  CONTRACT-v0.2.md §3 (platform user & kho), §7 (schema), §11 (Security DoD)
--
-- SECURITY FIX for AUTH-P1-01 (verified finding, P1).
--
-- In 20260918120000_seed_orca_roles_and_platform_user_warehouses the owner policy
-- "platform_user_warehouse_owner" was created as
--     CREATE POLICY ... USING (...) WITH CHECK (...)
-- i.e. FOR ALL (PostgreSQL defaults to ALL when FOR is omitted), while
-- scripts/sql/00-rls-bootstrap.sql:24 grants app_user INSERT/UPDATE/DELETE on every
-- table. A platform user could therefore INSERT/UPDATE/DELETE their own
-- platform_user_warehouses rows through the owner branch — self-assigning a warehouse.
--
-- That migration is already committed on this branch's parent, so this file is
-- APPEND-ONLY and does NOT rewrite history. It drops and recreates the owner policy
-- as SELECT-only. The admin branch ("platform_user_warehouse_admin", FOR ALL with
-- USING + WITH CHECK, created by the same migration) is intentionally left untouched
-- and remains the only write path.
-- ============================================================================

-- DROP POLICY IF EXISTS so a re-run / partially-applied database fails loudly on the
-- CREATE instead of silently keeping the vulnerable policy.
DROP POLICY IF EXISTS platform_user_warehouse_owner ON "platform_user_warehouses";

-- OWNER BRANCH — FOR SELECT ONLY. No WITH CHECK is possible on a SELECT policy, which
-- is exactly the point: a platform user can read own assignments but cannot write them.
-- Writes only succeed when app.is_platform_admin = 'true' (admin branch below).
-- Fail-closed: when app.platform_user is unset, nullif(...,'')::uuid is NULL and no row matches.
CREATE POLICY platform_user_warehouse_owner ON "platform_user_warehouses"
  FOR SELECT
  USING (platform_user_id = nullif(current_setting('app.platform_user', true), '')::uuid);

-- Admin branch: unchanged by this migration. It stays
--   CREATE POLICY platform_user_warehouse_admin ... FOR ALL USING/WITH CHECK
--     (current_setting('app.is_platform_admin', true) = 'true')
-- set transaction-locally by PrismaService.withPlatformAdmin()
-- (packages/db/src/lib/prisma/prisma.service.ts:32-40). That is the warehouse-assignment
-- write path referenced by CONTRACT-v0.2.md §3 (only ORCA_ADMIN has `warehouse.assign`).

-- ============================================================================
-- ROLLBACK (DOWN) — MANUAL ONLY. Never executed by `prisma migrate`.
-- This restores the pre-fix (VULNERABLE) FOR ALL owner policy from 20260918120000.
-- Only use it if the whole packet is reverted; it deliberately re-opens the write hole.
--
--   BEGIN;
--   DROP POLICY IF EXISTS platform_user_warehouse_owner ON "platform_user_warehouses";
--   CREATE POLICY platform_user_warehouse_owner ON "platform_user_warehouses"
--     USING (platform_user_id = nullif(current_setting('app.platform_user', true), '')::uuid)
--     WITH CHECK (platform_user_id = nullif(current_setting('app.platform_user', true), '')::uuid);
--   COMMIT;
--
-- No data is restored or modified: the policy swap touches no row.
-- ============================================================================
