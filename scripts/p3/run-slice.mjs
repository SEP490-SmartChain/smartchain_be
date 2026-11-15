/**
 * P3 disposable slice runner (built in C02, used from Gate 2 onwards).
 *
 * Runs exactly the allowlisted integration spec(s) of one P3 work package
 * against a throw-away, loopback-only PostgreSQL container. It never reads a
 * project `.env`, `DATABASE_URL` or any non-disposable database; the database
 * URL is generated inside this process and the container is always removed.
 *
 * Usage (from the backend repository root):
 *   node scripts/p3/run-slice.mjs C11            # baseline smoke of existing specs
 *   node scripts/p3/run-slice.mjs C04            # fail until the C04 spec exists
 *   node scripts/p3/run-slice.mjs C11 --dry-run  # selector/preflight only, no Docker
 *   node scripts/p3/run-slice.mjs C11 --keep     # keep container for debugging (prints id)
 *
 * Exit codes: 0 PASS, 1 test/verification failure, 2 selector/preflight failure.
 * Directory `artifacts/p3/run-slice/<runId>/` gets the raw log + JSON summary.
 */
import { execFileSync, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { stripVTControlCharacters } from 'node:util';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, '../..');
const INVOKED_DIRECTLY =
  process.argv[1] !== undefined &&
  import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;

/**
 * Exact allowlist. A slice may only run the specs listed here; any other jest
 * PASS/FAIL path is a selector escape and fails the run.
 */
export const SLICES = {
  C04: {
    summary: 'P3 recall/trace integration regression',
    patterns: ['p3-recall\\.integration'],
    specs: [
      'packages/inventory/src/lib/services/p3-recall.integration.spec.ts',
    ],
  },
  C05: {
    summary: 'P3 returns/QC/stock integration regression',
    patterns: ['p3-returns\\.integration'],
    specs: [
      'packages/inventory/src/lib/services/p3-returns.integration.spec.ts',
    ],
  },
  C06: {
    summary: 'P3 cycle count integration regression',
    patterns: ['p3-count\\.integration'],
    specs: ['packages/inventory/src/lib/services/p3-count.integration.spec.ts'],
  },
  C09: {
    summary: 'P3 integrity/measurement integration regression',
    patterns: ['p3-integrity\\.integration'],
    specs: [
      'packages/inventory/src/lib/services/p3-integrity.integration.spec.ts',
    ],
  },
  C10: {
    summary: 'P3 privacy/retention integration regression',
    patterns: ['p3-privacy\\.integration'],
    specs: [
      'packages/inventory/src/lib/services/p3-privacy.integration.spec.ts',
    ],
  },
  C11: {
    summary: 'P3 connected return/recall + workflow baseline smoke',
    patterns: [
      'return-recall\\.integration',
      'inventory-workflow\\.integration',
    ],
    specs: [
      'packages/inventory/src/lib/services/return-recall.integration.spec.ts',
      'packages/inventory/src/lib/services/inventory-workflow.integration.spec.ts',
    ],
  },
};

export class SliceError extends Error {
  constructor(code, message) {
    super(`${code}: ${message}`);
    this.code = code;
  }
}

export function buildSlicePlan(sliceId) {
  const slice = SLICES[sliceId];
  if (!slice)
    throw new SliceError(
      'UNKNOWN_SLICE',
      `slice must be one of ${Object.keys(SLICES).join(', ')}`,
    );
  const missing = slice.specs.filter(
    (relative) => !existsSync(path.join(REPO_ROOT, relative)),
  );
  if (missing.length > 0)
    throw new SliceError(
      'SELECTOR_SPEC_MISSING',
      `${sliceId} cannot run zero tests; missing spec(s): ${missing.join(', ')}. Create the spec before invoking the slice (a run with no selected spec is a failure, never a pass).`,
    );
  const specDigests = slice.specs.map((relative) => ({
    path: relative,
    sha256: createHash('sha256')
      .update(readFileSync(path.join(REPO_ROOT, relative)))
      .digest('hex'),
  }));
  return {
    sliceId,
    summary: slice.summary,
    patterns: [...slice.patterns],
    specs: [...slice.specs],
    specDigests,
    target: 'inventory:integration',
  };
}

