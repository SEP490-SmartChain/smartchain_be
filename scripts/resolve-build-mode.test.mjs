import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import yaml from 'yaml';

const workflow = yaml.parse(
  readFileSync(
    new URL('../.github/workflows/reusable-docker.yml', import.meta.url),
    'utf8',
  ),
);
const steps = workflow.jobs.build.steps;
const image = 'example.invalid/demo/api';
const sha = '1'.repeat(40);
const digest = 'sha256:' + '2'.repeat(64);

function fixture(t, overrides = {}) {
  const cwd = mkdtempSync(join(tmpdir(), 'orca-build-mode-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const log = join(cwd, 'calls');
  writeFileSync(log, '');
  writeFileSync(
    join(cwd, 'docker'),
    `#!/bin/sh
printf '%s\\n' "$*" >> "$CALLS"
case "$3" in
  inspect)
    [ "$FAIL_INSPECT" != 1 ] || exit 1
    printf 'Name: %s\\nDigest: %s\\n' "$4" "$DIGEST"
    ;;
  create) exit 0 ;;
  *) exit 2 ;;
esac
`,
    { mode: 0o700 },
  );
  return {
    run(id, env = {}) {
      const output = join(cwd, id);
      writeFileSync(output, '');
      const result = spawnSync(
        'bash',
        ['-c', steps.find((step) => step.id === id).run],
        {
          cwd,
          env: {
            PATH: cwd + ':' + process.env.PATH,
            GITHUB_OUTPUT: output,
            CALLS: log,
            NAME: image,
            APP: 'api',
            BUILD_APPS: '[]',
            REUSE_SHA: sha,
            DIGEST: digest,
            ...overrides,
            ...env,
          },
          encoding: 'utf8',
          timeout: 5000,
        },
      );
      assert.ifError(result.error);
      return {
        status: result.status,
        output: readFileSync(output, 'utf8').trim(),
      };
    },
    calls() {
      return readFileSync(log, 'utf8').trim().split('\n').filter(Boolean);
    },
  };
}

test('builds requested images and ignores an invalid baseline without contacting the registry', (t) => {
  const cli = fixture(t);
  for (const env of [{ BUILD_APPS: '["api"]' }, { REUSE_SHA: '' }]) {
    assert.deepEqual(cli.run('mode', env), { status: 0, output: 'build=true' });
  }
  assert.deepEqual(cli.calls(), []);
});

test('rejects an invalid build list before contacting Docker', (t) => {
  const cli = fixture(t);
  for (const list of ['["unknown"]', '["api","api"]', '{}', '', '[] []']) {
    assert.notEqual(cli.run('mode', { BUILD_APPS: list }).status, 0);
  }
  assert.deepEqual(cli.calls(), []);
});

test('falls back to build when source inspection fails or returns an invalid digest', (t) => {
  const cli = fixture(t);
  for (const env of [{ FAIL_INSPECT: '1' }, { DIGEST: 'invalid' }]) {
    assert.deepEqual(cli.run('mode', env), { status: 0, output: 'build=true' });
  }
});

test('retags the resolved digest even if the source tag moves, then verifies the target', (t) => {
  const cli = fixture(t);
  const source = image + '@' + digest;
  assert.deepEqual(cli.run('mode'), {
    status: 0,
    output: 'build=false\nsource=' + source,
  });
  const head = '3'.repeat(40);
  const tag = image + ':sha-' + head;
  assert.deepEqual(
    cli.run('reuse', { HEAD_SHA: head, SOURCE: source, TAGS: tag }),
    {
      status: 0,
      output: 'value=' + source,
    },
  );
  assert.deepEqual(cli.calls(), [
    'buildx imagetools inspect ' + image + ':sha-' + sha,
    'buildx imagetools create --tag ' + tag + ' ' + source,
    'buildx imagetools inspect ' + tag,
  ]);
});

test('refuses to publish a digest output when the target tag resolves differently', (t) => {
  const cli = fixture(t);
  const result = cli.run('reuse', {
    HEAD_SHA: sha,
    SOURCE: image + '@' + digest,
    TAGS: image + ':sha-' + sha,
    DIGEST: 'sha256:' + '4'.repeat(64),
  });
  assert.notEqual(result.status, 0);
  assert.equal(result.output, '');
});

test('collects all three immutable images and rejects missing or mismatched references', (t) => {
  const cwd = mkdtempSync(join(tmpdir(), 'orca-collect-images-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const expected = {};
  for (const app of ['api', 'worker', 'migrator']) {
    expected[app] = 'example.invalid/demo/' + app + '@' + digest;
    writeFileSync(join(cwd, app), expected[app]);
  }
  const output = join(cwd, 'output');
  function collect() {
    writeFileSync(output, '');
    const result = spawnSync(
      'bash',
      [
        '-c',
        workflow.jobs.collect.steps.find((step) => step.id === 'merge').run,
      ],
      {
        cwd,
        encoding: 'utf8',
        timeout: 5000,
        env: {
          PATH: process.env.PATH,
          REGISTRY: 'example.invalid',
          GITHUB_REPOSITORY: 'DEMO',
          GITHUB_OUTPUT: output,
        },
      },
    );
    assert.ifError(result.error);
    return result.status;
  }
  assert.equal(collect(), 0);
  assert.deepEqual(
    JSON.parse(readFileSync(output, 'utf8').slice('images='.length)),
    expected,
  );
  writeFileSync(join(cwd, 'api'), expected.worker);
  assert.notEqual(collect(), 0);
  assert.equal(readFileSync(output, 'utf8'), '');
  rmSync(join(cwd, 'api'));
  assert.notEqual(collect(), 0);
});
