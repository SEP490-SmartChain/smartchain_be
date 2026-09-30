-- ============================================================================
-- Migration: 20260918120000_seed_orca_roles_and_platform_user_warehouses
-- Packet:    AUTH-P1-01 (Schema/RLS owner)
-- Contract:  CONTRACT-v0.2.md §3 (platform user & kho), §7 (schema), §9 (cutover)
--
-- ADDITIVE ONLY.
--   1. Seed the seven ORCA role codes into "roles". Legacy roles are NOT renamed,
--      NOT deleted and NOT modified. Soft-deleted rows are left soft-deleted.
--   2. Create "platform_user_warehouses" (PLATFORM-scope warehouse assignment)
--      with FKs, lookup indexes, an active-assignment partial unique index,
--      lifecycle columns (assigned_at / assigned_by / revoked_at) and RLS.
--
-- Down/rollback: manual statements are documented at the bottom of this file and
-- in packages/db/prisma/ORCA-P1-01-role-mapping-and-rollback.md. Prisma is
-- forward-only, so the rollback block never runs automatically.
-- ============================================================================

-- 1. Seed the seven ORCA roles ------------------------------------------------
-- ON CONFLICT DO NOTHING keeps this additive and idempotent: an existing row
-- (including a soft-deleted one) is never overwritten or resurrected.
INSERT INTO "roles" ("id", "code", "name", "description", "created_at", "updated_at")
VALUES
  (
    gen_random_uuid(),
    'ORCA_ADMIN',
    'ORCA Platform Admin',
    'Platform administrator; warehouse scope by role but still subject to RLS and per-action permission',
    CURRENT_TIMESTAMP,
    CURRENT_TIMESTAMP
  ),
  (
    gen_random_uuid(),
    'OPS_DISPATCHER',
    'Operations Dispatcher',
    'Platform dispatch operator; only warehouses assigned through platform_user_warehouses',
    CURRENT_TIMESTAMP,
    CURRENT_TIMESTAMP
  ),
  (
    gen_random_uuid(),
    'WAREHOUSE_MANAGER',
    'Warehouse Manager',
    'Platform warehouse manager; only warehouses assigned through platform_user_warehouses',
    CURRENT_TIMESTAMP,
    CURRENT_TIMESTAMP
  ),
  (
    gen_random_uuid(),
    'WAREHOUSE_STAFF',
    'Warehouse Staff',
    'Platform warehouse staff; only warehouses assigned through platform_user_warehouses',
    CURRENT_TIMESTAMP,
    CURRENT_TIMESTAMP
  ),
  (
    gen_random_uuid(),
    'ORCA_ACCOUNTANT',
    'ORCA Platform Accountant',
    'Platform finance accountant; warehouse scope by role but still subject to RLS and per-action permission',
    CURRENT_TIMESTAMP,
    CURRENT_TIMESTAMP
  ),
  (
    gen_random_uuid(),
    'SELLER_OWNER',
    'Seller Owner',
    'TENANT owner of a seller workspace',
    CURRENT_TIMESTAMP,
    CURRENT_TIMESTAMP
  ),
  (
    gen_random_uuid(),
    'SELLER_STAFF',
    'Seller Staff',
    'TENANT staff member of a seller workspace',
    CURRENT_TIMESTAMP,
    CURRENT_TIMESTAMP
  )
ON CONFLICT ("code") DO NOTHING;

-- 2. CreateTable platform_user_warehouses ------------------------------------
CREATE TABLE "platform_user_warehouses" (
    "id" UUID NOT NULL,
    "platform_user_id" UUID NOT NULL,
    "warehouse_id" UUID NOT NULL,
    "assigned_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "assigned_by" UUID,
    "revoked_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "platform_user_warehouses_pkey" PRIMARY KEY ("id")
);

-- CreateIndex (lookup by platform user, lookup by warehouse)
CREATE INDEX "platform_user_warehouses_platform_user_id_revoked_at_idx" ON "platform_user_warehouses"("platform_user_id", "revoked_at");
CREATE INDEX "platform_user_warehouses_warehouse_id_revoked_at_idx" ON "platform_user_warehouses"("warehouse_id", "revoked_at");

