// Dedicated disposable PostgreSQL only; never read a project database URL or .env.
import { execFileSync } from 'node:child_process';
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { get as httpGet } from 'node:http';

// A referenced, bounded request also keeps Windows Node alive during startup.
const storageHealthy = (url) =>
  new Promise((resolve) => {
    const request = httpGet(url, (response) => {
      response.resume();
      resolve(response.statusCode === 200);
    });
    request.on('error', () => resolve(false));
    request.setTimeout(3000, () => {
      request.destroy();
      resolve(false);
    });
  });

let container;
let redisContainer;
let storageContainer;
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
    throw new Error('Disposable claims PostgreSQL did not become ready.');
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
    "CREATE ROLE app_user LOGIN PASSWORD 'app_password' NOSUPERUSER NOBYPASSRLS",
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
  if (!port) throw new Error('Disposable claims port must bind loopback only.');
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
  storageContainer = docker([
    'run',
    '--detach',
    '--memory=256m',
    '--memory-swap=256m',
    '--cpus=1',
    '--publish',
    '127.0.0.1::9000',
    '--env',
    'MINIO_ROOT_USER=synthetic-evidence-test',
    '--env',
    'MINIO_ROOT_PASSWORD=synthetic-evidence-secret',
    'minio/minio:latest',
    'server',
    '/data',
  ]);
  const storagePort = docker(['port', storageContainer, '9000/tcp']).match(
    /^127\.0\.0\.1:(\d+)$/,
  )?.[1];
  if (!storagePort)
    throw new Error('Disposable storage must bind loopback only.');
  const storageEndpoint = `http://127.0.0.1:${storagePort}`;
  let storageReady = false;
  for (let attempt = 0; attempt < 30; attempt++) {
    try {
      if (await storageHealthy(`${storageEndpoint}/minio/health/live`)) {
        storageReady = true;
        break;
      }
    } catch {
      // MinIO may still be starting; retry its local health endpoint.
    }
    await delay(1000);
  }
  if (!storageReady)
    throw new Error('Disposable storage did not become ready.');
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
    CLAIMS_TEST_OWNER_URL: ownerUrl,
    CLAIMS_TEST_APP_URL: `postgresql://app_user:app_password@127.0.0.1:${port}/orca_test`,
    CLAIMS_TEST_WORKER_URL: `postgresql://orca_worker_app:orca_worker_ci_test_only@127.0.0.1:${port}/orca_test`,
    CLAIMS_TEST_REDIS_URL: `redis://127.0.0.1:${redisPort}`,
    CLAIMS_TEST_STORAGE_ENDPOINT: storageEndpoint,
  };
  // Call the repository-local Nx CLI without cmd.exe argument composition.
  execFileSync(
    process.execPath,
    [
      'node_modules/nx/dist/bin/nx.js',
      'run',
      'api:test',
      '--testPathPatterns=claims.integration',
      '--runInBand',
      // Real PostgreSQL/Redis scenarios include fixture writes and multiple transactions.
      // This is the Jest case budget; production transaction timeouts stay unchanged.
      '--testTimeout=60000',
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
    if (storageContainer) docker(['rm', '--force', storageContainer]);
  } finally {
    try {
      if (redisContainer) docker(['rm', '--force', redisContainer]);
    } finally {
      if (container) docker(['rm', '--force', container]);
    }
  }
}
