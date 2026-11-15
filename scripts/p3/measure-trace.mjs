/**
 * C09 trace/FEFO measurement runner: 10k seeded provenance rows traversed page by
 * page through the real `LotTraceService`, plus a 10k FEFO candidate dataset, on a
 * disposable loopback-only PostgreSQL supplied by the runner/C11
 * (`ORCA_DISPOSABLE_DB=1`, `BILLING_TEST_OWNER_URL`, `BILLING_TEST_APP_URL`).
 *
 * The spec writes cold/warm raw samples and invariant JSON. This script
 * self-tests the harness first, validates the disposable environment, runs the
 * spec, aggregates samples with `measurement.mjs` (failures/timeouts stay in the
 * denominator) and fails when coverage, cursor completeness or the locked 2s page
 * NFR is violated. A missing cursor index is reported as NEED_MASTER with EXPLAIN
 * evidence instead of changing service/index code in this package.
 *
 * Usage (from the backend repository root):
 *   node scripts/p3/measure-trace.mjs --dry-run    # preflight only, never measures
 *   node scripts/p3/measure-trace.mjs --self-test  # harness tests only
 *   node scripts/p3/measure-trace.mjs              # requires disposable DB env
 *   node scripts/p3/measure-trace.mjs --run-id=<id>
 *
 * Exit codes: 0 PASS, 1 invariant/harness/measurement failure, 2 usage/preflight.
 */
import { spawnSync } from 'node:child_process';
import { existsSync, writeFileSync } from 'node:fs';
import path from 'node:path';

import {
  REPO_ROOT,
  MeasurementError,
  assertDisposableDatabaseUrl,
  createArtifactRun,
  deriveSeed,
  hashConfig,
  hashSeed,
  readJsonArtifact,
  readJsonlSamples,
  sanitizeText,
  summarizeOutcomes,
  writeJsonArtifact,
} from './measurement.mjs';

const TASK = 'measure-trace';
const SPEC =
  'packages/inventory/src/lib/services/p3-integrity.integration.spec.ts';
const TEST_PATTERN = 'C09 trace';
const TEST_PATH_PATTERN = 'p3-integrity\\.integration';
const TRACE_SEED_ROWS = 10_000;
const TRACE_PAGE_SIZE = 50;
const TRACE_PAGE_COUNT = TRACE_SEED_ROWS / TRACE_PAGE_SIZE;
const TRACE_PAGE_LIMIT_MS = 2_000;
const FEFO_CANDIDATE_ROWS = 10_000;
const OWNER_URL_KEY = 'BILLING_TEST_OWNER_URL';
const APP_URL_KEY = 'BILLING_TEST_APP_URL';
const PROFILE = Object.freeze({
  database: 'postgres:16-alpine disposable, loopback only',
  role: 'orca_app restricted application role (RLS enforced)',
  dataset:
    '10k fulfilled provenance rows + 10k FEFO candidate rows (10 SKUs x 1k)',
  trace:
    'full cursor traversal, first page and cursor pages measured separately',
  nfr: 'page latency <= 2000ms on the locked disposable profile',
});

function parseArguments(argv) {
  const options = { dryRun: false, selfTest: false, runId: undefined };
  for (const argument of argv) {
    if (argument === '--dry-run') options.dryRun = true;
    else if (argument === '--self-test') options.selfTest = true;
    else if (argument.startsWith('--run-id='))
      options.runId = argument.slice('--run-id='.length);
    else if (argument === '--help') {
      console.log(
        'Usage: node scripts/p3/measure-trace.mjs [--dry-run] [--self-test] [--run-id=<id>]',
      );
      process.exitCode = 0;
      return null;
    } else throw new MeasurementError('USAGE', `unknown argument: ${argument}`);
  }
  return options;
}

function harnessSelfTest() {
  const testFile = path.join(REPO_ROOT, 'scripts/p3/measurement.test.mjs');
  const library = path.join(REPO_ROOT, 'scripts/p3/measurement.mjs');
  const checks = [
    {
      name: 'measurement.test.mjs',
      result: spawnSync(
        process.execPath,
        ['--test', 'scripts/p3/measurement.test.mjs'],
        { cwd: REPO_ROOT, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 },
      ),
      expectedFile: testFile,
    },
    {
      name: 'measurement.mjs --self-test',
      result: spawnSync(process.execPath, [library, '--self-test'], {
        cwd: REPO_ROOT,
        encoding: 'utf8',
        maxBuffer: 16 * 1024 * 1024,
      }),
      expectedFile: library,
    },
  ];
  let ok = true;
  for (const check of checks) {
    const passed = check.result.status === 0;
    if (!passed) ok = false;
    const output = sanitizeText(
      `${check.result.stdout ?? ''}${check.result.stderr ?? ''}`.trim(),
    );
    console.log(
      `HARNESS ${passed ? 'PASS' : 'FAIL'}  ${check.name}${output ? `\n${output}` : ''}`,
    );
  }
  if (!existsSync(testFile) || !existsSync(library)) {
    console.error('HARNESS FAIL  measurement library files are missing');
    ok = false;
  }
  return ok;
}

