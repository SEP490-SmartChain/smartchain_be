#!/usr/bin/env node
import { execSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { enforceGuardrails } from './guardrail-mobile-inbound.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

enforceGuardrails({
  pkgId: 'C04',
  featureDir: path.join(
    root,
    'packages/inventory/src/lib/mobile-inbound/features/video-evidence',
  ),
  requiredExports: [
    'VideoEvidenceController',
    'VideoEvidenceService',
    'C04_CONTROLLERS',
    'C04_PROVIDERS',
  ],
});

execSync(
  'npx jest --config packages/inventory/jest.config.cts --runInBand --coverage=false test/mobile-inbound/video-evidence.test.ts',
  { cwd: root, stdio: 'inherit' },
);

console.log('✅ [C04] Mobile video evidence presign, confirm & list verified.');
