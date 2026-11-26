import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

// This runner creates every dependency it writes to and launches services outside
// the repository so ConfigModule cannot load the project's .env file.
const root = fileURLToPath(new URL('..', import.meta.url));
const temp = await mkdtemp(path.join(os.tmpdir(), 'orca-wf05-e2e-'));
const containers = [];
const services = [];
const fixtureKey = 'synthetic-wf05-runtime-integration-key-only';
const fixtureEnv = {
  PATH: process.env.PATH,
  CI: 'true',
  NX_DAEMON: 'false',
  NX_ISOLATE_PLUGINS: 'false',
  NX_LOAD_DOT_ENV_FILES: 'false',
};

const docker = (args, input) =>
  execFileSync('docker', args, {
    encoding: 'utf8',
    input,
    maxBuffer: 4 * 1024 * 1024,
    stdio: ['pipe', 'pipe', 'pipe'],
  }).trim();
function startContainer(args) {
  const id = docker(['run', '--detach', '--pull=never', ...args]);
  containers.push(id);
  return id;
}
function port(container, internal) {
  const result = docker(['port', container, `${internal}/tcp`]);
  const match = /^127\.0\.0\.1:(\d+)$/.exec(result);
  assert.ok(match, 'Disposable port must be bound to loopback');
  return Number(match[1]);
}
async function waitFor(check, label, timeout = 60_000) {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    if (await check()) return;
    await delay(200);
  }
  throw new Error(`Timed out waiting for ${label}`);
}
function nx(args, env = {}) {
  execFileSync(process.execPath, ['node_modules/nx/dist/bin/nx.js', ...args], {
    cwd: root,
    env: { ...fixtureEnv, ...env },
    stdio: 'inherit',
  });
}
async function freePort() {
  const server = net.createServer();
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const port = server.address().port;
  await new Promise((resolve) => server.close(resolve));
  return port;
}
function launch(app, env) {
  const binary = path.join(root, 'dist/apps', app, 'main.cjs');
  const args =
    app === 'api'
      ? [
          '-e',
          `const proto = require('node:http').Server.prototype;
          const listen = proto.listen;
          proto.listen = function(port, ...args) {
            return listen.call(this, port, '127.0.0.1', ...args);
          };
          require(process.argv[1]);`,
          binary,
        ]
      : [binary];
  const child = spawn(process.execPath, args, {
    cwd: temp,
    env: { ...fixtureEnv, ...env },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const service = { child, log: '' };
  for (const out of [child.stdout, child.stderr])
    out.on(
      'data',
      (chunk) => (service.log = (service.log + chunk).slice(-9000)),
    );
  services.push(service);
  return service;
}
async function stop(service) {
  const { child } = service;
  if (child.exitCode !== null || child.signalCode !== null) return;
  const exited = once(child, 'exit');
  child.kill('SIGTERM');
  const timeout = setTimeout(() => child.kill('SIGKILL'), 3000).unref();
  await exited;
  clearTimeout(timeout);
}
function checkProcess(service, name) {
  if (service.child.exitCode !== null || service.child.signalCode !== null)
    throw new Error(`Disposable ${name} exited\n${service.log}`);
}

try {
  nx(['run-many', '-t', 'build', '--projects=api,worker', '--parallel=1']);
  const postgres = startContainer([
    '--publish',
    '127.0.0.1::5432',
    '--env',
    'POSTGRES_DB=orca_wf05_test',
    '--env',
    'POSTGRES_PASSWORD=orca-wf05-fixture',
    'postgres:16-alpine',
  ]);
  await waitFor(() => {
    try {
      docker([
        'exec',
        postgres,
        'pg_isready',
        '-h',
        '127.0.0.1',
        '-U',
        'postgres',
        '-d',
        'orca_wf05_test',
      ]);
      return true;
    } catch {
      return false;
    }
  }, 'disposable PostgreSQL');
  const sql = (text) =>
    docker(
      [
        'exec',
        '-i',
        postgres,
        'psql',
        '-h',
        '127.0.0.1',
        '-Xq',
        '-U',
        'postgres',
        '-d',
        'orca_wf05_test',
        '-v',
        'ON_ERROR_STOP=1',
      ],
      text,
    );
  sql(
    "CREATE ROLE app_user LOGIN PASSWORD 'orca-wf05-fixture' NOSUPERUSER NOBYPASSRLS;",
  );
  const migrations = path.join(root, 'packages/db/prisma/migrations');
  for (const migration of (await readdir(migrations)).sort()) {
    if (!/^\d{14}_/.test(migration)) continue;
    try {
      sql(
        await readFile(
          path.join(migrations, migration, 'migration.sql'),
          'utf8',
        ),
      );
    } catch (error) {
      throw new Error(
        `Disposable migration failed: ${migration}\n${error.stderr ?? ''}`,
      );
    }
  }
  sql(
    await readFile(path.join(root, 'scripts/sql/00-rls-bootstrap.sql'), 'utf8'),
  );
  sql(
    "ALTER ROLE orca_worker_app LOGIN PASSWORD 'orca-wf05-fixture' NOSUPERUSER NOBYPASSRLS;",
  );
  const database = (role) =>
    `postgresql://${role}:orca-wf05-fixture@127.0.0.1:${port(postgres, 5432)}/orca_wf05_test`;
  const redis = startContainer([
    '--publish',
    '127.0.0.1::6379',
    'redis:7.4-alpine',
  ]);
  const apiPort = await freePort();
  const n8n = startContainer([
    '--publish',
    '127.0.0.1::5678',
    '--env',
    `ORCA_WF05_FIXTURE_API_PORT=${apiPort}`,
    '--mount',
    `type=bind,source=${path.join(root, 'infrastructure/n8n')},target=/fixture,readonly`,
    '--entrypoint',
    'node',
    'docker.n8n.io/n8nio/n8n:2.38.7',
    '/fixture/tests/asn-notification-edge.runtime.spec.mjs',
  ]);
  const common = {
    NODE_ENV: 'test',
    DATABASE_URL: database('app_user'),
    DIRECT_DATABASE_URL: database('app_user'),
    REDIS_URL: `redis://127.0.0.1:${port(redis, 6379)}`,
    JWT_ACCESS_SECRET: 'synthetic-wf05-local-access-key-for-tests-only',
    JWT_REFRESH_SECRET: 'synthetic-wf05-local-refresh-key-for-tests-only',
    CREDENTIAL_ENCRYPTION_KEY: 'a'.repeat(64),
    CREDENTIAL_ENCRYPTION_KEY_VERSION: 'fixture',
    ORCA_ASN_NOTIFICATION_EDGE_FROM: '2026-10-11T08:00:00.000Z',
    ORCA_ASN_NOTIFICATION_EDGE_KEY: fixtureKey,
    ORCA_ASN_NOTIFICATION_TICKET_KEY:
      'synthetic-wf05-test-server-ticket-key-only',
  };
  const api = launch('api', {
    ...common,
    PORT: String(apiPort),
    SWAGGER_ENABLED: 'false',
  });
  await waitFor(async () => {
    checkProcess(api, 'API');
    try {
      const response = await fetch(
        `http://127.0.0.1:${apiPort}/api/v1/asn-notification-edge/poll`,
        {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${fixtureKey}`,
            'Content-Type': 'application/json',
          },
          body: '{}',
          signal: AbortSignal.timeout(2000),
        },
      );
      await response.body?.cancel();
      return response.ok;
    } catch {
      return false;
    }
  }, 'restricted API');
  await waitFor(
    () => docker(['logs', n8n]).includes('WF05_FIXTURE_READY'),
    'published n8n',
  );
  const worker = launch('worker', {
    ...common,
    WORKER_DATABASE_URL: database('orca_worker_app'),
    ORCA_ASN_NOTIFICATION_API_ORIGIN: `http://127.0.0.1:${apiPort}`,
    ORCA_ASN_NOTIFICATION_N8N_ORIGIN: `http://127.0.0.1:${port(n8n, 5678)}`,
  });
  await waitFor(() => {
    checkProcess(worker, 'worker');
    return worker.log.includes('orca worker started');
  }, 'backend worker');
  nx(
    [
      'run',
      'inventory:integration',
      '--testPathPatterns=receipt-review.service.integration',
      '--testNamePattern=delivers a committed Manager approval',
      '--skipNxCache',
    ],
    {
      ORCA_DISPOSABLE_DB: '1',
      INVENTORY_TEST_OWNER_URL: database('postgres'),
      INVENTORY_TEST_APP_URL: database('app_user'),
      ORCA_WF05_CONNECTED_API_PORT: String(apiPort),
    },
  );
  await waitFor(
    () => docker(['logs', n8n]).includes('WF05_FIXTURE_MAIL'),
    'SMTP sink',
  );
  const messages = docker(['logs', n8n])
    .split('\n')
    .filter((line) => line.startsWith('WF05_FIXTURE_MAIL '))
    .map((line) => JSON.parse(line.slice('WF05_FIXTURE_MAIL '.length)));
  assert.equal(messages.length, 1);
  assert.match(messages[0].recipient, /^<it-[0-9a-f-]+@example\.test>$/);
  assert.match(messages[0].data, /PHOTO-/);
  console.log(
    'PASS: Manager approval, backend wakeup, authenticated n8n webhook, one local SMTP message and DELIVERED.',
  );
} finally {
  await Promise.all(services.map(stop));
  for (const id of containers.reverse()) docker(['rm', '--force', id]);
  await rm(temp, { recursive: true, force: true });
}
