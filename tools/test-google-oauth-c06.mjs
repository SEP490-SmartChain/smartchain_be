#!/usr/bin/env node
/** C06 gate — authenticated Google account linking. */
import { execFileSync } from 'node:child_process';
import path from 'node:path';

import {
  BACKEND_ROOT,
  GOOGLE_OAUTH_BACKEND_ROOT,
  enforceGoogleOAuthGuardrails,
} from './guardrail-google-oauth.mjs';

const featureDir = path.join(
  GOOGLE_OAUTH_BACKEND_ROOT,
  'features/google-account-linking',
);

enforceGoogleOAuthGuardrails({
  pkgId: 'C06',
  featureDirs: [featureDir],
  indexFile: path.join(featureDir, 'index.ts'),
  requiredExports: [
    'GoogleAccountLinkingController',
    'GoogleAccountLinkingService',
    'C06_CONTROLLERS',
    'C06_PROVIDERS',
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
    'test/google-oauth/google-account-linking.spec.ts',
  ],
  { cwd: BACKEND_ROOT, stdio: 'inherit' },
);

console.log('✅ [C06] Google account linking verified.');
