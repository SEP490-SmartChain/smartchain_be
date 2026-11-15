/**
 * P3 integrity/performance measurement library (C09).
 *
 * One shared boundary for every C09 measurement:
 * - nearest-rank percentiles and cold/warm sample grouping;
 * - outcome summaries whose denominator is every attempt, including failures and
 *   timeouts (a dropped failure must never inflate a success rate);
 * - deterministic seed/profile/config hashes with credentials removed;
 * - collision-free artifact run directories and raw JSONL sample artifacts;
 * - loopback/disposable database guards;
 * - fail-closed invariant assertions so a broken harness can never report PASS.
 *
 * Node built-ins only: no dependency is added for measurement. The module is
 * intentionally free of top-level side effects so build/test tooling (including
 * the C09 integration spec through a native `require`) can load it safely.
 */
import { createHash } from 'node:crypto';
import {
  appendFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

export const MEASUREMENT_SCHEMA_VERSION = 1;
export const REPO_ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../..',
);
export const SAMPLE_LABELS = Object.freeze(['cold', 'warm']);
export const OUTCOME_STATUSES = Object.freeze([
  'success',
  'failure',
  'timeout',
]);
export const ARTIFACT_ROOT = 'artifacts/p3';

const SECRET_KEY_PATTERN =
  /(pass(word)?|secret|token|api[-_]?key|credential|authorization|cookie)/i;
