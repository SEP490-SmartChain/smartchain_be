// Tạo một Postgres role hạn chế (không phải owner, không BYPASSRLS) để các
// integration test RLS (packages/iam, packages/catalog) chứng minh cách ly
// tenant thật thay vì bị owner role (chạy migration) bỏ qua RLS.
//
// LƯU Ý: dùng PrismaClient.$executeRawUnsafe thay vì `prisma db execute
// --stdin` — đã verify thủ công rằng `prisma db execute --stdin` báo
// "Script executed successfully" nhưng KHÔNG commit GRANT/CREATE ROLE thật
// (statement biến mất, role tạo không có quyền gì). $executeRawUnsafe qua
// client thật thì commit đúng.
import { PrismaClient } from '@prisma/client';

const DATABASE_NAME = 'orca_test';
const APP_ROLE = 'orca_app';
const APP_ROLE_PASSWORD = 'orca_app';

// This script enables a worker login only in the disposable CI database.
const databaseUrl = new URL(process.env['DATABASE_URL'] ?? '');
if (
  !['localhost', '127.0.0.1'].includes(databaseUrl.hostname) ||
  databaseUrl.pathname !== `/${DATABASE_NAME}`
)
  throw new Error(
    'RLS test provisioning requires a loopback orca_test database.',
  );

const statements = [
  `DO $$
  BEGIN
    IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = '${APP_ROLE}') THEN
      CREATE ROLE ${APP_ROLE} LOGIN PASSWORD '${APP_ROLE_PASSWORD}' NOSUPERUSER NOBYPASSRLS;
    END IF;
  END $$;`,
  `GRANT CONNECT ON DATABASE ${DATABASE_NAME} TO ${APP_ROLE}`,
  `GRANT USAGE ON SCHEMA public TO ${APP_ROLE}`,
  `GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO ${APP_ROLE}`,
  `GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO ${APP_ROLE}`,
  `ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO ${APP_ROLE}`,
  // CI may create orca_app after migrations. Restore only the boolean predicates
  // used by its existing RLS policies; freight source/posting stay worker-only.
  `DO $$ BEGIN
    IF to_regprocedure('public.orca_claim_statement_contracts(uuid,uuid[])') IS NOT NULL THEN
      GRANT EXECUTE ON FUNCTION public.orca_claim_statement_contracts(uuid,uuid[]) TO ${APP_ROLE};
    END IF;
    IF to_regprocedure('public.orca_claim_actor(uuid,uuid,text)') IS NOT NULL THEN
      GRANT EXECUTE ON FUNCTION public.orca_claim_actor(uuid,uuid,text),public.orca_claim_visible(uuid),public.orca_claim_json(uuid),public.orca_claim_list(uuid,text),public.orca_claim_options(text,uuid),public.orca_claim_command(text,uuid,uuid,jsonb),public.orca_claim_evidence_operation(text,uuid,uuid,jsonb) TO ${APP_ROLE};
    END IF;
    IF to_regprocedure('public.orca_putback_actor(uuid,uuid,uuid)') IS NOT NULL THEN
      GRANT EXECUTE ON FUNCTION public.orca_putback_actor(uuid,uuid,uuid) TO ${APP_ROLE};
    END IF;
    IF to_regprocedure('public.orca_dispatch_freight_ledger_read(uuid,text,uuid)') IS NOT NULL THEN
      GRANT EXECUTE ON FUNCTION public.orca_dispatch_freight_ledger_read(uuid,text,uuid) TO ${APP_ROLE};
    END IF;
    IF to_regprocedure('public.orca_dispatch_freight_ledger_write(uuid,uuid,text,text,numeric,text,uuid,text,text,uuid,timestamptz,timestamptz)') IS NOT NULL THEN
      GRANT EXECUTE ON FUNCTION public.orca_dispatch_freight_ledger_write(uuid,uuid,text,text,numeric,text,uuid,text,text,uuid,timestamptz,timestamptz) TO ${APP_ROLE};
    END IF;
  END $$;`,
  // Migrations own this role's scoped grants and RLS. Do not grant worker blanket access.
  `ALTER ROLE orca_worker_app LOGIN PASSWORD 'orca_worker_ci_test_only' NOSUPERUSER NOBYPASSRLS`,
];

const prisma = new PrismaClient();
try {
  for (const sql of statements) {
    await prisma.$executeRawUnsafe(sql);
  }
  console.log(
    `Provisioned restricted app and worker logins for RLS integration tests.`,
  );
} finally {
  await prisma.$disconnect();
}
