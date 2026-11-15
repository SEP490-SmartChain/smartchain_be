// C09 measurement-library tests. Pure Node test runner: no database, no network.
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, describe, test } from 'node:test';

import {
  MeasurementError,
  SAMPLE_LABELS,
  assertDisposableDatabaseUrl,
  assertNoMissingOrDuplicate,
  assertSampleRow,
  createArtifactRun,
  createJsonlSampleWriter,
  deriveSeed,
  groupSamples,
  hashConfig,
  hashSeed,
  nearestRankPercentile,
  readJsonArtifact,
  readJsonlSamples,
  redactSecrets,
  resolveArtifactDir,
  sanitizeText,
  summarizeDurations,
  summarizeOutcomes,
  validateSlug,
  writeJsonArtifact,
} from './measurement.mjs';

const scratchRoot = mkdtempSync(path.join(os.tmpdir(), 'p3-measurement-test-'));
let runCounter = 0;
function freshRun(task = 'measure-test') {
  runCounter += 1;
  return createArtifactRun({
    root: scratchRoot,
    task,
    runId: `run-${String(runCounter).padStart(3, '0')}`,
    seed: 42,
    profile: { image: 'postgres:16-alpine', cpus: 1 },
    config: {
      databaseUrl:
        'postgresql://owner:top-secret-value@127.0.0.1:5432/orca_test',
      apiToken: 'another-secret-value',
      contenders: 100,
    },
  });
}
function assertErrorCode(work, code) {
  assert.throws(work, (error) => {
    assert.ok(
      error instanceof MeasurementError,
      `expected MeasurementError, got ${error}`,
    );
    assert.equal(error.code, code);
    return true;
  });
}

after(() => {
  rmSync(scratchRoot, { recursive: true, force: true });
});

describe('nearestRankPercentile', () => {
  const ten = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10];

  test('returns actual observations for known percentiles', () => {
    assert.equal(nearestRankPercentile(ten, 50), 5);
    assert.equal(nearestRankPercentile(ten, 90), 9);
    assert.equal(nearestRankPercentile(ten, 95), 10);
    assert.equal(nearestRankPercentile(ten, 99), 10);
    assert.equal(nearestRankPercentile(ten, 100), 10);
    assert.equal(nearestRankPercentile(ten, 1), 1);
    assert.equal(nearestRankPercentile([7], 95), 7);
    assert.equal(nearestRankPercentile([30, 10, 20], 50), 20);
  });

  test('rejects missing, NaN, infinite or out-of-range input', () => {
    assertErrorCode(() => nearestRankPercentile([], 50), 'MISSING_SAMPLES');
    assertErrorCode(
      () => nearestRankPercentile([1, Number.NaN], 50),
      'INVALID_SAMPLE',
    );
    assertErrorCode(
      () => nearestRankPercentile([1, Number.POSITIVE_INFINITY], 95),
      'INVALID_SAMPLE',
    );
    assertErrorCode(
      () => nearestRankPercentile([1, 2], 0),
      'INVALID_PERCENTILE',
    );
    assertErrorCode(
      () => nearestRankPercentile([1, 2], 101),
      'INVALID_PERCENTILE',
    );
    assertErrorCode(
      () => nearestRankPercentile([1, 2], Number.NaN),
      'INVALID_SAMPLE',
    );
  });

  test('summarizeDurations fails when the sample set is missing', () => {
    assertErrorCode(() => summarizeDurations([]), 'MISSING_SAMPLES');
    assertErrorCode(
      () => summarizeDurations([1, Number.NaN]),
      'INVALID_SAMPLE',
    );
    assert.deepEqual(summarizeDurations([10, 20, 30]), {
      count: 3,
      min: 10,
      max: 30,
      mean: 20,
      p50: 20,
      p95: 30,
      p99: 30,
    });
  });
});