const CONNECTION_URL_PATTERN = /(postgres(?:ql)?|redis):\/\/[^\s"']+/g;
const LOOPBACK_HOSTNAMES = Object.freeze([
  '127.0.0.1',
  'localhost',
  '::1',
  '[::1]',
]);

/** Stable error shape for preflight/harness/invariant failures. */
export class MeasurementError extends Error {
  constructor(code, message, details) {
    super(`${code}: ${message}`);
    this.name = 'MeasurementError';
    this.code = code;
    this.details = details ?? {};
  }
}

function assertCondition(condition, code, message, details) {
  if (!condition) throw new MeasurementError(code, message, details);
}

function isPlainObject(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Bounded identifier used for task/runId path segments (no traversal). */
export function validateSlug(value, label = 'value') {
  assertCondition(
    typeof value === 'string' &&
      /^[A-Za-z0-9][A-Za-z0-9._-]{0,119}$/.test(value),
    'INVALID_SLUG',
    `${label} must be a short path-safe identifier`,
    { label },
  );
  return value;
}

function assertFiniteNumber(value, label) {
  assertCondition(
    typeof value === 'number' && Number.isFinite(value),
    'INVALID_SAMPLE',
    `${label} must be a finite number (NaN/Infinity are not measurements)`,
    { label, value },
  );
  return value;
}

/**
 * Nearest-rank percentile: rank = ceil(p/100 * n), clamped to 1..n.
 * Returns an actual observation, never an average of two samples.
 */
export function nearestRankPercentile(samples, percentile) {
  assertCondition(
    Array.isArray(samples) && samples.length > 0,
    'MISSING_SAMPLES',
    'percentile requires at least one sample',
  );
  assertFiniteNumber(percentile, 'percentile');
  assertCondition(
    percentile > 0 && percentile <= 100,
    'INVALID_PERCENTILE',
    'percentile must be in (0, 100]',
    { percentile },
  );
  const ordered = samples
    .map((value, index) => assertFiniteNumber(value, `sample[${index}]`))
    .sort((a, b) => a - b);
  const rank = Math.ceil((percentile / 100) * ordered.length);
  const index = Math.min(Math.max(rank, 1), ordered.length) - 1;
  return ordered[index];
}

/** Summarize a non-empty set of finite durations in milliseconds. */
export function summarizeDurations(samples) {
  assertCondition(
    Array.isArray(samples) && samples.length > 0,
    'MISSING_SAMPLES',
    'duration summary requires at least one sample',
  );
  const values = samples.map((value, index) =>
    assertFiniteNumber(value, `duration[${index}]`),
  );
  values.forEach((value, index) =>
    assertCondition(
      value >= 0,
      'INVALID_SAMPLE',
      `duration[${index}] must be >= 0`,
    ),
  );
  const sum = values.reduce((total, value) => total + value, 0);
  return {
    count: values.length,
    min: Math.min(...values),
    max: Math.max(...values),
    mean: Number((sum / values.length).toFixed(3)),
    p50: nearestRankPercentile(values, 50),
    p95: nearestRankPercentile(values, 95),
    p99: nearestRankPercentile(values, 99),
  };
}

/**
 * Validate one raw sample. `kind` records the measured operation, `status` keeps
 * failure/timeout attempts in the denominator, and `label` supports cold/warm.
 * Extra scenario metadata (pageIndex, rows, code) is preserved.
 */
export function assertSampleRow(row, index) {
  assertCondition(
    isPlainObject(row),
    'INVALID_SAMPLE',
    `sample[${index}] must be a plain object`,
  );
  assertCondition(
    typeof row.kind === 'string' &&
      row.kind.length > 0 &&
      row.kind.length <= 120,
    'INVALID_SAMPLE',
    `sample[${index}].kind must be a bounded non-empty string`,
  );
  assertCondition(
    OUTCOME_STATUSES.includes(row.status),
    'INVALID_SAMPLE',
    `sample[${index}].status must be one of ${OUTCOME_STATUSES.join(', ')}`,
    { status: row.status },
  );
  assertFiniteNumber(row.durationMs, `sample[${index}].durationMs`);
  assertCondition(
    row.durationMs >= 0,
    'INVALID_SAMPLE',
    `sample[${index}].durationMs must be >= 0`,
  );
  if (row.status === 'failure')
    assertCondition(
      typeof row.errorCode === 'string' && row.errorCode.length > 0,
      'INVALID_SAMPLE',
      `sample[${index}] failure requires errorCode`,
    );
  if (row.label !== undefined)
    assertCondition(
      SAMPLE_LABELS.includes(row.label),
      'INVALID_SAMPLE',
      `sample[${index}].label must be one of ${SAMPLE_LABELS.join(', ')}`,
      { label: row.label },
    );
  if (row.detail !== undefined)
    assertCondition(
      isPlainObject(row.detail),
      'INVALID_SAMPLE',
      `sample[${index}].detail must be an object`,
    );
  return row;
}

/** Group validated samples by cold/warm label; unlabeled samples stay unlabelled. */
export function groupSamples(rows) {
  assertCondition(
    Array.isArray(rows) && rows.length > 0,
    'MISSING_SAMPLES',
    'grouping requires at least one sample',
  );
  const groups = {};
  rows.forEach((row, index) => {
    const sample = assertSampleRow(row, index);
    if (sample.label === undefined) return;
    (groups[sample.label] ??= []).push(sample);
  });
  return groups;
}

/**
 * Aggregate outcomes without removing failures/timeouts from the denominator.
 * Latency percentiles include every recorded duration; failures and timeouts are
 * counted separately so a slow/failed run cannot look healthy.
 */
export function summarizeOutcomes(rows) {
  assertCondition(
    Array.isArray(rows) && rows.length > 0,
    'MISSING_SAMPLES',
    'outcome summary requires at least one attempt',
  );
  const samples = rows.map((row, index) => assertSampleRow(row, index));
  const counts = { success: 0, failure: 0, timeout: 0 };
  const failureCodes = {};
  for (const sample of samples) {
    counts[sample.status] += 1;
    if (sample.status !== 'success' && sample.errorCode)
      failureCodes[sample.errorCode] =
        (failureCodes[sample.errorCode] ?? 0) + 1;
  }
  const denominator = samples.length;
  const groups = {};
  for (const [label, groupRows] of Object.entries(groupSamples(samples))) {
    const groupCounts = { success: 0, failure: 0, timeout: 0 };
    for (const sample of groupRows) groupCounts[sample.status] += 1;
    groups[label] = {
      denominator: groupRows.length,
      ...groupCounts,
      latency: summarizeDurations(groupRows.map((sample) => sample.durationMs)),
    };
  }
  return {
    schemaVersion: MEASUREMENT_SCHEMA_VERSION,
    denominator,
    ...counts,
    successRate: counts.success / denominator,
    failureRate: counts.failure / denominator,
    timeoutRate: counts.timeout / denominator,
    failureCodes,
    latency: summarizeDurations(samples.map((sample) => sample.durationMs)),
    groups,
  };
}

/**
 * Cursor traversal is only correct if every expected row is observed exactly once.
 * Returns missing/duplicate/unexpected ids instead of throwing so the caller can
 * record raw evidence before failing the measurement.
 */
export function assertNoMissingOrDuplicate(expectedIds, observedIds) {
  assertCondition(
    Array.isArray(expectedIds) &&
      expectedIds.every((id) => typeof id === 'string'),
    'INVALID_TRAVERSAL',
    'expected ids must be an array of strings',
  );
  assertCondition(
    Array.isArray(observedIds) &&
      observedIds.every((id) => typeof id === 'string'),
    'INVALID_TRAVERSAL',
    'observed ids must be an array of strings',
  );
  const expected = new Set(expectedIds);
  const seen = new Map();
  for (const id of observedIds) seen.set(id, (seen.get(id) ?? 0) + 1);
  return {
    expected: expected.size,
    observed: observedIds.length,
    missing: [...expected].filter((id) => !seen.has(id)),
    duplicates: [...seen.entries()]
      .filter(([, count]) => count > 1)
      .map(([id, count]) => ({ id, count })),
    unexpected: [...seen.keys()].filter((id) => !expected.has(id)),
    unique: seen.size,
  };
}

/** Deterministic JSON encoding for hashing (sorted object keys, no whitespace). */
export function stableStringify(value) {
  if (value === null || typeof value !== 'object') {
    assertCondition(
      value === null ||
        typeof value === 'string' ||
        typeof value === 'boolean' ||
        (typeof value === 'number' && Number.isFinite(value)),
      'INVALID_CONFIG',
      'config values must be JSON primitives',
      { value },
    );
    return JSON.stringify(value);
  }
  if (Array.isArray(value))
    return `[${value.map((entry) => stableStringify(entry)).join(',')}]`;
  const keys = Object.keys(value).sort();
  return `{${keys
    .map((key) => `${JSON.stringify(key)}:${stableStringify(value[key])}`)
    .join(',')}}`;
}

/** Replace credentials in connection strings before they are hashed or logged. */
export function redactConnectionStrings(text) {
  assertCondition(
    typeof text === 'string',
    'INVALID_CONFIG',
    'connection string redaction requires text',
  );
  return text.replace(CONNECTION_URL_PATTERN, (match) => {
    try {
      const url = new URL(match);
      if (url.password) url.password = '<redacted>';
      if (url.username && !url.password) return match;
      return url.toString().replace(/\/$/, '');
    } catch {
      return '<redacted-connection-string>';
    }
  });
}

/**
 * Deep copy with secret-looking keys and URL passwords replaced by a marker.
 * The marker keeps "present vs absent" visible while identical secret values hash
 * identically, so a config hash never embeds a credential.
 */
export function redactSecrets(value) {
  if (Array.isArray(value)) return value.map((entry) => redactSecrets(entry));
  if (isPlainObject(value)) {
    const result = {};
    for (const [key, entry] of Object.entries(value)) {
      if (entry === undefined) continue;
      result[key] = SECRET_KEY_PATTERN.test(key)
        ? '<redacted>'
        : redactSecrets(entry);
    }
    return result;
  }
  if (typeof value === 'string') return redactConnectionStrings(value);
  return value;
}

/** SHA-256 of the redacted, key-sorted config. */
export function hashConfig(config) {
  return createHash('sha256')
    .update(`measurement-config:v${MEASUREMENT_SCHEMA_VERSION}:`)
    .update(stableStringify(redactSecrets(config)))
    .digest('hex');
}

/** Deterministic bounded seed derived from the run id. */
export function deriveSeed(runId) {
  assertCondition(
    typeof runId === 'string' && runId.length > 0,
    'INVALID_SLUG',
    'runId is required to derive a seed',
  );
  const digest = createHash('sha256').update(`p3-seed:${runId}`).digest();
  return digest.readUInt32BE(0);
}

export function hashSeed(seed) {
  return createHash('sha256')
    .update(`p3-seed-value:${String(seed)}`)
    .digest('hex');
}

/**
 * Reject any database that is not loopback-only and explicitly disposable.
 * Runner/C11 own the URLs; this guard never reads `.env` or project config.
 */
export function assertDisposableDatabaseUrl(rawUrl, options = {}) {
  const label = options.label ?? 'database URL';
  assertCondition(
    typeof rawUrl === 'string' && rawUrl.trim().length > 0,
    'MISSING_DATABASE_URL',
    `${label} is required`,
    { label },
  );
  let url;
  try {
    url = new URL(rawUrl);
  } catch {
    throw new MeasurementError(
      'INVALID_DATABASE_URL',
      `${label} is not a connection URL`,
      { label },
    );
  }
  assertCondition(
    url.protocol === 'postgres:' || url.protocol === 'postgresql:',
    'INVALID_DATABASE_URL',
    `${label} must be a PostgreSQL connection URL`,
    { protocol: url.protocol },
  );
  const hostname = url.hostname.toLowerCase();
  assertCondition(
    LOOPBACK_HOSTNAMES.includes(hostname),
    'NON_LOOPBACK_DATABASE',
    `${label} must be loopback-only; refusing ${hostname}`,
    { hostname },
  );
  const database = decodeURIComponent(url.pathname.replace(/^\//, ''));
  assertCondition(
    /_test$/i.test(database),
    'NON_DISPOSABLE_DATABASE',
    `${label} must name a disposable *_test database; refusing ${database || '<empty>'}`,
    { database },
  );
  return {
    hostname,
    port: Number(url.port || 5432),
    database,
    loopback: true,
    disposable: true,
  };
}

/** Run-owned artifact directory: artifacts/p3/<task>/<runId> (never reused). */
export function resolveArtifactDir(input) {
  const root = path.resolve(input.root ?? REPO_ROOT);
  const task = validateSlug(input.task, 'task');
  const runId = validateSlug(input.runId, 'runId');
  const artifactRoot = path.join(root, ARTIFACT_ROOT);
  const dir = path.resolve(artifactRoot, task, runId);
  assertCondition(
    dir.startsWith(`${artifactRoot}${path.sep}`),
    'INVALID_SLUG',
    'artifact directory escapes the P3 artifact root',
  );
  return dir;
}

function assertFreshPath(target, label) {
  try {
    const entry = lstatSync(target);
    if (!entry.isDirectory())
      throw new MeasurementError(
        'ARTIFACT_COLLISION',
        `${label} exists and is not a directory`,
        { target },
      );
    throw new MeasurementError(
      'ARTIFACT_COLLISION',
      `${label} already exists; measurements never overwrite evidence`,
      { target },
    );
  } catch (error) {
    if (error instanceof MeasurementError) throw error;
    if (error.code !== 'ENOENT') throw error;
  }
}

/**
 * Create a fresh run directory plus run metadata (seed/profile/config hashes).
 * Throws ARTIFACT_COLLISION instead of overwriting an earlier run.
 */
export function createArtifactRun(input) {
  const runId = validateSlug(input.runId, 'runId');
  const task = validateSlug(input.task, 'task');
  const dir = resolveArtifactDir({ root: input.root, task, runId });
  assertFreshPath(dir, 'artifact run directory');
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const seed = input.seed ?? null;
  const profile = input.profile ?? {};
  const config = input.config ?? {};
  const startedAt = new Date().toISOString();
  const metadata = {
    schemaVersion: MEASUREMENT_SCHEMA_VERSION,
    task,
    runId,
    startedAt,
    seed,
    seedHash: seed === null ? null : hashSeed(seed),
    profile,
    profileHash: hashConfig(profile),
    config: redactSecrets(config),
    configHash: hashConfig(config),
    environment: {
      node: process.version,
      platform: process.platform,
      arch: process.arch,
      cwd: process.cwd(),
    },
  };
  const runFile = path.join(dir, 'run.json');
  writeFileSync(runFile, `${JSON.stringify(metadata, null, 2)}\n`, {
    flag: 'wx',
    mode: 0o600,
  });
  return {
    ...metadata,
    dir,
    files: { run: runFile },
  };
}

/** Write a JSON artifact exactly once (fail closed instead of replacing evidence). */
export function writeJsonArtifact(dir, name, value) {
  validateSlug(name.replace(/\.json$/, ''), 'artifact name');
  const file = path.join(path.resolve(dir), name);
  try {
    writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`, {
      flag: 'wx',
      mode: 0o600,
    });
  } catch (error) {
    if (error.code === 'EEXIST')
      throw new MeasurementError(
        'ARTIFACT_COLLISION',
        `artifact already exists: ${file}`,
        { file },
      );
    throw error;
  }
  const stat = statSync(file);
  return {
    file,
    bytes: stat.size,
    sha256: createHash('sha256').update(readFileSync(file)).digest('hex'),
  };
}

/**
 * Raw JSONL sample writer. Validates each row, records the schema version and
 * refuses to append to a pre-existing file, so an artifact cannot be polluted.
 */
export function createJsonlSampleWriter(filePath) {
  assertCondition(
    typeof filePath === 'string' && filePath.length > 0,
    'INVALID_ARTIFACT',
    'JSONL writer requires a file path',
  );
  const file = path.resolve(filePath);
  if (existsSync(file))
    throw new MeasurementError(
      'ARTIFACT_COLLISION',
      `raw sample file already exists: ${file}`,
      { file },
    );
  let count = 0;
  let closed = false;
  return {
    file,
    append(rows) {
      assertCondition(!closed, 'INVALID_ARTIFACT', 'sample writer is closed');
      assertCondition(
        Array.isArray(rows) && rows.length > 0,
        'MISSING_SAMPLES',
        'append requires at least one raw sample',
      );
      const lines = rows.map((row, index) => {
        const sample = assertSampleRow(row, count + index);
        return JSON.stringify({
          schemaVersion: MEASUREMENT_SCHEMA_VERSION,
          ...sample,
        });
      });
      appendFileSync(file, `${lines.join('\n')}\n`, { mode: 0o600 });
      count += rows.length;
      return count;
    },
    close() {
      closed = true;
      return { file, count };
    },
    get count() {
      return count;
    },
  };
}

export function readJsonlSamples(filePath) {
  const file = path.resolve(filePath);
  assertCondition(
    existsSync(file),
    'MISSING_ARTIFACT',
    `raw sample artifact is missing: ${file}`,
    { file },
  );
  const lines = readFileSync(file, 'utf8')
    .split(/\r?\n/)
    .filter((line) => line.trim().length > 0);
  assertCondition(
    lines.length > 0,
    'MISSING_SAMPLES',
    `raw sample artifact is empty: ${file}`,
  );
  return lines.map((line, index) => {
    let parsed;
    try {
      parsed = JSON.parse(line);
    } catch {
      throw new MeasurementError(
        'INVALID_ARTIFACT',
        `raw sample line ${index + 1} is not JSON`,
        { file, line: index + 1 },
      );
    }
    assertCondition(
      parsed.schemaVersion === MEASUREMENT_SCHEMA_VERSION,
      'INVALID_ARTIFACT',
      `raw sample line ${index + 1} has an unsupported schema version`,
      { file, line: index + 1, schemaVersion: parsed.schemaVersion },
    );
    return assertSampleRow(parsed, index);
  });
}

export function readJsonArtifact(filePath) {
  const file = path.resolve(filePath);
  assertCondition(
    existsSync(file),
    'MISSING_ARTIFACT',
    `artifact is missing: ${file}`,
    { file },
  );
  try {
    return JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    throw new MeasurementError(
      'INVALID_ARTIFACT',
      `artifact is not valid JSON: ${file}`,
      { file },
    );
  }
}

export function sha256File(filePath) {
  return createHash('sha256').update(readFileSync(filePath)).digest('hex');
}

/** Redact credentials from logs/summaries that may quote runner URLs. */
export function sanitizeText(text) {
  return redactConnectionStrings(String(text));
}

const SELF_TESTS = [
  [
    'nearest-rank p50/p95',
    () =>
      nearestRankPercentile([1, 2, 3, 4, 5, 6, 7, 8, 9, 10], 50) === 5 &&
      nearestRankPercentile([1, 2, 3, 4, 5, 6, 7, 8, 9, 10], 95) === 10,
  ],
  [
    'failures/timeouts stay in denominator',
    () => {
      const summary = summarizeOutcomes([
        { kind: 'probe', status: 'success', durationMs: 1 },
        { kind: 'probe', status: 'success', durationMs: 2 },
        { kind: 'probe', status: 'failure', durationMs: 3, errorCode: 'X' },
        { kind: 'probe', status: 'timeout', durationMs: 4 },
      ]);
      return summary.denominator === 4 && summary.successRate === 0.5;
    },
  ],
  [
    'NaN samples are rejected',
    () => {
      try {
        summarizeDurations([1, Number.NaN]);
        return false;
      } catch (error) {
        return (
          error instanceof MeasurementError && error.code === 'INVALID_SAMPLE'
        );
      }
    },
  ],
  [
    'config hashes ignore credentials',
    () =>
      hashConfig({ ownerUrl: 'postgresql://u:a@127.0.0.1:5432/orca_test' }) ===
      hashConfig({ ownerUrl: 'postgresql://u:b@127.0.0.1:5432/orca_test' }),
  ],
  [
    'disposable URL guard',
    () => {
      try {
        assertDisposableDatabaseUrl('postgresql://u:p@10.0.0.5:5432/orca_test');
        return false;
      } catch (error) {
        return error.code === 'NON_LOOPBACK_DATABASE';
      }
    },
  ],
];

/** CLI self-test: cheap pure smoke checks; the full harness is measurement.test.mjs. */
export function runSelfTest() {
  const results = [];
  for (const [name, check] of SELF_TESTS) {
    try {
      results.push({ name, pass: check() === true });
    } catch (error) {
      results.push({
        name,
        pass: false,
        error: sanitizeText(String(error.message)),
      });
    }
  }
  for (const result of results)
    console.log(`${result.pass ? 'PASS' : 'FAIL'}  ${result.name}`);
  const pass = results.every((result) => result.pass);
  console.log(
    `P3 MEASUREMENT SELF-TEST: ${pass ? 'PASS' : 'FAIL'} (${results.filter((r) => r.pass).length}/${results.length})`,
  );
  return pass;
}

const invokedDirectly =
  process.argv[1] !== undefined &&
  import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;

if (invokedDirectly) {
  const args = process.argv.slice(2);
  if (args.includes('--self-test')) {
    process.exitCode = runSelfTest() ? 0 : 1;
  } else {
    console.error(
      'Usage: node scripts/p3/measurement.mjs --self-test\n' +
        'The measurement library is imported by measure-integrity.mjs, measure-trace.mjs and the C09 integration spec.',
    );
    process.exitCode = 2;
  }
}
