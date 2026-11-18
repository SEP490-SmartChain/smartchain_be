// Dedicated disposable PostgreSQL only; never read a project database URL or .env.
import { execFileSync } from 'node:child_process';
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

let container;
const notificationsOnly = process.argv.includes('--notifications');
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
  sql(
    "CREATE ROLE app_user NOLOGIN NOSUPERUSER NOBYPASSRLS; CREATE ROLE orca_app LOGIN PASSWORD 'orca_app' NOSUPERUSER NOBYPASSRLS;",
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
  sql(readFileSync('packages/db/prisma/tests/orca-invariants.sql', 'utf8'));
  const env = {
    ...process.env,
    ORCA_DISPOSABLE_DB: '1',
    DATABASE_URL: `postgresql://orca_app:orca_app@127.0.0.1:${port}/orca_test`,
    DIRECT_DATABASE_URL: ownerUrl,
    NX_DAEMON: 'false',
    NX_ISOLATE_PLUGINS: 'false',
    NODE_OPTIONS: '--max-old-space-size=2048',
    BILLING_TEST_OWNER_URL: ownerUrl,
    INVENTORY_TEST_OWNER_URL: ownerUrl,
    AUTH_TEST_OWNER_URL: ownerUrl,
    AUTH_TEST_APP_URL: `postgresql://orca_app:orca_app@127.0.0.1:${port}/orca_test`,
    INVENTORY_TEST_APP_URL: `postgresql://orca_app:orca_app@127.0.0.1:${port}/orca_test`,
    INVENTORY_TEST_WORKER_URL: `postgresql://orca_worker_app:orca_worker_ci_test_only@127.0.0.1:${port}/orca_test`,
    BILLING_TEST_APP_URL: `postgresql://orca_app:orca_app@127.0.0.1:${port}/orca_test`,
    BILLING_TEST_WORKER_URL: `postgresql://orca_worker_app:orca_worker_ci_test_only@127.0.0.1:${port}/orca_test`,
  };
  // Call the repository-local Nx CLI without cmd.exe argument composition.
  if (notificationsOnly)
    execFileSync(
      process.execPath,
      [
        'node_modules/nx/dist/bin/nx.js',
        'run',
        'iam:integration',
        '--testPathPatterns=prisma-api-key\\.repository\\.integration',
        '--skipNxCache',
      ],
      { env, stdio: 'inherit', windowsHide: true },
    );
  if (!notificationsOnly)
    execFileSync(
      process.execPath,
      [
        'node_modules/nx/dist/bin/nx.js',
        'run',
        'api:test',
        '--testPathPatterns=receipt-carton.integration',
        '--runInBand',
        '--skipNxCache',
        '--passWithNoTests=false',
      ],
      { env, stdio: 'inherit', windowsHide: true },
    );
  execFileSync(
    process.execPath,
    [
      'node_modules/nx/dist/bin/nx.js',
      'run',
      'inventory:integration',
      notificationsOnly
        ? '--testPathPatterns=receipt-review\\.service\\.integration'
        : '--testPathPatterns=(receipt-(review|stock)\\.service|putaway-confirmation\\.service|prisma-asn\\.repository)\\.integration',
      '--skipNxCache',
    ],
    { env, stdio: 'inherit', windowsHide: true },
  );
  if (!notificationsOnly)
    execFileSync(
      process.execPath,
      [
        'node_modules/nx/dist/bin/nx.js',
        'run',
        'billing:test',
        '--testPathPatterns=service-billing.integration',
        '--runInBand',
        '--skipNxCache',
        '--passWithNoTests=false',
      ],
      { env, stdio: 'inherit', windowsHide: true },
    );
} catch (error) {
  if (error.stderr) console.error(String(error.stderr));
  else console.error(error.message);
  process.exitCode = 1;
} finally {
  if (container) docker(['rm', '--force', container]);
}
