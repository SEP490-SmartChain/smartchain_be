import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  mkdtempSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const hashes = {
  amd64: '351a4616969b3017e738675cf9558aa0736c8e4b7f0d9959cce368c27deffb13',
  arm64: '10b2badf9e2fdb04ccd7f1d53aba4bbc318c576103b2f83bf39d1d3419fbf4d4',
};

function runInstaller({
  arch = 'x86_64',
  os = 'Linux',
  failure = '',
  missingArg = false,
} = {}) {
  const directory = mkdtempSync(join(tmpdir(), 'cosign-installer-test-'));
  const log = join(directory, 'calls.jsonl');
  const binaryDir = join(directory, 'installed binaries');
  const scratch = join(directory, 'scratch');
  const cli = String.raw`#!${process.execPath}
const fs = require('node:fs');
const path = require('node:path');
const args = process.argv.slice(2);
const tool = path.basename(process.argv[1]);
const input = tool === 'sha256sum' ? fs.readFileSync(0, 'utf8') : '';
fs.appendFileSync(process.env.CALL_LOG, JSON.stringify({tool, args, input}) + '\n');
if (tool === 'uname') { console.log(args[0] === '-s' ? process.env.TEST_OS : process.env.TEST_ARCH); process.exit(0); }
if (tool === 'docker') {
  if (args[0] === 'create') {
    if (process.env.FAILURE === 'create') process.exit(125);
    console.log('fixture-container');
  } else if (args[0] === 'cp') {
    if (process.env.FAILURE === 'copy') process.exit(1);
    fs.writeFileSync(args[2], 'synthetic image binary');
  } else if (args[0] !== 'rm') {
    throw new Error('Unexpected Docker command');
  }
  process.exit(0);
}
if (tool === 'sha256sum') process.exit(process.env.FAILURE === 'checksum' ? 1 : 0);
if (tool === 'install') {
  fs.writeFileSync(args.at(-1), '#!/bin/sh\necho "verified-version:$1"\n', {mode: 0o755});
  fs.chmodSync(args.at(-1), 0o755);
  process.exit(0);
}
throw new Error('Unexpected boundary: ' + tool);
`;
  try {
    mkdirSync(binaryDir);
    mkdirSync(scratch);
    writeFileSync(join(binaryDir, 'cosign'), 'existing trusted binary');
    writeFileSync(log, '');
    for (const name of ['uname', 'docker', 'sha256sum', 'install']) {
      writeFileSync(join(directory, name), cli, { mode: 0o700 });
    }
    const result = spawnSync(
      'bash',
      ['scripts/install-cosign.sh', ...(missingArg ? [] : [binaryDir])],
      {
        cwd: root,
        encoding: 'utf8',
        timeout: 10000,
        env: {
          PATH: `${directory}:/usr/bin:/bin`,
          TMPDIR: scratch,
          CALL_LOG: log,
          TEST_OS: os,
          TEST_ARCH: arch,
          FAILURE: failure,
        },
      },
    );
    assert.ifError(result.error);
    assert.deepEqual(
      readdirSync(scratch),
      [],
      'temporary downloads must be removed',
    );
    return {
      ...result,
      calls: readFileSync(log, 'utf8')
        .split('\n')
        .filter(Boolean)
        .map((line) => JSON.parse(line)),
      installed: readFileSync(join(binaryDir, 'cosign'), 'utf8'),
    };
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

for (const [arch, platform] of [
  ['x86_64', 'amd64'],
  ['aarch64', 'arm64'],
  ['arm64', 'arm64'],
]) {
  test(`installs verified pinned Cosign for ${arch}`, () => {
    const result = runInstaller({ arch });
    assert.equal(result.status, 0, result.stderr);
    const operations = result.calls.filter(({ tool }) => tool !== 'uname');
    assert.deepEqual(
      operations.map(({ tool, args }) => (tool === 'docker' ? args[0] : tool)),
      ['create', 'cp', 'sha256sum', 'install', 'rm'],
    );
    assert.deepEqual(operations[0].args, [
      'create',
      '--platform',
      `linux/${platform}`,
      '--network',
      'none',
      'ghcr.io/sigstore/cosign/cosign@sha256:23d07b53d59a1233e1ab5e7d082cf4182fc90067d2f86a662ba3003215cb0c95',
    ]);
    assert.deepEqual(operations[1].args, [
      'cp',
      'fixture-container:/ko-app/cosign',
      'cosign',
    ]);
    assert.deepEqual(operations.at(-1).args, ['rm', 'fixture-container']);
    const check = result.calls.find(({ tool }) => tool === 'sha256sum');
    assert.deepEqual(check.args, ['--check', '--strict']);
    assert.equal(check.input, `${hashes[platform]}  cosign\n`);
    const install = result.calls.find(({ tool }) => tool === 'install');
    assert.deepEqual(install.args.slice(0, 3), ['-m', '755', 'cosign']);
    assert.match(result.stdout, /verified-version:version/);
  });
}

for (const [failure, code, expected] of [
  ['create', 125, ['create']],
  ['copy', 1, ['create', 'cp', 'rm']],
]) {
  test(`preserves the installed binary on Docker ${failure} failure`, () => {
    const result = runInstaller({ failure });
    assert.equal(result.status, code);
    assert.equal(result.installed, 'existing trusted binary');
    assert.deepEqual(
      result.calls
        .filter(({ tool }) => tool === 'docker')
        .map(({ args }) => args[0]),
      expected,
    );
    assert.equal(
      result.calls.some(({ tool }) => ['sha256sum', 'install'].includes(tool)),
      false,
    );
    assert.doesNotMatch(result.stdout, /verified-version/);
  });
}

test('checksum failure never installs or executes the download', () => {
  const result = runInstaller({ failure: 'checksum' });
  assert.equal(result.status, 1);
  assert.equal(result.installed, 'existing trusted binary');
  assert.ok(result.calls.some(({ tool }) => tool === 'sha256sum'));
  assert.equal(
    result.calls.some(({ tool }) => tool === 'install'),
    false,
  );
  assert.doesNotMatch(result.stdout, /verified-version/);
});

for (const options of [
  { os: 'Darwin' },
  { arch: 's390x' },
  { missingArg: true },
]) {
  test(`rejects unsupported invocation before network: ${JSON.stringify(options)}`, () => {
    const result = runInstaller(options);
    assert.equal(result.status, 1);
    assert.equal(
      result.calls.some(({ tool }) => tool === 'docker'),
      false,
    );
    assert.equal(result.installed, 'existing trusted binary');
  });
}