function validateEnvironment() {
  if (process.env['ORCA_DISPOSABLE_DB'] !== '1')
    throw new MeasurementError(
      'NON_DISPOSABLE_ENV',
      'ORCA_DISPOSABLE_DB must be 1 (disposable runner/C11 owns provisioning)',
    );
  const ownerUrl = process.env[OWNER_URL_KEY];
  const appUrl = process.env[APP_URL_KEY];
  const owner = assertDisposableDatabaseUrl(ownerUrl, { label: OWNER_URL_KEY });
  const app = assertDisposableDatabaseUrl(appUrl, { label: APP_URL_KEY });
  return { ownerUrl, appUrl, owner, app };
}

function nxArguments() {
  return [
    path.join('node_modules/nx/dist/bin/nx.js'),
    'run',
    'inventory:integration',
    '--runInBand',
    '--skipNxCache',
    `--testPathPatterns=${TEST_PATH_PATTERN}`,
    `--testNamePattern=${TEST_PATTERN}`,
    '--testTimeout=300000',
  ];
}

function runSpec(run) {
  const args = nxArguments();
  const env = {
    ...process.env,
    ORCA_DISPOSABLE_DB: '1',
    P3_MEASUREMENT_ARTIFACT_DIR: run.dir,
    P3_MEASUREMENT_RUN_ID: run.runId,
    P3_MEASUREMENT_SEED: String(run.seed),
    NX_DAEMON: 'false',
    NX_ISOLATE_PLUGINS: 'false',
    FORCE_COLOR: '0',
    NO_COLOR: '1',
    CI: 'true',
    NODE_OPTIONS: '--max-old-space-size=2048',
  };
  console.log(
    `RUN   ${process.execPath} ${args.join(' ')} (test pattern: ${TEST_PATTERN})`,
  );
  const startedAt = Date.now();
  const result = spawnSync(process.execPath, args, {
    cwd: REPO_ROOT,
    env,
    encoding: 'utf8',
    maxBuffer: 128 * 1024 * 1024,
  });
  const output = sanitizeText(
    `${result.stdout ?? ''}${result.stderr ?? ''}`.trim(),
  );
  const logFile = path.join(run.dir, 'spec-run.log');
  writeFileSync(logFile, `${output}\n`, { flag: 'wx', mode: 0o600 });
  if (output.length > 0) console.log(output);
  console.log(
    `INFO  spec exit=${result.status ?? 1} durationMs=${Date.now() - startedAt}`,
  );
  return {
    exitCode: result.status ?? 1,
    durationMs: Date.now() - startedAt,
    logFile,
  };
}

/**
 * Review the cursor query plan against the catalog. This is evidence for the
 * Master-owned index decision; the measurement never edits service/index code.
 */
function detectIndexBottleneck(invariants) {
  const evidence = invariants?.indexEvidence ?? {};
  const indexPresent = evidence.cursorIndexPresent === true;
  const cursor = invariants?.measurement ?? {};
  const slowPages = invariants?.nfr?.slowPages ?? 0;
  const detected = !indexPresent;
  return {
    detected,
    code: detected ? 'TRACE_CURSOR_INDEX_MISSING' : null,
    recommendation: detected
      ? 'NEED_MASTER: review a cursor-ordered index on fulfillment_item_lots(warehouse_id, lot_id, id). The trace query filters warehouse_id+lot_id and orders by id with LIMIT 51; the current catalog has no index covering that cursor order.'
      : 'cursor-ordered index present',
    evidence: {
      cursorIndexPresent: indexPresent,
      indexes: evidence.indexes ?? [],
      explain: evidence.explain ?? [],
      maxCursorPageMs: cursor.maxCursorPageMs ?? null,
      slowPages,
      nfrLimitMs: invariantLimit(invariants),
    },
  };
}

function invariantLimit(invariants) {
  return invariants?.nfr?.limitMs ?? TRACE_PAGE_LIMIT_MS;
}

