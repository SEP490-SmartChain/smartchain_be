// Synthetic disposable Redis + Mongo only. Never read .env or reuse a database.
import { execFileSync } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';

const containers = [];
const docker = (args) =>
  execFileSync('docker', args, {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  }).trim();

async function start(image, port, command, readiness) {
  const id = docker([
    'run',
    '--detach',
    '--pull=never',
    '--memory=512m',
    '--memory-swap=512m',
    '--cpus=1',
    '--publish',
    `127.0.0.1::${port}`,
    image,
    ...command,
  ]);
  containers.push(id);
  for (let attempt = 0; attempt < 30; attempt++) {
    try {
      docker(['exec', id, ...readiness]);
      const address = docker(['port', id, `${port}/tcp`]);
      const published = address.match(/^127\.0\.0\.1:(\d+)$/)?.[1];
      if (!published)
        throw new Error('Disposable AI DB must bind loopback only.');
      return published;
    } catch {
      await delay(1000);
    }
  }
  throw new Error(`Disposable ${image} did not become ready.`);
}

try {
  const mongo = await start(
    'mongo:7',
    27017,
    ['--wiredTigerCacheSizeGB', '0.25'],
    [
      'mongosh',
      '--quiet',
      '--eval',
      'if (db.adminCommand({ping:1}).ok !== 1) quit(1)',
    ],
  );
  const redis = await start(
    'redis:7-alpine',
    6379,
    ['redis-server', '--save', '', '--appendonly', 'no'],
    ['redis-cli', 'ping'],
  );
  execFileSync(
    process.execPath,
    [
      'node_modules/nx/dist/bin/nx.js',
      'run',
      'platform:test',
      '--testPathPatterns=ai-gateway.disposable',
      '--runInBand',
      '--skipNxCache',
      '--passWithNoTests=false',
    ],
    {
      env: {
        ...process.env,
        NX_DAEMON: 'false',
        NX_ISOLATE_PLUGINS: 'false',
        NX_LOAD_DOT_ENV_FILES: 'false',
        AI_ENABLED: 'false',
        ANTHROPIC_API_KEY: '',
        MONGO_URL: '',
        REDIS_URL: '',
        ORCA_DISPOSABLE_AI_DB: '1',
        AI_TEST_MONGO_URL: `mongodb://127.0.0.1:${mongo}/orca_ai_test`,
        AI_TEST_REDIS_URL: `redis://127.0.0.1:${redis}/15`,
      },
      stdio: 'inherit',
      windowsHide: true,
    },
  );
} catch (error) {
  // Do not print environment, URLs or driver error payloads.
  console.error(
    'Disposable AI gateway tests failed. See the test result above.',
  );
  if (error instanceof Error && error.message.startsWith('Disposable'))
    console.error(error.message);
  process.exitCode = 1;
} finally {
  for (const container of containers.reverse())
    docker(['rm', '--force', container]);
}
