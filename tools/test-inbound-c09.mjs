#!/usr/bin/env node
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { enforceGuardrails } from './guardrail-mobile-inbound.mjs';

/**
 * Gate C09 (Mobile `inspection_count`).
 * - Guardrail: no raw `dynamic`, index.dart exports required symbols.
 * - Source asserts: Vietnamese copy + read-only declaredQty invariant.
 * - If the Flutter SDK is available, run the feature unit test.
 */
const toolsDir = path.dirname(fileURLToPath(import.meta.url));
const workspaceRoot = path.resolve(toolsDir, '..', '..');
const mobileRoot = path.join(workspaceRoot, 'smartchain_mobile');
const featureDir = path.join(mobileRoot, 'lib', 'features', 'inspection_count');

enforceGuardrails({
  pkgId: 'C09',
  featureDir,
  language: 'dart',
  requiredExports: [
    'C09_FEATURE_NAME',
    'InspectionCountScreen',
    'InspectionCountController',
  ],
});

const dartSources = fs
  .readdirSync(featureDir)
  .filter((name) => name.endsWith('.dart'))
  .map((name) => ({
    name,
    content: fs.readFileSync(path.join(featureDir, name), 'utf8'),
  }));

if (dartSources.length === 0) {
  console.error(`❌ [C09] No Dart sources found in ${featureDir}`);
  process.exit(1);
}

const combined = dartSources.map((file) => file.content).join('\n');
const requiredCopy = [
  'Thiếu',
  'Đủ và đúng',
  'Có sai lệch',
  'Xác nhận kiểm đếm',
];
for (const phrase of requiredCopy) {
  if (!combined.includes(phrase)) {
    console.error(`❌ [C09] Missing required UI copy: "${phrase}"`);
    process.exit(1);
  }
}

// declaredQty is immutable in the session: only reads, never assignments.
const declaredAssignment = /\bdeclaredQty\s*=(?!=)/;
for (const file of dartSources) {
  if (declaredAssignment.test(file.content)) {
    console.error(
      `❌ [C09] declaredQty must stay read-only, found assignment in ${file.name}`,
    );
    process.exit(1);
  }
}

const flutterCheck = spawnSync('flutter', ['--version'], { encoding: 'utf8' });
const flutterAvailable =
  flutterCheck.status === 0 &&
  !flutterCheck.error &&
  flutterCheck.stdout.trim() !== '';

if (!flutterAvailable) {
  console.log(
    '⚠️ [C09] Flutter SDK not found — static checks only; test/inspection_count_test.dart NOT executed.',
  );
  console.log('✅ [C09] Static guardrails & source assertions passed.');
  process.exit(0);
}

const testRun = spawnSync(
  'flutter',
  ['test', 'test/inspection_count_test.dart'],
  {
    cwd: mobileRoot,
    stdio: 'inherit',
  },
);

if (testRun.status !== 0) {
  console.error(
    '❌ [C09] flutter test test/inspection_count_test.dart failed.',
  );
  process.exit(testRun.status === null ? 1 : testRun.status);
}

console.log(
  '✅ [C09] Inspection count controller & screen verified (guardrails + flutter test).',
);
