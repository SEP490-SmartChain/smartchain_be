#!/usr/bin/env node
/** C03 gate — Backend Notification Center controller, service & DTOs. */
import { execFileSync } from 'node:child_process';
import path from 'node:path';

import {
  BACKEND_ROOT,
  REALTIME_BE_ROOT,
  enforceRealtimeGuardrails,
} from './guardrail-realtime-notifications.mjs';

const featureDir = path.join(REALTIME_BE_ROOT, 'features/notification-center');

enforceRealtimeGuardrails({
  pkgId: 'C03',
  featureDirs: [featureDir],
  indexFile: path.join(featureDir, 'index.ts'),
  requiredExports: [
    'NotificationCenterController',
    'NotificationCenterService',
    'C03_CONTROLLERS',
    'C03_PROVIDERS',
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
    'test/realtime-notifications/notification-center.spec.ts',
  ],
  { cwd: BACKEND_ROOT, stdio: 'inherit' },
);

console.log('✅ [C03] Backend Notification Center verified.');
