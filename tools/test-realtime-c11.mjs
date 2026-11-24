#!/usr/bin/env node
/**
 * Wave 3 gate (C11) — BE runtime (Prisma RLS, Redis Pub/Sub, Outbox Relay) + FE HTTP/SSE client.
 */
import { execFileSync } from 'node:child_process';
import path from 'node:path';

import {
  BACKEND_ROOT,
  FRONTEND_ROOT,
  REALTIME_BE_ROOT,
  REALTIME_FE_ROOT,
  enforceRealtimeGuardrails,
} from './guardrail-realtime-notifications.mjs';
import { runFrontendSpec } from './lib/run-frontend-spec.mjs';

const beRuntimeDir = path.join(REALTIME_BE_ROOT, 'runtime');
const feRuntimeDir = path.join(REALTIME_FE_ROOT, 'runtime');

enforceRealtimeGuardrails({
  pkgId: 'C11-BE',
  featureDirs: [beRuntimeDir],
  indexFile: path.join(beRuntimeDir, 'index.ts'),
  allowSiblingFeatureImports: true,
  requiredExports: [
    'PrismaRealtimeNotificationPersistence',
    'RealtimeRlsContextInterceptor',
    'RedisRealtimeEventBusAdapter',
    'OutboxRealtimeRelayService',
    'RealtimeNotificationsModule',
    'RealtimeNotificationsWorkerModule',
  ],
});

enforceRealtimeGuardrails({
  pkgId: 'C11-FE',
  featureDirs: [feRuntimeDir],
  indexFile: path.join(feRuntimeDir, 'index.ts'),
  allowSiblingFeatureImports: true,
  requiredExports: [
    'HttpRealtimeNotificationClient',
    'httpRealtimeNotificationClient',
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
    'test/realtime-notifications/runtime-realtime.spec.ts',
  ],
  { cwd: BACKEND_ROOT, stdio: 'inherit' },
);

execFileSync('npx', ['tsc', '--noEmit'], {
  cwd: FRONTEND_ROOT,
  stdio: 'inherit',
});

runFrontendSpec('tests/realtime-notifications/runtime-client.spec.ts');

console.log(
  '✅ [C11] Runtime adapters, Prisma RLS, Redis Pub/Sub and Outbox Relay verified.',
);
