/**
 * P3 privacy evidence scanner (C10) — fail-closed, dependency-free.
 *
 * Scans run/acceptance artifacts and evidence bundles for unmasked PII and
 * forbidden fields: raw recipient/pickup contact data, OTP/token/secret
 * material, private evidence object keys and JWT/AWS credential strings.
 * Valid masks (`S***`, `***123`, `[redacted]`, ...) do not fail.
 *
 * Input may be one or more paths: an artifact run directory (scanned
 * recursively) or individual JSON / JSONL / NDJSON / CSV / log / text files
 * (a signed URL list is a text file whose lines are URLs).
 *
 * Usage (from the backend repository root):
 *   node scripts/p3/check-privacy-evidence.mjs <path...> [--json] [--quiet]
 *   node scripts/p3/check-privacy-evidence.mjs --self-test
 *
 * Exit codes: 0 PASS (evidence was actually checked and clean),
 *             1 FINDINGS (unmasked PII/forbidden field, unparseable evidence,
 *               or no checkable evidence at all),
 *             2 usage/preflight error (missing input, unknown flag).
 *
 * This is build/test tooling: no database, no network, no new dependency and
 * no import of production code. Findings never echo the matched value; the
 * report only names the rule and location so the scanner cannot leak PII.
 */
import { spawnSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

/** Absolute path of this script, used by self-test CLI checks. */
export const SCRIPT_PATH = fileURLToPath(import.meta.url);
const INVOKED_DIRECTLY =
  process.argv[1] !== undefined &&
  import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;

export const EXIT_PASS = 0;
export const EXIT_FINDINGS = 1;
export const EXIT_USAGE = 2;

const MAX_FILE_BYTES = 10 * 1024 * 1024;
const MAX_FINDINGS = 200;
const BINARY_EXTENSIONS = new Set([
  '.png',
  '.jpg',
  '.jpeg',
  '.webp',
  '.gif',
  '.pdf',
  '.zip',
  '.gz',
  '.tgz',
  '.bin',
  '.zip',
  '.woff',
  '.woff2',
]);
const JSON_EXTENSIONS = new Set(['.json']);
const JSONL_EXTENSIONS = new Set(['.jsonl', '.ndjson']);
const CSV_EXTENSIONS = new Set(['.csv']);

// ---------------------------------------------------------------------------
// Masks
// ---------------------------------------------------------------------------

const MASK_PATTERNS = [
  /^\[?\s*redacted\s*\]?$/i,
  /^<\s*redacted\s*>$/i,
  /^\*+$/,
  /^\*+\d{1,4}$/,
  /^\+?\d{0,4}\*{2,}\d{0,4}$/,
  /^[A-Za-z]\*{2,}[A-Za-z]?$/,
  /^[A-Za-z0-9._%+-]*\*{2,}[A-Za-z0-9._%+-]*@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$/,
  /^[A-Za-z0-9._%+-]+\*{2,}[A-Za-z0-9._%+-]*$/,
];

/**
 * A value is masked only when it is empty, a placeholder, or a dedicated mask
 * expression. Raw contact values (`0900000123`, `Synthetic Person`,
 * `a@b.test`) are never treated as masked.
 */
export function isMasked(value) {
  if (value === null || value === undefined) return true;
  if (typeof value !== 'string') return false;
  const text = value.trim();
  if (text === '') return true;
  return MASK_PATTERNS.some((pattern) => pattern.test(text));
}

// ---------------------------------------------------------------------------
// Detection rules
// ---------------------------------------------------------------------------

export const PII_RULES = Object.freeze([
  Object.freeze({
    id: 'raw-vn-phone',
    label: 'raw Vietnamese phone number',
    // Mobile 0[35789]xxxxxxxx, landline 02xxxxxxxxx, or +84 forms. Boundaries
    // exclude runs inside UUIDs, hashes and longer identifiers.
    pattern:
      /(?<![0-9A-Za-z-])(?:\+84[35789]\d{8}|\+842\d{9}|0[35789]\d{8}|02\d{9})(?![0-9A-Za-z-])/g,
  }),
  Object.freeze({
    id: 'raw-email',
    label: 'raw email address',
    pattern:
      /(?<![A-Za-z0-9._%*+-])[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}(?![A-Za-z0-9.-])/g,
  }),
  Object.freeze({
    id: 'raw-jwt',
    label: 'JWT-like access token',
    pattern:
      /(?<![A-Za-z0-9_-])eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}(?![A-Za-z0-9_-])/g,
  }),
  Object.freeze({
    id: 'raw-aws-access-key',
    label: 'AWS access key id',
    pattern: /(?<![A-Z0-9])AKIA[0-9A-Z]{16}(?![A-Z0-9])/g,
  }),
  Object.freeze({
    id: 'evidence-object-key',
    label: 'private evidence object key',
    // Private object layout: inventory-workflows/<warehouse>/<ref>/<actor>/<sha>.<ext>
    pattern:
      /(?:inventory-workflows|claim-evidence|receipt-evidence|return-evidence)\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\/[0-9a-f-]{36}\/[0-9a-f-]{36}\/[0-9a-fA-F]{16,}(?:\.(?:png|jpe?g|webp|pdf))?/g,
  }),
]);

