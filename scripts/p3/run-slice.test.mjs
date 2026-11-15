/**
 * Unit tests for the P3 disposable slice runner (no Docker, no database).
 * Run: node --test scripts/p3/run-slice.test.mjs
 */
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import {
  assertSelectorCoverage,
  buildSlicePlan,
  parseJestSummary,
  sanitizeReport,
  SLICES,
  SliceError,
} from './run-slice.mjs';

const REPO_ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../..',
);

test('slice allowlist stays explicit and integration-only', () => {
  for (const [sliceId, slice] of Object.entries(SLICES)) {
    assert.match(sliceId, /^C(0[4-9]|1[01])$/, `${sliceId} not a P3 slice id`);
    assert.ok(slice.patterns.length > 0, `${sliceId} has no selector`);
    assert.ok(slice.specs.length > 0, `${sliceId} has no allowlist`);
    assert.equal(
      new Set(slice.specs).size,
      slice.specs.length,
      `${sliceId} allowlist has duplicates`,
    );
    for (const relative of slice.specs) {
      assert.match(relative, /\.integration\.spec\.ts$/);
      assert.ok(!path.isAbsolute(relative), 'spec paths must be repo-relative');
      assert.ok(!relative.includes('..'), 'spec paths must stay inside repo');
    }
    assert.equal(
      slice.patterns.length,
      slice.specs.length,
      `${sliceId} selector/spec cardinality drift`,
    );
  }
});

test('C11 baseline smoke specs exist in this checkout', () => {
  for (const relative of SLICES.C11.specs)
    assert.ok(
      existsSync(path.join(REPO_ROOT, relative)),
      `missing baseline spec ${relative}`,
    );
  const plan = buildSlicePlan('C11');
  assert.equal(plan.target, 'inventory:integration');
  assert.equal(plan.specDigests.length, 2);
  for (const digest of plan.specDigests)
    assert.match(digest.sha256, /^[0-9a-f]{64}$/);
});

test('unknown slice is rejected before any Docker work', () => {
  assert.throws(
    () => buildSlicePlan('C99'),
    (error) => {
      assert.ok(error instanceof SliceError);
      assert.equal(error.code, 'UNKNOWN_SLICE');
      return true;
    },
  );
});

test('a slice whose spec does not exist fails instead of running zero tests', () => {
  // C04 may exist after Wave 2; the invariant is: either a real plan or a
  // SELECTOR_SPEC_MISSING failure, never a "green" empty plan.
  try {
    const plan = buildSlicePlan('C04');
    assert.ok(plan.specs.length > 0);
  } catch (error) {
    assert.ok(error instanceof SliceError);
    assert.equal(error.code, 'SELECTOR_SPEC_MISSING');
    assert.match(error.message, /zero tests/);
  }
});

test('parseJestSummary reads passed/failed/skipped and suite paths', () => {
  const output = [
    'PASS packages/inventory/src/lib/services/p3-recall.integration.spec.ts',
    'FAIL packages/inventory/src/lib/services/p3-count.integration.spec.ts',
    'Tests:       1 failed, 2 skipped, 7 passed, 10 total',
  ].join('\n');
  const summary = parseJestSummary(output);
  assert.equal(summary.failed, 1);
  assert.equal(summary.skipped, 2);
  assert.equal(summary.passed, 7);
  assert.equal(summary.total, 10);
  assert.equal(summary.suites.length, 2);
  assert.equal(summary.noTests, false);
});

test('parseJestSummary handles ANSI output and jest display names', () => {
  const output = [
    '\u001b[32m PASS \u001b[39m \u001b[37m inventory-integration \u001b[39m \u001b[2msrc/lib/services/\u001b[22m\u001b[1mreturn-recall.integration.spec.ts\u001b[22m (\u001b[41m8.9 s\u001b[49m)',
    '\u001b[1mTests:       \u001b[22m\u001b[32m44 passed\u001b[39m, 44 total',
  ].join('\n');
  const summary = parseJestSummary(output);
  assert.equal(summary.suites.length, 1);
  assert.equal(
    summary.suites[0].path,
    'src/lib/services/return-recall.integration.spec.ts',
  );
  assert.equal(summary.total, 44);
  assert.equal(summary.passed, 44);
  assert.equal(summary.noTests, false);
});

