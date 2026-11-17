#!/usr/bin/env node
import { execSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { enforceGuardrails } from './guardrail-mobile-inbound.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const mobileRoot = path.resolve(root, '../smartchain_mobile');
const featureDir = path.join(mobileRoot, 'lib/features/video_recorder');

enforceGuardrails({
  pkgId: 'C08',
  featureDir,
  language: 'dart',
  requiredExports: [
    'C08_FEATURE_NAME',
    'VideoRecorderCard',
    'VideoEvidenceController',
  ],
});

const source = fs
  .readdirSync(featureDir)
  .filter((name) => name.endsWith('.dart'))
  .map((name) => fs.readFileSync(path.join(featureDir, name), 'utf8'))
  .join('\n');

const requiredSnippets = [
  'Video bằng chứng mở kiện',
  'sha256',
  'presignSessionVideo',
  'confirmSessionVideo',
];

for (const snippet of requiredSnippets) {
  if (!source.includes(snippet)) {
    console.error(
      `❌ [C08] GUARDRAIL FAILED: source is missing required snippet '${snippet}'`,
    );
    process.exit(1);
  }
}

let flutterAvailable = false;
try {
  execSync('flutter --version', { stdio: 'ignore' });
  flutterAvailable = true;
} catch {
  flutterAvailable = false;
}

if (!flutterAvailable) {
  console.log(
    '⚠️ [C08] Flutter SDK not found — static checks only; test/video_recorder_test.dart NOT executed.',
  );
  console.log(
    '✅ [C08] Static checks passed: camera card, SHA-256, presigned upload & verified evidence wiring.',
  );
  process.exit(0);
}

execSync('flutter test test/video_recorder_test.dart', {
  cwd: mobileRoot,
  stdio: 'inherit',
});

console.log(
  '✅ [C08] Video recorder SHA-256, presigned upload & verified evidence verified.',
);