/** Parse jest `PASS|FAIL ... <spec>` lines from mixed (possibly ANSI) text. */
export function parseJestSummary(rawOutput) {
  const output = stripVTControlCharacters(rawOutput);
  const suites = [];
  for (const line of output.split(/\r?\n/)) {
    const match = line.match(
      /^\s*(PASS|FAIL)\s+(?:\S+\s+)*(\S+\.(?:integration\.)?spec\.ts)(?:\s+\(.*\))?\s*$/,
    );
    if (match) suites.push({ status: match[1], path: match[2].trim() });
  }
  const testsMatch = output.match(
    /Tests:\s+(?:(\d+) failed,\s*)?(?:(\d+) skipped,\s*)?(\d+) passed,\s*(\d+) total/,
  );
  const passed = testsMatch ? Number(testsMatch[3]) : 0;
  const failed = testsMatch ? Number(testsMatch[1] ?? 0) : 0;
  const skipped = testsMatch ? Number(testsMatch[2] ?? 0) : 0;
  const total = testsMatch ? Number(testsMatch[4]) : 0;
  const noTests =
    /No tests found/i.test(output) ||
    /Tests:\s+0 total/.test(output) ||
    (testsMatch !== null && total === 0) ||
    (suites.length === 0 && /Ran all test suites/i.test(output));
  return { suites, passed, failed, skipped, total, noTests };
}

/**
 * Fail closed if jest executed anything outside the slice allowlist, skipped a
 * required test, or silently selected zero tests.
 */
export function assertSelectorCoverage(plan, summary) {
  const problems = [];
  if (summary.noTests)
    problems.push('jest selected zero tests (selector drift)');
  if (summary.total === 0) problems.push('jest reported zero tests');
  if (summary.failed > 0) problems.push(`${summary.failed} test(s) failed`);
  if (summary.skipped > 0)
    problems.push(`${summary.skipped} test(s) skipped; skipped is not pass`);
  const basename = (value) => value.replaceAll('\\', '/').split('/').at(-1);
  const allowedBasenames = new Set(plan.specs.map(basename));
  for (const suite of summary.suites) {
    if (!allowedBasenames.has(basename(suite.path)))
      problems.push(
        `selector escape: executed ${suite.path} outside allowlist`,
      );
  }
  for (const relative of plan.specs) {
    if (
      !summary.suites.some(
        (suite) => basename(suite.path) === basename(relative),
      )
    )
      problems.push(`allowlisted spec did not run: ${relative}`);
  }
  return problems;
}