function aggregate(run, spec) {
  const problems = [];
  if (spec.exitCode !== 0) problems.push(`spec exited ${spec.exitCode}`);
  const samplesFile = path.join(run.dir, 'trace-samples.jsonl');
  const invariantsFile = path.join(run.dir, 'trace-invariants.json');
  const cleanupFile = path.join(run.dir, 'trace-cleanup.json');
  let outcomeSummary = null;
  let invariants = null;
  let cleanup = null;
  try {
    outcomeSummary = summarizeOutcomes(readJsonlSamples(samplesFile));
  } catch (error) {
    problems.push(
      `raw trace samples unavailable: ${sanitizeText(String(error.message))}`,
    );
  }
  try {
    invariants = readJsonArtifact(invariantsFile);
  } catch (error) {
    problems.push(
      `trace invariants unavailable: ${sanitizeText(String(error.message))}`,
    );
  }
  try {
    cleanup = readJsonArtifact(cleanupFile);
  } catch {
    problems.push('trace cleanup artifact missing');
  }
  if (outcomeSummary) {
    if (outcomeSummary.failure > 0)
      problems.push(`trace failures: ${outcomeSummary.failure}`);
    if (outcomeSummary.timeout > 0)
      problems.push(`trace timeouts: ${outcomeSummary.timeout}`);
    const cold = outcomeSummary.groups?.cold;
    const warm = outcomeSummary.groups?.warm;
    if (!cold || cold.denominator < 2)
      problems.push('cold/warm grouping missing cold samples');
    if (!warm || warm.denominator < TRACE_PAGE_COUNT)
      problems.push(
        `warm sample count ${warm?.denominator ?? 0} < ${TRACE_PAGE_COUNT}`,
      );
  }
  if (invariants) {
    const measured = invariants.measurement ?? {};
    if (measured.seededRows !== TRACE_SEED_ROWS)
      problems.push(`seededRows ${measured.seededRows} != ${TRACE_SEED_ROWS}`);
    if (measured.observedRows !== TRACE_SEED_ROWS)
      problems.push(
        `observedRows ${measured.observedRows} != ${TRACE_SEED_ROWS}`,
      );
    if (measured.pageCount !== TRACE_PAGE_COUNT)
      problems.push(`pageCount ${measured.pageCount} != ${TRACE_PAGE_COUNT}`);
    if (!Array.isArray(measured.missing) || measured.missing.length > 0)
      problems.push('cursor traversal has missing rows');
    if (!Array.isArray(measured.duplicates) || measured.duplicates.length > 0)
      problems.push('cursor traversal has duplicate rows');
    if (!Array.isArray(measured.unexpected) || measured.unexpected.length > 0)
      problems.push('cursor traversal returned unexpected rows');
    if (measured.pageLimitMs !== TRACE_PAGE_LIMIT_MS)
      problems.push(
        `locked page limit ${measured.pageLimitMs} != ${TRACE_PAGE_LIMIT_MS}`,
      );
    const nfr = invariants.nfr ?? {};
    if (nfr.firstPagePass !== true) problems.push('first-page NFR breached');
    if (nfr.cursorPagesPass !== true)
      problems.push('cursor page latency NFR breached');
    if (Array.isArray(nfr.violations) && nfr.violations.length > 0)
      problems.push(...nfr.violations);
    const fefo = invariants.fefo ?? {};
    if (fefo.totalCandidateRows !== FEFO_CANDIDATE_ROWS)
      problems.push(
        `FEFO candidate rows ${fefo.totalCandidateRows} != ${FEFO_CANDIDATE_ROWS}`,
      );
    if (!Array.isArray(fefo.firstPlanLots) || fefo.firstPlanLots.length === 0)
      problems.push('FEFO oracle plan missing');
    if (
      JSON.stringify(fefo.firstPlanLots) !==
      JSON.stringify(fefo.expectedFirstLots)
    )
      problems.push('FEFO first plan does not match expected lot order');
    if (
      JSON.stringify(fefo.secondPlanLots) !==
      JSON.stringify(fefo.expectedSecondLots)
    )
      problems.push('FEFO second plan does not match expected lot order');
  }
  const bottleneck = detectIndexBottleneck(invariants);
  return { problems, outcomeSummary, invariants, cleanup, bottleneck };
}

function printResult(status, run, problems, bottleneck) {
  if (status === 'PASS')
    console.log(
      `P3 MEASURE TRACE: PASS (10k rows, 200 cursor pages, cold/warm samples, page NFR <= 2000ms) artifacts=${path.relative(REPO_ROOT, run.dir)}`,
    );
  else {
    console.log(`P3 MEASURE TRACE: FAIL (${problems.length} problem(s))`);
    for (const problem of problems) console.log(`  FAIL  ${problem}`);
  }
  if (bottleneck.detected) console.log(bottleneck.recommendation);
}

