#!/usr/bin/env node
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { enforceGuardrails } from './guardrail-mobile-inbound.mjs';

const toolsDir = path.dirname(fileURLToPath(import.meta.url));
const mobileRoot = path.resolve(toolsDir, '../../smartchain_mobile');
const featureDir = path.join(mobileRoot, 'lib/features/asn_scanner');

enforceGuardrails({
  pkgId: 'C07',
  featureDir,
  language: 'dart',
  requiredExports: [
    'C07_FEATURE_NAME',
    'AsnScannerScreen',
    'AsnScannerController',
  ],
});

const screenPath = path.join(featureDir, 'asn_scanner_screen.dart');
const screenSource = fs.readFileSync(screenPath, 'utf8');

assert.ok(
  screenSource.includes('Không tìm thấy phiếu gửi hàng'),
  'C07 screen must show the exact ASN-not-found message.',
);
assert.ok(
  screenSource.includes('Bắt đầu kiểm hàng'),
  'C07 screen must expose the start-inspection action.',
);
assert.ok(
  screenSource.includes('MobileScanner(') &&
    screenSource.includes('BarcodeCapture') &&
    screenSource.includes('lookupCode'),
  'C07 screen must implement the MobileScanner 5.x detection flow.',
);

const forbiddenCreateActions = ['createAsn', 'tạo phiếu nhận'];
const featureFiles = fs
  .readdirSync(featureDir, { withFileTypes: true })
  .filter((entry) => entry.isFile() && entry.name.endsWith('.dart'));

for (const entry of featureFiles) {
  const source = fs.readFileSync(path.join(featureDir, entry.name), 'utf8');
  for (const forbidden of forbiddenCreateActions) {
    assert.ok(
      !source.includes(forbidden),
      `C07 must not create an ASN/receipt (found "${forbidden}" in ${entry.name}).`,
    );
  }
}

console.log(
  '✅ [C07] Static checks passed: exports, exact ASN-not-found copy, start-inspection action, no create action.',
);

const flutterProbe = spawnSync('flutter', ['--version'], {
  encoding: 'utf8',
});

if (flutterProbe.error || flutterProbe.status !== 0) {
  console.log(
    '⚠️ [C07] Flutter SDK not found — static checks only; test/asn_scanner_test.dart NOT executed.',
  );
  process.exit(0);
}

const flutterTest = spawnSync(
  'flutter',
  ['test', 'test/asn_scanner_test.dart'],
  {
    cwd: mobileRoot,
    stdio: 'inherit',
  },
);

if (flutterTest.status !== 0) {
  console.error('❌ [C07] flutter test failed for test/asn_scanner_test.dart');
  process.exit(flutterTest.status ?? 1);
}

console.log('✅ [C07] ASN scanner lookup & inspection start verified.');
