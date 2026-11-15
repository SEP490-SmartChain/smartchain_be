/**
 * Unit/contract tests for the P3 privacy evidence scanner.
 * Run: node --test scripts/p3/check-privacy-evidence.test.mjs
 *
 * No database, Docker or network. Every fixture is synthetic; the matrix
 * covers masked pass-through, raw PII/forbidden-field failures, format
 * parsing (JSON/JSONL/log/CSV/signed URL), fail-closed empty evidence and the
 * CLI exit codes used by the C10 verification commands.
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import {
  EXIT_FINDINGS,
  EXIT_PASS,
  EXIT_USAGE,
  SCRIPT_PATH,
  isMasked,
  scanCsv,
  scanEvidence,
  scanJson,
  scanJsonl,
  scanText,
} from './check-privacy-evidence.mjs';

const REPO_ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../..',
);
const UUID_A = '11111111-1111-4111-8111-111111111111';
const UUID_B = '22222222-2222-4222-8222-222222222222';
const UUID_C = '33333333-3333-4333-8333-333333333333';
const RAW_PHONE = '0900000123';
const RAW_EMAIL = 'synthetic.canary@example.test';
const RAW_NAME = 'Synthetic Canary Person';
const EVIDENCE_KEY = `inventory-workflows/${UUID_A}/${UUID_B}/${UUID_C}/${'a'.repeat(64)}.png`;

function evidenceDir(t, files) {
  const directory = mkdtempSync(path.join(os.tmpdir(), 'p3-privacy-test-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  for (const [name, content] of Object.entries(files)) {
    const full = path.join(directory, name);
    mkdirSync(path.dirname(full), { recursive: true });
    writeFileSync(full, content);
  }
  return directory;
}

function runCli(args) {
  const result = spawnSync(process.execPath, [SCRIPT_PATH, ...args], {
    encoding: 'utf8',
    cwd: REPO_ROOT,
  });
  return {
    status: result.status,
    stdout: result.stdout ?? '',
    stderr: result.stderr ?? '',
  };
}

function rulesOf(report) {
  return report.findings.map((finding) => finding.rule);
}

test('valid masks are accepted and raw values are never mistaken for masks', () => {
  for (const masked of [
    'S***',
    '*******123',
    '***123',
    '[redacted]',
    '<redacted>',
    'REDACTED',
    'a***@example.test',
  ])
    assert.equal(isMasked(masked), true, `${masked} must be accepted`);
  for (const raw of [
    RAW_PHONE,
    RAW_EMAIL,
    RAW_NAME,
    'Synthetic private address',
    `S*** ${RAW_PHONE}`,
  ])
    assert.equal(isMasked(raw), false, `${raw} must not be treated as masked`);
});

test('masked artifact bundle passes across JSON, log, CSV and signed URL list', (t) => {
  const directory = evidenceDir(t, {
    'response.json': JSON.stringify({
      items: [
        {
          id: UUID_A,
          orderId: UUID_B,
          name: 'S***',
          phone: '*******123',
          recipientPhone: '[redacted]',
        },
      ],
      meta: { requestId: '[redacted]' },
    }),
    'audit.log': `2026-11-13T00:00:00Z recall.exported lotId=${UUID_A} actorId=${UUID_B} rows=2`,
    'export.csv': `orderId,name,phone\n${UUID_A},S***,*******123\n`,
    'urls.txt': `https://private.example.test/evidence/${UUID_A}?X-Amz-Algorithm=AWS4-HMAC-SHA256&X-Amz-Expires=300&X-Amz-Signature=%5Bredacted%5D\n`,
  });

  const report = scanEvidence([directory]);

  assert.equal(report.status, 'PASS');
  assert.deepEqual(report.findings, []);
  assert.equal(report.checkedSources, 4);
  assert.ok(report.checkedValues > 0);
});

test('raw recipient phone in JSON fails and the report withholds the value', (t) => {
  const directory = evidenceDir(t, {
    'affected.json': JSON.stringify({
      items: [{ orderId: UUID_A, recipientPhone: RAW_PHONE }],
    }),
  });

  const report = scanEvidence([directory]);

  assert.equal(report.status, 'FAIL');
  assert.ok(rulesOf(report).includes('raw-vn-phone'));
  assert.ok(rulesOf(report).includes('raw-contact-field'));
  assert.ok(
    !JSON.stringify(report).includes(RAW_PHONE),
    'report must not echo PII',
  );
});

test('raw email in worker log fails with raw-email rule', () => {
  const report = scanText(
    `2026-11-13T00:00:00Z worker email=${RAW_EMAIL} smtp=accepted`,
  );

  assert.ok(rulesOf(report).includes('raw-email'));
  assert.ok(!JSON.stringify(report).includes(RAW_EMAIL));
});

test('raw recipient name/address and nested pickup contact fail without phone pattern', () => {
  const flat = scanJson(
    JSON.stringify({
      recipientName: RAW_NAME,
      recipientAddress: 'Synthetic private address',
    }),
  );
  const nested = scanJson(
    JSON.stringify({
      pickup: {
        name: 'Synthetic Pickup Person',
        address: 'Synthetic pickup address',
      },
    }),
  );

  assert.ok(rulesOf(flat).includes('raw-contact-field'));
  assert.ok(rulesOf(nested).includes('raw-contact-field'));
});

test('OTP, token and secret fields fail while redacted values pass', () => {
  const leaked = scanJsonl(
    [
      JSON.stringify({ event: 'otp.sent', otp: 123456 }),
      JSON.stringify({
        event: 'session.created',
        accessToken: 'sk_live_abcdef123456',
      }),
      JSON.stringify({ event: 'webhook.signed', secret: 'whsec_abcdef123456' }),
    ].join('\n'),
  );
  const redacted = scanJsonl(
    JSON.stringify({ event: 'otp.sent', otp: '[redacted]', token: '***' }),
  );

  assert.ok(rulesOf(leaked).includes('raw-sensitive-field'));
  assert.equal(leaked.findings.length >= 3, true);
  assert.deepEqual(redacted.findings, []);
});

test('evidence object keys leak in public JSON or text and fail', () => {
  const response = scanJson(JSON.stringify({ objectKey: EVIDENCE_KEY }));
  const text = scanText(`stored at ${EVIDENCE_KEY} and returned to the client`);

  assert.ok(rulesOf(response).includes('evidence-object-key'));
  assert.ok(rulesOf(text).includes('evidence-object-key'));
});

test('signed URL list flags raw PII queries but allows presigned parameters', () => {
  const leaked = scanText(
    `https://private.example.test/evidence/${UUID_A}?phone=${RAW_PHONE}`,
  );
  const presigned = scanText(
    `https://private.example.test/evidence/${UUID_A}?X-Amz-Algorithm=AWS4-HMAC-SHA256&X-Amz-Credential=AKIAIOSFODNN7EXAMPLE%2F20261113&X-Amz-Expires=300&X-Amz-Signature=deadbeef`,
  );

  assert.ok(rulesOf(leaked).includes('raw-vn-phone'));
  assert.ok(rulesOf(leaked).includes('raw-sensitive-field'));
  assert.deepEqual(presigned.findings, []);
});

test('CSV sensitive column fails with raw cell and passes with masked cell', () => {
  const leaked = scanCsv(
    `orderId,name,phone\n${UUID_A},Synthetic Canary Person,${RAW_PHONE}\n`,
  );
  const masked = scanCsv(`orderId,name,phone\n${UUID_A},S***,*******123\n`);

  assert.ok(rulesOf(leaked).includes('raw-sensitive-field'));
  assert.ok(rulesOf(leaked).includes('raw-vn-phone'));
  assert.deepEqual(masked.findings, []);
});

test('JSONL is scanned line by line and invalid lines still receive text rules', () => {
  const report = scanJsonl(
    [
      JSON.stringify({ orderId: UUID_A, phone: '*******123' }),
      JSON.stringify({ orderId: UUID_B, phone: RAW_PHONE }),
      `not-json recipientPhone=${RAW_PHONE}`,
    ].join('\n'),
  );

  assert.ok(rulesOf(report).includes('raw-sensitive-field'));
  assert.ok(rulesOf(report).includes('raw-vn-phone'));
  assert.ok(report.checkedValues >= 3);
});

test('empty evidence directory and empty files fail closed', (t) => {
  const emptyDirectory = evidenceDir(t, {});
  const emptyFiles = evidenceDir(t, {
    'empty.json': '{}',
    'empty.log': '\n\n',
  });

  const directoryReport = scanEvidence([emptyDirectory]);
  const fileReport = scanEvidence([emptyFiles]);

  assert.ok(rulesOf(directoryReport).includes('no-evidence-checked'));
  assert.ok(rulesOf(fileReport).includes('no-evidence-checked'));
});

test('unparseable declared JSON fails closed instead of silently passing', () => {
  const report = scanJson('{"recipientPhone":');

  assert.ok(rulesOf(report).includes('unparseable-json'));
  assert.equal(report.checkedValues, 0);
});

test('phone/email detection rejects raw values and ignores UUID/hash noise', () => {
  const uuidOnly = scanText(
    `id=${UUID_A} operation=${UUID_B} sha256=${'b'.repeat(64)}`,
  );
  const phones = scanText('hotline 0900000123 and +84912345678 are both raw');
  const emails = scanText('contact nguoi.nhan+canary@example.test now');
  const maskedEmail = scanText('contact n***@example.test now');

  assert.deepEqual(uuidOnly.findings, []);
  assert.ok(rulesOf(phones).includes('raw-vn-phone'));
  assert.ok(rulesOf(emails).includes('raw-email'));
  assert.deepEqual(maskedEmail.findings, []);
});

test('CLI exit codes: pass 0, findings 1, empty/missing evidence fail closed', (t) => {
  const passDirectory = evidenceDir(t, {
    'response.json': JSON.stringify({
      items: [{ name: 'S***', phone: '***123' }],
    }),
  });
  const failDirectory = evidenceDir(t, {
    'response.json': JSON.stringify({ recipientPhone: RAW_PHONE }),
  });
  const emptyDirectory = evidenceDir(t, {});

  const pass = runCli([passDirectory, '--quiet']);
  const fail = runCli([failDirectory, '--quiet']);
  const empty = runCli([emptyDirectory, '--quiet']);
  const missing = runCli([
    path.join(passDirectory, 'does-not-exist'),
    '--quiet',
  ]);
  const usage = runCli(['--quiet']);

  assert.equal(pass.status, EXIT_PASS);
  assert.equal(fail.status, EXIT_FINDINGS);
  assert.equal(empty.status, EXIT_FINDINGS);
  assert.equal(missing.status, EXIT_USAGE);
  assert.equal(usage.status, EXIT_USAGE);
});

test('CLI JSON report is machine-readable and sanitized', (t) => {
  const directory = evidenceDir(t, {
    'response.json': JSON.stringify({ recipientPhone: RAW_PHONE }),
  });

  const result = runCli([directory, '--json']);
  const report = JSON.parse(result.stdout);

  assert.equal(result.status, EXIT_FINDINGS);
  assert.equal(report.status, 'FAIL');
  assert.ok(report.findings.length > 0);
  assert.ok(!result.stdout.includes(RAW_PHONE));
});

test('scanner self-test fixtures pass', () => {
  const result = runCli(['--self-test']);

  assert.equal(result.status, EXIT_PASS);
  assert.match(result.stdout, /P3 PRIVACY EVIDENCE SELF-TEST: PASS/);
});
