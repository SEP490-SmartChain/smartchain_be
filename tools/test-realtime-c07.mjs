#!/usr/bin/env node
/**
 * Wave 2 gate (C07) — FE Realtime Engine (SSE parser, FetchSseClient, store & hooks).
 */
import { execFileSync } from 'node:child_process';
import path from 'node:path';

import {
  FRONTEND_ROOT,
  REALTIME_FE_ROOT,
  enforceRealtimeGuardrails,
} from './guardrail-realtime-notifications.mjs';
import { runFrontendSpec } from './lib/run-frontend-spec.mjs';

const pkg = path.join(REALTIME_FE_ROOT, 'features/realtime-engine');

enforceRealtimeGuardrails({
  pkgId: 'C07',
  featureDirs: [pkg],
  indexFile: path.join(pkg, 'index.ts'),
  requiredExports: [
    'C07_STORES',
    'C07_HOOKS',
    'useNotificationStore',
    'useRealtimeConnection',
    'useRealtimeSync',
    'createFetchSseStream',
    'createSseFrameParser',
  ],
});

execFileSync('npx', ['tsc', '--noEmit'], {
  cwd: FRONTEND_ROOT,
  stdio: 'inherit',
});

runFrontendSpec('tests/realtime-notifications/realtime-engine.spec.ts');

console.log('✅ [C07] FE Realtime Engine verified.');
