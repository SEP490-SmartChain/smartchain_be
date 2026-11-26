import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const deploy = fileURLToPath(new URL('./deploy.sh', import.meta.url));

function run(t, failingService = '') {
  const fixture = mkdtempSync(join(tmpdir(), 'orca-deploy-test-'));
  t.after(() => rmSync(fixture, { recursive: true, force: true }));
  const events = join(fixture, 'events');
  writeFileSync(
    join(fixture, 'state'),
    '{"api":"api-v1","worker":"worker-v1"}',
  );
  writeFileSync(events, '');
  writeFileSync(join(fixture, 'sleep'), '#!/bin/sh\nexit 0\n', { mode: 0o700 });
  writeFileSync(
    join(fixture, 'docker'),
    `#!/usr/bin/env node
const fs = require('node:fs');
const args = process.argv.slice(2);
const statePath = process.env.DOCKER_FIXTURE + '/state';
const state = JSON.parse(fs.readFileSync(statePath, 'utf8'));
const log = (entry) => fs.appendFileSync(process.env.DOCKER_FIXTURE + '/events', entry + '\\n');
if (args[0] === 'inspect') {
  const service = args.at(-1).replace('production-', '');
  const image = state[service];
  if (args[2].includes('Health')) {
    const ok = process.env.FAIL_SERVICE !== service || image.endsWith('-v1');
    log('check ' + image);
    console.log(image, ok ? 'healthy' : 'unhealthy');
  } else {
    console.log(image);
  }
} else if (args[0] === 'compose' && args.includes('pull')) {
  log('pull');
} else if (args[0] === 'compose' && args.includes('up') && args.includes('--no-deps')) {
  const service = args.at(-1);
  state[service] = process.env['IMAGE_' + service.toUpperCase()];
  log('up ' + state[service]);
  fs.writeFileSync(statePath, JSON.stringify(state));
} else if (args[0] !== 'image') {
  process.exitCode = 2;
}
`,
    { mode: 0o700 },
  );
  const result = spawnSync('bash', [deploy, 'v2'], {
    encoding: 'utf8',
    env: {
      PATH: `${fixture}:${process.env.PATH}`,
      DOCKER_FIXTURE: fixture,
      DEPLOY_ROOT: fixture,
      READY_TIMEOUT: '1',
      IMAGE_API: 'api-v2',
      IMAGE_WORKER: 'worker-v2',
      FAIL_SERVICE: failingService,
    },
  });
  return {
    status: result.status,
    events: readFileSync(events, 'utf8').trim().split('\n'),
  };
}

test('starts the API only after the new worker is healthy', (t) => {
  assert.deepEqual(run(t), {
    status: 0,
    events: [
      'pull',
      'up worker-v2',
      'check worker-v2',
      'up api-v2',
      'check api-v2',
    ],
  });
});

test('restores the worker and leaves API running if the new worker fails', (t) => {
  assert.deepEqual(run(t, 'worker'), {
    status: 1,
    events: [
      'pull',
      'up worker-v2',
      'check worker-v2',
      'up worker-v1',
      'check worker-v1',
    ],
  });
});

test('restores the API and keeps the healthy worker available for queued work if API fails', (t) => {
  assert.deepEqual(run(t, 'api'), {
    status: 1,
    events: [
      'pull',
      'up worker-v2',
      'check worker-v2',
      'up api-v2',
      'check api-v2',
      'up api-v1',
      'check api-v1',
    ],
  });
});
