import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const baseEnv = `orca_API_HOST=api.example.test
N8N_HOST=n8n.example.test
TRAEFIK_ACME_EMAIL=ops@example.test
`;
const previousRoutes = '# Existing production routes\n';

function setup(t) {
  const root = mkdtempSync(join(tmpdir(), 'orca-switch-domain-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const traefikDir = join(root, 'infrastructure', 'traefik');
  const routesFile = join(traefikDir, 'dynamic', 'routes.yml');
  const callsFile = join(root, 'docker-calls');
  const bin = join(root, 'bin');
  mkdirSync(join(traefikDir, 'dynamic'), { recursive: true });
  mkdirSync(bin);
  writeFileSync(routesFile, previousRoutes);
  copyFileSync(
    new URL('../infrastructure/traefik/routes.yml.template', import.meta.url),
    join(traefikDir, 'routes.yml.template'),
  );
  writeFileSync(
    join(bin, 'docker'),
    `#!/bin/sh
printf '%s\n' "$*" >> "$DOCKER_CALLS"
case "$*" in
  'compose -p orca-pgadmin '*) exit "$PGADMIN_EXIT" ;;
esac
`,
    { mode: 0o700 },
  );

  return ({
    host,
    postgresUser = 'fixture_user',
    postgresPassword = 'fixture-only',
    pgadminExit = 0,
  } = {}) => {
    writeFileSync(
      join(root, '.env'),
      `${baseEnv}PGADMIN_HOST=${host ?? ''}\nPOSTGRES_USER=${postgresUser}\nPOSTGRES_PASSWORD=${postgresPassword}\n`,
    );
    writeFileSync(callsFile, '');
    const result = spawnSync(
      '/bin/bash',
      [fileURLToPath(new URL('./switch-domain.sh', import.meta.url))],
      {
        encoding: 'utf8',
        env: {
          PATH: [bin, '/usr/bin', '/bin'].join(':'),
          DEPLOY_ROOT: root,
          DOCKER_CALLS: callsFile,
          PGADMIN_EXIT: String(pgadminExit),
        },
      },
    );
    assert.ifError(result.error);
    return {
      status: result.status,
      stderr: result.stderr,
      routes: readFileSync(routesFile, 'utf8'),
      calls: readFileSync(callsFile, 'utf8').trim().split('\n').filter(Boolean),
    };
  };
}

test('starts pgAdmin before publishing the optional route alongside API and n8n', (t) => {
  const run = setup(t);
  const result = run({ host: 'PgAdmin.Example.Test' });

  assert.equal(result.status, 0, result.stderr);
  assert.match(result.routes, /Host\(`pgadmin\.example\.test`\)/);
  assert.match(result.routes, /http:\/\/pgadmin:8080/);
  assert.match(result.routes, /middlewares: \[pgadmin-proxy-headers\]/);
  assert.match(result.routes, /X-Scheme: ''\s+X-Script-Name: ''/);
  assert.match(result.routes, /Host\(`api\.example\.test`\)/);
  assert.match(result.routes, /Host\(`n8n\.example\.test`\)/);
  assert.deepEqual(
    result.calls.map((call) => call.match(/^compose -p \S+/)?.[0]),
    [
      'compose -p orca-pgadmin',
      'compose -p orca-traefik',
      'compose -p orca-traefik',
    ],
  );
  assert.match(result.calls[0], /--env-file \S+\/\.env up -d --wait\b/);

  const disabled = run({ postgresUser: '', postgresPassword: '' });
  assert.equal(disabled.status, 0, disabled.stderr);
  assert.doesNotMatch(disabled.routes, /pgadmin/i);
  assert.equal(disabled.calls.length, 2);
  assert.ok(
    disabled.calls.every((call) => call.startsWith('compose -p orca-traefik ')),
  );
});

test('works without a pgAdmin hostname or credentials on an existing installation', (t) => {
  const result = setup(t)({ postgresUser: '', postgresPassword: '' });

  assert.equal(result.status, 0, result.stderr);
  assert.doesNotMatch(result.routes, /pgadmin/i);
  assert.equal(result.calls.length, 2);
});

for (const host of [
  'pgadmin..example.test',
  '-pgadmin.example.test',
  'API.example.test',
  'n8n.example.test',
]) {
  test(`rejects invalid or already used hostname ${host} before changing routes`, (t) => {
    const result = setup(t)({ host });

    assert.equal(result.status, 1);
    assert.match(result.stderr, /PGADMIN_HOST/);
    assert.equal(result.routes, previousRoutes);
    assert.deepEqual(result.calls, []);
  });
}

for (const [variable, credentials] of [
  ['POSTGRES_USER', { postgresUser: '' }],
  ['POSTGRES_PASSWORD', { postgresPassword: '' }],
]) {
  test(`preserves the previous route when ${variable} is missing`, (t) => {
    const result = setup(t)({ host: 'pgadmin.example.test', ...credentials });

    assert.equal(result.status, 1);
    assert.ok(result.stderr.includes(variable));
    assert.equal(result.routes, previousRoutes);
    assert.deepEqual(result.calls, []);
  });
}

test('preserves the previous route when pgAdmin does not start', (t) => {
  const result = setup(t)({ host: 'pgadmin.example.test', pgadminExit: 42 });

  assert.equal(result.status, 42);
  assert.equal(result.routes, previousRoutes);
  assert.equal(result.calls.length, 1);
  assert.match(result.calls[0], /^compose -p orca-pgadmin /);
});
