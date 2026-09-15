-- Preflight: Deduplicate existing case-insensitive duplicate emails
UPDATE "users"
SET "email" = "email" || '+' || "id"
WHERE "id" IN (
    SELECT u2."id"
    FROM "users" u1
    JOIN "users" u2
    ON u1."tenant_id" = u2."tenant_id"
       AND LOWER(u1."email") = LOWER(u2."email")
       AND u1."id" < u2."id"
    WHERE u1."deleted_at" IS NULL AND u2."deleted_at" IS NULL
);

-- Create a functional unique index that is case-insensitive
CREATE UNIQUE INDEX IF NOT EXISTS "users_tenant_id_email_lower_key" ON "users" ("tenant_id", LOWER("email")) WHERE "deleted_at" IS NULL;

-- Drop the overlapping index if it exists (from the old schema)
DROP INDEX IF EXISTS "users_tenant_id_email_key";
