#!/usr/bin/env node
import { execSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { enforceGuardrails } from './guardrail-mobile-inbound.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

enforceGuardrails({
  pkgId: 'C05',
  featureDir: path.join(
    root,
    'packages/inventory/src/lib/mobile-inbound/features/count-discrepancy',
  ),
  requiredExports: [
    'CountDiscrepancyController',
    'CountDiscrepancyService',
    'C05_CONTROLLERS',
    'C05_PROVIDERS',
  ],
});

execSync(
  'npx jest --config packages/inventory/jest.config.cts --runInBand --coverage=false test/mobile-inbound/count-discrepancy.test.ts',
  { cwd: root, stdio: 'inherit' },
);

console.log(
  '✅ [C05] Multi-line count, discrepancy and seller alert verified.',
);
