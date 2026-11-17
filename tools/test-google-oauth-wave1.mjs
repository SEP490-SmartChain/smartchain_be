#!/usr/bin/env node
/**
 * Wave 1 gate (C01) — backend shared contracts, schema and migration.
 *
 * Steps: file inventory → TypeScript → canonical contract spec → guardrails →
 * freeze the shared-contract manifest consumed by every later package gate.
 */
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import path from 'node:path';

import {
  BACKEND_ROOT,
  GOOGLE_OAUTH_BACKEND_ROOT,
  assertFrozenContracts,
  enforceGoogleOAuthGuardrails,
  writeManifest,
} from './guardrail-google-oauth.mjs';

const sharedDir = path.join(GOOGLE_OAUTH_BACKEND_ROOT, 'shared');
const requiredFiles = [
  path.join(sharedDir, 'entities.ts'),
  path.join(sharedDir, 'in-memory-persistence.ts'),
  path.join(sharedDir, 'test-fixtures.ts'),
  path.join(sharedDir, 'index.ts'),
  path.join(
    BACKEND_ROOT,
    'packages/db/prisma/migrations/20261115214500_add_user_google_sub/migration.sql',
  ),
  path.join(
    BACKEND_ROOT,
    'packages/iam/test/google-oauth/shared-contracts.spec.ts',
  ),
];

const missing = requiredFiles.filter((file) => !existsSync(file));
if (missing.length > 0) {
  console.error(`❌ [C01] Missing Wave 1 artifacts:\n${missing.join('\n')}`);
  process.exit(1);
}

const schema = execFileSync(
  'grep',
  [
    '-c',
    'google_sub',
    path.join(BACKEND_ROOT, 'packages/db/prisma/schema.prisma'),
  ],
  { encoding: 'utf8' },
).trim();
if (Number(schema) < 1) {
  console.error('❌ [C01] schema.prisma is missing the google_sub column.');
  process.exit(1);
}

execFileSync(
  'npx',
  ['tsc', '--noEmit', '-p', 'packages/iam/tsconfig.lib.json'],
  { cwd: BACKEND_ROOT, stdio: 'inherit' },
);

execFileSync(
  'npx',
  [
    'jest',
    '--config',
    'packages/iam/jest.config.cts',
    '--runInBand',
    '--coverage=false',
    'test/google-oauth/shared-contracts.spec.ts',
  ],
  { cwd: BACKEND_ROOT, stdio: 'inherit' },
);

enforceGoogleOAuthGuardrails({
  pkgId: 'C01',
  featureDirs: [sharedDir],
  indexFile: path.join(sharedDir, 'index.ts'),
  requiredExports: [
    'COLLECTIONS',
    'CollectionMap',
    'ContentPersistence',
    'VerifiedGoogleIdentity',
    'GoogleOAuthDomainError',
    'createTestApp',
    'makeCanonicalVerifiedGoogleIdentity',
    'makeCanonicalPlatformUser',
    'seedCanonicalGoogleAuthScenario',
  ],
  skipSharedManifest: true,
});

writeManifest();
assertFrozenContracts();

console.log(
  '✅ [C01] Backend shared contracts, google_sub migration and guardrails verified.',
);
