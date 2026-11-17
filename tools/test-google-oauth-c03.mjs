#!/usr/bin/env node
/** C03 gate — Google ID token verification & public OAuth config. */
import { execFileSync } from 'node:child_process';
import path from 'node:path';

import {
  BACKEND_ROOT,
  GOOGLE_OAUTH_BACKEND_ROOT,
  enforceGoogleOAuthGuardrails,
} from './guardrail-google-oauth.mjs';

const featureDir = path.join(
  GOOGLE_OAUTH_BACKEND_ROOT,
  'features/google-token-auth',
);

enforceGoogleOAuthGuardrails({
  pkgId: 'C03',
  featureDirs: [featureDir],
  indexFile: path.join(featureDir, 'index.ts'),
  requiredExports: [
    'GoogleTokenAuthController',
    'GoogleTokenAuthService',
    'C03_CONTROLLERS',
    'C03_PROVIDERS',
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
    'test/google-oauth/google-token-auth.spec.ts',
  ],
  { cwd: BACKEND_ROOT, stdio: 'inherit' },
);

console.log('✅ [C03] Google token auth & public config verified.');
