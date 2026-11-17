#!/usr/bin/env node
import { execSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { enforceGuardrails } from './guardrail-mobile-inbound.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

enforceGuardrails({
  pkgId: 'C03',
  featureDir: path.join(
    root,
    'packages/inventory/src/lib/mobile-inbound/features/asn-lookup',
  ),
  requiredExports: [
    'AsnLookupController',
    'AsnLookupService',
    'C03_CONTROLLERS',
    'C03_PROVIDERS',
  ],
});

execSync(
  'npx jest --config packages/inventory/jest.config.cts --runInBand --coverage=false test/mobile-inbound/asn-lookup.test.ts',
  { cwd: root, stdio: 'inherit' },
);

console.log('✅ [C03] ASN lookup & inspection session verified.');