const EVIDENCE_KEY_RE =
  /^(objectkey|evidencekey|evidenceobjectkey|s3objectkey|storagekey)$/;
const DIRECT_SENSITIVE_KEY_RE =
  /^(phone|phonenumber|mobile|email|fullname|otp|otpcode|rawotp|token|accesstoken|refreshtoken|rawtoken|invitetoken|apitoken|apikey|apisecret|clientsecret|webhooksecret|secret|password|passwordhash|signature)$/;
const CONTACT_KEY_RE =
  /(?:recipient|pickup|shipping|delivery|contact|customer|buyer|consignee|seller)(?:name|fullname|phone|phonenumber|mobile|address|email)$/;

function normalizeKey(key) {
  return String(key)
    .replace(/[^A-Za-z0-9]/g, '')
    .toLowerCase();
}

/**
 * Classify a JSON/CSV key path. Returns `raw-contact-field`,
 * `raw-sensitive-field`, `evidence-object-key` or null.
 */
export function sensitiveKeyKind(segments) {
  const normalized = segments.map(normalizeKey).filter(Boolean);
  if (normalized.length === 0) return null;
  const last = normalized[normalized.length - 1];
  const joined = normalized.join('');
  if (EVIDENCE_KEY_RE.test(last)) return 'evidence-object-key';
  if (DIRECT_SENSITIVE_KEY_RE.test(last)) return 'raw-sensitive-field';
  if (CONTACT_KEY_RE.test(joined)) return 'raw-contact-field';
  return null;
}

function createContext() {
  return { findings: [], seen: new Set(), values: 0 };
}

function addFinding(ctx, finding) {
  if (ctx.findings.length >= MAX_FINDINGS) return;
  const key = `${finding.source}|${finding.rule}|${finding.path}`;
  if (ctx.seen.has(key)) return;
  ctx.seen.add(key);
  ctx.findings.push(finding);
}

function finish(ctx) {
  return { findings: ctx.findings, checkedValues: ctx.values };
}

function matchesRule(pattern, text) {
  return text.match(pattern) !== null;
}

function scanPlainString(text, source, at, ctx) {
  if (typeof text !== 'string' || text.length === 0) return;
  for (const rule of PII_RULES) {
    if (matchesRule(rule.pattern, text))
      addFinding(ctx, {
        source,
        rule: rule.id,
        path: at,
        detail: `${rule.label} detected (matched value withheld)`,
      });
  }
}

