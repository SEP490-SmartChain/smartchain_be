#!/usr/bin/env node
/**
 * C07 gate — Google sign-in button (GIS loader hook + accessible control).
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
  'features/google-sign-in-button',
);

enforceGoogleOAuthGuardrails({
  pkgId: 'C07',
  featureDirs: [pkg],
  indexFile: path.join(pkg, 'index.ts'),
  requiredExports: ['C07_COMPONENTS', 'C07_HOOKS'],
});

execFileSync('npx', ['tsc', '--noEmit'], {
  cwd: FRONTEND_ROOT,
  stdio: 'inherit',
});

runFrontendSpec('tests/google-oauth/google-sign-in-button.spec.tsx');

console.log('✅ [C07] verified.');
