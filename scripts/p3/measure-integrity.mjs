/**
 * C09 integrity measurement runner: 100 contenders for one eligible unit on a
 * disposable, loopback-only PostgreSQL database supplied by the disposable
 * runner/C11 (`ORCA_DISPOSABLE_DB=1`, `BILLING_TEST_OWNER_URL`,
 * `BILLING_TEST_APP_URL`).
 *
 * The measurement itself lives in
 * `packages/inventory/src/lib/services/p3-integrity.integration.spec.ts`: it
 * drives the real `PrismaInventoryFacade` through the restricted `orca_app` role
 * and writes raw JSONL outcomes plus invariant JSON. This script never fakes a
 * number: it first self-tests the harness, validates the database is disposable,
 * runs the spec, then aggregates the raw files with `measurement.mjs` and exits
 * nonzero if any invariant, denominator or harness expectation fails.
 *
 * Usage (from the backend repository root):
 *   node scripts/p3/measure-integrity.mjs --dry-run   # preflight only, never measures
 *   node scripts/p3/measure-integrity.mjs --self-test # harness tests only
 *   node scripts/p3/measure-integrity.mjs             # requires disposable DB env
 *   node scripts/p3/measure-integrity.mjs --run-id=<id>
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

const TASK = 'measure-integrity';
const SPEC =
  'packages/inventory/src/lib/services/p3-integrity.integration.spec.ts';
const TEST_PATTERN = 'C09 integrity';
const TEST_PATH_PATTERN = 'p3-integrity\\.integration';
const INTEGRITY_CONTENDERS = 100;
const ALLOWED_LOSER_CODES = new Set([
  'INVENTORY.INSUFFICIENT_STOCK',
  'INVENTORY.CONTENTION',
]);
const OWNER_URL_KEY = 'BILLING_TEST_OWNER_URL';
const APP_URL_KEY = 'BILLING_TEST_APP_URL';
const PROFILE = Object.freeze({
  database: 'postgres:16-alpine disposable, loopback only',
  role: 'orca_app restricted application role (RLS enforced)',
  concurrency: '100 contenders, at most 10 in flight (restricted role pool)',
  target:
    'exactly one winner and 99 contractual insufficient/conflict outcomes',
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
        'Usage: node scripts/p3/measure-integrity.mjs [--dry-run] [--self-test] [--run-id=<id>]',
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
    '--testTimeout=240000',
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

function aggregate(run, spec) {
  const problems = [];
  if (spec.exitCode !== 0) problems.push(`spec exited ${spec.exitCode}`);
  const outcomesFile = path.join(run.dir, 'integrity-outcomes.jsonl');
  const invariantsFile = path.join(run.dir, 'integrity-invariants.json');
  const ledgerFile = path.join(run.dir, 'integrity-ledger.json');
  let outcomeSummary = null;
  let invariants = null;
  let ledger = null;
  try {
    const outcomes = readJsonlSamples(outcomesFile);
    outcomeSummary = summarizeOutcomes(outcomes);
  } catch (error) {
    problems.push(
      `raw integrity outcomes unavailable: ${sanitizeText(String(error.message))}`,
    );
  }
  try {
    invariants = readJsonArtifact(invariantsFile);
  } catch (error) {
    problems.push(
      `integrity invariants unavailable: ${sanitizeText(String(error.message))}`,
    );
  }
  try {
    ledger = readJsonArtifact(ledgerFile);
  } catch {
    problems.push('ledger reconciliation artifact missing');
  }
  if (outcomeSummary) {
    if (outcomeSummary.denominator !== INTEGRITY_CONTENDERS)
      problems.push(
        `denominator ${outcomeSummary.denominator} != ${INTEGRITY_CONTENDERS}`,
      );
    if (outcomeSummary.success !== 1)
      problems.push(`winners ${outcomeSummary.success} != 1`);
    if (outcomeSummary.failure !== INTEGRITY_CONTENDERS - 1)
      problems.push(
        `failures ${outcomeSummary.failure} != ${INTEGRITY_CONTENDERS - 1}`,
      );
    if (outcomeSummary.timeout !== 0)
      problems.push(`timeouts ${outcomeSummary.timeout} != 0`);
    for (const code of Object.keys(outcomeSummary.failureCodes)) {
      if (!ALLOWED_LOSER_CODES.has(code))
        problems.push(`non-contractual loser code: ${code}`);
    }
  }
  if (invariants) {
    const measured = invariants.measurement ?? {};
    const assertions = invariants.assertions ?? {};
    if (measured.denominator !== outcomeSummary?.denominator)
      problems.push('spec denominator differs from raw outcome denominator');
    if (measured.winners !== outcomeSummary?.success)
      problems.push('spec winner count differs from raw outcome count');
    for (const [name, value] of Object.entries(assertions))
      if (value !== true) problems.push(`invariant failed: ${name}`);
    const rawLedger = invariants.ledger ?? {};
    if (rawLedger.reserveOnHandDelta !== 0)
      problems.push('reserve physical ledger delta must be 0');
    if (rawLedger.reserveReservedDelta !== 1)
      problems.push('reserve reserved ledger delta must be 1');
    if (rawLedger.reserveOnHandDelta === rawLedger.reserveReservedDelta)
      problems.push('physical and reserved ledger deltas must differ');
    if (rawLedger.reconcilesPhysical !== true)
      problems.push('physical ledger does not reconcile');
    if (rawLedger.reconcilesReserved !== true)
      problems.push('reserved ledger does not reconcile');
  }
  if (ledger) {
    const reconcile = ledger.measurement?.reconcile ?? {};
    for (const name of [
      'physicalDeltaDiffersFromReserved',
      'reconcilesPhysical',
      'reconcilesReserved',
      'availableIsOnHandMinusReserved',
    ])
      if (reconcile[name] !== true)
        problems.push(`ledger reconciliation failed: ${name}`);
  }
  return { problems, outcomeSummary, invariants, ledger };
}

function printResult(status, run, problems) {
  if (status === 'PASS')
    console.log(
      `P3 MEASURE INTEGRITY: PASS (denominator=100 winners=1 failures=99) artifacts=${path.relative(REPO_ROOT, run.dir)}`,
    );
  else {
    console.log(`P3 MEASURE INTEGRITY: FAIL (${problems.length} problem(s))`);
    for (const problem of problems) console.log(`  FAIL  ${problem}`);
  }
}

function main() {
  const options = parseArguments(process.argv.slice(2));
  if (!options) return;
  const specFile = path.join(REPO_ROOT, SPEC);
  if (!existsSync(specFile)) {
    console.error(`P3 MEASURE INTEGRITY: PREFLIGHT FAIL — missing ${SPEC}`);
    process.exitCode = 2;
    return;
  }
  // The harness must prove itself before any measurement (and before claiming a dry-run PASS).
  if (!harnessSelfTest()) {
    console.error(
      'P3 MEASURE INTEGRITY: NOT RUN — harness self-test failed; refusing to measure.',
    );
    process.exitCode = 1;
    return;
  }
  console.log(
    [
      'P3 MEASURE INTEGRITY — boundary',
      '  surface:   PrismaInventoryFacade.reserveFefo via restricted orca_app role (no DB mock)',
      '  sample:    100 contenders for 1 eligible unit, at most 10 in flight',
      '  outcomes:  success/failure/timeout all stay in the denominator',
      '  ledger:    physical on-hand delta 0 vs reserved delta 1 must reconcile',
      `  spec:      ${SPEC}`,
    ].join('\n'),
  );
  if (options.dryRun) {
    console.log(
      `P3 MEASURE INTEGRITY: DRY-RUN PASS — spec, measurement library and harness tests verified; measurement NOT RUN (no database touched).`,
    );
    return;
  }
  if (options.selfTest) {
    console.log(
      'P3 MEASURE INTEGRITY: SELF-TEST PASS — harness verified; measurement NOT RUN.',
    );
    return;
  }
  let environment;
  try {
    environment = validateEnvironment();
  } catch (error) {
    console.error(
      `P3 MEASURE INTEGRITY: NOT RUN — ${sanitizeText(String(error.message))}`,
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
      contenders: INTEGRITY_CONTENDERS,
      connectionLimit: 10,
      ownerDatabase: environment.owner,
      appDatabase: environment.app,
      ownerUrl: environment.ownerUrl,
      appUrl: environment.appUrl,
    },
  });
  const problems = [];
  const specRun = runSpec(run);
  const aggregated = aggregate(run, specRun);
  problems.push(...aggregated.problems);
  const summary = {
    schemaVersion: 1,
    task: 'P3-C09-INTEGRITY',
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
    specInvariants: aggregated.invariants,
    ledgerReconciliation: aggregated.ledger,
    problems,
    artifacts: {
      run: run.files.run,
      log: specRun.logFile,
      rawOutcomes: path.join(run.dir, 'integrity-outcomes.jsonl'),
      rawInvariants: path.join(run.dir, 'integrity-invariants.json'),
      summary: path.join(run.dir, 'summary.json'),
    },
  };
  writeJsonArtifact(run.dir, 'summary.json', summary);
  printResult(summary.status, run, problems);
  process.exitCode = problems.length === 0 ? 0 : 1;
}

try {
  main();
} catch (error) {
  if (error instanceof MeasurementError) {
    console.error(
      `P3 MEASURE INTEGRITY: ${error.code} — ${sanitizeText(error.message)}`,
    );
    process.exitCode = error.code === 'USAGE' ? 2 : 1;
  } else {
    console.error(
      `P3 MEASURE INTEGRITY: ERROR — ${sanitizeText(String(error.stack ?? error))}`,
    );
    process.exitCode = 1;
  }
}
