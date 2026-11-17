#!/usr/bin/env node
/** C04 gate — Google session login, auto-link and pending staff activation. */
import { execFileSync } from 'node:child_process';
import path from 'node:path';

import {
  BACKEND_ROOT,
  GOOGLE_OAUTH_BACKEND_ROOT,
  enforceGoogleOAuthGuardrails,
} from './guardrail-google-oauth.mjs';

const featureDir = path.join(
  GOOGLE_OAUTH_BACKEND_ROOT,
  'features/google-session-login',
);

enforceGoogleOAuthGuardrails({
  pkgId: 'C04',
  featureDirs: [featureDir],
  indexFile: path.join(featureDir, 'index.ts'),
  requiredExports: [
    'GoogleSessionLoginController',
    'GoogleSessionLoginService',
    'C04_CONTROLLERS',
    'C04_PROVIDERS',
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
    'test/google-oauth/google-session-login.spec.ts',
  ],
  { cwd: BACKEND_ROOT, stdio: 'inherit' },
);

console.log(
  '✅ [C04] Google session login, auto-link and pending activation verified.',
);
