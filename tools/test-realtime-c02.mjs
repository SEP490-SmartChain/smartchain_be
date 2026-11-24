#!/usr/bin/env node
/**
 * Wave 1 gate (C02) — FE & Mobile shared contracts + combined Wave 1 freeze.
 */
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import path from 'node:path';

import {
  FRONTEND_ROOT,
  MOBILE_ROOT,
  REALTIME_FE_ROOT,
  REALTIME_MOBILE_ROOT,
  enforceRealtimeGuardrails,
  writeManifest,
} from './guardrail-realtime-notifications.mjs';
import { runFrontendSpec } from './lib/run-frontend-spec.mjs';

const feSharedDir = path.join(REALTIME_FE_ROOT, 'shared');
const mobileSharedFile = path.join(
  REALTIME_MOBILE_ROOT,
  'shared/realtime_notification_contracts.dart',
);

const requiredFiles = [
  path.join(feSharedDir, 'contracts.ts'),
  path.join(feSharedDir, 'test-fixtures.ts'),
  path.join(feSharedDir, 'index.ts'),
  path.join(
    FRONTEND_ROOT,
    'tests/realtime-notifications/shared-contracts.spec.ts',
  ),
  mobileSharedFile,
];

const missing = requiredFiles.filter((file) => !existsSync(file));
if (missing.length > 0) {
  console.error(
    `❌ [C02] Missing Wave 1 C02 artifacts:\n${missing.join('\n')}`,
  );
  process.exit(1);
}

execFileSync('npx', ['tsc', '--noEmit'], {
  cwd: FRONTEND_ROOT,
  stdio: 'inherit',
});

runFrontendSpec('tests/realtime-notifications/shared-contracts.spec.ts');

execFileSync(
  'flutter',
  [
    'analyze',
    'lib/features/realtime_notifications/shared/realtime_notification_contracts.dart',
  ],
  { cwd: MOBILE_ROOT, stdio: 'inherit' },
);

enforceRealtimeGuardrails({
  pkgId: 'C02',
  featureDirs: [feSharedDir, mobileSharedFile],
  indexFile: path.join(feSharedDir, 'index.ts'),
  requiredExports: [
    'REALTIME_API_PATHS',
    'REALTIME_SYNC_AREAS',
    'REALTIME_TOPICS',
    'InAppNotificationDto',
    'RealtimeClientPort',
    'SseEnvelope',
    'FakeRealtimeNotificationClient',
    'makeNotificationDto',
    'makeCommercialPaymentPostedEvent',
    'makeCommercialServiceActivatedEvent',
    'makeCommercialContractSignedEvent',
  ],
});

writeManifest();

console.log('✅ [C02] FE & Mobile shared contracts verified and frozen.');