test('parseJestSummary ignores orchestration log lines that start with PASS', () => {
  const summary = parseJestSummary(
    [
      'PASS  provisioning: migrations, RLS bootstrap and invariants',
      'FAIL  selector drift',
    ].join('\n'),
  );
  assert.deepEqual(summary.suites, []);
});

test('parseJestSummary detects the zero-tests failure mode', () => {
  const output = 'No tests found, exiting with code 1';
  const summary = parseJestSummary(output);
  assert.equal(summary.total, 0);
  assert.equal(summary.noTests, true);
  assert.equal(parseJestSummary('Tests:       0 total').noTests, true);
});

test('selector coverage fails on zero tests', () => {
  const plan = {
    specs: [SLICES.C11.specs[0]],
  };
  const problems = assertSelectorCoverage(plan, {
    suites: [],
    passed: 0,
    failed: 0,
    skipped: 0,
    total: 0,
    noTests: true,
  });
  assert.ok(problems.some((problem) => /zero tests/i.test(problem)));
});

test('selector coverage fails on an executed spec outside the allowlist', () => {
  const plan = { specs: [SLICES.C11.specs[0]] };
  const problems = assertSelectorCoverage(plan, {
    suites: [
      { status: 'PASS', path: `/repo/${SLICES.C11.specs[0]}` },
      {
        status: 'PASS',
        path: '/repo/packages/inventory/src/lib/services/other-slice.integration.spec.ts',
      },
    ],
    passed: 2,
    failed: 0,
    skipped: 0,
    total: 2,
    noTests: false,
  });
  assert.ok(problems.some((problem) => /selector escape/i.test(problem)));
});

test('selector coverage fails when an allowlisted spec is missing from the run', () => {
  const plan = buildSlicePlan('C11');
  const problems = assertSelectorCoverage(plan, {
    suites: [{ status: 'PASS', path: `/repo/${plan.specs[0]}` }],
    passed: 1,
    failed: 0,
    skipped: 0,
    total: 1,
    noTests: false,
  });
  assert.ok(
    problems.some((problem) => /did not run/i.test(problem)),
    JSON.stringify(problems),
  );
});

test('selector coverage treats skipped tests as failure (no fake pass)', () => {
  const plan = buildSlicePlan('C11');
  const problems = assertSelectorCoverage(plan, {
    suites: plan.specs.map((relative) => ({
      status: 'PASS',
      path: `/repo/${relative}`,
    })),
    passed: 5,
    failed: 0,
    skipped: 3,
    total: 8,
    noTests: false,
  });
  assert.ok(problems.some((problem) => /skipped is not pass/i.test(problem)));
});

test('clean run has no problems', () => {
  const plan = buildSlicePlan('C11');
  const problems = assertSelectorCoverage(plan, {
    suites: plan.specs.map((relative) => ({
      status: 'PASS',
      path: `/repo/${relative}`,
    })),
    passed: 42,
    failed: 0,
    skipped: 0,
    total: 42,
    noTests: false,
  });
  assert.deepEqual(problems, []);
});

test('reports never contain disposable database credentials', () => {
  const sanitized = sanitizeReport({
    url: 'postgresql://postgres:orca-slice-test-only@127.0.0.1:5432/orca_slice_test',
    nested: { app: 'postgresql://orca_app:orca_app@127.0.0.1:1234/db' },
  });
  const serialized = JSON.stringify(sanitized);
  assert.ok(!serialized.includes('orca-slice-test-only'));
  assert.ok(!serialized.includes('orca_app:orca_app'));
  assert.match(serialized, /redacted-disposable-url/);
});