describe('outcome denominator', () => {
  test('counts failures and timeouts in the denominator and reports rates', () => {
    const summary = summarizeOutcomes([
      { kind: 'reserve', status: 'success', durationMs: 10 },
      { kind: 'reserve', status: 'success', durationMs: 20 },
      { kind: 'reserve', status: 'success', durationMs: 30 },
      {
        kind: 'reserve',
        status: 'failure',
        durationMs: 40,
        errorCode: 'INVENTORY.INSUFFICIENT_STOCK',
      },
      { kind: 'reserve', status: 'timeout', durationMs: 50 },
    ]);
    assert.equal(summary.denominator, 5);
    assert.equal(summary.success, 3);
    assert.equal(summary.failure, 1);
    assert.equal(summary.timeout, 1);
    assert.equal(summary.successRate, 0.6);
    assert.equal(summary.failureRate, 0.2);
    assert.equal(summary.timeoutRate, 0.2);
    assert.deepEqual(summary.failureCodes, {
      'INVENTORY.INSUFFICIENT_STOCK': 1,
    });
    assert.equal(summary.latency.count, 5);
    assert.equal(summary.latency.max, 50);
  });

  test('rejects missing samples and invalid rows instead of dropping them', () => {
    assertErrorCode(() => summarizeOutcomes([]), 'MISSING_SAMPLES');
    assertErrorCode(
      () =>
        summarizeOutcomes([
          { kind: 'reserve', status: 'success', durationMs: Number.NaN },
        ]),
      'INVALID_SAMPLE',
    );
    assertErrorCode(
      () => summarizeOutcomes([{ kind: 'reserve', status: 'success' }]),
      'INVALID_SAMPLE',
    );
    assertErrorCode(
      () =>
        summarizeOutcomes([
          { kind: 'reserve', status: 'failure', durationMs: 1 },
        ]),
      'INVALID_SAMPLE',
    );
    assertErrorCode(
      () => summarizeOutcomes([{ kind: '', status: 'success', durationMs: 1 }]),
      'INVALID_SAMPLE',
    );
  });

  test('keeps cold and warm groups separate while sharing the denominator', () => {
    const summary = summarizeOutcomes([
      { kind: 'page', label: 'cold', status: 'success', durationMs: 100 },
      { kind: 'page', label: 'cold', status: 'success', durationMs: 200 },
      { kind: 'page', label: 'warm', status: 'success', durationMs: 10 },
      { kind: 'page', label: 'warm', status: 'success', durationMs: 20 },
      { kind: 'page', label: 'warm', status: 'success', durationMs: 30 },
    ]);
    assert.equal(summary.denominator, 5);
    assert.equal(summary.groups.cold.denominator, 2);
    assert.equal(summary.groups.warm.denominator, 3);
    assert.equal(summary.groups.cold.latency.p95, 200);
    assert.equal(summary.groups.warm.latency.p50, 20);
    assert.deepEqual(SAMPLE_LABELS, ['cold', 'warm']);
  });

  test('labels are validated through assertSampleRow and groupSamples', () => {
    assertErrorCode(
      () =>
        assertSampleRow(
          { kind: 'page', label: 'hot', status: 'success', durationMs: 1 },
          0,
        ),
      'INVALID_SAMPLE',
    );
    const groups = groupSamples([
      { kind: 'page', label: 'cold', status: 'success', durationMs: 1 },
      { kind: 'page', label: 'warm', status: 'success', durationMs: 2 },
      { kind: 'probe', status: 'success', durationMs: 3 },
    ]);
    assert.equal(groups.cold.length, 1);
    assert.equal(groups.warm.length, 1);
    assert.equal(groups.hot, undefined);
    assert.deepEqual(
      groupSamples([{ kind: 'probe', status: 'success', durationMs: 1 }]),
      {},
    );
    assertErrorCode(() => groupSamples([]), 'MISSING_SAMPLES');
  });
});

