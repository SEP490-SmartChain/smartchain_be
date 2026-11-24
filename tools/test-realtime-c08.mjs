#!/usr/bin/env node
/**
 * Wave 2 gate (C08) — FE Notification Bell & Toast.
 */
import { execFileSync } from 'node:child_process';
import path from 'node:path';

import {
  FRONTEND_ROOT,
  REALTIME_FE_ROOT,
  enforceRealtimeGuardrails,
} from './guardrail-realtime-notifications.mjs';
import { runFrontendSpec } from './lib/run-frontend-spec.mjs';

const pkg = path.join(REALTIME_FE_ROOT, 'features/notification-bell');

enforceRealtimeGuardrails({
  pkgId: 'C08',
  featureDirs: [pkg],
  indexFile: path.join(pkg, 'index.ts'),
  requiredExports: [
    'C08_COMPONENTS',
    'NotificationBellPopover',
    'presentRealtimeToast',
    'formatNotificationText',
  ],
});

execFileSync('npx', ['tsc', '--noEmit'], {
  cwd: FRONTEND_ROOT,
  stdio: 'inherit',
});

runFrontendSpec('tests/realtime-notifications/notification-bell.spec.tsx');

console.log('✅ [C08] FE Notification Bell & Toast verified.');
