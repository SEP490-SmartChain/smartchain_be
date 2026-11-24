#!/usr/bin/env node
/**
 * Wave 4 (C12) Cross-Package E2E Gate across smartchain_be, smartchain_fe, and smartchain_mobile.
 *
 * Enforces:
 *  1. Guardrails with allowRootWiring: true (frozen Wave 1 shared manifest, coexistence
 *     byte-identity for mobile-inbound and google-oauth, authorized Wave 4 root wiring only,
 *     zero `any`, zero `@ts-ignore` / `@ts-expect-error`).
 *  2. All 7 BE realtime Jest specs in packages/fanout/test/realtime-notifications/.
 *  3. All 5 FE realtime specs (C02, C07, C08, C09, C11).
 *  4. Mobile realtime notification test suite (C10).
 */
import { execFileSync } from 'node:child_process';

import {
  BACKEND_ROOT,
  MOBILE_ROOT,
  REALTIME_BE_ROOT,
  REALTIME_FE_ROOT,
  REALTIME_MOBILE_ROOT,
  enforceRealtimeGuardrails,
} from './guardrail-realtime-notifications.mjs';
import { runFrontendSpec } from './lib/run-frontend-spec.mjs';

enforceRealtimeGuardrails({
  pkgId: 'C12-E2E',
  featureDirs: [REALTIME_BE_ROOT, REALTIME_FE_ROOT, REALTIME_MOBILE_ROOT],
  allowRootWiring: true,
  allowSiblingFeatureImports: true,
});

execFileSync(
  'npx',
  [
    'jest',
    '--config',
    'packages/fanout/jest.config.cts',
    '--runInBand',
    '--coverage=false',
    'test/realtime-notifications',
  ],
  { cwd: BACKEND_ROOT, stdio: 'inherit' },
);

const FE_REALTIME_SPECS = [
  'tests/realtime-notifications/shared-contracts.spec.ts',
  'tests/realtime-notifications/realtime-engine.spec.ts',
  'tests/realtime-notifications/notification-bell.spec.tsx',
  'tests/realtime-notifications/commercial-live-sync.spec.tsx',
  'tests/realtime-notifications/runtime-client.spec.ts',
];

for (const spec of FE_REALTIME_SPECS) {
  runFrontendSpec(spec);
}

execFileSync(
  'flutter',
  ['test', 'test/realtime_notifications/realtime_notifications_test.dart'],
  { cwd: MOBILE_ROOT, stdio: 'inherit' },
);

console.log(
  '✅ [C12-E2E] Cross-Package Realtime Notifications E2E Gate passed.',
);
