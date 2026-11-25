#!/usr/bin/env node
/**
 * Wave 2 gate (C05) — BE Ops Event Mapper (Flows 1, 2, 3, 6, 7).
 */
import { execFileSync } from 'node:child_process';
import path from 'node:path';

import {
  BACKEND_ROOT,
  REALTIME_BE_ROOT,
  assertNoAny,
  enforceRealtimeGuardrails,
} from './guardrail-realtime-notifications.mjs';

const featureDir = path.join(REALTIME_BE_ROOT, 'features/ops-event-mapper');
const specFile = path.join(
  BACKEND_ROOT,
  'packages/fanout/test/realtime-notifications/ops-event-mapper.spec.ts',
);

enforceRealtimeGuardrails({
  pkgId: 'C05',
  featureDirs: [featureDir],
  indexFile: path.join(featureDir, 'index.ts'),
  requiredExports: ['OpsEventMapperService', 'C05_PROVIDERS'],
});
assertNoAny([specFile]);

execFileSync(
  'npx',
  ['tsc', '--noEmit', '-p', 'packages/fanout/tsconfig.lib.json'],
  { cwd: BACKEND_ROOT, stdio: 'inherit' },
);

execFileSync(
  'npx',
  [
    'eslint',
    'packages/fanout/src/lib/realtime-notifications/features/ops-event-mapper',
    'packages/fanout/test/realtime-notifications/ops-event-mapper.spec.ts',
  ],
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
    'test/realtime-notifications/ops-event-mapper.spec.ts',
  ],
  { cwd: BACKEND_ROOT, stdio: 'inherit' },
);

console.log('✅ [C05] Ops event mapper (Flows 1, 2, 3, 6, 7) verified.');
