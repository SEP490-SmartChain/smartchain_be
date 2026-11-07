import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { runInThisContext } from 'node:vm';

import ts from 'typescript';

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const require = createRequire(import.meta.url);
const image = `example.invalid/smoke@sha256:${'a'.repeat(64)}`;

function loadSchema(path, name) {
  const { outputText } = ts.transpileModule(
    readFileSync(join(root, path), 'utf8'),
    {
      compilerOptions: {
        module: ts.ModuleKind.CommonJS,
        esModuleInterop: true,
      },
    },
  );
  const exports = {};
  runInThisContext(`(function(exports, require) {${outputText}\n})`, {
    filename: path,
  })(exports, require);
  return exports[name];
}

function smoke(app, failure = '', reference = image) {
  const directory = mkdtempSync(join(tmpdir(), 'orca-smoke-regression-'));
  const log = join(directory, 'calls.jsonl');
  const cli = String.raw`#!${process.execPath}
const fs = require('node:fs');
const path = require('node:path');
const tool = path.basename(process.argv[1]);
const args = process.argv.slice(2);
fs.appendFileSync(process.env.SMOKE_CALLS, JSON.stringify({ tool, args }) + '\n');
if (tool === 'curl') process.exit(process.env.SMOKE_FAILURE === 'boot' ? 1 : 0);
if (args[0] === 'rm' || args[0] === 'network') process.exit(0);
if (args[0] === 'exec' && args.includes('pg_isready')) process.exit(0);
if (args[0] === 'exec' && args.includes('redis-cli')) { console.log('PONG'); process.exit(0); }
if (args[0] === 'exec' && args.includes('psql')) process.exit(process.env.SMOKE_FAILURE === 'role' ? 23 : 0);
if (args[0] === 'run') process.exit(args.includes('--rm') && process.env.SMOKE_FAILURE === 'migration' ? 24 : 0);
if (args[0] === 'logs') {
  if (process.env.SMOKE_FAILURE !== 'boot') console.log('orca worker started — consuming BullMQ jobs');
  process.exit(0);
}
if (args[0] === 'inspect') { console.log('false'); process.exit(0); }
console.error('Unexpected fake Docker call:', args);
process.exit(99);
`;
  try {
    for (const tool of ['docker', 'curl']) {
      writeFileSync(join(directory, tool), cli, { mode: 0o700 });
    }
    writeFileSync(log, '');
    const result = spawnSync(
      'bash',
      ['scripts/smoke-image.sh', app, reference],
      {
        cwd: root,
        encoding: 'utf8',
        timeout: 10000,
        env: {
          PATH: `${directory}:/usr/bin:/bin`,
          SMOKE_CALLS: log,
          SMOKE_FAILURE: failure,
        },
      },
    );
    assert.ifError(result.error);
    const calls = readFileSync(log, 'utf8')
      .split('\n')
      .filter(Boolean)
      .map((line) => JSON.parse(line));
    return { ...result, calls };
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

for (const [app, path, name] of [
  ['api', 'apps/api/src/app/config/environment.schema.ts', 'environmentSchema'],
  [
    'worker',
    'apps/worker/src/app/environment.schema.ts',
    'workerEnvironmentSchema',
  ],
]) {
  test(`${app} receives valid production configuration without host secrets`, () => {
    const result = smoke(app);
    assert.equal(result.status, 0, result.stderr);
    const run = result.calls.find(
      ({ args }) => args[0] === 'run' && args.at(-1) === image,
    );
    assert.ok(run, 'application container must start');
    assert.equal(run.args.includes('--env-file'), false);
    const env = {};
    run.args.forEach((arg, index) => {
      if (arg !== '-e') return;
      const assignment = run.args[index + 1];
      const separator = assignment.indexOf('=');
      assert.ok(
        separator > 0,
        'all fixture variables must have explicit values',
      );
      env[assignment.slice(0, separator)] = assignment.slice(separator + 1);
    });
    assert.equal(env.NODE_ENV, 'production');
    const { error } = loadSchema(path, name).validate(env, {
      abortEarly: false,
    });
    assert.equal(error, undefined, error?.message);
  });

  test(`${app} rejects a failed boot`, () => {
    const result = smoke(app, 'boot');
    assert.equal(result.status, 1);
    assert.equal(result.stderr, '');
    assert.ok(
      result.calls.some(
        ({ args }) => args[0] === 'run' && args.at(-1) === image,
      ),
    );
  });
}

test('migrator provisions the restricted role in the disposable DB before migration', () => {
  const result = smoke('migrator');
  assert.equal(result.status, 0, result.stderr);
  const setup = result.calls.findIndex(({ args }) => args.includes('psql'));
  const migration = result.calls.findIndex(
    ({ args }) => args[0] === 'run' && args.at(-1) === image,
  );
  assert.ok(setup >= 0 && migration > setup);
  const args = result.calls[setup].args;
  assert.equal(args[1], 'orca-smoke-postgres');
  assert.equal(args[args.indexOf('-d') + 1], 'orca_smoke');
  assert.ok(args.includes('ON_ERROR_STOP=1'));
  assert.match(
    args[args.indexOf('-c') + 1],
    /CREATE ROLE app_user NOLOGIN NOSUPERUSER NOBYPASSRLS;/,
  );
});

test('migrator does not run after role provisioning fails', () => {
  const result = smoke('migrator', 'role');
  assert.equal(result.status, 23);
  assert.equal(
    result.calls.some(({ args }) => args[0] === 'run' && args.at(-1) === image),
    false,
  );
});

test('migration errors propagate and temporary containers are cleaned up', () => {
  const result = smoke('migrator', 'migration');
  assert.equal(result.status, 24);
  assert.deepEqual(
    result.calls.slice(-2).map(({ args }) => args),
    [
      ['rm', '-f', 'orca-smoke-app', 'orca-smoke-postgres', 'orca-smoke-redis'],
      ['network', 'rm', 'orca-smoke'],
    ],
  );
});

test('mutable images are rejected before creating resources', () => {
  const result = smoke('api', '', 'example.invalid/smoke:latest');
  assert.equal(result.status, 1);
  assert.deepEqual(result.calls, []);
});
