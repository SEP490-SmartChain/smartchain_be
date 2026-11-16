#!/usr/bin/env node
/**
 * Wave 1 gate (C02) — frontend shared contracts, Zod schemas and fixtures.
 *
 * Runs the FE type contract spec through Vite SSR, enforces the guardrails and
 * extends the frozen manifest with the frontend shared contract hashes.
 */
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import path from 'node:path';

import {
  FRONTEND_ROOT,
  GOOGLE_OAUTH_FRONTEND_ROOT,
  enforceGoogleOAuthGuardrails,
  writeManifest,
} from './guardrail-google-oauth.mjs';
import { runFrontendSpec } from './lib/run-frontend-spec.mjs';

const sharedDir = path.join(GOOGLE_OAUTH_FRONTEND_ROOT, 'shared');
const requiredFiles = [
  path.join(sharedDir, 'contracts.ts'),
  path.join(sharedDir, 'schemas.ts'),
  path.join(sharedDir, 'test-fixtures.ts'),
  path.join(sharedDir, 'index.ts'),
  path.join(FRONTEND_ROOT, 'tests/google-oauth/shared-contracts.spec.ts'),
];

const missing = requiredFiles.filter((file) => !existsSync(file));
if (missing.length > 0) {
  console.error(`❌ [C02] Missing Wave 1 artifacts:\n${missing.join('\n')}`);
  process.exit(1);
}

execFileSync('npx', ['tsc', '--noEmit'], {
  cwd: FRONTEND_ROOT,
  stdio: 'inherit',
});

runFrontendSpec('tests/google-oauth/shared-contracts.spec.ts');

enforceGoogleOAuthGuardrails({
  pkgId: 'C02',
  featureDirs: [sharedDir],
  indexFile: path.join(sharedDir, 'index.ts'),
  requiredExports: [
    'GoogleOAuthApiPort',
    'GoogleLoginResponseDto',
    'googleOnboardingRegisterSchema',
    'FakeGoogleOAuthApiClient',
  ],
});

writeManifest();

console.log('✅ [C02] Frontend contracts, Zod schemas and fixtures verified.');
