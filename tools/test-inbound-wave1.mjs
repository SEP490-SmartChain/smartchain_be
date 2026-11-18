#!/usr/bin/env node
import assert from 'node:assert/strict';
import { execSync } from 'node:child_process';
import fs from 'node:fs';

const beSharedDir =
  '/Users/vtafi/Project/University/smartchain_be/packages/inventory/src/lib/mobile-inbound/shared';
const mobileSharedDir =
  '/Users/vtafi/Project/University/smartchain_mobile/lib/shared';

// 1. Check files exist
for (const file of [
  `${beSharedDir}/entities.ts`,
  `${beSharedDir}/in-memory-persistence.ts`,
  `${beSharedDir}/test-fixtures.ts`,
  `${beSharedDir}/index.ts`,
  `${mobileSharedDir}/contracts.dart`,
  `${mobileSharedDir}/test_fixtures.dart`,
  `${mobileSharedDir}/index.dart`,
  '/Users/vtafi/Project/University/smartchain_mobile/pubspec.yaml',
  '/Users/vtafi/Project/University/smartchain_mobile/ios/Runner/Info.plist',
]) {
  assert.ok(fs.existsSync(file), `Missing Wave 1 artifact: ${file}`);
}

// 2. Check no 'any' in BE shared contracts or 'dynamic' in Dart shared contracts
const tsAny = execSync(
  `grep -rnE "(:\\s*any\\b|\\bas\\s+any\\b|Record<string,\\s*any>)" "${beSharedDir}" || true`,
  { encoding: 'utf8' },
);
assert.equal(tsAny.trim(), '', `Unexpected 'any' in ${beSharedDir}:\n${tsAny}`);

const dartDynamic = execSync(
  `grep -rnE "\\bdynamic\\b" "${mobileSharedDir}" || true`,
  { encoding: 'utf8' },
);
assert.equal(
  dartDynamic.trim(),
  '',
  `Unexpected 'dynamic' in ${mobileSharedDir}:\n${dartDynamic}`,
);

// 3. Run TypeScript compiler check on Wave 1 contracts
execSync('npx tsc --noEmit -p packages/inventory/tsconfig.lib.json', {
  cwd: '/Users/vtafi/Project/University/smartchain_be',
  stdio: 'inherit',
});

console.log('✅ [Wave 1 Gate 1] C01 & C02 compiler-locked contracts verified!');
