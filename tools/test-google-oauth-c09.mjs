#!/usr/bin/env node
/**
 * C09 gate — Google onboarding step (no password fields, business details).
 */
import { execFileSync } from 'node:child_process';
import path from 'node:path';

import {
  FRONTEND_ROOT,
  GOOGLE_OAUTH_FRONTEND_ROOT,
  enforceGoogleOAuthGuardrails,
} from './guardrail-google-oauth.mjs';
import { runFrontendSpec } from './lib/run-frontend-spec.mjs';

const pkg = path.join(
  GOOGLE_OAUTH_FRONTEND_ROOT,
  'features/google-onboarding-step',
);

enforceGoogleOAuthGuardrails({
  pkgId: 'C09',
  featureDirs: [pkg],
  indexFile: path.join(pkg, 'index.ts'),
  requiredExports: ['C09_COMPONENTS', 'C09_HOOKS'],
});

execFileSync('npx', ['tsc', '--noEmit'], {
  cwd: FRONTEND_ROOT,
  stdio: 'inherit',
});

runFrontendSpec('tests/google-oauth/google-onboarding-step.spec.tsx');

console.log('✅ [C09] verified.');
