import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const auditScript = fileURLToPath(new URL('./audit-prod.sh', import.meta.url));
const cleanReport = JSON.stringify({
  auditReportVersion: 2,
  vulnerabilities: {},
});

function reportWithAdvisory(id) {
  return JSON.stringify({
    auditReportVersion: 2,
    vulnerabilities: {
      'fixture-package': {
        via: [
          'fixture-transitive-lookup',
          { url: `https://github.com/advisories/${id}` },
        ],
      },
    },
  });
}

function runAudit(report, npmStatus = 0) {
  const directory = mkdtempSync(join(tmpdir(), 'orca-audit-test-'));
  const log = join(directory, 'calls.log');

  try {
    writeFileSync(
      join(directory, 'package-lock.json'),
      '{"lockfileVersion":3,"packages":{}}',
    );
    writeFileSync(log, '');
    writeFileSync(
      join(directory, 'npm'),
      `#!/bin/sh
[ "$1" = audit ] && [ -f package-lock.json ] && [ ! -e node_modules ] || exit 97
printf '%s\\n' "$*" >> "$AUDIT_TEST_LOG"
for arg; do
  if [ "$arg" = --json ]; then
    printf '%s' "$AUDIT_TEST_REPORT"
    exit "$AUDIT_TEST_STATUS"
  fi
done
printf '%s\\n' 'Fixture advisory details'
exit "$AUDIT_TEST_STATUS"
`,
      { mode: 0o700 },
    );

    const result = spawnSync('bash', [auditScript], {
      cwd: directory,
      env: {
        PATH: `${directory}${delimiter}${process.env.PATH}`,
        AUDIT_TEST_LOG: log,
        AUDIT_TEST_REPORT: report,
        AUDIT_TEST_STATUS: String(npmStatus),
        npm_config_offline: 'true',
      },
      encoding: 'utf8',
      timeout: 10000,
    });
    assert.ifError(result.error);
    const calls = readFileSync(log, 'utf8').trim().split('\n').filter(Boolean);
    return { ...result, calls };
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

function assertAuditCalls(calls, includesDetails = false) {
  const flags = [
    '--package-lock-only',
    '--omit=dev',
    '--audit-level=high',
    '--offline=false',
  ];
  const expected = [['audit', ...flags, '--json']];
  if (includesDetails) expected.push(['audit', ...flags]);
  assert.deepEqual(
    calls.map((call) => call.split(' ').sort()),
    expected.map((args) => args.sort()),
  );
}

test('audits a clean lockfile without installing dependencies', () => {
  const result = runAudit(cleanReport);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /production audit passed/i);
  assertAuditCalls(result.calls);
});

test('accepts a valid report containing only an allowlisted advisory', () => {
  const result = runAudit(reportWithAdvisory('GHSA-vfj7-8cjw-p6xm'), 1);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /production audit passed/i);
  assertAuditCalls(result.calls);
});

test('fails the audit and prints details for an unallowlisted advisory', () => {
  const result = runAudit(reportWithAdvisory('GHSA-fixture-only'), 1);
  assert.equal(result.status, 1, result.stderr);
  assert.match(result.stdout, /found 1 unignored/i);
  assert.match(result.stdout, /fixture advisory details/i);
  assert.doesNotMatch(result.stdout, /production audit passed/i);
  assertAuditCalls(result.calls, true);
});

for (const [description, report] of [
  ['empty', ''],
  ['malformed', '{'],
  ['multiple reports', `${cleanReport}\n${cleanReport}`],
  ['registry error', '{"error":{"code":"E503"}}'],
  [
    'non-object vulnerabilities',
    '{"auditReportVersion":2,"vulnerabilities":[]}',
  ],
  [
    'non-array via',
    '{"auditReportVersion":2,"vulnerabilities":{"fixture":{"via":{}}}}',
  ],
  [
    'empty via',
    '{"auditReportVersion":2,"vulnerabilities":{"fixture":{"via":[]}}}',
  ],
  [
    'a direct advisory without a URL',
    '{"auditReportVersion":2,"vulnerabilities":{"fixture":{"via":[{}]}}}',
  ],
]) {
  test(`fails when npm returns ${description} instead of an audit report`, () => {
    const result = runAudit(report, 1);
    assert.equal(result.status, 1, result.stderr);
    assert.match(result.stderr, /audit report/i);
    assert.doesNotMatch(result.stdout, /production audit passed/i);
    assertAuditCalls(result.calls);
  });
}

test('fails when npm exits unexpectedly even if it prints a valid report', () => {
  const result = runAudit(cleanReport, 2);
  assert.equal(result.status, 1, result.stderr);
  assert.match(result.stderr, /npm audit exited with status 2/i);
  assert.doesNotMatch(result.stdout, /production audit passed/i);
  assertAuditCalls(result.calls);
});