/** Strip credentials from any URL before it is logged or written to artifacts. */
export function sanitizeReport(value) {
  return JSON.parse(
    JSON.stringify(value).replace(
      /postgres(?:ql)?:\/\/[^"\s]+/g,
      'postgresql://<redacted-disposable-url>',
    ),
  );
}

function gitText(args) {
  return execFileSync('git', args, {
    cwd: REPO_ROOT,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  });
}

/** Bind every run artifact to the exact working tree content it measured. */
function sourceBinding() {
  const sha256Text = (value) =>
    createHash('sha256').update(value).digest('hex');
  const statusText = gitText([
    'status',
    '--porcelain=v1',
    '-z',
    '--untracked-files=all',
  ]);
  const files = [];
  const records = statusText.split('\0');
  for (let index = 0; index < records.length; index += 1) {
    const record = records[index];
    if (!record || record.length < 4) continue;
    const state = record.slice(0, 2);
    let relative = record.slice(3);
    if (state.includes('R') || state.includes('C')) {
      relative = records[index + 1] ?? relative;
      index += 1;
    }
    const absolute = path.join(REPO_ROOT, relative);
    let digest = null;
    try {
      if (statSync(absolute).isFile())
        digest = sha256Text(readFileSync(absolute));
    } catch {
      digest = null;
    }
    files.push({ path: relative, state, sha256: digest });
  }
  files.sort((left, right) => left.path.localeCompare(right.path));
  const binding = {
    head: gitText(['rev-parse', 'HEAD']).trim(),
    branch: gitText(['branch', '--show-current']).trim(),
    trackedDiffSha256: sha256Text(gitText(['diff', 'HEAD'])),
    files,
    filesManifestSha256: sha256Text(JSON.stringify(files)),
  };
  return binding;
}

function docker(args, input) {
  return execFileSync('docker', args, {
    input,
    encoding: 'utf8',
    stdio: ['pipe', 'pipe', 'pipe'],
    windowsHide: true,
    maxBuffer: 8 * 1024 * 1024,
  }).trim();
}

function runCommandStreaming(command, args, options) {
  return new Promise((resolve) => {
    const child = spawn(command, args, {
      ...options,
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    });
    const chunks = [];
    const record = (data) => {
      chunks.push(data);
      options.onData?.(data.toString());
    };
    child.stdout.on('data', record);
    child.stderr.on('data', record);
    child.on('close', (code, signal) => {
      resolve({
        exitCode: code ?? (signal ? 1 : 0),
        output: Buffer.concat(chunks).toString('utf8'),
        signal: signal ?? null,
      });
    });
  });
}

async function provisionDatabase(context) {
  const container = docker([
    'run',
    '--detach',
    '--memory=768m',
    '--memory-swap=768m',
    '--cpus=1',
    '--publish',
    '127.0.0.1::5432',
    '--env',
    'POSTGRES_DB=orca_test',
    '--env',
    'POSTGRES_PASSWORD=orca-slice-test-only',
    'postgres:16-alpine',
  ]);
  // Register the id before readiness/migration work: a provisioning failure must still be
  // cleaned up, and the artifact must never claim a removal that did not happen.
  context.container = container;
  if (process.env['P3_SLICE_SELFTEST_FAIL_PROVISION'] === '1')
    throw new SliceError(
      'SELFTEST_PROVISION_FAILURE',
      'synthetic provisioning failure after container start (runner self-test)',
    );
  let ready = false;
  for (let attempt = 0; attempt < 40; attempt++) {
    try {
      docker([
        'exec',
        container,
        'pg_isready',
        '-h',
        '127.0.0.1',
        '-U',
        'postgres',
        '-d',
        'orca_test',
      ]);
      ready = true;
      break;
    } catch {
      await delay(1000);
    }
  }
  if (!ready)
    throw new SliceError(
      'PROVISION_FAILED',
      'disposable PostgreSQL did not become ready',
    );
  const sql = (text) =>
    docker(
      [
        'exec',
        '--interactive',
        container,
        'psql',
        '-h',
        '127.0.0.1',
        '-X',
        '-q',
        '-U',
        'postgres',
        '-d',
        'orca_test',
        '-v',
        'ON_ERROR_STOP=1',
      ],
      text,
    );
  sql(
    "CREATE ROLE app_user NOLOGIN NOSUPERUSER NOBYPASSRLS; CREATE ROLE orca_app LOGIN PASSWORD 'orca_app' NOSUPERUSER NOBYPASSRLS;",
  );
  const migrations = path.join(REPO_ROOT, 'packages/db/prisma/migrations');
  for (const migration of readdirSync(migrations).sort()) {
    if (!/^\d/.test(migration)) continue;
    try {
      sql(
        readFileSync(path.join(migrations, migration, 'migration.sql'), 'utf8'),
      );
    } catch (error) {
      throw new SliceError(
        'MIGRATION_FAILED',
        `migration replay failed at ${migration}: ${String(error.stderr ?? error.message).slice(0, 500)}`,
      );
    }
  }
  const port = docker(['port', container, '5432/tcp']).match(
    /^127\.0\.0\.1:(\d+)$/,
  )?.[1];
  if (!port)
    throw new SliceError(
      'PROVISION_FAILED',
      'disposable Postgres must bind loopback only',
    );
  const ownerUrl = `postgresql://postgres:orca-slice-test-only@127.0.0.1:${port}/orca_test`;
  execFileSync(process.execPath, ['scripts/provision-rls-test-role.mjs'], {
    cwd: REPO_ROOT,
    env: {
      ...process.env,
      DATABASE_URL: ownerUrl,
      DIRECT_DATABASE_URL: ownerUrl,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  });
  for (const sqlFile of [
    'scripts/sql/00-rls-bootstrap.sql',
    'packages/db/prisma/tests/orca-invariants.sql',
  ])
    sql(readFileSync(path.join(REPO_ROOT, sqlFile), 'utf8'));
  return {
    port,
    ownerUrl,
    appUrl: `postgresql://orca_app:orca_app@127.0.0.1:${port}/orca_test`,
    workerUrl: `postgresql://orca_worker_app:orca_worker_ci_test_only@127.0.0.1:${port}/orca_test`,
  };
}

function cleanup(container) {
  if (!container) return { removed: false, absent: true };
  try {
    docker(['rm', '--force', container]);
    const remaining = docker(['ps', '--quiet', '--filter', `id=${container}`]);
    return { removed: remaining === '' };
  } catch (error) {
    return { removed: false, error: String(error.message).slice(0, 300) };
  }
}

async function main() {
  const argv = process.argv.slice(2);
  const positional = argv.filter((value) => !value.startsWith('--'));
  const sliceId = positional[0];
  const dryRun = argv.includes('--dry-run');
  const keep = argv.includes('--keep');
  const startedAt = new Date();
  let plan;
  try {
    plan = buildSlicePlan(sliceId);
  } catch (error) {
    console.error(
      `P3 SLICE ${sliceId ?? '<missing>'}: FAIL ${error.code ?? 'PREFLIGHT'} — ${error.message}`,
    );
    process.exitCode = 2;
    return;
  }
  console.log(
    `P3 SLICE ${sliceId}: ${plan.summary}\n  spec(s): ${plan.specs.join(', ')}\n  pattern(s): ${plan.patterns.join(', ')}`,
  );
  console.log(
    `  spec sha256: ${plan.specDigests.map((spec) => `${spec.path}=${spec.sha256.slice(0, 16)}…`).join(', ')}`,
  );
  if (dryRun) {
    console.log(
      'P3 SLICE: DRY-RUN PASS (selector allowlist and spec files verified; Docker not touched)',
    );
    return;
  }
  const runId = `${sliceId}-${startedAt.toISOString().replace(/[:.]/g, '-')}`;
  const artifactDir = path.join(REPO_ROOT, 'artifacts/p3/run-slice', runId);
  if (existsSync(artifactDir))
    throw new SliceError(
      'ARTIFACT_COLLISION',
      `artifact dir exists: ${artifactDir}`,
    );
  mkdirSync(artifactDir, { recursive: true });
  const logPath = path.join(artifactDir, 'run.log');
  const summaryPath = path.join(artifactDir, 'summary.json');
  const logLines = [];
  const log = (line) => {
    logLines.push(line);
    process.stdout.write(`${line}\n`);
  };
  const provisionContext = {};
  let container;
  let database;
  let result;
  let cleanupResult;
  try {
    try {
      docker(['version', '--format', '{{.Server.Version}}']);
    } catch {
      throw new SliceError(
        'DOCKER_UNAVAILABLE',
        'Docker daemon is not reachable; slice DB evidence cannot be produced',
      );
    }
    log('RUN   provisioning disposable PostgreSQL 16 (loopback only)');
    database = await provisionDatabase(provisionContext);
    container = provisionContext.container;
    log('PASS  provisioning: migrations, RLS bootstrap and invariants');
    const env = {
      ...process.env,
      ORCA_DISPOSABLE_DB: '1',
      BILLING_TEST_OWNER_URL: database.ownerUrl,
      BILLING_TEST_APP_URL: database.appUrl,
      BILLING_TEST_WORKER_URL: database.workerUrl,
      NX_DAEMON: 'false',
      NX_ISOLATE_PLUGINS: 'false',
      FORCE_COLOR: '0',
      NO_COLOR: '1',
      CI: 'true',
      NODE_OPTIONS: '--max-old-space-size=2048',
    };
    const nxArgs = [
      'node_modules/nx/dist/bin/nx.js',
      'run',
      plan.target,
      '--runInBand',
      '--skipNxCache',
      ...plan.patterns.map((pattern) => `--testPathPatterns=${pattern}`),
    ];
    log(`RUN   ${process.execPath} ${nxArgs.join(' ')}`);
    const startedRun = Date.now();
    result = await runCommandStreaming(process.execPath, nxArgs, {
      cwd: REPO_ROOT,
      env,
      onData: (data) => logLines.push(data.trimEnd()),
    });
    log(
      `INFO  jest target exit=${result.exitCode} durationMs=${Date.now() - startedRun}`,
    );
    const summary = parseJestSummary(result.output);
    const problems = assertSelectorCoverage(plan, summary);
    if (result.exitCode !== 0 && problems.length === 0)
      problems.push(`jest target exited ${result.exitCode}`);
    if (problems.length > 0) {
      result = { ...result, problems };
      for (const problem of problems) log(`FAIL  ${problem}`);
    } else
      log(
        `PASS  suite(s)=${summary.suites.length} tests=${summary.total} passed=${summary.passed} skipped=${summary.skipped}`,
      );
  } catch (error) {
    result = {
      exitCode: error.code ? 2 : 1,
      output: '',
      problems: [error.message],
    };
    log(`FAIL  ${error.code ?? 'RUNNER_ERROR'} ${error.message}`);
  } finally {
    if (!keep)
      cleanupResult = cleanup(container ?? provisionContext.container ?? null);
    else log(`INFO  --keep: container ${container} left for debugging`);
    const finishedAt = new Date();
    const problems = result?.problems ?? [];
    const summary = sanitizeReport({
      task: `P3-SLICE-${sliceId}`,
      runId,
      slice: plan,
      command: {
        cwd: REPO_ROOT,
        executable: process.execPath,
        args: [
          'node_modules/nx/dist/bin/nx.js',
          'run',
          plan.target,
          '--runInBand',
          '--skipNxCache',
          ...plan.patterns.map((pattern) => `--testPathPatterns=${pattern}`),
        ],
      },
      startedAt: startedAt.toISOString(),
      finishedAt: finishedAt.toISOString(),
      exitCode: result?.exitCode ?? 1,
      problems,
      database: {
        engine: 'postgres:16-alpine',
        disposable: true,
        loopbackOnly: true,
        containerId: container ?? provisionContext.container ?? null,
        containerRemoved: keep ? false : cleanupResult?.removed === true,
        cleanup: cleanupResult ?? null,
      },
      source: sourceBinding(),
      environment: { node: process.version, platform: process.platform },
      artifacts: {
        log: path.relative(REPO_ROOT, logPath),
        summary: path.relative(REPO_ROOT, summaryPath),
      },
    });
    writeFileSync(logPath, `${logLines.join('\n')}\n`);
    writeFileSync(summaryPath, `${JSON.stringify(summary, null, 2)}\n`);
    const ok = (result?.exitCode ?? 1) === 0 && problems.length === 0;
    console.log(
      `\nP3 SLICE ${sliceId}: ${ok ? 'PASS' : 'FAIL'} (exit=${summary.exitCode}) evidence=${summary.artifacts.summary}`,
    );
    process.exitCode = ok ? 0 : summary.exitCode === 2 ? 2 : 1;
  }
}

if (INVOKED_DIRECTLY)
  main().catch((error) => {
    console.error(`P3 SLICE: ERROR ${error.stack ?? error.message}`);
    process.exitCode = 1;
  });