describe('seed/profile/config hashing', () => {
  test('hashes are deterministic and key-order independent', () => {
    assert.equal(
      hashConfig({ b: 2, a: { y: true, x: 1 } }),
      hashConfig({ a: { x: 1, y: true }, b: 2 }),
    );
    assert.notEqual(
      hashConfig({ contenders: 100 }),
      hashConfig({ contenders: 101 }),
    );
    assert.equal(deriveSeed('run-a'), deriveSeed('run-a'));
    assert.notEqual(deriveSeed('run-a'), deriveSeed('run-b'));
    assert.ok(deriveSeed('run-a') >= 0 && deriveSeed('run-a') <= 0xffffffff);
    assert.equal(hashSeed(7), hashSeed(7));
    assert.notEqual(hashSeed(7), hashSeed(8));
  });

  test('config hash strips secrets while preserving non-secret identity', () => {
    const first = {
      databaseUrl: 'postgresql://owner:alpha-secret@127.0.0.1:5432/orca_test',
      apiToken: 'token-one',
      contenders: 100,
    };
    const second = {
      databaseUrl: 'postgresql://owner:beta-secret@127.0.0.1:5432/orca_test',
      apiToken: 'token-two',
      contenders: 100,
    };
    assert.equal(hashConfig(first), hashConfig(second));
    assert.notEqual(
      hashConfig(first),
      hashConfig({ ...first, contenders: 99 }),
    );
    const redacted = redactSecrets(first);
    const serialized = JSON.stringify(redacted);
    assert.equal(serialized.includes('alpha-secret'), false);
    assert.equal(serialized.includes('token-one'), false);
    assert.equal(redacted.contenders, 100);
    assert.equal(
      sanitizeText(
        'failed to connect postgresql://u:p@127.0.0.1:5432/orca_test',
      ).includes(':p@'),
      false,
    );
  });
});

describe('disposable database guard', () => {
  test('accepts loopback disposable URLs', () => {
    assert.deepEqual(
      assertDisposableDatabaseUrl(
        'postgresql://owner:secret@127.0.0.1:55432/orca_test',
        { label: 'owner' },
      ),
      {
        hostname: '127.0.0.1',
        port: 55432,
        database: 'orca_test',
        loopback: true,
        disposable: true,
      },
    );
    assert.equal(
      assertDisposableDatabaseUrl('postgresql://u@localhost:5432/x_test')
        .disposable,
      true,
    );
  });

  test('rejects non-loopback, non-disposable and missing URLs', () => {
    assertErrorCode(
      () =>
        assertDisposableDatabaseUrl('postgresql://u:p@10.1.2.3:5432/orca_test'),
      'NON_LOOPBACK_DATABASE',
    );
    assertErrorCode(
      () =>
        assertDisposableDatabaseUrl(
          'postgresql://u:p@127.0.0.1:5432/orca_prod',
        ),
      'NON_DISPOSABLE_DATABASE',
    );
    assertErrorCode(
      () => assertDisposableDatabaseUrl('mysql://u:p@127.0.0.1/test'),
      'INVALID_DATABASE_URL',
    );
    assertErrorCode(
      () => assertDisposableDatabaseUrl(undefined),
      'MISSING_DATABASE_URL',
    );
  });
});

