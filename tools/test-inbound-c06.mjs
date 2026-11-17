#!/usr/bin/env node
import { execSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { enforceGuardrails } from './guardrail-mobile-inbound.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

enforceGuardrails({
  pkgId: 'C06',
  featureDir: path.join(
    root,
    'packages/inventory/src/lib/mobile-inbound/features/qr-putaway',
  ),
  requiredExports: [
    'QrPutawayController',
    'QrPutawayService',
    'C06_CONTROLLERS',
    'C06_PROVIDERS',
  ],
});

execSync(
  'npx jest --config packages/inventory/jest.config.cts --runInBand --coverage=false test/mobile-inbound/qr-putaway.test.ts',
  { cwd: root, stdio: 'inherit' },
);

console.log('✅ [C06] QR bin lookup & direct putaway confirmation verified.');
