#!/usr/bin/env node
/** C11 gate — Prisma RLS persistence, real Google token verifier, JWT onboarding
 * token, JWT session minter and the frontend HTTP client. */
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

const backendRuntime = path.join(GOOGLE_OAUTH_BACKEND_ROOT, 'runtime');
const frontendRuntime = path.join(GOOGLE_OAUTH_FRONTEND_ROOT, 'runtime');

enforceGoogleOAuthGuardrails({
  pkgId: 'C11',
  featureDirs: [backendRuntime, frontendRuntime],
  indexFile: path.join(backendRuntime, 'index.ts'),
  requiredExports: [
    'PrismaGoogleOAuthPersistence',
    'GoogleIdTokenVerifierAdapter',
    'JwtGoogleOnboardingTokenAdapter',
    'JwtGoogleSessionMinter',
    'GoogleTenantSuspensionCheck',
  ],
});

execFileSync(
  'npx',
  ['tsc', '--noEmit', '-p', 'packages/iam/tsconfig.lib.json'],
  { cwd: BACKEND_ROOT, stdio: 'inherit' },
);

execFileSync('npx', ['tsc', '--noEmit'], {
  cwd: FRONTEND_ROOT,
  stdio: 'inherit',
});

execFileSync(
  'npx',
  [
    'jest',
    '--config',
    'packages/iam/jest.config.cts',
    '--runInBand',
    '--coverage=false',
    'test/google-oauth/runtime-adapters.spec.ts',
  ],
  { cwd: BACKEND_ROOT, stdio: 'inherit' },
);

runFrontendSpec('tests/google-oauth/http-google-oauth.client.spec.ts');

console.log(
  '✅ [C11] Runtime adapters (RLS persistence, Google verifier, JWT, HTTP client) verified.',
);
