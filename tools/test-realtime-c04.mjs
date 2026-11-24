#!/usr/bin/env node
/**
 * C04 gate — backend realtime SSE stream (controller, service, guardrails & Jest suite).
 */
import { execFileSync } from 'node:child_process';
import path from 'node:path';

import {
  BACKEND_ROOT,
  REALTIME_BE_ROOT,
  enforceRealtimeGuardrails,
} from './guardrail-realtime-notifications.mjs';

const featureDir = path.join(REALTIME_BE_ROOT, 'features/realtime-stream');

enforceRealtimeGuardrails({
  pkgId: 'C04',
  featureDirs: [featureDir],
  indexFile: path.join(featureDir, 'index.ts'),
  requiredExports: [
    'RealtimeStreamService',
    'RealtimeStreamController',
    'C04_CONTROLLERS',
    'C04_PROVIDERS',
  ],
});

execFileSync(
  'npx',
  ['tsc', '--noEmit', '-p', 'packages/fanout/tsconfig.lib.json'],
  { cwd: BACKEND_ROOT, stdio: 'inherit' },
);

execFileSync(
  'npx',
  [
    'jest',
    '--config',
    'packages/fanout/jest.config.cts',
    '--runInBand',
    '--coverage=false',
    'test/realtime-notifications/realtime-stream.spec.ts',
  ],
  { cwd: BACKEND_ROOT, stdio: 'inherit' },
);

console.log('✅ [C04] Realtime SSE stream verified.');
