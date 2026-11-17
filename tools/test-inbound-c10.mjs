#!/usr/bin/env node
import { execSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { enforceGuardrails } from './guardrail-mobile-inbound.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const workspaceRoot = path.resolve(here, '..', '..');
const mobileRoot = path.join(workspaceRoot, 'smartchain_mobile');
const featureDir = path.join(mobileRoot, 'lib/features/bin_putaway');

enforceGuardrails({
  pkgId: 'C10',
  featureDir,
  language: 'dart',
  requiredExports: [
    'C10_FEATURE_NAME',
    'BinPutawayScreen',
    'BinPutawayController',
  ],
});

const requiredMarkers = [
  'Xác nhận cất hàng',
  'Sai lệch / Chờ người gửi xác nhận',
  'Đã gửi thông báo cho người gửi',
  'SELLABLE',
];

const sources = fs
  .readdirSync(featureDir)
  .filter((file) => file.endsWith('.dart'))
  .map((file) => fs.readFileSync(path.join(featureDir, file), 'utf8'))
  .join('\n');

for (const marker of requiredMarkers) {
  if (!sources.includes(marker)) {
    console.error(
      `❌ [C10] GUARDRAIL FAILED: Missing required UI copy '${marker}' in ${featureDir}`,
    );
    process.exit(1);
  }
}

console.log(
  '✅ [C10] Static checks passed: exports, forbidden escape hatches and UI copy verified.',
);

let flutterAvailable = true;
try {
  execSync('flutter --version', { stdio: 'ignore' });
} catch {
  flutterAvailable = false;
}

if (!flutterAvailable) {
  console.log(
    '⚠️ [C10] Flutter SDK not found — static checks only; test/bin_putaway_test.dart NOT executed.',
  );
  process.exit(0);
}

execSync('flutter test test/bin_putaway_test.dart', {
  cwd: mobileRoot,
  stdio: 'inherit',
});

console.log('✅ [C10] Bin putaway QR lookup & putaway confirmation verified.');