-- Unique ACTIVE assignment: one row per (platform_user, warehouse) while not revoked.
-- Partial index because Prisma cannot express WHERE; declared intentionally outside schema.prisma.
CREATE UNIQUE INDEX "platform_user_warehouses_active_assignment_key" ON "platform_user_warehouses"("platform_user_id", "warehouse_id") WHERE "revoked_at" IS NULL;

-- AddForeignKey
ALTER TABLE "platform_user_warehouses" ADD CONSTRAINT "platform_user_warehouses_platform_user_id_fkey" FOREIGN KEY ("platform_user_id") REFERENCES "platform_users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "platform_user_warehouses" ADD CONSTRAINT "platform_user_warehouses_warehouse_id_fkey" FOREIGN KEY ("warehouse_id") REFERENCES "warehouses"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
-- Optional audit relation ⇒ Prisma default ON DELETE SET NULL (keeps the assignment, drops the actor ref).
ALTER TABLE "platform_user_warehouses" ADD CONSTRAINT "platform_user_warehouses_assigned_by_fkey" FOREIGN KEY ("assigned_by") REFERENCES "platform_users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- 3. Row Level Security ------------------------------------------------------
-- PLATFORM-scope table: it has NO tenant_id, so scripts/sql/00-rls-bootstrap.sql
-- (which loops over tables having tenant_id) does NOT cover it. RLS must be
-- enabled explicitly here. No BYPASSRLS is granted anywhere.
ALTER TABLE "platform_user_warehouses" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "platform_user_warehouses" FORCE ROW LEVEL SECURITY;

-- Owner branch: a platform user sees/manages only their own assignment rows.
-- Mirrors platform_session_owner (20260906000000_auth_sessions) / platform_password_reset_owner.
-- Fail-closed: when app.platform_user is unset, nullif(...,'')::uuid is NULL and no row matches.
CREATE POLICY platform_user_warehouse_owner ON "platform_user_warehouses"
  USING (platform_user_id = nullif(current_setting('app.platform_user', true), '')::uuid)
  WITH CHECK (platform_user_id = nullif(current_setting('app.platform_user', true), '')::uuid);

-- Admin branch: the ORCA_ADMIN assignment-management path runs inside
-- PrismaService.withPlatformAdmin(), which sets app.is_platform_admin transaction-locally.
-- Separate policy so the P3 cutover can drop it without touching the owner policy.
CREATE POLICY platform_user_warehouse_admin ON "platform_user_warehouses"
  USING (current_setting('app.is_platform_admin', true) = 'true')
  WITH CHECK (current_setting('app.is_platform_admin', true) = 'true');

-- ============================================================================
-- ROLLBACK (DOWN) — MANUAL ONLY. Never executed by `prisma migrate`.
-- Reviewed before execution. Drops only objects created by this migration and
-- removes only the seven seeded ORCA codes that are still unused.
--
--   BEGIN;
--   -- FORCE RLS also applies to the owner; set the admin context to run the down SQL.
--   SELECT set_config('app.is_platform_admin', 'true', true);
--   DROP POLICY IF EXISTS platform_user_warehouse_admin ON "platform_user_warehouses";
--   DROP POLICY IF EXISTS platform_user_warehouse_owner ON "platform_user_warehouses";
--   DROP TABLE IF EXISTS "platform_user_warehouses";
--   DELETE FROM "roles"
--    WHERE "code" IN (
--      'ORCA_ADMIN', 'OPS_DISPATCHER', 'WAREHOUSE_MANAGER', 'WAREHOUSE_STAFF',
--      'ORCA_ACCOUNTANT', 'SELLER_OWNER', 'SELLER_STAFF'
--    )
--      AND NOT EXISTS (SELECT 1 FROM "role_permissions" rp WHERE rp."role_id" = "roles"."id")
--      AND NOT EXISTS (SELECT 1 FROM "user_roles" ur WHERE ur."role_id" = "roles"."id");
--   COMMIT;
--
-- Rollback does NOT restore any data: the assignment table is new and empty at
-- the time of writing, and legacy roles were never modified by the up migration.
-- ============================================================================
