// Dedicated disposable PostgreSQL only; never read a project database URL or .env.
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

if (process.argv.includes('--preview') && !process.argv.includes('--rehearsal'))
  throw new Error('--preview requires --rehearsal and its disposable database');
if (
  process.argv.includes('--edge-preview') &&
  !process.argv.includes('--notifications-edge')
)
  throw new Error(
    '--edge-preview requires --notifications-edge and its disposable services',
  );
const rehearsal = process.argv.includes('--rehearsal');
const startedAt = new Date().toISOString();
if (rehearsal) {
  mkdirSync('.nx/ss1041-rehearsal', { recursive: true });
  writeFileSync(
    '.nx/ss1041-rehearsal/run-status.json',
    JSON.stringify({ task: 'SS-1041', status: 'RUNNING', startedAt }),
  );
}
let container;
const docker = (args, input) =>
  execFileSync('docker', args, {
    input,
    encoding: 'utf8',
    stdio: ['pipe', 'pipe', 'pipe'],
    windowsHide: true,
    maxBuffer: 8 * 1024 * 1024,
  }).trim();
try {
  container = docker([
    'run',
    '--detach',
    '--memory=768m',
    '--memory-swap=768m',
    '--cpus=1',
    '--publish',
    '127.0.0.1::5432',
    '--env',
    'POSTGRES_DB=orca_test',
    '--env',
    'POSTGRES_PASSWORD=orca-test-only',
    'postgres:16-alpine',
  ]);
  let ready = false;
  for (let attempt = 0; attempt < 30; attempt++) {
    try {
      docker([
        'exec',
        container,
        'pg_isready',
        '-h',
        '127.0.0.1',
        '-U',
        'postgres',
        '-d',
        'orca_test',
      ]);
      ready = true;
      break;
    } catch {
      await delay(1000);
    }
  }
  if (!ready)
    throw new Error('Disposable billing PostgreSQL did not become ready.');
  const sql = (text) =>
    docker(
      [
        'exec',
        '--interactive',
        container,
        'psql',
        '-h',
        '127.0.0.1',
        '-X',
        '-q',
        '-U',
        'postgres',
        '-d',
        'orca_test',
        '-v',
        'ON_ERROR_STOP=1',
      ],
      text,
    );
  // Immutable migrations grant helpers to this principal before app login setup.
  sql('CREATE ROLE app_user NOLOGIN NOSUPERUSER NOBYPASSRLS');
  const migrations = 'packages/db/prisma/migrations';
  for (const migration of readdirSync(migrations).sort()) {
    if (!migration.match(/^\d/)) continue;
    try {
      sql(
        readFileSync(path.join(migrations, migration, 'migration.sql'), 'utf8'),
      );
    } catch (error) {
      console.error(`Migration failed: ${migration}`);
      throw error;
    }
  }
  const port = docker(['port', container, '5432/tcp']).match(
    /^127\.0\.0\.1:(\d+)$/,
  )?.[1];
  if (!port)
    throw new Error('Disposable billing port must bind loopback only.');
  const ownerUrl = `postgresql://postgres:orca-test-only@127.0.0.1:${port}/orca_test`;
  execFileSync(process.execPath, ['scripts/provision-rls-test-role.mjs'], {
    env: {
      ...process.env,
      DATABASE_URL: ownerUrl,
      DIRECT_DATABASE_URL: ownerUrl,
    },
    stdio: 'inherit',
    windowsHide: true,
  });
  sql(readFileSync('scripts/sql/00-rls-bootstrap.sql', 'utf8'));
  if (process.argv.includes('--orders'))
    sql(
      "ALTER ROLE app_user LOGIN PASSWORD 'orca_intake_ci_test_only' NOSUPERUSER NOBYPASSRLS",
    );
  sql(readFileSync('packages/db/prisma/tests/orca-invariants.sql', 'utf8'));
  const env = {
    ...process.env,
    ORCA_DISPOSABLE_DB: '1',
    ...(process.argv.includes('--rehearsal')
      ? {
          SS1041_CAPTURE_ARTIFACTS: '1',
          SS1041_PREVIEW: process.argv.includes('--preview') ? '1' : '0',
        }
      : {}),
    ...(process.argv.includes('--notifications-edge')
      ? {
          SS1035_EDGE: '1',
          SS1035_EDGE_PREVIEW: process.argv.includes('--edge-preview')
            ? '1'
            : '0',
        }
      : {}),
    NX_DAEMON: 'false',
    NX_ISOLATE_PLUGINS: 'false',
    NODE_OPTIONS: '--max-old-space-size=2048',
    BILLING_TEST_OWNER_URL: ownerUrl,
    BILLING_TEST_APP_URL: `postgresql://orca_app:orca_app@127.0.0.1:${port}/orca_test`,
    BILLING_TEST_WORKER_URL: `postgresql://orca_worker_app:orca_worker_ci_test_only@127.0.0.1:${port}/orca_test`,
    ...(process.argv.includes('--orders')
      ? {
          ORDERS_TEST_OWNER_URL: ownerUrl,
          ORDERS_TEST_APP_URL: `postgresql://app_user:orca_intake_ci_test_only@127.0.0.1:${port}/orca_test`,
          ORDERS_TEST_WORKER_URL: `postgresql://orca_worker_app:orca_worker_ci_test_only@127.0.0.1:${port}/orca_test`,
        }
      : {}),
  };
  // Call the repository-local Nx CLI without cmd.exe argument composition.
  execFileSync(
    process.execPath,
    [
      'node_modules/nx/dist/bin/nx.js',
      'run',
      rehearsal ||
      process.argv.includes('--notifications') ||
      process.argv.includes('--notifications-edge')
        ? 'api:test'
        : process.argv.includes('--reports')
          ? 'platform:reports-integration'
          : process.argv.includes('--orders')
            ? 'orders:test'
            : 'billing:test',
      rehearsal
        ? '--testPathPatterns=finance-rehearsal.integration'
        : process.argv.includes('--notifications-edge')
          ? '--testPathPatterns=seller-notifications.edge.integration'
          : process.argv.includes('--notifications')
            ? '--testPathPatterns=seller-notifications.integration'
            : process.argv.includes('--reports')
              ? '--testPathPatterns=report-.*.integration'
              : process.argv.includes('--orders')
                ? '--testPathPatterns=prisma-order-intake.repository.integration'
                : process.argv.includes('--payout')
                  ? '--testPathPatterns=ledger-payout.integration'
                  : process.argv.includes('--cycles')
                    ? '--testPathPatterns=billing-cycle.integration'
                    : '--testPathPatterns=service-billing.integration',
      '--runInBand',
      '--skipNxCache',
      ...(process.env['BILLING_TEST_COVERAGE'] === '1'
        ? [
            '--coverage',
            '--collectCoverageFrom=src/lib/services/billing-facade.service.ts',
            '--collectCoverageFrom=src/lib/services/service-tariff.service.ts',
            '--collectCoverageFrom=src/lib/services/service-billing-outbox.service.ts',
          ]
        : []),
    ],
    { env, stdio: 'inherit', windowsHide: true },
  );
} catch (error) {
  if (error.stderr) console.error(String(error.stderr));
  else console.error(error.message);
  process.exitCode = 1;
} finally {
  if (container) docker(['rm', '--force', container]);
  if (rehearsal)
    writeFileSync(
      '.nx/ss1041-rehearsal/run-status.json',
      JSON.stringify(
        {
          task: 'SS-1041',
          status: process.exitCode ? 'FAIL' : 'PASS',
          startedAt,
          completedAt: new Date().toISOString(),
          synthetic: true,
          preview: process.argv.includes('--preview'),
        },
        null,
        2,
      ),
    );
}
