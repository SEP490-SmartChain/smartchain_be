// Only containers created by this runner; no .env or existing service URL is read.
import { execFileSync } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
const containers = [];
const docker = (args) =>
  execFileSync('docker', args, {
    encoding: 'utf8',
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();
try {
  const mongo = docker([
    'run',
    '--detach',
    '--memory=384m',
    '--memory-swap=384m',
    '--publish',
    '127.0.0.1::27017',
    'mongo:7',
  ]);
  containers.push(mongo);
  const redis = docker([
    'run',
    '--detach',
    '--memory=128m',
    '--memory-swap=128m',
    '--publish',
    '127.0.0.1::6379',
    'redis:7-alpine',
    'redis-server',
    '--requirepass',
    'orca-test-only',
  ]);
  containers.push(redis);
  let ready = false;
  for (let i = 0; i < 40; i++) {
    try {
      docker([
        'exec',
        mongo,
        'mongosh',
        '--quiet',
        '--eval',
        'db.runCommand({ping:1}).ok',
      ]);
      ready = true;
      break;
    } catch {
      await delay(500);
    }
  }
  if (!ready) throw new Error('Disposable MongoDB did not become ready.');
  const mongoPort = docker(['port', mongo, '27017/tcp']).match(
    /^127\.0\.0\.1:(\d+)$/,
  )?.[1];
  const redisPort = docker(['port', redis, '6379/tcp']).match(
    /^127\.0\.0\.1:(\d+)$/,
  )?.[1];
  if (!mongoPort || !redisPort)
    throw new Error('Test services must bind loopback only.');
  execFileSync(
    process.execPath,
    ['scripts/run-service-billing-tests.mjs', '--reports'],
    {
      stdio: 'inherit',
      windowsHide: true,
      env: {
        ...process.env,
        REPORTS_TEST_MONGO_URL: `mongodb://127.0.0.1:${mongoPort}/orca_reports_test`,
        REPORTS_TEST_REDIS_URL: `redis://:orca-test-only@127.0.0.1:${redisPort}`,
      },
    },
  );
} catch (error) {
  console.error(
    error instanceof Error ? error.message : 'Disposable report tests failed.',
  );
  process.exitCode = 1;
} finally {
  for (const id of containers.reverse()) docker(['rm', '--force', id]);
}
