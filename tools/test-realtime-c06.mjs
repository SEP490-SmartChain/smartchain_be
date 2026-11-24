#!/usr/bin/env node
/**
 * Wave 2 gate (C06) — Commercial & Cross-Role Event Mapper.
 */
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import path from 'node:path';

import {
  BACKEND_ROOT,
  REALTIME_BE_ROOT,
  assertNoAny,
  enforceRealtimeGuardrails,
} from './guardrail-realtime-notifications.mjs';

const featureDir = path.join(
  REALTIME_BE_ROOT,
  'features/commercial-event-mapper',
);
const specFile = path.join(
  BACKEND_ROOT,
  'packages/fanout/test/realtime-notifications/commercial-event-mapper.spec.ts',
);

const requiredFiles = [
  path.join(featureDir, 'commercial-event-mapper.constants.ts'),
  path.join(featureDir, 'commercial-event-mapper.helpers.ts'),
  path.join(featureDir, 'commercial-event-mapper.service.ts'),
  path.join(featureDir, 'index.ts'),
  specFile,
];

const missing = requiredFiles.filter((file) => !existsSync(file));
if (missing.length > 0) {
  console.error(`❌ [C06] Missing C06 artifacts:\n${missing.join('\n')}`);
  process.exit(1);
}

enforceRealtimeGuardrails({
  pkgId: 'C06',
  featureDirs: [featureDir],
  indexFile: path.join(featureDir, 'index.ts'),
  requiredExports: ['CommercialEventMapperService', 'C06_PROVIDERS'],
});
assertNoAny([specFile]);

execFileSync(
  'npx',
  ['tsc', '--noEmit', '-p', 'packages/fanout/tsconfig.lib.json'],
  { cwd: BACKEND_ROOT, stdio: 'inherit' },
);

execFileSync(
  'npx',
  ['tsc', '--noEmit', '-p', 'packages/fanout/tsconfig.spec.json'],
  { cwd: BACKEND_ROOT, stdio: 'inherit' },
);

execFileSync(
  'npx',
  [
    'eslint',
    'packages/fanout/src/lib/realtime-notifications/features/commercial-event-mapper/commercial-event-mapper.constants.ts',
    'packages/fanout/src/lib/realtime-notifications/features/commercial-event-mapper/commercial-event-mapper.helpers.ts',
    'packages/fanout/src/lib/realtime-notifications/features/commercial-event-mapper/commercial-event-mapper.service.ts',
    'packages/fanout/src/lib/realtime-notifications/features/commercial-event-mapper/index.ts',
    'packages/fanout/test/realtime-notifications/commercial-event-mapper.spec.ts',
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
    'test/realtime-notifications/commercial-event-mapper.spec.ts',
  ],
  { cwd: BACKEND_ROOT, stdio: 'inherit' },
);

console.log('✅ [C06] Commercial & Cross-Role Event Mapper verified.');
