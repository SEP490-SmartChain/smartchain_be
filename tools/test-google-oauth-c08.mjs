#!/usr/bin/env node
/**
 * C08 gate — Google login flow (session, onboarding hand-off, workspace branch).
 */
import { execFileSync } from 'node:child_process';
import path from 'node:path';

import {
  FRONTEND_ROOT,
  GOOGLE_OAUTH_FRONTEND_ROOT,
  enforceGoogleOAuthGuardrails,
} from './guardrail-google-oauth.mjs';
import { runFrontendSpec } from './lib/run-frontend-spec.mjs';

const pkg = path.join(GOOGLE_OAUTH_FRONTEND_ROOT, 'features/google-login-flow');

enforceGoogleOAuthGuardrails({
  pkgId: 'C08',
  featureDirs: [pkg],
  indexFile: path.join(pkg, 'index.ts'),
  requiredExports: ['C08_COMPONENTS', 'C08_HOOKS'],
});

execFileSync('npx', ['tsc', '--noEmit'], {
  cwd: FRONTEND_ROOT,
  stdio: 'inherit',
});

runFrontendSpec('tests/google-oauth/google-login-flow.spec.tsx');

console.log('✅ [C08] verified.');
