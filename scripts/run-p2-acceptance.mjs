// SS-1321: fresh synthetic PostgreSQL/Redis; no project URLs, .env or live AI.
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

// Already installed by the locked Jest toolchain; no runtime dependency is added.
const { createCoverageMap } = createRequire(import.meta.url)(
  'istanbul-lib-coverage',
);
const output = path.resolve('coverage/ss1321');
const containers = [];
let stage = 'initialization';
const docker = (args, input) =>
  execFileSync('docker', args, {
    input,
    encoding: 'utf8',
    stdio: ['pipe', 'pipe', 'pipe'],
    maxBuffer: 8 * 1024 * 1024,
    windowsHide: true,
  }).trim();

async function start(image, containerPort, command, readiness) {
  const id = docker([
    'run',
    '--detach',
    '--pull=never',
    '--label',
    'orca.ss1321.disposable=1',
    '--memory=768m',
    '--memory-swap=768m',
    '--cpus=1',
    '--publish',
    `127.0.0.1::${containerPort}`,
    ...command,
    image,
  ]);
  containers.push(id);
  for (let attempt = 0; attempt < 30; attempt++) {
    try {
      docker(['exec', id, ...readiness]);
      const port = docker(['port', id, `${containerPort}/tcp`]).match(
        /^127\.0\.0\.1:(\d+)$/,
      )?.[1];
      if (!port) throw new Error('A disposable loopback port is required.');
      return { id, port };
    } catch {
      await delay(1000);
    }
  }
  throw new Error('Disposable P2 service did not become ready.');
}

// Preserve only process/tool locations. Ignore inherited application credentials,
// database URLs, AI configuration and test-selection environment variables.
const environment = {
  PATH: process.env.PATH,
  HOME: process.env.HOME,
  TMPDIR: process.env.TMPDIR,
  NODE_ENV: 'test',
  NODE_OPTIONS: '--max-old-space-size=2048',
  NX_DAEMON: 'false',
  NX_ISOLATE_PLUGINS: 'false',
  NX_LOAD_DOT_ENV_FILES: 'false',
  CI: 'true',
  AI_ENABLED: 'false',
};
function nx(args, env = environment) {
  execFileSync(process.execPath, ['node_modules/nx/dist/bin/nx.js', ...args], {
    env,
    stdio: 'inherit',
    windowsHide: true,
  });
}

