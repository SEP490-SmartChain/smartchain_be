// Dedicated disposable PostgreSQL only; never read a project database URL or .env.
import { execFileSync } from 'node:child_process';
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

let container;
let redisContainer;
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
    throw new Error('Disposable allocation PostgreSQL did not become ready.');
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
  sql(
    "CREATE ROLE app_user LOGIN PASSWORD 'app_password' NOSUPERUSER NOBYPASSRLS; CREATE ROLE orca_app NOLOGIN NOSUPERUSER NOBYPASSRLS",
  );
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
  sql(`DO $$ BEGIN
    IF NOT has_function_privilege('app_user','public.orca_order_total_cost(uuid)','EXECUTE')
       OR NOT has_function_privilege('orca_app','public.orca_order_total_cost(uuid)','EXECUTE') THEN
      RAISE EXCEPTION 'TOTAL_COST projection must support both restricted API principals';
    END IF;
  END $$;`);
  const port = docker(['port', container, '5432/tcp']).match(
    /^127\.0\.0\.1:(\d+)$/,
  )?.[1];
  if (!port)
    throw new Error('Disposable allocation port must bind loopback only.');
  redisContainer = docker([
    'run',
    '--detach',
    '--memory=128m',
    '--cpus=1',
    '--publish',
    '127.0.0.1::6379',
    'redis:7-alpine',
    'redis-server',
    '--save',
    '',
    '--appendonly',
    'no',
  ]);
  const redisPort = docker(['port', redisContainer, '6379/tcp']).match(
    /^127\.0\.0\.1:(\d+)$/,
  )?.[1];
  if (!redisPort) throw new Error('Disposable Redis must bind loopback only.');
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
  sql(readFileSync('packages/db/prisma/tests/orca-invariants.sql', 'utf8'));
  const env = {
    ...process.env,
    ORCA_DISPOSABLE_DB: '1',
    NX_DAEMON: 'false',
    NX_ISOLATE_PLUGINS: 'false',
    NODE_OPTIONS: '--max-old-space-size=2048',
    ALLOCATION_TEST_OWNER_URL: ownerUrl,
    ALLOCATION_TEST_APP_URL: `postgresql://app_user:app_password@127.0.0.1:${port}/orca_test`,
    ALLOCATION_TEST_WORKER_URL: `postgresql://orca_worker_app:orca_worker_ci_test_only@127.0.0.1:${port}/orca_test`,
    ALLOCATION_TEST_REDIS_URL: `redis://127.0.0.1:${redisPort}`,
    ...(process.env['ALLOCATION_TEST_OPERATIONS'] === '1'
      ? {
          OPERATIONS_TEST_OWNER_URL: ownerUrl,
          OPERATIONS_TEST_APP_URL: `postgresql://app_user:app_password@127.0.0.1:${port}/orca_test`,
          OPERATIONS_TEST_WORKER_URL: `postgresql://orca_worker_app:orca_worker_ci_test_only@127.0.0.1:${port}/orca_test`,
          OPERATIONS_TEST_REDIS_URL: `redis://127.0.0.1:${redisPort}`,
        }
      : {}),
    ...(process.env['ALLOCATION_TEST_INTAKE'] === '1'
      ? {
          ORDERS_TEST_OWNER_URL: ownerUrl,
          ORDERS_TEST_APP_URL: `postgresql://app_user:app_password@127.0.0.1:${port}/orca_test`,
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
      'api:test',
      process.env['ALLOCATION_TEST_OPERATIONS'] === '1'
        ? '--testPathPatterns=operations-exceptions.integration'
        : process.env['ALLOCATION_TEST_SLA_RISK'] === '1'
          ? '--testPathPatterns=fulfillment-sla-risk.integration'
          : process.env['ALLOCATION_TEST_INTAKE'] === '1'
            ? '--testPathPatterns=allocation.integration|order-ingest.controller|seller-withdrawal.controller'
            : '--testPathPatterns=allocation.integration|fulfillment-sla-risk.integration',
      ...(process.env['ALLOCATION_TEST_NAME']
        ? [`--testNamePattern=${process.env['ALLOCATION_TEST_NAME']}`]
        : []),
      '--runInBand',
      // Real PostgreSQL/Redis scenarios include fixture writes and multiple transactions.
      // This is the Jest case budget; production transaction timeouts stay unchanged.
      '--testTimeout=60000',
      '--skipNxCache',
      ...(process.env['ALLOCATION_TEST_COVERAGE'] === '1'
        ? [
            '--coverage',
            '--collectCoverageFrom=src/app/orders/picking.controller.ts',
          ]
        : []),
    ],
    { env, stdio: 'inherit', windowsHide: true },
  );
  if (process.env['ALLOCATION_TEST_INTAKE'] === '1')
    execFileSync(
      process.execPath,
      [
        'node_modules/nx/dist/bin/nx.js',
        'run',
        'orders:test',
        '--testPathPatterns=prisma-order-intake.repository.integration',
        '--runInBand',
        '--skipNxCache',
      ],
      { env, stdio: 'inherit', windowsHide: true },
    );
} catch (error) {
  if (error.stderr) console.error(String(error.stderr));
  else console.error(error.message);
  process.exitCode = 1;
} finally {
  try {
    if (redisContainer) docker(['rm', '--force', redisContainer]);
  } finally {
    if (container) docker(['rm', '--force', container]);
  }
}
