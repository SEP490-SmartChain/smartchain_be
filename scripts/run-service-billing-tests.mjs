// Dedicated disposable PostgreSQL only; never read a project database URL or .env.
import { execFileSync, spawn } from 'node:child_process';
import {
  mkdirSync,
  readFileSync,
  readdirSync,
  writeFileSync,
  openSync,
  closeSync,
} from 'node:fs';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { createServer } from 'node:net';
import { setTimeout as delay } from 'node:timers/promises';

let container, redisContainer, simulator;
let simulatorLog;
const completion = process.argv.includes('--completion');
if (process.argv.includes('--preview') && !process.argv.includes('--rehearsal'))
  throw new Error('--preview requires --rehearsal and its disposable database');
const rehearsal = process.argv.includes('--rehearsal');
const startedAt = new Date().toISOString();
if (rehearsal) {
  mkdirSync('.nx/ss1041-rehearsal', { recursive: true });
  writeFileSync(
    '.nx/ss1041-rehearsal/run-status.json',
    JSON.stringify({ task: 'SS-1041', status: 'RUNNING', startedAt }),
  );
}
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
  if (process.argv.includes('--orders'))
    sql(
      "ALTER ROLE app_user LOGIN PASSWORD 'orca_intake_ci_test_only' NOSUPERUSER NOBYPASSRLS",
    );
  sql(readFileSync('packages/db/prisma/tests/orca-invariants.sql', 'utf8'));
  sql(
    readFileSync(
      'packages/db/prisma/tests/failed-return-session-principal.sql',
      'utf8',
    ),
  );
  sql(
    readFileSync(
      'packages/db/prisma/tests/on-demand-payout-operation.sql',
      'utf8',
    ),
  );
  const env = {
    ...process.env,
    ORCA_DISPOSABLE_DB: '1',
    ...(process.argv.includes('--rehearsal')
      ? {
          SS1041_CAPTURE_ARTIFACTS: '1',
          SS1041_PREVIEW: process.argv.includes('--preview') ? '1' : '0',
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
  if (completion) {
    if (!process.argv.includes('--returns'))
      throw new Error('--completion requires --returns');
    redisContainer = docker([
      'run',
      '--detach',
      '--memory=128m',
      '--memory-swap=128m',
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
    if (!redisPort) throw new Error('Disposable Redis must bind loopback.');
    for (let n = 0; n < 30; n++) {
      try {
        if (docker(['exec', redisContainer, 'redis-cli', 'ping']) === 'PONG')
          break;
      } catch {
        // Redis may still be starting; retry within this bounded readiness probe.
      }
      await delay(200);
    }
    env.P3_COMPLETION = '1';
    env.REDIS_URL = `redis://127.0.0.1:${redisPort}`;
    const portServer = createServer();
    await new Promise((r) => portServer.listen(0, '127.0.0.1', r));
    const address = portServer.address();
    if (!address || typeof address === 'string')
      throw new Error('No simulator port');
    const mockPort = address.port;
    await new Promise((r) => portServer.close(r));
    execFileSync(
      process.execPath,
      ['node_modules/nx/dist/bin/nx.js', 'build', 'mock3pl'],
      { env, stdio: 'inherit' },
    );
    simulatorLog = openSync(
      path.join(tmpdir(), `orca-p3-completion-simulator-${process.pid}.log`),
      'w',
    );
    simulator = spawn(process.execPath, ['dist/apps/mock3pl/main.cjs'], {
      env: {
        ...env,
        PORT: String(mockPort),
        MOCK_HOST: '127.0.0.1',
        MOCK_REDIS_URL: env.REDIS_URL,
        MOCK_CONTROL_TOKEN: 'p3-local-test-only',
      },
      stdio: ['ignore', simulatorLog, simulatorLog],
    });
    env.DISPATCH_ACCEPTANCE_MOCK3PL_URL = `http://127.0.0.1:${mockPort}/mock3pl`;
    env.DISPATCH_ACCEPTANCE_MOCK3PL_TOKEN = 'p3-local-test-only';
    let ready = false;
    for (let n = 0; n < 60; n++) {
      try {
        const r = await fetch(
          `${env.DISPATCH_ACCEPTANCE_MOCK3PL_URL}/v1/counters?scenarioId=p3-readiness`,
          { headers: { 'x-mock-token': 'p3-local-test-only' } },
        );
        if (r.ok) {
          ready = true;
          break;
        }
      } catch {
        // Startup connection failures are expected until the simulator is ready.
      }
      await delay(250);
    }
    if (!ready) throw new Error('Synthetic simulator did not start.');
  }
  // Call the repository-local Nx CLI without cmd.exe argument composition.
  execFileSync(
    process.execPath,
    [
      'node_modules/nx/dist/bin/nx.js',
      'run',
      rehearsal || process.argv.includes('--notifications')
        ? 'api:test'
        : process.argv.includes('--returns') ||
            process.argv.includes('--workflows')
          ? 'inventory:integration'
          : process.argv.includes('--reports')
            ? 'platform:reports-integration'
            : process.argv.includes('--orders')
              ? 'orders:test'
              : 'billing:test',
      rehearsal
        ? '--testPathPatterns=finance-rehearsal.integration'
        : process.argv.includes('--notifications')
          ? '--testPathPatterns=seller-notifications.integration'
          : process.argv.includes('--returns')
            ? '--testPathPatterns=(return-recall|p3-returns|p3-privacy).integration'
            : process.argv.includes('--workflows')
              ? '--testPathPatterns=inventory-workflow.integration'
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
  if (completion)
    for (const target of ['dispatch', 'fanout'])
      execFileSync(
        process.execPath,
        [
          'node_modules/nx/dist/bin/nx.js',
          'run',
          `${target}:test`,
          '--testPathPatterns=p3-completion.integration',
          '--runInBand',
          '--skipNxCache',
        ],
        { env, stdio: 'inherit' },
      );
  if (process.argv.includes('--returns'))
    execFileSync(
      process.execPath,
      [
        'node_modules/nx/dist/bin/nx.js',
        'run',
        'billing:test',
        '--testPathPatterns=return-billing.integration',
        '--runInBand',
        '--skipNxCache',
      ],
      {
        env: { ...env, RETURNS_BILLING_ACCEPTANCE: '1' },
        stdio: 'inherit',
        windowsHide: true,
      },
    );
} catch (error) {
  if (error.stderr) console.error(String(error.stderr));
  else console.error(error.message);
  process.exitCode = 1;
} finally {
  simulator?.kill('SIGTERM');
  if (simulatorLog !== undefined) closeSync(simulatorLog);
  if (redisContainer) docker(['rm', '--force', redisContainer]);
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