try {
  // Invalidate the previous result before any work; old coverage is never a pass.
  mkdirSync(output, { recursive: true });
  writeFileSync(
    path.join(output, 'result.json'),
    JSON.stringify({ status: 'RUNNING' }),
  );
  for (const project of ['rules', 'inventory']) {
    stage = `${project} unit coverage`;
    nx([
      'run',
      `${project}:test`,
      '--runInBand',
      '--skipNxCache',
      '--coverage',
      '--passWithNoTests=false',
      '--json',
      `--outputFile=${path.join(output, `${project}-unit-tests.json`)}`,
      '--collectCoverageFrom=src/lib/**/*.ts',
      '--collectCoverageFrom=!src/lib/**/*.spec.ts',
      '--coverageReporters=json',
      '--coverageReporters=json-summary',
      `--coverageDirectory=${path.join(output, `${project}-unit`)}`,
    ]);
  }
  stage = 'rules benchmark';
  nx(['run', 'rules:benchmark', '--skipNxCache']);

  stage = 'disposable PostgreSQL and migration setup';
  const postgres = await start(
    'postgres:16-alpine',
    5432,
    [
      '--env',
      'POSTGRES_DB=orca_test',
      '--env',
      'POSTGRES_PASSWORD=orca-test-only',
    ],
    ['pg_isready', '-h', '127.0.0.1', '-U', 'postgres', '-d', 'orca_test'],
  );
  const sql = (input) =>
    docker(
      [
        'exec',
        '--interactive',
        postgres.id,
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
      input,
    );
  sql(
    "CREATE ROLE app_user LOGIN PASSWORD 'app_password' NOSUPERUSER NOBYPASSRLS",
  );
  const migrations = 'packages/db/prisma/migrations';
  for (const migration of readdirSync(migrations).sort()) {
    if (/^\d/.test(migration))
      sql(
        readFileSync(path.join(migrations, migration, 'migration.sql'), 'utf8'),
      );
  }
  const ownerUrl = `postgresql://postgres:orca-test-only@127.0.0.1:${postgres.port}/orca_test`;
  const appUrl = `postgresql://app_user:app_password@127.0.0.1:${postgres.port}/orca_test`;
  const workerUrl = `postgresql://orca_worker_app:orca_worker_ci_test_only@127.0.0.1:${postgres.port}/orca_test`;
  execFileSync(process.execPath, ['scripts/provision-rls-test-role.mjs'], {
    env: {
      ...environment,
      DATABASE_URL: ownerUrl,
      DIRECT_DATABASE_URL: ownerUrl,
    },
    stdio: 'inherit',
    windowsHide: true,
  });
  sql(readFileSync('scripts/sql/00-rls-bootstrap.sql', 'utf8'));
  sql(readFileSync('packages/db/prisma/tests/orca-invariants.sql', 'utf8'));
  stage = 'disposable Redis setup';
  const redis = await start('redis:7-alpine', 6379, [], ['redis-cli', 'ping']);
  const integrationEnvironment = {
    ...environment,
    ORCA_DISPOSABLE_DB: '1',
    ORCA_DB_TEST_OWNER_URL: ownerUrl,
    ORCA_DB_TEST_APP_URL: appUrl,
    RULES_TEST_OWNER_URL: ownerUrl,
    RULES_TEST_APP_URL: appUrl,
    BILLING_TEST_OWNER_URL: ownerUrl,
    BILLING_TEST_APP_URL: appUrl,
    INVENTORY_TEST_OWNER_URL: ownerUrl,
    INVENTORY_TEST_APP_URL: appUrl,
    INVENTORY_TEST_WORKER_URL: workerUrl,
    INVENTORY_TEST_REDIS_PORT: redis.port,
  };
  for (const project of ['rules', 'inventory']) {
    stage = `${project} integration coverage`;
    nx(
      [
        'run',
        `${project}:integration`,
        '--skipNxCache',
        '--coverage',
        '--passWithNoTests=false',
        '--json',
        `--outputFile=${path.join(output, `${project}-integration-tests.json`)}`,
        '--collectCoverageFrom=src/lib/**/*.ts',
        '--collectCoverageFrom=!src/lib/**/*.spec.ts',
        '--coverageReporters=json',
        '--coverageReporters=json-summary',
        `--coverageDirectory=${path.join(output, `${project}-integration`)}`,
      ],
      integrationEnvironment,
    );
  }
  const modules = {};
  const tests = {};
  stage = 'merged coverage threshold';
  for (const project of ['rules', 'inventory']) {
    const coverage = createCoverageMap({});
    for (const kind of ['unit', 'integration']) {
      coverage.merge(
        JSON.parse(
          readFileSync(
            path.join(output, `${project}-${kind}`, 'coverage-final.json'),
            'utf8',
          ),
        ),
      );
      const results = JSON.parse(
        readFileSync(
          path.join(output, `${project}-${kind}-tests.json`),
          'utf8',
        ),
      );
      tests[`${project}-${kind}`] = {
        passed: results.numPassedTests,
        failed: results.numFailedTests,
        skipped: results.numPendingTests,
        skippedSuites: results.testResults
          .filter((suite) =>
            suite.assertionResults.some((test) => test.status === 'pending'),
          )
          .map((suite) => path.relative(process.cwd(), suite.name)),
      };
      if (results.numFailedTests !== 0 || results.numPassedTests < 1)
        throw new Error('Executed nonempty P2 suites are required.');
    }
    modules[project] = coverage.getCoverageSummary().toJSON();
    writeFileSync(
      path.join(output, `${project}-merged.json`),
      JSON.stringify(coverage.toJSON()),
    );
    if (modules[project].lines.pct < 70)
      throw new Error(`P2 ${project} line coverage is below 70%.`);
  }
  const result = {
    status: 'PASSED',
    sourceCommit: execFileSync('git', ['rev-parse', 'HEAD'], {
      encoding: 'utf8',
    }).trim(),
    measuredAt: new Date().toISOString(),
    tests,
    scope:
      'All src/lib/**/*.ts except *.spec.ts; unit + restricted integration, Istanbul merge. Separate rice seed/rehearsal suites require their own dedicated database and remain outside this runner.',
    modules,
  };
  writeFileSync(
    path.join(output, 'result.json'),
    JSON.stringify(result, null, 2),
  );
  console.log(JSON.stringify(result, null, 2));
} catch {
  writeFileSync(
    path.join(output, 'result.json'),
    JSON.stringify({ status: 'FAILED', stage }),
  );
  console.error(
    `P2 acceptance failed during ${stage}; inspect the test output. No live provider or project database was used.`,
  );
  process.exitCode = 1;
} finally {
  for (const id of containers.reverse()) docker(['rm', '--force', id]);
}
