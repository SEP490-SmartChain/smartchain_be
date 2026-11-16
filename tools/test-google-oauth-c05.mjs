#!/usr/bin/env node
/** C05 gate — Google business onboarding registration and auto-login. */
import { execFileSync } from 'node:child_process';
import path from 'node:path';

import {
  BACKEND_ROOT,
  GOOGLE_OAUTH_BACKEND_ROOT,
  enforceGoogleOAuthGuardrails,
} from './guardrail-google-oauth.mjs';

const featureDir = path.join(
  GOOGLE_OAUTH_BACKEND_ROOT,
  'features/google-business-onboarding',
);

enforceGoogleOAuthGuardrails({
  pkgId: 'C05',
  featureDirs: [featureDir],
  indexFile: path.join(featureDir, 'index.ts'),
  requiredExports: [
    'GoogleBusinessOnboardingController',
    'GoogleBusinessOnboardingService',
    'C05_CONTROLLERS',
    'C05_PROVIDERS',
  ],
});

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
    'test/google-oauth/google-business-onboarding.spec.ts',
  ],
  { cwd: BACKEND_ROOT, stdio: 'inherit' },
);

console.log('✅ [C05] Google business onboarding verified.');