function safeDecode(value) {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

function isPresignedParam(key) {
  const normalized = key.toLowerCase();
  return normalized.startsWith('x-amz-') || normalized.startsWith('x-goog-');
}

function scanUrl(text, source, at, ctx) {
  let url;
  try {
    url = new URL(text);
  } catch {
    return false;
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return false;
  scanPlainString(safeDecode(url.hostname), source, `${at} host`, ctx);
  scanPlainString(safeDecode(url.pathname), source, `${at} path`, ctx);
  for (const [key, value] of url.searchParams.entries()) {
    // Presigned S3/MinIO query parameters are the approved private delivery
    // channel. Their values are credentials by design and are not echoed.
    if (isPresignedParam(key)) continue;
    const decoded = safeDecode(value);
    scanPlainString(decoded, source, `${at} query.${key}`, ctx);
    const kind = sensitiveKeyKind([key]);
    if (kind !== null && !isMasked(decoded))
      addFinding(ctx, {
        source,
        rule: kind,
        path: `${at} query.${key}`,
        detail: 'raw sensitive query value present (value withheld)',
      });
  }
  return true;
}

function scanStringValue(text, source, at, ctx) {
  const trimmed = text.trim();
  // A URL is scanned through its parsed parts so approved presigned S3/MinIO
  // parameters (which are credentials by design) are not misreported as raw
  // secrets; PII in the path or non-presigned query is still detected.
  if (/^https?:\/\/\S+$/i.test(trimmed) && scanUrl(trimmed, source, at, ctx))
    return;
  scanPlainString(text, source, at, ctx);
}

const KEY_VALUE_PATTERN =
  /(?<![\w.-])("?)([A-Za-z_][A-Za-z0-9_.-]{0,60})\1\s*[:=]\s*("(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|[^\s,;}&]+)/g;

function stripQuotes(value) {
  if (value.length >= 2) {
    const first = value[0];
    const last = value[value.length - 1];
    if ((first === '"' || first === "'") && first === last)
      return value.slice(1, -1);
  }
  return value;
}

function scanKeyValueText(text, source, at, ctx) {
  for (const match of text.matchAll(KEY_VALUE_PATTERN)) {
    const key = match[2] ?? '';
    const raw = match[3] ?? '';
    if (key === '') continue;
    const value = stripQuotes(raw);
    const kind = sensitiveKeyKind(key.split('.'));
    if (kind !== null && !isMasked(value))
      addFinding(ctx, {
        source,
        rule: kind,
        path: `${at} key ${key}`,
        detail: 'raw sensitive key value present (value withheld)',
      });
  }
}

/** Scan plain text / log lines. Exported for the node:test matrix. */
export function scanText(text, source = '<text>') {
  const ctx = createContext();
  const lines = String(text).split(/\r?\n/);
  lines.forEach((line, index) => {
    if (line.trim() === '') return;
    ctx.values += 1;
    const at = `line ${index + 1}`;
    scanStringValue(line, source, at, ctx);
    scanKeyValueText(line, source, at, ctx);
  });
  return finish(ctx);
}

function walkJson(value, source, segments, ctx, prefix = '') {
  if (value === null || value === undefined) return;
  const at = segments.length === 0 ? prefix || '<root>' : segments.join('.');
  if (typeof value === 'string') {
    ctx.values += 1;
    scanStringValue(value, source, at, ctx);
    const kind = sensitiveKeyKind(segments);
    if (kind !== null && !isMasked(value))
      addFinding(ctx, {
        source,
        rule: kind,
        path: at,
        detail: 'raw sensitive field present (value withheld)',
      });
    return;
  }
  if (typeof value === 'number' || typeof value === 'boolean') {
    ctx.values += 1;
    const kind = sensitiveKeyKind(segments);
    if (kind !== null)
      addFinding(ctx, {
        source,
        rule: kind,
        path: at,
        detail: 'non-string sensitive field present (value withheld)',
      });
    return;
  }
  if (Array.isArray(value)) {
    for (const item of value) walkJson(item, source, segments, ctx, prefix);
    return;
  }
  if (typeof value === 'object') {
    for (const [key, child] of Object.entries(value))
      walkJson(child, source, [...segments, key], ctx, prefix);
  }
}

/** Scan a JSON document. Exported for the node:test matrix. */
export function scanJson(text, source = '<json>') {
  const ctx = createContext();
  let value;
  try {
    value = JSON.parse(text);
  } catch {
    addFinding(ctx, {
      source,
      rule: 'unparseable-json',
      path: '<root>',
      detail:
        'declared JSON evidence could not be parsed; cannot prove it clean',
    });
    return finish(ctx);
  }
  walkJson(value, source, [], ctx);
  return finish(ctx);
}

/** Scan JSONL/NDJSON line by line; invalid lines are scanned as log text. */
export function scanJsonl(text, source = '<jsonl>') {
  const ctx = createContext();
  String(text)
    .split(/\r?\n/)
    .forEach((line, index) => {
      const trimmed = line.trim();
      if (trimmed === '') return;
      ctx.values += 1;
      const at = `line ${index + 1}`;
      try {
        walkJson(JSON.parse(trimmed), source, [], ctx, at);
      } catch {
        scanStringValue(trimmed, source, at, ctx);
        scanKeyValueText(trimmed, source, at, ctx);
      }
    });
  return finish(ctx);
}

/** Minimal RFC4180-style CSV parser (no dependency, quoted fields supported). */
export function parseCsv(text) {
  const rows = [];
  let row = [];
  let field = '';
  let quoted = false;
  const input = String(text);
  for (let index = 0; index < input.length; index++) {
    const char = input[index];
    if (quoted) {
      if (char === '"') {
        if (input[index + 1] === '"') {
          field += '"';
          index++;
        } else quoted = false;
      } else field += char;
      continue;
    }
    if (char === '"') quoted = true;
    else if (char === ',') {
      row.push(field);
      field = '';
    } else if (char === '\n') {
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
    } else if (char !== '\r') field += char;
  }
  if (field !== '' || row.length > 0) {
    row.push(field);
    rows.push(row);
  }
  return rows;
}

/** Scan CSV rows; a sensitive column header makes every cell mask-checked. */
export function scanCsv(text, source = '<csv>') {
  const ctx = createContext();
  const rows = parseCsv(text).filter((row) =>
    row.some((cell) => cell.trim() !== ''),
  );
  if (rows.length === 0) return finish(ctx);
  const header = rows[0] ?? [];
  for (let rowIndex = 1; rowIndex < rows.length; rowIndex++) {
    const row = rows[rowIndex] ?? [];
    row.forEach((cell, columnIndex) => {
      ctx.values += 1;
      const at = `row ${rowIndex + 1} column ${columnIndex + 1}`;
      scanStringValue(cell, source, at, ctx);
      const column = header[columnIndex] ?? '';
      const kind = sensitiveKeyKind(column.split('.'));
      if (kind !== null && !isMasked(cell))
        addFinding(ctx, {
          source,
          rule: kind,
          path: `${at} (${column})`,
          detail: 'raw sensitive CSV value present (value withheld)',
        });
    });
  }
  return finish(ctx);
}

// ---------------------------------------------------------------------------
// File / directory scanning
// ---------------------------------------------------------------------------

function isProbablyBinary(buffer) {
  const end = Math.min(buffer.length, 1024);
  for (let index = 0; index < end; index++)
    if (buffer[index] === 0) return true;
  return false;
}

function collectFiles(target, files) {
  const stat = statSync(target);
  if (stat.isDirectory()) {
    const entries = readdirSync(target, { withFileTypes: true }).sort(
      (left, right) => left.name.localeCompare(right.name),
    );
    for (const entry of entries) {
      if (entry.isSymbolicLink()) continue;
      collectFiles(path.join(target, entry.name), files);
    }
    return;
  }
  if (stat.isFile()) files.push(target);
}

function sourceLabel(file) {
  const relative = path.relative(process.cwd(), file);
  return relative === '' ? file : relative;
}

function scanFileContent(text, extension, source) {
  if (JSON_EXTENSIONS.has(extension)) return scanJson(text, source);
  if (JSONL_EXTENSIONS.has(extension)) return scanJsonl(text, source);
  if (CSV_EXTENSIONS.has(extension)) return scanCsv(text, source);
  return scanText(text, source);
}

/**
 * Scan every readable evidence file under the given file/directory inputs.
 * Throws a usage error when an input path does not exist.
 */
export function scanEvidence(inputs) {
  const ctx = createContext();
  let checkedSources = 0;
  let skippedFiles = 0;
  let checkedBytes = 0;
  const files = [];
  for (const input of inputs) {
    const resolved = path.resolve(input);
    if (!existsSync(resolved))
      throw new UsageError(`evidence path does not exist: ${input}`);
    collectFiles(resolved, files);
  }
  for (const file of files) {
    const extension = path.extname(file).toLowerCase();
    if (BINARY_EXTENSIONS.has(extension)) {
      skippedFiles += 1;
      continue;
    }
    const buffer = readFileSync(file);
    if (buffer.length > MAX_FILE_BYTES) {
      addFinding(ctx, {
        source: sourceLabel(file),
        rule: 'evidence-file-too-large',
        path: '<file>',
        detail: 'evidence file exceeds the scan limit; cannot prove it clean',
      });
      continue;
    }
    if (isProbablyBinary(buffer)) {
      skippedFiles += 1;
      continue;
    }
    const source = sourceLabel(file);
    checkedSources += 1;
    checkedBytes += buffer.length;
    const result = scanFileContent(buffer.toString('utf8'), extension, source);
    for (const finding of result.findings)
      addFinding(ctx, {
        ...finding,
        source: finding.source === '' ? source : finding.source,
      });
    ctx.values += result.checkedValues;
  }
  if (checkedSources === 0)
    addFinding(ctx, {
      source: '<inputs>',
      rule: 'no-evidence-checked',
      path: '<root>',
      detail:
        'no readable text evidence was supplied; an empty scan is a failure, never a pass',
    });
  else if (ctx.values === 0)
    addFinding(ctx, {
      source: '<inputs>',
      rule: 'no-evidence-checked',
      path: '<root>',
      detail:
        'evidence files were empty of checkable values; fail-closed because nothing was verified',
    });
  return {
    status: ctx.findings.length === 0 ? 'PASS' : 'FAIL',
    inputs: [...inputs],
    checkedSources,
    checkedValues: ctx.values,
    checkedBytes,
    skippedFiles,
    findings: ctx.findings,
  };
}

export class UsageError extends Error {
  constructor(message) {
    super(message);
    this.name = 'UsageError';
  }
}

// ---------------------------------------------------------------------------
// CLI
// ---------------------------------------------------------------------------

function printReport(report, options) {
  if (options.quiet) return;
  if (options.json) {
    console.log(JSON.stringify(report, null, 2));
    return;
  }
  for (const finding of report.findings)
    console.log(
      `FAIL  ${finding.rule}  ${finding.source}  ${finding.path}  ${finding.detail}`,
    );
  console.log(
    `P3 PRIVACY EVIDENCE: ${report.status} (${report.checkedSources} source(s), ${report.checkedValues} value(s) checked, ${report.skippedFiles} binary file(s) skipped, ${report.findings.length} finding(s))`,
  );
  if (options.inputs) console.log(`INFO  inputs: ${report.inputs.join(', ')}`);
}

function parseArgs(argv) {
  const inputs = [];
  const options = { json: false, quiet: false, selfTest: false, help: false };
  for (const value of argv) {
    if (value === '--json') options.json = true;
    else if (value === '--quiet') options.quiet = true;
    else if (value === '--self-test') options.selfTest = true;
    else if (value === '--help' || value === '-h') options.help = true;
    else if (value.startsWith('--'))
      throw new UsageError(`unknown flag: ${value}`);
    else inputs.push(value);
  }
  if (options.selfTest && inputs.length > 0)
    throw new UsageError('--self-test does not accept evidence inputs');
  if (!options.selfTest && !options.help && inputs.length === 0)
    throw new UsageError(
      'at least one evidence path (artifact directory, JSON, JSONL, log, CSV or signed URL list) is required',
    );
  return { inputs, options };
}

const UUID = '00000000-0000-4000-8000-000000000000';
const SELF_TEST_FILES = {
  'masked.json': JSON.stringify({
    items: [
      {
        id: UUID,
        orderId: UUID,
        name: 'S***',
        phone: '*******123',
        recipientPhone: '[redacted]',
      },
    ],
    meta: { requestId: '[redacted]' },
  }),
  'audit.log': `2026-11-13T00:00:00Z recall.exported lotId=${UUID} actorId=${UUID} rows=2`,
  'export.csv': `orderId,name,phone\n${UUID},S***,*******123\n`,
  'urls.txt': `https://private.example.test/evidence/${UUID}?X-Amz-Algorithm=AWS4-HMAC-SHA256&X-Amz-Expires=300&X-Amz-Signature=%5Bredacted%5D\n`,
};

const SELF_TEST_SCENARIOS = [
  { name: 'masked-artifact-bundle', kind: 'pass', files: SELF_TEST_FILES },
  {
    name: 'raw-json-contact',
    kind: 'fail',
    rule: 'raw-contact-field',
    files: {
      'response.json': JSON.stringify({
        recipientName: 'Synthetic Person',
        recipientPhone: '0900000123',
        recipientAddress: 'Synthetic private address',
      }),
    },
  },
  {
    name: 'raw-log-email',
    kind: 'fail',
    rule: 'raw-email',
    files: {
      'worker.log': '2026-11-13 email=synthetic.canary@example.test smtp ok',
    },
  },
  {
    name: 'otp-token-fields',
    kind: 'fail',
    rule: 'raw-sensitive-field',
    files: {
      'event.jsonl': JSON.stringify({
        event: 'otp.sent',
        otp: 123456,
        token: 'sk_live_abcdef123456',
      }),
    },
  },
  {
    name: 'raw-csv-contact',
    kind: 'fail',
    rule: 'raw-sensitive-field',
    files: {
      'affected.csv': `orderId,name,phone\n${UUID},Nguyen Van Canary,0900000123\n`,
    },
  },
  {
    name: 'raw-url-query',
    kind: 'fail',
    rule: 'raw-vn-phone',
    files: {
      'urls.txt': `https://private.example.test/evidence/${UUID}?phone=0900000123\n`,
    },
  },
  {
    name: 'leaked-object-key',
    kind: 'fail',
    rule: 'evidence-object-key',
    files: {
      'response.json': JSON.stringify({
        objectKey: `inventory-workflows/${UUID}/${UUID}/${UUID}/${'a'.repeat(64)}.png`,
      }),
    },
  },
  {
    name: 'nested-contact-object',
    kind: 'fail',
    rule: 'raw-contact-field',
    files: {
      'return.json': JSON.stringify({
        pickup: {
          name: 'Synthetic Pickup Person',
          phone: '0912345678',
          address: 'Synthetic pickup address',
        },
      }),
    },
  },
  {
    name: 'unparseable-json',
    kind: 'fail',
    rule: 'unparseable-json',
    files: { 'broken.json': '{"recipientPhone":' },
  },
  {
    name: 'empty-directory',
    kind: 'fail',
    rule: 'no-evidence-checked',
    files: {},
  },
];

function writeSelfTestFiles(directory, files) {
  mkdirSync(directory, { recursive: true });
  for (const [name, content] of Object.entries(files))
    writeFileSync(path.join(directory, name), content);
}

/** Run synthetic pass/fail fixtures and CLI exit-code checks. */
export function runSelfTest() {
  const root = mkdtempSync(path.join(os.tmpdir(), 'p3-privacy-self-test-'));
  const results = [];
  try {
    for (const scenario of SELF_TEST_SCENARIOS) {
      const directory = path.join(root, scenario.name);
      writeSelfTestFiles(directory, scenario.files);
      const report = scanEvidence([directory]);
      const failed = report.findings.length > 0;
      const behaviourOk = scenario.kind === 'fail' ? failed : !failed;
      const ruleOk =
        scenario.kind === 'fail' && scenario.rule !== undefined
          ? report.findings.some((finding) => finding.rule === scenario.rule)
          : true;
      results.push({
        name: scenario.name,
        ok: behaviourOk && ruleOk,
        detail:
          behaviourOk && ruleOk
            ? 'ok'
            : `expected ${scenario.kind}${scenario.rule ? `/${scenario.rule}` : ''}, got ${
                failed
                  ? `findings:${report.findings.map((finding) => finding.rule).join(',')}`
                  : 'no findings'
              }`,
      });
    }
    const passDirectory = path.join(root, 'masked-artifact-bundle');
    const failDirectory = path.join(root, 'raw-json-contact');
    const emptyDirectory = path.join(root, 'empty-directory');
    const cliChecks = [
      { name: 'cli-pass-exit-0', args: [passDirectory], expected: EXIT_PASS },
      {
        name: 'cli-fail-exit-1',
        args: [failDirectory],
        expected: EXIT_FINDINGS,
      },
      {
        name: 'cli-empty-exit-1',
        args: [emptyDirectory],
        expected: EXIT_FINDINGS,
      },
      {
        name: 'cli-missing-exit-2',
        args: [path.join(root, 'missing-evidence')],
        expected: EXIT_USAGE,
      },
      { name: 'cli-usage-exit-2', args: [], expected: EXIT_USAGE },
    ];
    for (const check of cliChecks) {
      const result = spawnSync(
        process.execPath,
        [SCRIPT_PATH, ...check.args, '--quiet'],
        { encoding: 'utf8' },
      );
      results.push({
        name: check.name,
        ok: result.status === check.expected,
        detail:
          result.status === check.expected
            ? 'ok'
            : `expected exit ${check.expected}, got ${String(result.status)}`,
      });
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
  const failures = results.filter((result) => !result.ok);
  for (const result of results)
    console.log(
      `${result.ok ? 'PASS' : 'FAIL'}  self-test ${result.name}  ${result.detail}`,
    );
  return { ok: failures.length === 0, results, failures };
}

function main(argv) {
  let parsed;
  try {
    parsed = parseArgs(argv);
  } catch (error) {
    console.error(`P3 PRIVACY EVIDENCE: USAGE ERROR — ${error.message}`);
    process.exitCode = EXIT_USAGE;
    return;
  }
  if (parsed.options.help) {
    console.log(
      'Usage: node scripts/p3/check-privacy-evidence.mjs <path...> [--json] [--quiet] | --self-test',
    );
    return;
  }
  if (parsed.options.selfTest) {
    const result = runSelfTest();
    console.log(
      `\nP3 PRIVACY EVIDENCE SELF-TEST: ${result.ok ? 'PASS' : 'FAIL'} (${result.results.length} scenarios)`,
    );
    process.exitCode = result.ok ? EXIT_PASS : EXIT_FINDINGS;
    return;
  }
  let report;
  try {
    report = scanEvidence(parsed.inputs);
  } catch (error) {
    if (!(error instanceof UsageError)) throw error;
    console.error(`P3 PRIVACY EVIDENCE: USAGE ERROR — ${error.message}`);
    process.exitCode = EXIT_USAGE;
    return;
  }
  printReport(report, parsed.options);
  process.exitCode = report.status === 'PASS' ? EXIT_PASS : EXIT_FINDINGS;
}

if (INVOKED_DIRECTLY)
  try {
    main(process.argv.slice(2));
  } catch (error) {
    console.error(`P3 PRIVACY EVIDENCE: ERROR ${error.stack ?? error.message}`);
    process.exitCode = EXIT_FINDINGS;
  }
