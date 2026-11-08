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
  amd64: 'bcfeae05557a9f313ee4392d2f335d0ff69ebbfd232019e3736fb04999fe1734',
  arm64: '2cbcea1873ad76274c3f241ef175d204654e3aac3e73e6ec4504e5227015cb0a',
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
if (tool === 'curl') {
  fs.writeFileSync(args[args.indexOf('--output') + 1], 'synthetic downloaded binary');
  process.stdout.write(process.env.FAILURE === 'download' ? '503' : '200');
  process.exit(process.env.FAILURE === 'download' ? 22 : 0);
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
    for (const name of ['uname', 'curl', 'sha256sum', 'install']) {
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
    assert.deepEqual(
      result.calls
        .filter(({ tool }) => tool !== 'uname')
        .map(({ tool }) => tool),
      ['curl', 'sha256sum', 'install'],
    );
    const download = result.calls.find(({ tool }) => tool === 'curl');
    assert.equal(
      download.args.at(-1),
      `https://github.com/sigstore/cosign/releases/download/v2.5.2/cosign-linux-${platform}`,
    );
    for (const flag of [
      '--fail',
      '--show-error',
      '--location',
      '--retry-all-errors',
    ])
      assert.ok(download.args.includes(flag));
    for (const [flag, value] of [
      ['--retry', '3'],
      ['--retry-delay', '2'],
      ['--retry-max-time', '500'],
      ['--connect-timeout', '15'],
      ['--max-time', '120'],
      ['--proto', '=https'],
      ['--proto-redir', '=https'],
      ['--write-out', '%{http_code}'],
    ]) {
      assert.equal(download.args[download.args.indexOf(flag) + 1], value, flag);
    }
    const check = result.calls.find(({ tool }) => tool === 'sha256sum');
    assert.deepEqual(check.args, ['--check', '--strict']);
    assert.equal(check.input, `${hashes[platform]}  cosign\n`);
    const install = result.calls.find(({ tool }) => tool === 'install');
    assert.deepEqual(install.args.slice(0, 3), ['-m', '755', 'cosign']);
    assert.match(result.stdout, /verified-version:version/);
  });
}

test('download failure reports HTTP status and preserves curl exit and old binary', () => {
  const result = runInstaller({ failure: 'download' });
  assert.equal(result.status, 22);
  assert.match(result.stderr, /HTTP 503, curl exit 22/);
  assert.equal(result.installed, 'existing trusted binary');
  assert.equal(
    result.calls.some(({ tool }) => ['sha256sum', 'install'].includes(tool)),
    false,
  );
  assert.doesNotMatch(result.stdout, /verified-version/);
});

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
      result.calls.some(({ tool }) => tool === 'curl'),
      false,
    );
    assert.equal(result.installed, 'existing trusted binary');
  });
}
