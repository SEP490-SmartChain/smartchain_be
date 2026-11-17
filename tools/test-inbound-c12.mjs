#!/usr/bin/env node
import { execSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

execSync(
  'npx jest --config apps/api/jest.config.cts --runInBand --coverage=false apps/api/src/app/inventory/mobile-inbound.controller.spec.ts',
  { cwd: root, stdio: 'inherit' },
);
execSync('node tools/test-inbound-e2e.mjs', { cwd: root, stdio: 'inherit' });

console.log(
  '✅ [C12] API boundary, AppModule/route contract and cross-package E2E verified.',
);
