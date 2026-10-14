// Disposable Redis + Mock3PL simulator for dispatch integration specs (breaker and
// SS-1253 failover acceptance). Requires Docker and `npm exec nx -- build mock3pl`.
import { spawn, spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';

function docker(args) {
  const r = spawnSync('docker', args, { encoding: 'utf8' });
  if (r.status !== 0) throw new Error(r.stderr || 'Docker failed');
  return r.stdout.trim();
}
const mockMain = resolve('dist/apps/mock3pl/main.cjs');
if (!existsSync(mockMain))
  throw new Error('Build the simulator first: npm exec nx -- build mock3pl');

const id = docker([
  'run',
  '--rm',
  '-d',
  '-p',
  '127.0.0.1::6379',
  'redis:7-alpine',
]);
let simulator;
try {
  const port = docker(['port', id, '6379/tcp']).split(':').at(-1);
  const mockPort = 31000 + Math.floor(Math.random() * 1000);
  const token = randomBytes(16).toString('hex');
  // Simulator state uses its own Redis database, separate from breaker keys.
  simulator = spawn(process.execPath, [mockMain], {
    stdio: 'ignore',
    env: {
      ...process.env,
      PORT: String(mockPort),
      MOCK_REDIS_URL: `redis://127.0.0.1:${port}/1`,
      MOCK_CONTROL_TOKEN: token,
    },
  });
  const mockUrl = `http://127.0.0.1:${mockPort}/mock3pl`;
  let ready = false;
  for (let i = 0; i < 60 && !ready; i++) {
    ready = await fetch(`${mockUrl}/console`)
      .then((r) => r.ok)
      .catch(() => false);
    if (!ready) await new Promise((r) => setTimeout(r, 500));
  }
  if (!ready) throw new Error('Mock3PL simulator did not start');
  const result = spawnSync(
    process.execPath,
    [
      'node_modules/jest/bin/jest.js',
      '--config',
      'packages/dispatch/jest.config.cts',
      '--runInBand',
      '--runTestsByPath',
      'packages/dispatch/src/lib/adapters/redis-carrier-breaker.integration.spec.ts',
      'packages/dispatch/src/lib/adapters/failover.acceptance.integration.spec.ts',
    ],
    {
      stdio: 'inherit',
      env: {
        ...process.env,
        DISPATCH_BREAKER_TEST_REDIS_URL: `redis://127.0.0.1:${port}/2`,
        DISPATCH_ACCEPTANCE_MOCK3PL_URL: mockUrl,
        DISPATCH_ACCEPTANCE_MOCK3PL_TOKEN: token,
      },
    },
  );
  process.exitCode = result.status ?? 1;
} finally {
  simulator?.kill();
  docker(['stop', id]);
}