describe('artifact runs and raw JSONL samples', () => {
  test('creates one run directory per runId and never overwrites', () => {
    const run = freshRun();
    assert.ok(run.dir.startsWith(path.join(scratchRoot, 'artifacts/p3')));
    assert.equal(run.seed, 42);
    assert.equal(typeof run.seedHash, 'string');
    assert.equal(typeof run.profileHash, 'string');
    assert.equal(typeof run.configHash, 'string');
    const metadata = JSON.parse(readFileSync(run.files.run, 'utf8'));
    assert.equal(metadata.runId, run.runId);
    assert.equal(JSON.stringify(metadata).includes('top-secret-value'), false);
    assertErrorCode(
      () =>
        createArtifactRun({
          root: scratchRoot,
          task: 'measure-test',
          runId: run.runId,
        }),
      'ARTIFACT_COLLISION',
    );
    const second = freshRun();
    assert.notEqual(second.dir, run.dir);
    assert.equal(
      resolveArtifactDir({
        root: scratchRoot,
        task: 'measure-test',
        runId: 'x',
      }),
      path.join(scratchRoot, 'artifacts/p3/measure-test/x'),
    );
  });

  test('rejects path traversal and ambiguous ids', () => {
    assertErrorCode(() => validateSlug('../escape', 'runId'), 'INVALID_SLUG');
    assertErrorCode(() => validateSlug('', 'task'), 'INVALID_SLUG');
    assertErrorCode(() => validateSlug('a/b', 'task'), 'INVALID_SLUG');
    assertErrorCode(
      () => resolveArtifactDir({ root: scratchRoot, task: 't', runId: '..' }),
      'INVALID_SLUG',
    );
  });

  test('writes and reads raw JSONL samples with schema validation', () => {
    const run = freshRun();
    const file = path.join(run.dir, 'samples.jsonl');
    const writer = createJsonlSampleWriter(file);
    writer.append([
      {
        kind: 'page',
        label: 'cold',
        status: 'success',
        durationMs: 12,
        pageIndex: 0,
      },
      {
        kind: 'page',
        label: 'warm',
        status: 'success',
        durationMs: 7,
        pageIndex: 1,
      },
    ]);
    writer.append([
      {
        kind: 'page',
        label: 'warm',
        status: 'failure',
        durationMs: 8,
        errorCode: 'DB.ERROR',
        pageIndex: 2,
      },
    ]);
    assert.deepEqual(writer.close(), { file, count: 3 });
    const samples = readJsonlSamples(file);
    assert.equal(samples.length, 3);
    assert.equal(samples[0].pageIndex, 0);
    assert.equal(samples[2].schemaVersion, 1);
    const summary = summarizeOutcomes(samples);
    assert.equal(summary.denominator, 3);
    assert.equal(summary.groups.cold.denominator, 1);
    assert.equal(summary.failureCodes['DB.ERROR'], 1);
  });

  test('refuses to append to an existing artifact and rejects invalid rows', () => {
    const run = freshRun();
    const file = path.join(run.dir, 'samples.jsonl');
    const writer = createJsonlSampleWriter(file);
    writer.append([{ kind: 'page', status: 'success', durationMs: 1 }]);
    assertErrorCode(() => createJsonlSampleWriter(file), 'ARTIFACT_COLLISION');
    assertErrorCode(
      () =>
        writer.append([
          { kind: 'page', status: 'success', durationMs: Number.NaN },
        ]),
      'INVALID_SAMPLE',
    );
  });

  test('writes JSON artifacts once and reads them back', () => {
    const run = freshRun();
    const artifact = writeJsonArtifact(run.dir, 'invariants.json', {
      winners: 1,
      losers: 99,
    });
    assert.equal(artifact.bytes > 0, true);
    assert.deepEqual(readJsonArtifact(artifact.file), {
      winners: 1,
      losers: 99,
    });
    assertErrorCode(
      () => writeJsonArtifact(run.dir, 'invariants.json', { winners: 2 }),
      'ARTIFACT_COLLISION',
    );
    assertErrorCode(
      () => readJsonArtifact(path.join(run.dir, 'missing.json')),
      'MISSING_ARTIFACT',
    );
  });
});

describe('cursor traversal invariants', () => {
  test('reports missing rows, duplicates and unexpected ids', () => {
    assert.deepEqual(
      assertNoMissingOrDuplicate(['a', 'b', 'c'], ['a', 'b', 'c']),
      {
        expected: 3,
        observed: 3,
        missing: [],
        duplicates: [],
        unexpected: [],
        unique: 3,
      },
    );
    const broken = assertNoMissingOrDuplicate(['a', 'b', 'c'], ['a', 'a', 'd']);
    assert.deepEqual(broken.missing, ['b', 'c']);
    assert.deepEqual(broken.duplicates, [{ id: 'a', count: 2 }]);
    assert.deepEqual(broken.unexpected, ['d']);
    assert.equal(broken.unique, 2);
  });

  test('rejects malformed traversal input', () => {
    assertErrorCode(
      () => assertNoMissingOrDuplicate(['a'], [1]),
      'INVALID_TRAVERSAL',
    );
    assertErrorCode(
      () => assertNoMissingOrDuplicate('a', ['a']),
      'INVALID_TRAVERSAL',
    );
  });
});
