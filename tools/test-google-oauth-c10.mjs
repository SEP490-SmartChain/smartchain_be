#!/usr/bin/env node
/**
 * C10 gate — Google profile link card (linked/unlinked states, conflicts).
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
  'features/google-profile-link',
);

enforceGoogleOAuthGuardrails({
  pkgId: 'C10',
  featureDirs: [pkg],
  indexFile: path.join(pkg, 'index.ts'),
  requiredExports: ['C10_COMPONENTS', 'C10_HOOKS'],
});

execFileSync('npx', ['tsc', '--noEmit'], {
  cwd: FRONTEND_ROOT,
  stdio: 'inherit',
});

runFrontendSpec('tests/google-oauth/google-profile-link.spec.tsx');

console.log('✅ [C10] verified.');
