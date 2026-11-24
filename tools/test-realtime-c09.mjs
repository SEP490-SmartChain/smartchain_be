#!/usr/bin/env node
/**
 * Wave 2 gate (C09) — FE Commercial Live Sync (Zero-Reload SignNow & SePay UX).
 */
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import path from 'node:path';

import {
  FRONTEND_ROOT,
  REALTIME_FE_ROOT,
  enforceRealtimeGuardrails,
} from './guardrail-realtime-notifications.mjs';
import { runFrontendSpec } from './lib/run-frontend-spec.mjs';

const pkg = path.join(REALTIME_FE_ROOT, 'features/commercial-live-sync');
const specPath = 'tests/realtime-notifications/commercial-live-sync.spec.tsx';

const requiredFiles = [
  path.join(pkg, 'commercialLiveReducer.ts'),
  path.join(pkg, 'useCommercialLiveSync.ts'),
  path.join(pkg, 'LivePaymentSuccessBanner.tsx'),
  path.join(pkg, 'index.ts'),
  path.join(FRONTEND_ROOT, specPath),
];

const missing = requiredFiles.filter((file) => !existsSync(file));
if (missing.length > 0) {
  console.error(
    `❌ [C09] Missing Wave 2 C09 artifacts:\n${missing.join('\n')}`,
  );
  process.exit(1);
}

enforceRealtimeGuardrails({
  pkgId: 'C09',
  featureDirs: [pkg],
  indexFile: path.join(pkg, 'index.ts'),
  requiredExports: [
    'C09_COMPONENTS',
    'C09_HOOKS',
    'LivePaymentSuccessBanner',
    'useCommercialLiveSync',
    'reduceCommercialLiveState',
    'INITIAL_COMMERCIAL_LIVE_STATE',
  ],
});

execFileSync('npx', ['tsc', '--noEmit'], {
  cwd: FRONTEND_ROOT,
  stdio: 'inherit',
});

runFrontendSpec(specPath);

console.log('✅ [C09] FE Commercial Live Sync verified.');