function main() {
  const options = parseArguments(process.argv.slice(2));
  if (!options) return;
  const specFile = path.join(REPO_ROOT, SPEC);
  if (!existsSync(specFile)) {
    console.error(`P3 MEASURE TRACE: PREFLIGHT FAIL — missing ${SPEC}`);
    process.exitCode = 2;
    return;
  }
  // The harness must prove itself before any measurement (and before claiming a dry-run PASS).
  if (!harnessSelfTest()) {
    console.error(
      'P3 MEASURE TRACE: NOT RUN — harness self-test failed; refusing to measure.',
    );
    process.exitCode = 1;
    return;
  }
  console.log(
    [
      'P3 MEASURE TRACE — boundary',
      '  surface:   LotTraceService cursor traversal via restricted orca_app role (no DB mock)',
      '  dataset:   10k fulfilled provenance rows; 10k FEFO candidate rows (10 SKUs x 1k)',
      '  sample:    cold first page + cold continuation, warm first page, 200 warm cursor pages',
      '  outcomes:  failure/timeout attempts stay in the denominator',
      '  nfr:       first-page and each cursor page <= 2000ms on the locked disposable profile',
      `  spec:      ${SPEC}`,
    ].join('\n'),
  );
  if (options.dryRun) {
    console.log(
      'P3 MEASURE TRACE: DRY-RUN PASS — spec, measurement library and harness tests verified; measurement NOT RUN (no database touched).',
    );
    return;
  }
  if (options.selfTest) {
    console.log(
      'P3 MEASURE TRACE: SELF-TEST PASS — harness verified; measurement NOT RUN.',
    );
    return;
  }
  let environment;
  try {
    environment = validateEnvironment();
  } catch (error) {
    console.error(
      `P3 MEASURE TRACE: NOT RUN — ${sanitizeText(String(error.message))}`,
    );
    console.error(
      '  Disposable runner/C11 must export ORCA_DISPOSABLE_DB=1 and loopback *_test database URLs.',
    );
    process.exitCode = 2;
    return;
  }
  const runId =
    options.runId ??
    `${TASK}-${new Date().toISOString().replace(/[:.]/g, '-')}`;
  const seed = deriveSeed(runId);
  const startedAt = new Date().toISOString();
  const run = createArtifactRun({
    task: TASK,
    runId,
    seed,
    profile: PROFILE,
    config: {
      testPattern: TEST_PATTERN,
      spec: SPEC,
      traceRows: TRACE_SEED_ROWS,
      fefoCandidateRows: FEFO_CANDIDATE_ROWS,
      pageLimitMs: TRACE_PAGE_LIMIT_MS,
      ownerDatabase: environment.owner,
      appDatabase: environment.app,
      ownerUrl: environment.ownerUrl,
      appUrl: environment.appUrl,
    },
  });
  const specRun = runSpec(run);
  const aggregated = aggregate(run, specRun);
  const problems = [...aggregated.problems];
  if (aggregated.bottleneck.detected)
    writeJsonArtifact(run.dir, 'bottleneck.json', aggregated.bottleneck);
  const summary = {
    schemaVersion: 1,
    task: 'P3-C09-TRACE',
    runId,
    status: problems.length === 0 ? 'PASS' : 'FAIL',
    startedAt,
    finishedAt: new Date().toISOString(),
    boundary: PROFILE,
    seed,
    seedHash: hashSeed(seed),
    profileHash: hashConfig(PROFILE),
    configHash: run.configHash,
    command: {
      cwd: REPO_ROOT,
      executable: process.execPath,
      args: nxArguments(),
      exitCode: specRun.exitCode,
      durationMs: specRun.durationMs,
    },
    measurement: aggregated.outcomeSummary,
    specMeasurement: aggregated.invariants?.measurement ?? null,
    nfr: aggregated.invariants?.nfr ?? null,
    fefo: aggregated.invariants?.fefo ?? null,
    indexEvidence: aggregated.invariants?.indexEvidence ?? null,
    bottleneck: aggregated.bottleneck,
    cleanup: aggregated.cleanup,
    problems,
    artifacts: {
      run: run.files.run,
      log: specRun.logFile,
      rawSamples: path.join(run.dir, 'trace-samples.jsonl'),
      rawInvariants: path.join(run.dir, 'trace-invariants.json'),
      summary: path.join(run.dir, 'summary.json'),
    },
  };
  writeJsonArtifact(run.dir, 'summary.json', summary);
  printResult(summary.status, run, problems, aggregated.bottleneck);
  process.exitCode = problems.length === 0 ? 0 : 1;
}

try {
  main();
} catch (error) {
  if (error instanceof MeasurementError) {
    console.error(
      `P3 MEASURE TRACE: ${error.code} — ${sanitizeText(error.message)}`,
    );
    process.exitCode = error.code === 'USAGE' ? 2 : 1;
  } else {
    console.error(
      `P3 MEASURE TRACE: ERROR — ${sanitizeText(String(error.stack ?? error))}`,
    );
    process.exitCode = 1;
  }
}
