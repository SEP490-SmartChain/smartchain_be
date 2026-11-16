#!/usr/bin/env node
/**
 * Wave 4 / C12 gate — integration, route precedence, additive i18n and the
 * cross-package Google OAuth regression.
 *
 * Runs:
 *  1. guardrails (frozen contracts, mobile-inbound coexistence, protected root
 *     files except the six Wave-4 integration targets)
 *  2. backend + frontend typecheck and lint for the touched scope
 *  3. every backend Google OAuth spec (shared, C03–C06, runtime, E2E)
 *  4. every frontend Google OAuth spec through the Vite SSR runner
 */
import { execFileSync } from 'node:child_process';
import path from 'node:path';

import {
  BACKEND_ROOT,
  FRONTEND_ROOT,
  GOOGLE_OAUTH_BACKEND_ROOT,
  GOOGLE_OAUTH_FRONTEND_ROOT,
  enforceGoogleOAuthGuardrails,
} from './guardrail-google-oauth.mjs';
import { runFrontendSpec } from './lib/run-frontend-spec.mjs';

enforceGoogleOAuthGuardrails({
  pkgId: 'C12',
  featureDirs: [],
  allowRootWiring: true,
});

execFileSync(
  'npx',
  ['tsc', '--noEmit', '-p', 'packages/iam/tsconfig.lib.json'],
  { cwd: BACKEND_ROOT, stdio: 'inherit' },
);
execFileSync('npx', ['tsc', '--noEmit', '-p', 'apps/api/tsconfig.app.json'], {
  cwd: BACKEND_ROOT,
  stdio: 'inherit',
});
execFileSync('npx', ['tsc', '--noEmit'], {
  cwd: FRONTEND_ROOT,
  stdio: 'inherit',
});

execFileSync(
  'npx',
  [
    'eslint',
    'packages/iam/src/lib/google-oauth',
    'packages/iam/src/lib/iam.module.ts',
    'packages/iam/test/google-oauth',
  ],
  { cwd: BACKEND_ROOT, stdio: 'inherit' },
);
execFileSync(
  'npx',
  [
    'eslint',
    'src/features/google-oauth',
    'src/features/auth/components/LoginForm.tsx',
    'src/features/auth/components/RegisterBusinessForm.tsx',
  ],
  { cwd: FRONTEND_ROOT, stdio: 'inherit' },
);

execFileSync(
  'npx',
  [
    'jest',
    '--config',
    'packages/iam/jest.config.cts',
    '--runInBand',
    '--coverage=false',
    'test/google-oauth',
    'src/lib/adapters/password-hasher.spec.ts',
  ],
  { cwd: BACKEND_ROOT, stdio: 'inherit' },
);

for (const spec of [
  'tests/google-oauth/shared-contracts.spec.ts',
  'tests/google-oauth/google-sign-in-button.spec.tsx',
  'tests/google-oauth/google-login-flow.spec.tsx',
  'tests/google-oauth/google-onboarding-step.spec.tsx',
  'tests/google-oauth/google-profile-link.spec.tsx',
  'tests/google-oauth/http-google-oauth.client.spec.ts',
]) {
  runFrontendSpec(spec);
}

const featureRoot = path.relative(
  BACKEND_ROOT,
  path.join(GOOGLE_OAUTH_BACKEND_ROOT, 'features'),
);
const frontendRoot = path.relative(
  FRONTEND_ROOT,
  path.join(GOOGLE_OAUTH_FRONTEND_ROOT, 'features'),
);
console.log(
  `✅ [C12] Google OAuth integrated: ${featureRoot} ↔ ${frontendRoot}`,
);
console.log(
  '✅ [C12] Route precedence, orca_refresh cookie, additive i18n and 3 E2E scenarios verified.',
);
