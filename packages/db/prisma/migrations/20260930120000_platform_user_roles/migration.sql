-- ============================================================================
-- Migration: 20260930120000_platform_user_roles
-- Packet:    AUTH-P1-01b (Schema/RLS owner)
-- Contract:  CONTRACT-v0.2.md §1 (principal), §3 (platform user & kho), §7 (schema)
--
-- ADDITIVE ONLY.
--   Creates "platform_user_roles": the DB source of PLATFORM-scope role grants.
--   PlatformUser previously had no roles relation and user_roles.tenant_id is NOT
--   NULL, so there was no DB source of platform roles at all.
--
-- Decision R2-D1 (user-approved): a NEW table, separate from "user_roles".
--   - user_roles.tenant_id is NOT made nullable;
--   - TENANT and PLATFORM grants are never mixed in one table.
--
-- Additive scope: no column is dropped, no row of roles/users/user_roles is deleted
-- or truncated, no existing policy is touched by this file (see the companion
-- migration 20260930120100 for the platform_user_warehouses write-hole fix).
--
-- Down/rollback: manual statements are documented at the bottom of this file.
-- Prisma is forward-only, so the rollback block never runs automatically.
-- ============================================================================

-- 1. CreateTable platform_user_roles -----------------------------------------
CREATE TABLE "platform_user_roles" (
    "id" UUID NOT NULL,
    "platform_user_id" UUID NOT NULL,
    "role_id" UUID NOT NULL,
    "assigned_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "assigned_by" UUID,
    "revoked_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "platform_user_roles_pkey" PRIMARY KEY ("id")
);

-- CreateIndex (lookup by platform user, lookup by role)
CREATE INDEX "platform_user_roles_platform_user_id_revoked_at_idx" ON "platform_user_roles"("platform_user_id", "revoked_at");
CREATE INDEX "platform_user_roles_role_id_revoked_at_idx" ON "platform_user_roles"("role_id", "revoked_at");

-- Duplicate-active-grant guard: one ACTIVE grant per (platform_user, role).
-- Revoked rows are kept as history, so a plain UNIQUE constraint on the pair would
-- block revoke -> re-grant. The partial predicate IS the guard. Declared outside
-- schema.prisma because Prisma cannot express WHERE.
CREATE UNIQUE INDEX "platform_user_roles_active_grant_key" ON "platform_user_roles"("platform_user_id", "role_id") WHERE "revoked_at" IS NULL;

-- AddForeignKey
ALTER TABLE "platform_user_roles" ADD CONSTRAINT "platform_user_roles_platform_user_id_fkey" FOREIGN KEY ("platform_user_id") REFERENCES "platform_users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "platform_user_roles" ADD CONSTRAINT "platform_user_roles_role_id_fkey" FOREIGN KEY ("role_id") REFERENCES "roles"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
-- Optional audit relation => Prisma default ON DELETE SET NULL (keeps the grant, drops the actor ref).
ALTER TABLE "platform_user_roles" ADD CONSTRAINT "platform_user_roles_assigned_by_fkey" FOREIGN KEY ("assigned_by") REFERENCES "platform_users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- 2. Row Level Security ------------------------------------------------------
-- PLATFORM-scope table: it has NO tenant_id, so scripts/sql/00-rls-bootstrap.sql
-- (which loops over tables having tenant_id) does NOT cover it. RLS must be
-- enabled explicitly here. No BYPASSRLS is granted anywhere.
ALTER TABLE "platform_user_roles" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "platform_user_roles" FORCE ROW LEVEL SECURITY;

-- OWNER BRANCH — FOR SELECT ONLY (deliberate decision, packet AUTH-P1-01b).
-- A platform user must READ their own current grants to build the principal and its
-- roles. They must NOT be able to grant/revoke platform roles through the app_user
-- runtime role: assigning a role is privilege escalation, not self-service. Since
-- scripts/sql/00-rls-bootstrap.sql:24 grants app_user INSERT/UPDATE/DELETE on every
-- table, the ONLY thing that denies self-write is the absence of an INSERT/UPDATE/
-- DELETE owner policy. Recreating this policy as FOR ALL (like the pre-fix
-- platform_user_warehouse_owner) would reopen that hole — do not do it.
-- Fail-closed: when app.platform_user is unset, nullif(...,'')::uuid is NULL and no row matches.
CREATE POLICY platform_user_role_owner ON "platform_user_roles"
  FOR SELECT
  USING (platform_user_id = nullif(current_setting('app.platform_user', true), '')::uuid);

-- ADMIN BRANCH — the ONLY write path (FOR ALL keeps read + write).
-- Platform role assignment runs inside PrismaService.withPlatformAdmin()
-- (packages/db/src/lib/prisma/prisma.service.ts:32-40), which sets
-- app.is_platform_admin transaction-locally. This narrows the DB surface only:
-- AUTH-P2-04 (IAM reader, different owner) must additionally enforce the
-- `role.assign` permission before it sets this GUC. The owner policy above grants
-- no write, so "writes go through the admin path" holds for app_user.
CREATE POLICY platform_user_role_admin ON "platform_user_roles"
  FOR ALL
  USING (current_setting('app.is_platform_admin', true) = 'true')
  WITH CHECK (current_setting('app.is_platform_admin', true) = 'true');

-- ============================================================================
-- ROLLBACK (DOWN) — MANUAL ONLY. Never executed by `prisma migrate`.
-- Reviewed before execution. Drops only objects created by this migration.
--
--   BEGIN;
--   -- FORCE RLS also applies to the owner; set the admin context to run the down SQL.
--   SELECT set_config('app.is_platform_admin', 'true', true);
--   DROP POLICY IF EXISTS platform_user_role_admin ON "platform_user_roles";
--   DROP POLICY IF EXISTS platform_user_role_owner ON "platform_user_roles";
--   DROP TABLE IF EXISTS "platform_user_roles";
--   COMMIT;
--
-- Rollback does NOT restore data: the table is new and empty when this migration
-- is applied, and no pre-existing object was modified.
-- ============================================================================
